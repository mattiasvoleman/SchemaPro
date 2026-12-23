"""What CI asks of the engine's image (image_smoke.py), held against a stand-in that answers and does not solve."""

from __future__ import annotations

import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from tests.image_smoke import solve

SOLVED: dict[str, Any] = {"status": "OPTIMAL", "lessons": [{"roomId": "r"}, {"roomId": "r"}]}


@pytest.fixture
def engine() -> Iterator[ThreadingHTTPServer]:
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            self.rfile.read(int(self.headers["Content-Length"]))
            status, answer = self.server.says  # type: ignore[attr-defined]
            raw = json.dumps(answer).encode()
            self.send_response(status)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def log_message(self, *args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield server
    server.shutdown()
    server.server_close()


def test_a_solved_week_passes(engine: ThreadingHTTPServer) -> None:
    engine.says = (200, SOLVED)  # type: ignore[attr-defined]
    solve(engine.server_address[1], "key")


@pytest.mark.parametrize(
    "status, answer",
    [
        (200, {"status": "OPTIMAL", "lessons": []}),
        (200, {"status": "OPTIMAL", "lessons": SOLVED["lessons"][:1]}),
        (200, {"status": "OPTIMAL", "lessons": [{}, {}]}),
        (200, {"status": "TIMEOUT", "lessons": SOLVED["lessons"]}),
        (500, SOLVED),
    ],
)
def test_a_week_that_was_not_solved_fails(engine: ThreadingHTTPServer, status: int, answer: dict[str, Any]) -> None:
    engine.says = (status, answer)  # type: ignore[attr-defined]
    with pytest.raises(SystemExit):
        solve(engine.server_address[1], "key")
