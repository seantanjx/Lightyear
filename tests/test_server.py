import json
import threading
import urllib.error
import urllib.request

import pytest

from server import make_server


@pytest.fixture
def server(tmp_path):
    save = tmp_path / "data" / "save.json"
    srv = make_server("127.0.0.1", 0, save)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{srv.server_address[1]}", save
    srv.shutdown()
    srv.server_close()


def req(url, method="GET", body=None):
    data = None if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode())
    r = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(r) as resp:
            return resp.status, json.loads(resp.read() or b"null")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"null")


def test_no_save_is_204(server):
    url, _ = server
    assert req(url + "/api/state")[0] == 204


def test_put_then_get_survives_restart(server, tmp_path):
    url, save = server
    state = {"schema_version": 1, "ship": {"x": 1.5, "y": -2}}
    assert req(url + "/api/state", "PUT", state)[0] == 200
    assert save.exists()
    # a fresh server process reading the same file sees the same save
    srv2 = make_server("127.0.0.1", 0, save)
    threading.Thread(target=srv2.serve_forever, daemon=True).start()
    try:
        assert req(f"http://127.0.0.1:{srv2.server_address[1]}/api/state") == (200, state)
    finally:
        srv2.shutdown()
        srv2.server_close()


def test_post_for_beacon(server):
    url, _ = server
    assert req(url + "/api/state", "POST", {"schema_version": 1})[0] == 200


@pytest.mark.parametrize("body", [b"not json", b"[1,2]", json.dumps({"ship": {}}).encode()])
def test_rejects_bad_saves_and_keeps_old(server, body):
    url, save = server
    req(url + "/api/state", "PUT", {"schema_version": 1, "keep": True})
    assert req(url + "/api/state", "PUT", body)[0] == 400
    assert json.loads(save.read_text())["keep"] is True


def test_delete(server):
    url, save = server
    req(url + "/api/state", "PUT", {"schema_version": 1})
    assert req(url + "/api/state", "DELETE")[0] == 200
    assert not save.exists()


def test_serves_game(server):
    url, _ = server
    with urllib.request.urlopen(url + "/") as r:
        assert b"Lightyear" in r.read()
