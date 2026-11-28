"""Build the single-file game: lightyear.html (open it directly in a browser, no server).

    uv run build.py            # writes lightyear.html next to this script
    uv run build.py --check    # exit 1 if lightyear.html is out of date (for CI / pre-commit)

Sources stay as plain ES modules in public/ (that's what the node tests import). This script
inlines them into one file:

- Every game module becomes a scoped function in one <script type="module">, in dependency
  order: `import { a, b as c } from "./x.js"` turns into `const { a, b: c } = __mods["x.js"]`
  and `export function f` / `export const X` into a returned exports object. This relies on
  the code base's conventions (checked here, the build fails otherwise): only declaration
  exports (no `export default`, `export {..}`, `export let`), no import cycles, no top-level await.
- Three.js and its addons load from jsDelivr through an importmap, pinned to THREE_VERSION.
- Web workers get their own self-contained bundles, embedded as strings and started from
  blob: URLs as classic workers (public/js/workers.js); workers can't see the page's importmap.
- style.css is inlined.

Stdlib only.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "public"
JS = SRC / "js"
OUT = ROOT / "lightyear.html"
THREE_VERSION = "0.170.0"
CDN = f"https://cdn.jsdelivr.net/npm/three@{THREE_VERSION}"
ENTRY = "main.js"
WORKERS = ["render/rockworker.js", "render/terrainworker.js"]

IMPORT_RE = re.compile(r"^import\s+(?:(\*\s+as\s+\w+)|\{([^}]*)\})\s+from\s+\"([^\"]+)\";?[ \t]*$", re.M | re.S)
DYNAMIC_IMPORT_RE = re.compile(r"import\(\s*\"(\.[^\"]+)\"\s*\)")
EXPORT_RE = re.compile(r"^export\s+(async\s+function\*?|function\*?|class|const)\s+([A-Za-z_$][\w$]*)", re.M)
FORBIDDEN = [
    (re.compile(r"^export\s+(default|let|var|\{|\*)", re.M), "only declaration exports are supported"),
    (re.compile(r"^await\s", re.M), "top-level await is not supported"),
]


class BuildError(Exception):
    pass


def norm(base: str, spec: str) -> str:
    """Resolve a relative import specifier against the importing module's path (both relative to JS)."""
    parts = Path(base).parent.joinpath(spec).as_posix().split("/")
    out: list[str] = []
    for p in parts:
        if p in ("", "."):
            continue
        if p == "..":
            if not out:
                raise BuildError(f"{base}: import {spec} escapes public/js")
            out.pop()
        else:
            out.append(p)
    return "/".join(out)


def names_clause(braces: str) -> str:
    """`a, b as c` -> `a, b: c` (object destructuring)."""
    out = []
    for item in (i.strip() for i in braces.replace("\n", " ").split(",")):
        if item:
            name, _, alias = item.partition(" as ")
            out.append(f"{name.strip()}: {alias.strip()}" if alias else name.strip())
    return ", ".join(out)


