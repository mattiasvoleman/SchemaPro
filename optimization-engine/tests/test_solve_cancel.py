"""A solve whose caller has gone is stopped (app.solve_cancel, g711 M1).

The HTTP tests run the app under a real uvicorn: what tells the engine that the gateway has gone is the server's
disconnect message through the app's own http middlewares, and a TestClient never sends one.
"""

from __future__ import annotations

import contextvars
import json
import socket
import threading
import time
from collections.abc import Callable, Iterator
from typing import Any
from uuid import uuid4

import httpx
import pytest
import uvicorn
from ortools.sat.python import cp_model

from app import solve_cancel
from app.api.v1 import optimize
from app.config import Settings
from app.exceptions import SolveCancelledError
from app.main import create_app
from app.solver import scheduler_solver

API_KEY = "test-api-key-000000000000000000000000"

# How long a stopped search may take to come back. The search it is timed against runs for a minute if nothing stops it.
STOPPED_WITHIN = 10.0


def _pigeons(holes: int = 12) -> tuple[cp_model.CpSolver, cp_model.CpModel]:
    """One pigeon more than there are holes, searched without presolve and symmetry: not proved in a minute."""
    model = cp_model.CpModel()
    sits = [[model.new_bool_var("") for _ in range(holes)] for _ in range(holes + 1)]
    for pigeon in sits:
        model.add_bool_or(pigeon)
    for hole in range(holes):
        for first in range(holes + 1):
            for second in range(first + 1, holes + 1):
                model.add_bool_or([sits[first][hole].Not(), sits[second][hole].Not()])
    solver = cp_model.CpSolver()
    solver.parameters.cp_model_presolve = False
    solver.parameters.symmetry_level = 0
    solver.parameters.linearization_level = 0
    solver.parameters.num_workers = 1
    solver.parameters.max_time_in_seconds = 60
    return solver, model


def _search(solver: cp_model.CpSolver, model: cp_model.CpModel) -> cp_model.CpSolverStatus:
    return scheduler_solver._solve_guarded(solver, model, what="the pigeons", request_id=uuid4())


class _Solving:
    """A thread that solves under `token`, and what came of it."""

    def __init__(self, token: solve_cancel.CancelToken, work: Callable[[], Any]) -> None:
        self.raised: BaseException | None = None
        self.returned: Any = None

        def run() -> None:
            solve_cancel.CURRENT.set(token)
            try:
                self.returned = work()
            except BaseException as error:  # noqa: BLE001 - what the thread ended on is what is asserted
                self.raised = error

        self.thread = threading.Thread(target=contextvars.copy_context().run, args=(run,), daemon=True)
        self.thread.start()


def test_a_search_of_a_cancelled_caller_is_never_started() -> None:
    token = solve_cancel.CancelToken()
    token.cancel()
    began = time.monotonic()

    solving = _Solving(token, lambda: _search(*_pigeons()))
    solving.thread.join(STOPPED_WITHIN)

    assert isinstance(solving.raised, SolveCancelledError)
    assert time.monotonic() - began < 5


def test_cancelling_stops_the_search_that_runs() -> None:
    token = solve_cancel.CancelToken()
    solving = _Solving(token, lambda: _search(*_pigeons()))
    time.sleep(0.5)
    assert solving.thread.is_alive(), "the search was over before it could be stopped: the model is too easy"

    deadline = time.monotonic() + STOPPED_WITHIN
    while solving.thread.is_alive() and time.monotonic() < deadline:
        token.cancel()
        solving.thread.join(0.1)

    assert not solving.thread.is_alive()
    assert isinstance(solving.raised, SolveCancelledError)


def test_a_search_without_a_caller_is_solved_as_it_was() -> None:
    model = cp_model.CpModel()
    x = model.new_int_var(0, 5, "x")
    model.maximize(x)
    solver = cp_model.CpSolver()

    assert _search(solver, model) == cp_model.OPTIMAL
    assert solver.value(x) == 5


