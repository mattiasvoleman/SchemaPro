"""POST /api/v1/lay-what-fits (M15 B): as many lessons of a week as go, stopped with its caller and
held to its own clock. The disconnect runs under a real uvicorn, as test_solve_cancel.py's does.
"""

from __future__ import annotations

import asyncio
import logging
import threading
import time
from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.api.v1 import lay_what_fits as route
from app.api.v1 import optimize
from app.config import Settings
from app.exceptions import SolveCancelledError, SolverTimeoutError
from app.main import create_app
from app.schemas.schedule import OptimizeScheduleRequest, SearchOptions
from app.solve_cancel import CURRENT
from app.solve_load import ANALYSIS, GENERATION, SOLVE_LOAD
from app.solver.unplaced import UnplacedAnswer, _closed_room_times
from test_solve_cancel import STOPPED_WITHIN, _ask, _pigeons, _search, engine  # noqa: F401 - `engine` is a fixture

API_KEY = "test-api-key-000000000000000000000000"
URL = "/api/v1/lay-what-fits"
SETTINGS = Settings(API_KEY=API_KEY, ALLOWED_ORIGINS="http://testserver", SCHEDULE_DAYS="1,2,3,4,5")  # type: ignore[call-arg]


def payload(lessons: int = 3, **more: Any) -> dict[str, Any]:
    """One class, one post, one hour a day and `lessons` a week: five go at most."""
    return {
        "requestId": str(uuid4()),
        "academicYearId": str(uuid4()),
        "requirements": [
            {
                "id": str(uuid4()),
                "subjectId": str(uuid4()),
                "studentGroupId": str(uuid4()),
                "teacherId": str(uuid4()),
                "lessonsPerWeek": lessons,
                "minutesPerLesson": 60,
                "studentGroupSize": 24,
                "minGradeLevel": 7,
                "maxGradeLevel": 7,
            }
        ],
        "rooms": [{"id": str(uuid4()), "capacity": 30}],
        "frameTimes": [
            {"minGradeLevel": 0, "maxGradeLevel": 12, "dayOfWeek": day, "startTime": "08:00:00", "endTime": "09:00:00"}
            for day in range(1, 6)
        ],
        **more,
    }


def empty_answer() -> UnplacedAnswer:
    return UnplacedAnswer(lessons=[], unplaced={}, approved=True, codes=[], rounds=0, phases=1, ended="ALL_LAID")


@pytest.fixture
def client() -> Iterator[TestClient]:
    # As a context, so that the app's start runs: the log lines go to stdlib logging from there.
    with TestClient(create_app(SETTINGS)) as running:
        yield running


def post(client: TestClient, body: dict[str, Any]):
    return client.post(URL, json=body, headers={"X-API-Key": API_KEY})


