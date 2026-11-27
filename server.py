"""Lightyear game server: serves the static game and persists the save file on disk.

The save lives in data/save.json, not in the browser, so it survives clearing the
browser's site data and a machine reboot. Stdlib only.

    uv run server.py                  # http://127.0.0.1:8000
    uv run server.py --host 0.0.0.0   # reachable from the LAN
"""

from __future__ import annotations

import argparse
import json
import os
import tempfile
import threading
from functools import partial
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PUBLIC_DIR = ROOT / "public"
MAX_SAVE_BYTES = 256 * 1024
STATE_PATH = "/api/state"

_write_lock = threading.Lock()


def read_save(save_file: Path) -> dict | None:
    try:
        return json.loads(save_file.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None


def write_save(save_file: Path, state: dict) -> None:
    """Write atomically: a crash mid-write leaves the previous save intact."""
    save_file.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(state, separators=(",", ":"))
    with _write_lock:
        fd, tmp = tempfile.mkstemp(dir=save_file.parent, prefix=".save-", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(payload)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, save_file)
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise


class Handler(SimpleHTTPRequestHandler):
    save_file: Path

    def __init__(self, *args, save_file: Path, **kwargs):
        self.save_file = save_file
        super().__init__(*args, directory=str(PUBLIC_DIR), **kwargs)

    def end_headers(self) -> None:
        # The game is tiny; never let a stale cached JS module run against a newer save.
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _send_json(self, status: HTTPStatus, body: object) -> None:
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        if self.path == STATE_PATH:
            state = read_save(self.save_file)
            if state is None:  # no save yet: 204, not 404, so the browser logs no error
                self.send_response(HTTPStatus.NO_CONTENT)
                self.end_headers()
            else:
                self._send_json(HTTPStatus.OK, state)
            return
        super().do_GET()

    def _store(self) -> None:
        if self.path != STATE_PATH:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "not found"})
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_SAVE_BYTES:
            self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "bad size"})
            return
        try:
            state = json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, UnicodeDecodeError):
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid json"})
            return
        if not isinstance(state, dict) or not isinstance(state.get("schema_version"), int):
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "missing schema_version"})
            return
        write_save(self.save_file, state)
        self._send_json(HTTPStatus.OK, {"ok": True})

    # PUT for normal saves, POST because navigator.sendBeacon can only POST.
    do_PUT = _store
    do_POST = _store

    def do_DELETE(self) -> None:
        if self.path != STATE_PATH:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "not found"})
            return
        self.save_file.unlink(missing_ok=True)
        self._send_json(HTTPStatus.OK, {"ok": True})

    def log_message(self, format: str, *args) -> None:
        if self.path != STATE_PATH:  # autosave every few seconds would flood the log
            super().log_message(format, *args)


def make_server(host: str, port: int, save_file: Path) -> ThreadingHTTPServer:
    return ThreadingHTTPServer((host, port), partial(Handler, save_file=save_file))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--save-file", type=Path, default=ROOT / "data" / "save.json")
    args = parser.parse_args()
    server = make_server(args.host, args.port, args.save_file)
    print(f"Lightyear on http://{args.host}:{args.port} (save: {args.save_file})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