def _payload() -> dict[str, Any]:
    return {
        "requestId": str(uuid4()),
        "academicYearId": str(uuid4()),
        "requirements": [
            {
                "id": str(uuid4()),
                "subjectId": str(uuid4()),
                "studentGroupId": str(uuid4()),
                "teacherId": str(uuid4()),
                "lessonsPerWeek": 2,
                "minutesPerLesson": 60,
                "studentGroupSize": 24,
            }
        ],
        "rooms": [{"id": str(uuid4()), "capacity": 30}],
        "constraints": [],
    }


@pytest.fixture
def engine() -> Iterator[int]:
    """The app under a real server, its port."""
    settings = Settings(API_KEY=API_KEY, ALLOWED_ORIGINS="http://testserver", SCHEDULE_DAYS="1,2,3,4,5")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = int(probe.getsockname()[1])
    server = uvicorn.Server(uvicorn.Config(create_app(settings), host="127.0.0.1", port=port, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 15
    while not server.started and time.monotonic() < deadline:
        time.sleep(0.05)
    assert server.started, "uvicorn did not come up"
    yield port
    server.should_exit = True
    thread.join(15)


def _ask(port: int, path: str) -> socket.socket:
    """A request sent and not waited for: the socket is what the caller closes."""
    body = json.dumps(_payload()).encode()
    head = (
        f"POST {path} HTTP/1.1\r\nHost: engine\r\nX-API-Key: {API_KEY}\r\n"
        f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n"
    ).encode()
    caller = socket.create_connection(("127.0.0.1", port), timeout=10)
    caller.sendall(head + body)
    return caller


@pytest.mark.parametrize("path", ["/v1/schedule", "/api/v1/optimize"])
def test_the_search_stops_when_the_caller_closes(engine: int, path: str, monkeypatch: pytest.MonkeyPatch) -> None:
    searching = threading.Event()
    ended = threading.Event()
    outcome: list[BaseException] = []

    def hard(self: scheduler_solver.SchedulerSolver, request: object) -> None:
        searching.set()
        try:
            _search(*_pigeons())
        except BaseException as error:
            outcome.append(error)
            raise
        finally:
            ended.set()

    monkeypatch.setattr(scheduler_solver.SchedulerSolver, "solve", hard)

    caller = _ask(engine, path)
    assert searching.wait(10), "the solve never began"
    time.sleep(0.3)
    assert not ended.is_set(), "the search was over before the caller left"
    caller.close()

    assert ended.wait(STOPPED_WITHIN), "the search went on after its caller had gone"
    assert [type(error) for error in outcome] == [SolveCancelledError]


def test_a_caller_who_waits_gets_the_answer_and_the_connection_goes_on(engine: int, monkeypatch: pytest.MonkeyPatch) -> None:
    real = scheduler_solver.SchedulerSolver.solve

    def slow(self: scheduler_solver.SchedulerSolver, request: Any) -> Any:
        time.sleep(0.5)
        return real(self, request)

    monkeypatch.setattr(scheduler_solver.SchedulerSolver, "solve", slow)

    with httpx.Client(base_url=f"http://127.0.0.1:{engine}", headers={"X-API-Key": API_KEY}, timeout=30) as caller:
        for _ in range(2):
            response = caller.post("/v1/schedule", json=_payload())
            assert response.status_code == 200, response.text
            assert response.json()["status"] in {"OPTIMAL", "FEASIBLE"}


def test_the_ceiling_still_answers_a_caller_who_waits(engine: int, monkeypatch: pytest.MonkeyPatch) -> None:
    release = threading.Event()
    monkeypatch.setattr(scheduler_solver.SchedulerSolver, "solve", lambda self, request: release.wait(10))
    monkeypatch.setattr(optimize, "solve_ceiling_seconds", lambda *args, **kwargs: 0.5)

    try:
        response = httpx.post(
            f"http://127.0.0.1:{engine}/v1/schedule", json=_payload(), headers={"X-API-Key": API_KEY}, timeout=30,
        )
    finally:
        release.set()

    assert response.status_code == 503, response.text
    assert response.json()["code"] == "SOLVER_TIMEOUT"
