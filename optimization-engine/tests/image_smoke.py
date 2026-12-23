"""What CI asks of the engine's image once it runs (the job `solver-image` of ci.yml): /health answers, and one small week is solved, so that OR-Tools is loaded and solves in the
image, and not only the web server answers.

Run on the runner and not in the image (tests/ is not copied into it), with the standard library alone:

    python3 tests/image_smoke.py <the port published on 127.0.0.1> <the engine's API_KEY>
"""

from __future__ import annotations

import json
import sys
import time
from http.client import HTTPConnection, HTTPException
from typing import Any

from sample_week import sample_week

HEALTH_SECONDS = 60
SOLVE_SECONDS = 120


def ask(port: int, method: str, path: str, *, timeout: float, body: bytes | None = None, headers: dict[str, str] | None = None) -> tuple[int, bytes]:
    connection = HTTPConnection("127.0.0.1", port, timeout=timeout)
    try:
        connection.request(method, path, body=body, headers=headers or {})
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


def wait_for_health(port: int) -> None:
    deadline = time.monotonic() + HEALTH_SECONDS
    last = "nothing answered"
    while time.monotonic() < deadline:
        try:
            status, raw = ask(port, "GET", "/health", timeout=5)
            if status == 200 and json.loads(raw) == {"status": "ok"}:
                print("healthy")
                return
            last = f"it answered {status} {raw[:200]!r}"
        except (OSError, HTTPException, ValueError) as error:
            last = str(error)
        time.sleep(1)
    sys.exit(f"::error::the engine was not healthy within {HEALTH_SECONDS} s: {last}")


def solve(port: int, key: str) -> None:
    week: dict[str, Any] = sample_week()
    # /v1/schedule is the door the gateway uses.
    status, raw = ask(port, "POST", "/v1/schedule", timeout=SOLVE_SECONDS, body=json.dumps(week).encode(), headers={"Content-Type": "application/json", "X-API-Key": key})
    if status != 200:
        sys.exit(f"::error::the solve answered {status}: {raw[:500]!r}")
    answer = json.loads(raw)
    lessons = answer.get("lessons") or []
    wanted = week["requirements"][0]["lessonsPerWeek"]
    if answer.get("status") not in ("OPTIMAL", "FEASIBLE") or len(lessons) != wanted or not all(lesson.get("roomId") for lesson in lessons):
        sys.exit(f"::error::the small week was not solved: status {answer.get('status')}, {len(lessons)} of {wanted} lessons")
    print(f"solved: {answer['status']}, {len(lessons)} lessons")


if __name__ == "__main__":
    wait_for_health(int(sys.argv[1]))
    solve(int(sys.argv[1]), sys.argv[2])
