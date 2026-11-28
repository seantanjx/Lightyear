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
- Three.js (minified) and the addons it needs are vendored in public/vendor/three/ (pinned to THREE_VERSION,
  checked against VENDOR_SHA256) and embedded too: a small classic script turns each one into a blob: URL and
  registers an importmap for them before the page module runs, so the file works offline with no CDN.
  Addons' relative imports are rewritten to bare `three/addons/...` specifiers so the importmap resolves them.
- Web workers get their own self-contained bundles, embedded as strings and started from
  blob: URLs as classic workers (public/js/workers.js); workers can't see the page's importmap.
- style.css is inlined.

Stdlib only.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import posixpath
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "public"
JS = SRC / "js"
OUT = ROOT / "lightyear.html"
THREE_VERSION = "0.170.0"
VENDOR = SRC / "vendor" / "three"
# sha256 of every vendored file (fetched from https://cdn.jsdelivr.net/npm/three@0.170.0/). The build refuses to
# embed anything else.
VENDOR_SHA256 = {
    "addons/postprocessing/EffectComposer.js": "d234e578618fa816955ebdc059c049c577e203e650e33cf22bde3f232c29e669",
    "addons/postprocessing/MaskPass.js": "328cf7db0da5d9be83ffe39d54b01d5ac1fddf108cc98182ddbb056f5c8b537f",
    "addons/postprocessing/OutputPass.js": "32f879d2179087676631c799857a885586b3cdd13b9731bd3b13f06428bd58b7",
    "addons/postprocessing/Pass.js": "b3c6128340eaa37e40a6a2f1b738e894c855239417d50959759b34a2b5e89f92",
    "addons/postprocessing/RenderPass.js": "6c9b8a539ea16e898f65e4760f14937ef9ea94043bd9842c141e0301f41903e8",
    "addons/postprocessing/ShaderPass.js": "3b28a1ee27e0eb96c0eab137a1f442ccf127a926904eced2d51e125ec44af781",
    "addons/postprocessing/UnrealBloomPass.js": "3bd23a1097af75c7002d0ffc21a6c14f45c4dd701dbaf737030dfc61fb7c64d9",
    "addons/shaders/CopyShader.js": "4e3346db194db56a596cd074e9bdb39fb5eb52040c333e0d29dc4eb1324d3b1d",
    "addons/shaders/LuminosityHighPassShader.js": "9f4866f9abb2d96fd83eec46ba4bf2165b22155a7a37ff425c0f60eba18007cb",
    "addons/shaders/OutputShader.js": "4944cecd49c0d4d1520a4d927bde8a590fd43f041ee913252b9451855a01d0f0",
    "addons/utils/BufferGeometryUtils.js": "c25b7930e570e9ec56173cd3b866ec8d2e10016630db3937efb439daf1cedbf6",
    "three.module.min.js": "08fd7545d13d2c7fb65ab691530a802dafefd638596501854f267d0fb13c39e7",
}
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


ADDON_REL_RE = re.compile(r"""(from\s+)(['"])(\.[^'"]+)\2""")


def vendor_modules() -> dict[str, str]:
    """Specifier -> source for three and every vendored addon, hash-checked."""
    files = sorted(p for p in VENDOR.rglob("*.js"))
    found = {p.relative_to(VENDOR).as_posix() for p in files}
    if found != set(VENDOR_SHA256):
        raise BuildError(f"vendor/three: files {sorted(found ^ set(VENDOR_SHA256))} don't match VENDOR_SHA256")
    out: dict[str, str] = {}
    for p in files:
        rel = p.relative_to(VENDOR).as_posix()
        data = p.read_bytes()
        if hashlib.sha256(data).hexdigest() != VENDOR_SHA256[rel]:
            raise BuildError(f"vendor/three/{rel}: sha256 mismatch")
        src = data.decode("utf-8")
        if rel == "three.module.min.js":
            out["three"] = src
            continue
        sub = rel.removeprefix("addons/")
        src = ADDON_REL_RE.sub(lambda m: f"{m.group(1)}{m.group(2)}three/addons/{posixpath.normpath(posixpath.join(posixpath.dirname(sub), m.group(3)))}{m.group(2)}", src)
        out[f"three/addons/{sub}"] = src
    return out


def inline_json(obj) -> str:
    # JSON inside an inline <script>: escape "<" so no "</script" or "<!--" can end or confuse the element.
    return json.dumps(obj).replace("<", "\\u003c")


def build() -> str:
    page = Bundler(external_ok=True).bundle(ENTRY)
    workers = {Path(w).name: Bundler(external_ok=False).bundle(w) for w in WORKERS}
    html = (SRC / "index.html").read_text(encoding="utf-8")
    css = (SRC / "style.css").read_text(encoding="utf-8")
    vendor = vendor_modules()
    boot = (
        "(() => {\n"
        f"  const src = {inline_json(vendor)};\n"
        "  const imports = {};\n"
        "  for (const k in src) imports[k] = URL.createObjectURL(new Blob([src[k]], { type: \"text/javascript\" }));\n"
        "  const map = document.createElement(\"script\");\n"
        "  map.type = \"importmap\";\n"
        "  map.textContent = JSON.stringify({ imports });\n"
        "  document.currentScript.after(map);\n"
        "})();"
    )

    def swap(pattern: str, repl: str) -> None:
        nonlocal html
        html, n = re.subn(pattern, lambda _: repl, html)
        if n != 1:
            raise BuildError(f"index.html: expected exactly one match for {pattern!r}, found {n}")

    swap(r'<link rel="stylesheet" href="style.css">', f"<style>\n{css}</style>")
    swap(r'<script type="importmap">.*?</script>', f"<script>\n{boot}\n</script>")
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