def test_the_route_answers_the_lessons_it_could_lay_and_what_it_left_out(client: TestClient, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    body = payload(lessons=7, search={"workers": 1, "maxSeconds": 20})
    requirement_id = body["requirements"][0]["id"]

    response = post(client, body)

    assert response.status_code == 200, response.text
    answer = response.json()
    assert answer["requestId"] == body["requestId"]
    assert (answer["approved"], answer["codes"], answer["phases"]) == (True, [], 1)
    assert answer["leftOut"] == [{"requirementId": requirement_id, "lessons": 2}]
    assert [lesson["requirementId"] for lesson in answer["lessons"]] == [requirement_id] * 5
    assert sorted(lesson["dayOfWeek"] for lesson in answer["lessons"]) == [1, 2, 3, 4, 5]
    assert {lesson["roomId"] for lesson in answer["lessons"]} == {body["rooms"][0]["id"]}
    assert answer["ended"] in ("ROUNDS", "CLOCK")
    assert answer["rounds"] >= 0 and answer["elapsedMs"] >= 0
    # One line says how many steps the run took, beside what it answered.
    said = [record.getMessage() for record in caplog.records if '"lay_what_fits_completed"' in record.getMessage()]
    assert len(said) == 1 and f'"steps": {answer["rounds"]}' in said[0] and '"left_out": 2' in said[0]


def test_an_answer_the_check_did_not_accept_has_no_lessons_and_says_so(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    def run(request: OptimizeScheduleRequest, settings: Settings, **more: Any) -> UnplacedAnswer:
        return UnplacedAnswer(lessons=[], unplaced={request.requirements[0].id: 7}, approved=False, codes=["UNPLACED_BLOCK_HALF"], rounds=3, phases=1, ended="ROUNDS")

    monkeypatch.setattr(route, "lay_what_fits", run)
    body = payload(lessons=7)

    answer = post(client, body).json()

    assert (answer["approved"], answer["codes"], answer["lessons"]) == (False, ["UNPLACED_BLOCK_HALF"], [])
    assert answer["leftOut"] == [{"requirementId": body["requirements"][0]["id"], "lessons": 7}]


def test_the_route_asks_for_the_key(client: TestClient) -> None:
    assert client.post(URL, json=payload()).status_code == 401


def test_a_rule_the_model_does_not_build_is_refused_by_name(client: TestClient) -> None:
    rast = {"minGradeLevel": 0, "maxGradeLevel": 12, "dayOfWeek": 1, "startTime": "08:15:00", "endTime": "08:30:00", "requiresLessonBefore": True}

    response = post(client, payload(rasts=[rast]))

    assert response.status_code == 400, response.text
    assert response.json()["code"] == "INVALID_SCHEDULE_INPUT"
    assert response.json()["details"]["code"] == "UNPLACED_RAST_ASKS_LESSON_BEFORE"


@pytest.mark.parametrize(
    ("configured", "search", "budget"),
    [
        (60.0, {}, 60.0),
        (540.0, {"maxSeconds": 180}, 180.0),
        (60.0, {"maxSeconds": 180}, 60.0),
    ],
)
def test_the_routes_clock_is_the_requests_and_never_more_than_a_generera_gets(configured: float, search: dict[str, int], budget: float) -> None:
    settings = SETTINGS.model_copy(update={"solver_max_time_seconds": configured})

    limits = route.route_limits(settings, SearchOptions(**search))

    assert (limits.budget_seconds, limits.probe_seconds, limits.ceiling_seconds) == (budget, 0.0, budget + 30.0)


@pytest.mark.parametrize(("deadline", "seen", "ceiling"), [(None, None, 90.0), (100.0, 92.0, 90.0), (50.0, 42.0, 45.0), (2.0, 0.0, 0.0)])
def test_the_run_ends_inside_the_callers_wait(deadline: float | None, seen: float | None, ceiling: float, monkeypatch: pytest.MonkeyPatch) -> None:
    deadlines: list[float | None] = []
    waits: list[float] = []

    def run(request: OptimizeScheduleRequest, settings: Settings, **more: Any) -> UnplacedAnswer:
        deadlines.append(request.deadline_seconds)
        return empty_answer()

    waited = asyncio.wait_for

    async def recorded(awaitable: Any, timeout: float) -> Any:
        waits.append(timeout)
        return await waited(awaitable, timeout=5)

    monkeypatch.setattr(route, "lay_what_fits", run)
    monkeypatch.setattr(route.asyncio, "wait_for", recorded)
    request = OptimizeScheduleRequest.model_validate(payload(**({} if deadline is None else {"deadlineSeconds": deadline})))

    asyncio.run(route.run_lay_what_fits(request, SETTINGS.model_copy(update={"solver_max_time_seconds": 60.0})))

    assert deadlines == [seen]
    assert waits == [pytest.approx(ceiling)]


def test_a_run_is_counted_as_a_generera_while_it_runs(monkeypatch: pytest.MonkeyPatch) -> None:
    during: list[int] = []

    def run(request: OptimizeScheduleRequest, settings: Settings, **more: Any) -> UnplacedAnswer:
        during.append(SOLVE_LOAD.count(GENERATION))
        return empty_answer()

    monkeypatch.setattr(route, "lay_what_fits", run)

    asyncio.run(route.run_lay_what_fits(OptimizeScheduleRequest.model_validate(payload()), SETTINGS))

    assert during == [1] and SOLVE_LOAD.count(GENERATION) == 0


def test_the_ceiling_answers_503_and_stops_the_search(monkeypatch: pytest.MonkeyPatch) -> None:
    ended = threading.Event()
    outcome: list[BaseException] = []

    def hard(request: object, settings: object, **more: Any) -> None:
        try:
            _search(*_pigeons())
        except BaseException as error:
            outcome.append(error)
            raise
        finally:
            ended.set()

    monkeypatch.setattr(route, "lay_what_fits", hard)
    monkeypatch.setattr(route, "ceiling_seconds", lambda *args, **kwargs: 0.5)

    with pytest.raises(SolverTimeoutError) as timed_out:
        asyncio.run(route.run_lay_what_fits(OptimizeScheduleRequest.model_validate(payload()), SETTINGS))

    assert (timed_out.value.route, timed_out.value.ceiling_seconds) == ("lay-what-fits", 0.5)
    assert ended.wait(STOPPED_WITHIN), "the search went on after the route had given up"
    assert [type(error) for error in outcome] == [SolveCancelledError]


def test_a_stop_the_solver_lost_at_the_ceiling_is_said_again(monkeypatch: pytest.MonkeyPatch) -> None:
    class Deaf:
        """A solver that has not yet made what a stop takes hold of: the first one said to it is lost."""

        def __init__(self) -> None:
            self.said = 0
            self.stopped = threading.Event()

        def stop_search(self) -> None:
            self.said += 1
            if self.said > 1:
                self.stopped.set()

    deaf = Deaf()

    def run(request: OptimizeScheduleRequest, settings: Settings, **more: Any) -> UnplacedAnswer:
        with CURRENT.get().running(deaf):
            deaf.stopped.wait(10)
        return empty_answer()

    monkeypatch.setattr(route, "lay_what_fits", run)
    monkeypatch.setattr(route, "ceiling_seconds", lambda *args, **kwargs: 0.3)

    async def given_up() -> bool:
        with pytest.raises(SolverTimeoutError):
            await route.run_lay_what_fits(OptimizeScheduleRequest.model_validate(payload()), SETTINGS)
        began = time.monotonic()
        while not deaf.stopped.is_set() and time.monotonic() - began < STOPPED_WITHIN:
            await asyncio.sleep(0.05)
        return deaf.stopped.is_set()

    assert asyncio.run(given_up()), "the stop was said once and lost"


def test_a_run_stopped_before_anything_was_searched_is_not_an_answer(monkeypatch: pytest.MonkeyPatch) -> None:
    def run(request: OptimizeScheduleRequest, settings: Settings, **more: Any) -> UnplacedAnswer:
        # The caller goes while the model is built: nothing is ever solved, so nothing raises by itself.
        CURRENT.get().cancel()
        return empty_answer()

    monkeypatch.setattr(route, "lay_what_fits", run)

    with pytest.raises(SolveCancelledError):
        asyncio.run(route.run_lay_what_fits(OptimizeScheduleRequest.model_validate(payload()), SETTINGS))


def test_a_run_beside_an_analysis_says_so_as_a_generera_does(monkeypatch: pytest.MonkeyPatch) -> None:
    said: list[tuple[str, dict[str, Any]]] = []

    class Heard:
        def warning(self, event: str, **fields: Any) -> None:
            said.append((event, fields))

    monkeypatch.setattr(optimize, "logger", Heard())
    monkeypatch.setattr(route, "lay_what_fits", lambda request, settings, **more: empty_answer())
    body = payload()

    with SOLVE_LOAD.running(ANALYSIS, "analysis-1"):
        asyncio.run(route.run_lay_what_fits(OptimizeScheduleRequest.model_validate(body), SETTINGS))

    assert [(event, fields["request_id"], fields["analysis_request_id"]) for event, fields in said] == [("generation_beside_analysis", body["requestId"], "analysis-1")]


def test_a_closed_time_on_no_weekday_counts_on_every_teaching_day() -> None:
    body = payload()
    room = body["rooms"][0]["id"]
    closed = {"resourceKind": "ROOM", "resourceId": room, "startTime": "08:00:00", "endTime": "08:30:00", "kind": "UNAVAILABLE"}
    body["constraints"] = [
        {**closed, "id": str(uuid4()), "dayOfWeek": None},
        {**closed, "id": str(uuid4()), "dayOfWeek": 2},
        {**closed, "id": str(uuid4()), "dayOfWeek": None, "date": "2027-03-01"},
        {**closed, "id": str(uuid4()), "dayOfWeek": None, "resourceKind": "TEACHER", "resourceId": str(uuid4())},
    ]

    assert _closed_room_times(OptimizeScheduleRequest.model_validate(body), 5) == 6


def test_the_search_stops_when_the_caller_closes(engine: int, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    searching = threading.Event()
    ended = threading.Event()
    stopped: list[bool] = []
    outcome: list[BaseException] = []

    def hard(request: object, settings: object, *, stop: Any, **more: Any) -> None:
        searching.set()
        try:
            _search(*_pigeons())
        except BaseException as error:
            outcome.append(error)
            stopped.append(stop())
            raise
        finally:
            ended.set()

    monkeypatch.setattr(route, "lay_what_fits", hard)

    caller = _ask(engine, URL)
    assert searching.wait(10), "the run never began"
    time.sleep(0.3)
    assert not ended.is_set(), "the search was over before the caller left"
    caller.close()

    assert ended.wait(STOPPED_WITHIN), "the search went on after its caller had gone"
    # The search's own loop is told too: it takes no further step.
    assert [type(error) for error in outcome] == [SolveCancelledError] and stopped == [True]