class Bundler:
    def __init__(self, external_ok: bool):
        self.external_ok = external_ok  # page bundle may import three; workers may not
        self.order: list[str] = []
        self.visiting: set[str] = set()
        self.externals: dict[str, str] = {}  # specifier -> local namespace name

    def visit(self, path: str) -> None:
        if path in self.order:
            return
        if path in self.visiting:
            raise BuildError(f"import cycle through {path}")
        self.visiting.add(path)
        src = (JS / path).read_text(encoding="utf-8")
        for rx, why in FORBIDDEN:
            if m := rx.search(src):
                raise BuildError(f"{path}:{src[: m.start()].count(chr(10)) + 1}: {why}")
        for m in IMPORT_RE.finditer(src):
            spec = m.group(3)
            if spec.startswith("."):
                self.visit(norm(path, spec))
        for m in DYNAMIC_IMPORT_RE.finditer(src):
            self.visit(norm(path, m.group(1)))
        self.visiting.discard(path)
        self.order.append(path)

    def external(self, spec: str, where: str) -> str:
        if not self.external_ok:
            raise BuildError(f"{where}: workers can't import {spec}")
        if spec not in self.externals:
            self.externals[spec] = f"__ext{len(self.externals)}"
        return self.externals[spec]

    def module(self, path: str) -> str:
        src = (JS / path).read_text(encoding="utf-8")

        def imp(m: re.Match) -> str:
            star, braces, spec = m.groups()
            target = f"__mods[{json.dumps(norm(path, spec))}]" if spec.startswith(".") else self.external(spec, path)
            if star:
                return f"const {star.split()[-1]} = {target};"
            return f"const {{ {names_clause(braces)} }} = {target};"

        body = IMPORT_RE.sub(imp, src)
        body = DYNAMIC_IMPORT_RE.sub(lambda m: f"Promise.resolve(__mods[{json.dumps(norm(path, m.group(1)))}])", body)
        if "import.meta" in body.replace("import.meta.url", "") or re.search(r"^import\s", body, re.M):
            raise BuildError(f"{path}: unsupported import form left after bundling")
        exports = [m.group(2) for m in EXPORT_RE.finditer(body)]
        body = EXPORT_RE.sub(lambda m: f"{m.group(1)} {m.group(2)}", body)
        # import.meta.url only appears in workers.js's unbundled fallback, which the bundle never takes.
        body = body.replace("import.meta.url", "location.href")
        return f"__mods[{json.dumps(path)}] = (() => {{\n{body}\nreturn {{ {', '.join(exports)} }};\n}})();\n"

    def bundle(self, entry: str) -> str:
        self.visit(entry)
        mods = "".join(f"// ---- {p}\n{self.module(p)}" for p in self.order)
        head = "".join(f"import * as {name} from {json.dumps(spec)};\n" for spec, name in self.externals.items())
        return f"{head}const __mods = Object.create(null);\n{mods}"


def script_safe(js: str) -> str:
    # A literal "</script" inside inline JS would end the element early.
    return js.replace("</script", "<\\/script")


def build() -> str:
    page = Bundler(external_ok=True).bundle(ENTRY)
    workers = {Path(w).name: Bundler(external_ok=False).bundle(w) for w in WORKERS}
    html = (SRC / "index.html").read_text(encoding="utf-8")
    css = (SRC / "style.css").read_text(encoding="utf-8")
    importmap = json.dumps({"imports": {"three": f"{CDN}/build/three.module.js", "three/addons/": f"{CDN}/examples/jsm/"}})

    def swap(pattern: str, repl: str) -> None:
        nonlocal html
        html, n = re.subn(pattern, lambda _: repl, html)
        if n != 1:
            raise BuildError(f"index.html: expected exactly one match for {pattern!r}, found {n}")

    swap(r'<link rel="stylesheet" href="style.css">', f"<style>\n{css}</style>")
    swap(r'<script type="importmap">.*?</script>', f'<script type="importmap">{importmap}</script>')
    swap(
        r'<script type="module" src="js/main.js"></script>',
        f"<script>globalThis.__LY_WORKERS = {script_safe(json.dumps(workers))};</script>\n"
        f'<script type="module">\n{script_safe(page)}</script>',
    )
    banner = "<!-- Lightyear: generated by build.py from public/. Edit the sources, not this file. -->\n"
    return html.replace("<!doctype html>", "<!doctype html>\n" + banner, 1)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="fail if lightyear.html is out of date")
    ap.add_argument("-o", "--out", type=Path, default=OUT)
    args = ap.parse_args()
    try:
        html = build()
    except BuildError as e:
        print(f"build failed: {e}", file=sys.stderr)
        return 2
    if args.check:
        if not args.out.exists() or args.out.read_text(encoding="utf-8") != html:
            print(f"{args.out.name} is out of date: run `uv run build.py`", file=sys.stderr)
            return 1
        return 0
    args.out.write_text(html, encoding="utf-8")
    print(f"wrote {args.out.relative_to(ROOT) if args.out.is_relative_to(ROOT) else args.out} ({len(html) / 1024:.0f} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
