"""A solve whose caller has gone is stopped (app.solve_cancel, g711 M1).

The HTTP tests run the app under a real uvicorn: what tells the engine that the gateway has gone is the server's
disconnect message through the app's own http middlewares, and a TestClient never sends one.
"""

from __future__ import annotations

import asyncio
import contextvars
import json
import logging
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


def _payload(request_id: str | None = None) -> dict[str, Any]:
    return {
        "requestId": request_id or str(uuid4()),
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


def _ask(port: int, path: str, request_id: str | None = None) -> socket.socket:
    """A request sent and not waited for: the socket is what the caller closes."""
    body = json.dumps(_payload(request_id)).encode()
    head = (
        f"POST {path} HTTP/1.1\r\nHost: engine\r\nX-API-Key: {API_KEY}\r\n"
        f"Content-Type: application/json\r\nContent-Length: {len(body)}\r\n\r\n"
    ).encode()
    caller = socket.create_connection(("127.0.0.1", port), timeout=10)
    caller.sendall(head + body)
    return caller


@pytest.mark.parametrize("path", ["/v1/schedule", "/api/v1/optimize"])
def test_the_search_stops_when_the_caller_closes(
    engine: int, path: str, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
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
    caplog.set_level(logging.INFO)

    request_id = str(uuid4())
    caller = _ask(engine, path, request_id)
    assert searching.wait(10), "the solve never began"
    time.sleep(0.3)
    assert not ended.is_set(), "the search was over before the caller left"
    caller.close()

    assert ended.wait(STOPPED_WITHIN), "the search went on after its caller had gone"
    assert [type(error) for error in outcome] == [SolveCancelledError]

    # The line that says the thread has ended carries the request's own id.
    def said() -> list[dict[str, Any]]:
        return [json.loads(record.getMessage()) for record in caplog.records if '"solve_cancelled"' in record.getMessage()]

    deadline = time.monotonic() + STOPPED_WITHIN
    while not said() and time.monotonic() < deadline:
        time.sleep(0.05)
    assert [line["request_id"] for line in said()] == [request_id]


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


def test_only_the_caller_who_goes_has_its_search_stopped(engine: int, monkeypatch: pytest.MonkeyPatch) -> None:
    """Two callers at once, one of them closes: its search is stopped and the other's is not (a token per request)."""
    searching = {"a": threading.Event(), "b": threading.Event()}
    ended = {"a": threading.Event(), "b": threading.Event()}
    outcome: dict[str, BaseException] = {}
    ids = {"a": str(uuid4()), "b": str(uuid4())}
    which = {value: key for key, value in ids.items()}

    def hard(self: scheduler_solver.SchedulerSolver, request: Any) -> None:
        key = which[str(request.request_id)]
        searching[key].set()
        try:
            _search(*_pigeons())
        except BaseException as error:
            outcome[key] = error
            raise
        finally:
            ended[key].set()

    monkeypatch.setattr(scheduler_solver.SchedulerSolver, "solve", hard)

    callers = {key: _ask(engine, "/v1/schedule", ids[key]) for key in ("a", "b")}
    assert searching["a"].wait(10) and searching["b"].wait(10), "a solve never began"
    time.sleep(0.3)
    callers["a"].close()

    assert ended["a"].wait(STOPPED_WITHIN), "the search of the caller who went was not stopped"
    # Long enough for a stop that reached the other search too to have ended it.
    assert not ended["b"].wait(1.5), "the search of a caller who stayed was stopped with the one who went"
    assert [type(outcome["a"])] == [SolveCancelledError]

    callers["b"].close()
    assert ended["b"].wait(STOPPED_WITHIN), "the search of the second caller was not stopped when it went"


class _SilentCaller:
    """A request whose `receive()` never says anything: nobody has gone."""

    async def receive(self) -> dict[str, str]:
        await asyncio.Event().wait()
        return {"type": "http.disconnect"}


class _FailingCaller:
    async def receive(self) -> dict[str, str]:
        raise RuntimeError("the watch failed")


async def test_a_solve_that_ends_first_leaves_no_watch_on_its_caller() -> None:
    work: asyncio.Future[Any] = asyncio.ensure_future(asyncio.sleep(0.05, result="answer"))
    others = len(asyncio.all_tasks())

    answer = await optimize._stopped_with_its_caller(work, _SilentCaller(), solve_cancel.CancelToken(), "r")  # type: ignore[arg-type]
    await asyncio.sleep(0)

    assert answer == "answer"
    assert len(asyncio.all_tasks()) < others, "the watch on the caller was left waiting"


async def test_a_watch_that_fails_says_nothing_about_the_caller_and_the_solve_goes_on() -> None:
    token = solve_cancel.CancelToken()
    work: asyncio.Future[Any] = asyncio.ensure_future(asyncio.sleep(0.2, result="answer"))

    answer = await optimize._stopped_with_its_caller(work, _FailingCaller(), token, "r")  # type: ignore[arg-type]

    assert answer == "answer"
    assert not token.cancelled


class _GoneSoon:
    async def receive(self) -> dict[str, str]:
        await asyncio.sleep(0.05)
        return {"type": "http.disconnect"}


async def test_the_stop_is_said_again_until_the_solve_has_ended() -> None:
    """A stop asked before CP-SAT has made the wrapper that takes it is lost (CancelToken.cancel): one call is not enough."""

    class Counting(solve_cancel.CancelToken):
        calls = 0

        def cancel(self) -> None:
            self.calls += 1
            super().cancel()

    token = Counting()

    async def ends_at_the_third_stop() -> None:
        while token.calls < 3:
            await asyncio.sleep(0.01)
        raise SolveCancelledError("The caller of this solve has gone.")

    work: asyncio.Future[Any] = asyncio.ensure_future(ends_at_the_third_stop())

    with pytest.raises(SolveCancelledError):
        await asyncio.wait_for(optimize._stopped_with_its_caller(work, _GoneSoon(), token, "r"), 5)  # type: ignore[arg-type]
    assert token.calls >= 3


async def test_a_caller_who_goes_leaves_how_long_the_call_had_gone_on_in_the_log(caplog: pytest.LogCaptureFixture) -> None:
    token = solve_cancel.CancelToken()

    async def ends_when_stopped() -> None:
        while not token.cancelled:
            await asyncio.sleep(0.01)
        raise SolveCancelledError("The caller of this solve has gone.")

    work: asyncio.Future[Any] = asyncio.ensure_future(ends_when_stopped())
    with caplog.at_level(logging.INFO), pytest.raises(SolveCancelledError):
        await optimize._stopped_with_its_caller(work, _GoneSoon(), token, "r")  # type: ignore[arg-type]

    said = [json.loads(record.getMessage()) for record in caplog.records if '"solve_caller_gone"' in record.getMessage()]
    assert len(said) == 1 and said[0]["request_id"] == "r" and isinstance(said[0]["elapsed_seconds"], float)


async def test_a_message_that_is_no_disconnect_is_not_taken_for_one() -> None:
    class Chatty:
        def __init__(self) -> None:
            self.said = [{"type": "http.request"}, {"type": "http.disconnect"}]

        async def receive(self) -> dict[str, str]:
            return self.said.pop(0)

    caller = Chatty()
    await asyncio.wait_for(optimize._until_gone(caller), 5)  # type: ignore[arg-type]
    assert caller.said == []
