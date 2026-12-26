"""Max lessons per day counts the locked lessons too, and never costs the school its timetable.

A locked lesson is one lesson of the class's day, whether the solver places it
or the school did. A class whose lessons cannot fit beside its own locks goes
over alone, no day further than it must. A week that cannot be laid with the locks
counted for another reason, refused or out of time, is laid without them in the
count. Either way the answer names the class-days over the maximum. The cases
here are through the API, as the gateway asks; the grid is Monday to Friday from
08:00.
"""

from __future__ import annotations

import random
import time
from collections import Counter
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from ortools.sat.python import cp_model

from app.main import create_app
from app.schemas.schedule import OptimizeScheduleRequest, OptimizeScheduleResponse
from app.solver import scheduler_solver as engine
from app.solver.scheduler_solver import SchedulerSolver, _left_under_maximum, _locks_tighten_the_maximum
from app.solver.suggestions import suggest_changes
from tests.test_optimize import API_KEY, _settings

_HEADERS = {"X-API-Key": API_KEY}
_CODE = "GROUP_DAILY_MAXIMUM_CANNOT_BE_KEPT"


def _lock(group: str, day: int, hour: int = 8, **more: object) -> dict[str, object]:
    return {
        "id": str(uuid4()),
        "studentGroupId": group,
        "dayOfWeek": day,
        "startTime": f"{hour:02d}:00:00",
        "endTime": f"{hour + 1:02d}:00:00",
        **more,
    }


def _requirement(group: str, lessons: int, **more: object) -> dict[str, object]:
    return {
        "id": str(uuid4()),
        "subjectId": str(uuid4()),
        "studentGroupId": group,
        "teacherId": str(uuid4()),
        "lessonsPerWeek": lessons,
        "minutesPerLesson": 60,
        "studentGroupSize": 24,
        "minGradeLevel": 7,
        "maxGradeLevel": 7,
        **more,
    }


def _week(
    requirements: list[dict[str, object]],
    locks: list[dict[str, object]],
    cap: int,
    **more: object,
) -> dict[str, object]:
    groups = list(dict.fromkeys(str(r["studentGroupId"]) for r in requirements))
    return {
        "requestId": str(uuid4()),
        "academicYearId": str(uuid4()),
        "requirements": requirements,
        "fixedLessons": locks,
        "groups": [{"id": group, "minGradeLevel": 7, "maxGradeLevel": 7} for group in groups],
        "rooms": [{"id": str(uuid4()), "capacity": 30} for _ in range(len(groups) + 1)],
        "rules": {"maxLessonsPerDayPerGroup": cap},
        **more,
    }


def _solve(payload: dict[str, object]) -> dict:  # type: ignore[type-arg]
    client = TestClient(create_app(_settings(SOLVER_PROBE_SECONDS=5)))
    response = client.post("/api/v1/optimize", json=payload, headers=_HEADERS)
    assert response.status_code == 200, response.text
    return response.json()


def _placed(payload: dict[str, object], body: dict) -> Counter:  # type: ignore[type-arg]
    """(group, day) -> the lessons the solver placed there."""
    assert body["status"] in {"OPTIMAL", "FEASIBLE"}, body.get("conflicts")
    group_of = {r["id"]: r["studentGroupId"] for r in payload["requirements"]}  # type: ignore[attr-defined]
    return Counter((group_of[lesson["requirementId"]], lesson["dayOfWeek"]) for lesson in body["lessons"])


def _lines(body: dict) -> list[dict]:  # type: ignore[type-arg]
    return [c for c in body["conflicts"]["conflicts"] if c["code"] == _CODE]


#: The line of a day whose class has more lessons than the maximum leaves room for beside its locked ones.
_NO_ROOM = "GROUP_DAILY_MAXIMUM_PASSED_NO_ROOM"
_PASSED = "GROUP_DAILY_MAXIMUM_PASSED"


def _closed(requirement: dict[str, object], day: int) -> dict[str, object]:
    """The teacher of `requirement` away the whole of `day`: a reason other than the count for a week not to go."""
    return {
        "id": str(uuid4()), "resourceKind": "TEACHER", "resourceId": requirement["teacherId"],
        "dayOfWeek": day, "startTime": "08:00:00", "endTime": "18:00:00", "kind": "UNAVAILABLE",
    }


def _gives_way(group: str, **more: object) -> dict[str, object]:
    """A week that goes only with the locks out of the count, for no lack of room by count.

    Eight lessons at two a day beside a Monday lock is room for nine; the teacher
    away Tuesday leaves seven with the lock counted and eight without.
    """
    requirement = _requirement(group, 8, **more)
    return _week([requirement], [_lock(group, 1)], 2, constraints=[_closed(requirement, 2)])


def _days_over(body: dict, code: str = _PASSED) -> list[tuple[str, int, int, int]]:  # type: ignore[type-arg]
    """(group, day, lessons, locked) of every class-day the answer names over the maximum, its summary and lines checked."""
    if not body.get("conflicts"):
        return []
    conflicts = body["conflicts"]
    assert conflicts["summaryCode"] == "GROUP_DAILY_MAXIMUM_PASSED_SUMMARY", conflicts
    assert conflicts["summaryParams"]["count"] == len(conflicts["conflicts"])
    assert {line["code"] for line in conflicts["conflicts"]} == {code}
    return [
        (line["resourceIds"][0], line["params"]["day"], line["params"]["count"], line["params"]["locked"])
        for line in conflicts["conflicts"]
    ]


def _gave_way(body: dict) -> int:  # type: ignore[type-arg]
    return body["conflicts"]["summaryParams"]["gaveWay"]


def test_a_day_whose_locks_reach_the_maximum_takes_no_lesson_more() -> None:
    group = str(uuid4())
    payload = _week([_requirement(group, 8)], [_lock(group, 1, 8), _lock(group, 1, 10)], 2)

    body = _solve(payload)
    placed = _placed(payload, body)

    assert [placed[group, day] for day in (1, 2, 3, 4, 5)] == [0, 2, 2, 2, 2]
    assert _days_over(body) == []  # at the maximum, not over it


def test_a_day_with_one_lock_takes_one_lesson_less() -> None:
    group = str(uuid4())
    payload = _week([_requirement(group, 9)], [_lock(group, 1)], 2)

    placed = _placed(payload, _solve(payload))

    assert [placed[group, day] for day in (1, 2, 3, 4, 5)] == [1, 2, 2, 2, 2]


def test_locks_alone_over_the_maximum_refuse_nothing() -> None:
    group = str(uuid4())
    locks = [_lock(group, 1, hour) for hour in (8, 10, 12)]
    payload = _week([_requirement(group, 8)], locks, 2)

    body = _solve(payload)
    placed = _placed(payload, body)

    assert [placed[group, day] for day in (1, 2, 3, 4, 5)] == [0, 2, 2, 2, 2]
    assert _days_over(body) == [(group, 1, 3, 3)]
    assert _gave_way(body) == 0
    assert body["conflicts"]["conflicts"][0]["message"] == "Monday: 3 lessons, 3 of them locked. At most 2 a day is set."


def test_a_lock_counts_for_every_class_it_names() -> None:
    named, beside = str(uuid4()), str(uuid4())
    lock = _lock(named, 1, extraGroupIds=[beside])

    fits = _week([_requirement(named, 1), _requirement(beside, 4)], [lock], 1)
    assert _placed(fits, _solve(fits))[beside, 1] == 0

    full = _week([_requirement(named, 1), _requirement(beside, 5)], [lock], 1)
    body = _solve(full)
    assert _placed(full, body)[beside, 1] == 1
    assert (beside, 1, 2, 1) in _days_over(body, _NO_ROOM)
    assert _gave_way(body) == 0


def test_a_week_impossible_without_a_lock_is_refused() -> None:
    group = str(uuid4())
    body = _solve(_week([_requirement(group, 6)], [], 1))

    assert body["status"] == "INFEASIBLE", body
    [line] = _lines(body)
    assert line["params"] == {"maxPerDay": 1, "measured": 1}


def test_a_lock_of_the_odd_weeks_counts_in_the_odd_weeks_alone() -> None:
    group = str(uuid4())
    locks = [_lock(group, day, recurrence="ODD_WEEKS") for day in (1, 2, 3, 4, 5)]

    even = _week([_requirement(group, 5, recurrence="EVEN_WEEKS")], locks, 1)
    assert [_placed(even, _solve(even))[group, day] for day in (1, 2, 3, 4, 5)] == [1, 1, 1, 1, 1]

    every = _week([_requirement(group, 1)], locks, 1)
    body = _solve(every)
    [(_, day)] = list(_placed(every, body))
    assert _days_over(body, _NO_ROOM) == [(group, day, 2, 1)]
    assert _gave_way(body) == 0


def test_an_odd_and_an_even_lock_on_one_day_are_one_lesson_of_it() -> None:
    group = str(uuid4())
    locks = [
        _lock(group, day, recurrence=weeks)
        for day in (1, 2, 3, 4, 5)
        for weeks in ("ODD_WEEKS", "EVEN_WEEKS")
    ]
    payload = _week([_requirement(group, 5)], locks, 2)

    assert [_placed(payload, _solve(payload))[group, day] for day in (1, 2, 3, 4, 5)] == [1, 1, 1, 1, 1]


@pytest.mark.parametrize(
    ("lock_day", "lock_hour", "over"),
    [(1, 6, 1), (6, 8, 0)],
    ids=["before the day's hours: a lesson of that day", "on a day with no school: none"],
)
def test_a_lock_counts_by_its_day(lock_day: int, lock_hour: int, over: int) -> None:
    group = str(uuid4())
    body = _solve(_week([_requirement(group, 5)], [_lock(group, lock_day, lock_hour)], 1))

    assert body["status"] in {"OPTIMAL", "FEASIBLE"}, body
    assert len(_days_over(body, _NO_ROOM)) == over


def test_a_week_impossible_for_another_reason_is_not_blamed_on_the_maximum_for_its_locks() -> None:
    group = str(uuid4())
    requirement = _requirement(group, 3)
    closed = [
        {
            "id": str(uuid4()), "resourceKind": "TEACHER", "resourceId": requirement["teacherId"],
            "dayOfWeek": day, "startTime": "08:00:00", "endTime": "18:00:00", "kind": "UNAVAILABLE",
        }
        for day in (1, 2, 3, 4, 5)
    ]
    body = _solve(_week([requirement], [_lock(group, 1)], 3, constraints=closed))

    assert body["status"] == "INFEASIBLE", body
    assert _lines(body) == []


def test_locks_that_leave_too_few_days_do_not_change_a_refusal_for_another_rule() -> None:
    """Impossible whether the locks count or not: the refusal is the one the school got before they counted."""
    held, blocked = str(uuid4()), str(uuid4())
    other = _requirement(blocked, 3)
    closed = [
        {
            "id": str(uuid4()), "resourceKind": "TEACHER", "resourceId": other["teacherId"],
            "dayOfWeek": day, "startTime": "08:00:00", "endTime": "18:00:00", "kind": "UNAVAILABLE",
        }
        for day in (1, 2, 3, 4, 5)
    ]
    locks = [_lock(held, day, hour) for day in (1, 2, 3) for hour in (8, 10)]
    body = _solve(_week([_requirement(held, 5), other], locks, 2, constraints=closed))

    assert body["status"] == "INFEASIBLE", body
    assert _lines(body) == []
    assert body["conflicts"]["conflicts"], "the refusal is explained"


@pytest.mark.parametrize("seed", range(6))
def test_a_lesson_counts_the_same_locked_or_placed(seed: int) -> None:
    """A week is laid, part of it locked where it lies, and the rest laid again.

    Every day of the first week is at the maximum (ten lessons at two a day),
    so the second solve has a timetable only if a locked lesson counts as one
    and no more, and keeps the maximum only if it counts at all. Half the
    seeds run one of each class's lessons every other week.
    """
    rng = random.Random(seed)
    groups = [str(uuid4()) for _ in range(3)]
    requirements = []
    for group in groups:
        if seed % 2:
            requirements += [
                _requirement(group, 9),
                _requirement(group, 1, recurrence="ODD_WEEKS"),
                _requirement(group, 1, recurrence="EVEN_WEEKS"),
            ]
        else:
            requirements += [_requirement(group, 6), _requirement(group, 4)]
    by_id = {str(r["id"]): r for r in requirements}
    first = _week(requirements, [], 2)
    laid = _solve(first)
    assert laid["status"] in {"OPTIMAL", "FEASIBLE"}, laid.get("conflicts")

    held = rng.sample(laid["lessons"], k=rng.randint(1, len(laid["lessons"]) - 1))
    locks = [
        {
            "id": str(uuid4()),
            "studentGroupId": by_id[lesson["requirementId"]]["studentGroupId"],
            "teacherId": by_id[lesson["requirementId"]]["teacherId"],
            "roomId": lesson["roomId"],
            "dayOfWeek": lesson["dayOfWeek"],
            "startTime": lesson["startTime"],
            "endTime": lesson["endTime"],
            **(
                {"recurrence": by_id[lesson["requirementId"]]["recurrence"]}
                if "recurrence" in by_id[lesson["requirementId"]] else {}
            ),
        }
        for lesson in held
    ]
    locked = Counter(lesson["requirementId"] for lesson in held)
    rest = [
        {**requirement, "lessonsPerWeek": int(requirement["lessonsPerWeek"]) - locked[requirement_id]}  # type: ignore[call-overload]
        for requirement_id, requirement in by_id.items()
        if int(requirement["lessonsPerWeek"]) > locked[requirement_id]  # type: ignore[call-overload]
    ]
    second = {**first, "requirements": rest, "fixedLessons": locks}
    body = _solve(second)
    assert body["status"] in {"OPTIMAL", "FEASIBLE"}, body.get("conflicts")
    assert _days_over(body) == []  # kept, not given way

    for week in ("ODD_WEEKS", "EVEN_WEEKS"):
        day_of = Counter(
            (by_id[lesson["requirementId"]]["studentGroupId"], lesson["dayOfWeek"])
            for lesson in [*held, *body["lessons"]]
            if by_id[lesson["requirementId"]].get("recurrence", week) == week
        )
        assert set(day_of.values()) == {2}, (week, day_of)


def test_the_estimate_charges_for_a_class_the_locks_bring_under_the_maximum() -> None:
    group = str(uuid4())
    solver = SchedulerSolver(_settings())
    open_week = OptimizeScheduleRequest.model_validate(_week([_requirement(group, 2)], [], 2))
    locked = OptimizeScheduleRequest.model_validate(
        _week([_requirement(group, 2)], [_lock(group, 1, recurrence="ODD_WEEKS")], 2),
    )

    def counted(request: OptimizeScheduleRequest) -> int:
        model, registry, *_ = solver._build_model(request, use_assumptions=False)
        assert solver._estimate_model_size(request) >= len(model.Proto().variables)
        return sum(1 for record in registry._records if record.code == _CODE)

    assert (counted(open_week), counted(locked)) == (0, 1)
    assert solver._estimate_model_size(locked) > solver._estimate_model_size(open_week)


def _watched(monkeypatch: pytest.MonkeyPatch) -> list[tuple[bool, bool, float]]:
    """(locks counted, a pass may follow, seconds) of every search the solve starts."""
    searches: list[tuple[bool, bool, float]] = []
    searched = SchedulerSolver._solve_road
    made = SchedulerSolver._generation_solver
    now: list[SchedulerSolver] = []

    def road(self: SchedulerSolver, request: OptimizeScheduleRequest, entered: float) -> object:
        now[:] = [self]
        return searched(self, request, entered)

    def watched(request: OptimizeScheduleRequest, seconds: float) -> object:
        searches.append((now[0]._count_locks, now[0]._more_to_try, seconds))
        return made(request, seconds)

    monkeypatch.setattr(SchedulerSolver, "_solve_road", road)

    monkeypatch.setattr(SchedulerSolver, "_generation_solver", staticmethod(watched))
    return searches


def test_the_pass_that_counts_the_locks_searches_on_a_quarter_of_the_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    payload = _gives_way(str(uuid4()))
    searches = _watched(monkeypatch)
    client = TestClient(create_app(_settings(SOLVER_MAX_TIME_SECONDS=40)))

    body = client.post("/api/v1/optimize", json=payload, headers=_HEADERS).json()

    assert _gave_way(body) == 1
    first = [seconds for counted, _, seconds in searches if counted]
    second = [seconds for counted, _, seconds in searches if not counted]
    assert first and max(first) <= 10
    # The first pass proved there is no such week: the second has all the clock
    # leaves, which here is the whole budget again, not the rest of it.
    assert second and second[0] >= 39
    assert all(more == counted for counted, more, _ in searches)


@pytest.mark.parametrize(
    ("locked_class", "cap", "lessons"),
    [(False, 1, 5), (True, None, 5), (True, 5, 3), (True, 3, 2)],
    ids=["no lock on a class with lessons", "no maximum", "room to spare beside the lock", "as much room as lessons"],
)
def test_a_week_the_locks_do_not_tighten_is_solved_once_on_the_whole_budget(
    monkeypatch: pytest.MonkeyPatch, locked_class: bool, cap: int | None, lessons: int,
) -> None:
    group = str(uuid4())
    lock = _lock(group if locked_class else str(uuid4()), 1)
    payload = _week([_requirement(group, lessons)], [lock], cap or 1)
    if cap is None:
        payload["rules"] = {}
    searches = _watched(monkeypatch)
    client = TestClient(create_app(_settings(SOLVER_MAX_TIME_SECONDS=40)))

    body = client.post("/api/v1/optimize", json=payload, headers=_HEADERS).json()

    assert body["status"] in {"OPTIMAL", "FEASIBLE"}, body
    assert not body.get("conflicts")
    assert {(counted, more) for counted, more, _ in searches} == {(True, False)}
    assert searches[0][2] == 40


@pytest.mark.parametrize(
    ("requirements", "locks", "cap", "tighter"),
    [
        ([(3, None)], [(1, None)], 3, True),
        ([(3, None)], [(1, None)], 4, False),
        ([(3, None), (3, None)], [(1, None)], 4, True),
        ([(3, "EVEN_WEEKS")], [(1, "ODD_WEEKS")], 3, False),
        ([(3, "ODD_WEEKS")], [(1, "ODD_WEEKS")], 3, True),
        ([(2, "ODD_WEEKS"), (2, "EVEN_WEEKS")], [(1, None)], 3, False),
        ([(3, None)], [(6, None)], 3, False),
        ([(10, None)], [(1, None)], 2, False),
        ([(11, None)], [(1, None)], 2, False),
        ([(24, None)], [(1, None)] * 4, 5, True),
    ],
    ids=[
        "a day one short", "room enough", "two subjects together", "a lock of the other weeks",
        "a lock of the same weeks", "lessons of different weeks never meet", "a day with no school",
        "a class that fills every day", "more lessons than every day takes", "a full day the raise does not give back",
    ],
)
def test_when_the_locks_tighten_the_maximum(
    requirements: list[tuple[int, str | None]], locks: list[tuple[int, str | None]], cap: int, tighter: bool,
) -> None:
    group = str(uuid4())
    weeks = lambda value: {} if value is None else {"recurrence": value}  # noqa: E731
    request = OptimizeScheduleRequest.model_validate(_week(
        [_requirement(group, lessons, **weeks(when)) for lessons, when in requirements],
        [_lock(group, day, **weeks(when)) for day, when in locks],
        cap,
    ))
    grid = SchedulerSolver(_settings())._grid

    assert _locks_tighten_the_maximum(request.requirements, request.fixed_lessons, cap, grid) is tighter


def test_a_week_out_of_time_with_the_locks_counted_is_laid_without_them(monkeypatch: pytest.MonkeyPatch) -> None:
    """A timeout cannot be made to order, so the first pass's search is made to answer one."""
    group = str(uuid4())
    payload = _week([_requirement(group, 5)], [_lock(group, 1)], 2)
    strict = SchedulerSolver._solve_strict

    def timed_out(self: SchedulerSolver, request: OptimizeScheduleRequest, entered: float) -> object:
        if self._count_locks:
            return OptimizeScheduleResponse(request_id=request.request_id, status="TIMEOUT", lessons=[])
        return strict(self, request, entered)

    monkeypatch.setattr(SchedulerSolver, "_solve_strict", timed_out)
    body = _solve(payload)

    assert body["status"] in {"OPTIMAL", "FEASIBLE"}, body
    assert len(body["lessons"]) == 5
    over = _days_over(body)
    assert all(count == 3 and locked == 1 for _, _, count, locked in over)
    if over:  # phase 2 spreads the week, so Monday may hold two and no line at all
        assert _gave_way(body) == 1


@pytest.mark.parametrize("road", ["delegated", "priced", "from a schedule"])
def test_the_other_roads_give_way_too(road: str) -> None:
    """Basta mojliga schema with nothing to price and with something, and a week laid from a schedule."""
    group = str(uuid4())
    requirement = _requirement(group, 8, **({"maxLessonsPerDay": 1} if road == "priced" else {}))
    asked: dict[str, object] = {"relaxation": {"mode": "BEST_EFFORT"}}
    if road == "from a schedule":
        asked = {"startLessons": [
            {"requirementId": requirement["id"], "dayOfWeek": 3, "startTime": "08:00:00", "endTime": "09:00:00"},
        ]}
    body = _solve(_week([requirement], [_lock(group, 1)], 2, constraints=[_closed(requirement, 2)], **asked))

    assert body["status"] in {"OPTIMAL", "FEASIBLE"}, body
    assert len(body["lessons"]) == 8
    assert _gave_way(body) == 1
    assert [row[2:] for row in _days_over(body)] == [(3, 1)]


def test_the_summary_counts_every_day_over_and_names_the_first_thirty() -> None:
    groups = [str(uuid4()) for _ in range(SchedulerSolver.DAYS_OVER_NAMED + 3)]
    body = _solve(_week(
        [_requirement(groups[0], 1)], [_lock(group, 1, hour) for group in groups for hour in (8, 10)], 1,
    ))

    conflicts = body["conflicts"]
    assert conflicts["summaryParams"]["count"] == len(groups)
    assert len(conflicts["conflicts"]) == SchedulerSolver.DAYS_OVER_NAMED
    assert conflicts["summary"] == (
        f"{len(groups)} class days are over the maximum of 1 lessons a day. The locked lessons stay where they are."
    )


@pytest.mark.parametrize("road", ["strict", "best effort"])
@pytest.mark.parametrize(
    ("budget", "build", "deadline"),
    [
        (8, 0.05, None), (30, 1, None), (540, 5, None), (540, 40, None),
        # Two builds take more than the first pass's quarter: it searches not at all, never on a limit of none.
        (8, 1.2, None),
        # The caller waits less than the engine needs, so the clock ends both searches.
        (60, 0.5, 48), (235, 2, 136), (540, 5, 288),
    ],
)
def test_the_pass_without_the_locks_has_three_quarters_of_the_budget_or_more(
    monkeypatch: pytest.MonkeyPatch, road: str, budget: int, build: float, deadline: int | None,
) -> None:
    """A clock that moves only when a model is built (`build` seconds) or a search runs out its limit."""
    clock = SimpleNamespace(now=1000.0)
    monkeypatch.setattr(engine, "time", SimpleNamespace(
        monotonic=lambda: clock.now, perf_counter=lambda: clock.now, time=time.time,
    ))
    budgets: dict[bool, float] = {}
    searched: dict[bool, float] = {True: 0.0, False: 0.0}
    limits: list[float] = []
    counting: list[SchedulerSolver] = []
    built, given, roaded = SchedulerSolver._build_model, SchedulerSolver._search_budget, SchedulerSolver._solve_road

    def a_build(self: SchedulerSolver, *args: object, **kwargs: object) -> object:
        clock.now += build
        return built(self, *args, **kwargs)

    def a_budget(self: SchedulerSolver, request: OptimizeScheduleRequest, started: float) -> float:
        budgets[self._count_locks] = given(self, request, started)
        return budgets[self._count_locks]

    def a_road(self: SchedulerSolver, request: OptimizeScheduleRequest, entered: float) -> object:
        counting[:] = [self]
        return roaded(self, request, entered)

    def a_search(solver: cp_model.CpSolver, model: object, *, what: str, **_: object) -> int:
        if "phase 1" in what:
            limit = solver.parameters.max_time_in_seconds
            searched[counting[0]._count_locks] += limit
            limits.append(limit)
            clock.now += limit
        return cp_model.UNKNOWN

    def the_years(self: SchedulerSolver, request: OptimizeScheduleRequest, seconds: float) -> None:
        searched[self._count_locks] += seconds
        limits.append(seconds)
        clock.now += seconds

    monkeypatch.setattr(SchedulerSolver, "_build_model", a_build)
    monkeypatch.setattr(SchedulerSolver, "_search_budget", a_budget)
    monkeypatch.setattr(SchedulerSolver, "_solve_road", a_road)
    monkeypatch.setattr(SchedulerSolver, "_lay_by_years", the_years)
    monkeypatch.setattr(SchedulerSolver, "_note_search", lambda *args, **kwargs: None)
    monkeypatch.setattr(engine, "_solve_guarded", a_search)
    group = str(uuid4())
    requirement = _requirement(group, 5)
    asked: dict[str, object] = {}
    if road == "best effort":
        requirement = _requirement(group, 5, maxLessonsPerDay=1)
        asked = {"relaxation": {"mode": "BEST_EFFORT"}}
    if deadline is not None:
        asked["deadlineSeconds"] = deadline
    request = OptimizeScheduleRequest.model_validate(_week([requirement], [_lock(group, 1)], 2, **asked))

    response = SchedulerSolver(
        _settings(SOLVER_MAX_TIME_SECONDS=budget, SOLVER_PROBE_SECONDS=0),
    ).solve(request)

    assert response.status == "TIMEOUT"
    assert min(limits) > 0
    assert response.report is not None and response.report.locked_pass_seconds is not None
    assert response.report.locked_pass_seconds >= 2 * build - 0.1
    assert searched[True] <= budgets[True] / 4 + 1e-6
    assert budgets[False] >= 0.75 * budgets[True] - 1e-6
    # Bästa möjliga schema counts its builds in its budget, as it did before the locks were counted.
    in_budget = 2 * build if road == "best effort" else 0.0
    assert searched[False] + in_budget >= 0.75 * budgets[True] - 1e-6
    if deadline is not None:
        assert budgets[True] < budget  # the clock did cut, or the case says nothing
    elif budget <= 30:
        # Where the route's headroom holds the whole first pass it has all a week without locks has: it counts from its
        # own start, not from the request's arrival.
        assert searched[False] + in_budget >= budget - 1e-6


def _full_day(group: str, day: int) -> list[dict[str, object]]:
    """Locks that leave the class no time that day (the grid is 08:00 to 18:00)."""
    return [_lock(group, day, hour) for hour in range(8, 18)]


def test_a_week_over_the_limit_is_searched_once_with_the_locks_out_of_the_count(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    group = str(uuid4())
    monkeypatch.setattr(SchedulerSolver, "LOCKS_COUNTED_LIMIT", 7)
    # Eight lessons and Tuesday closed is two on each day left, Monday and its lock included.
    payload = _gives_way(group)
    searches = _watched(monkeypatch)
    client = TestClient(create_app(_settings(SOLVER_MAX_TIME_SECONDS=40)))

    body = client.post("/api/v1/optimize", json=payload, headers=_HEADERS).json()

    assert body["status"] in {"OPTIMAL", "FEASIBLE"}, body
    assert {(counted, more) for counted, more, _ in searches} == {(False, False)}
    assert searches[0][2] == 40
    conflicts = body["conflicts"]
    assert conflicts["summaryCode"] == "GROUP_DAILY_MAXIMUM_UNCOUNTED_SUMMARY"
    assert conflicts["summaryParams"] == {"count": 1, "maxPerDay": 2, "limit": 7}
    assert conflicts["summary"] == (
        "1 class day is over the maximum of 2 lessons a day. In a week of more than 7 lessons to place, "
        "the locked lessons are not counted toward the maximum. They stay where they are."
    )
    assert [(line["params"]["day"], line["params"]["count"], line["params"]["locked"]) for line in conflicts["conflicts"]] == [(1, 3, 1)]


def test_a_class_that_does_not_fit_is_not_put_down_to_the_size(monkeypatch: pytest.MonkeyPatch) -> None:
    """Over the limit or under it, ten lessons at two a day beside a lock take three of Monday: the size changed nothing."""
    group = str(uuid4())
    monkeypatch.setattr(SchedulerSolver, "LOCKS_COUNTED_LIMIT", 9)

    body = _solve(_week([_requirement(group, 10)], [_lock(group, 1)], 2))

    assert _days_over(body, _NO_ROOM) == [(group, 1, 3, 1)]


def test_a_week_at_the_limit_is_still_tried_with_the_locks_counted(monkeypatch: pytest.MonkeyPatch) -> None:
    group = str(uuid4())
    monkeypatch.setattr(SchedulerSolver, "LOCKS_COUNTED_LIMIT", 9)
    payload = _week([_requirement(group, 9)], [_lock(group, 1)], 2)
    searches = _watched(monkeypatch)
    client = TestClient(create_app(_settings(SOLVER_MAX_TIME_SECONDS=40)))

    body = client.post("/api/v1/optimize", json=payload, headers=_HEADERS).json()

    assert {(counted, more) for counted, more, _ in searches} == {(True, True)}
    assert _placed(payload, body)[group, 1] == 1
    assert _days_over(body) == []


def test_a_day_the_locks_fill_on_their_own_is_not_put_down_to_the_size(monkeypatch: pytest.MonkeyPatch) -> None:
    group = str(uuid4())
    monkeypatch.setattr(SchedulerSolver, "LOCKS_COUNTED_LIMIT", 7)
    body = _solve(_week([_requirement(group, 8)], _full_day(group, 1), 2))

    assert body["status"] in {"OPTIMAL", "FEASIBLE"}, body
    assert _days_over(body) == [(group, 1, 10, 10)]
    assert _gave_way(body) == 0


def test_a_class_that_cannot_fit_beside_its_locks_goes_over_alone() -> None:
    """A has six lessons and a lock every day, B eight and two locks on Monday: only A is over."""
    full, snug = str(uuid4()), str(uuid4())
    locks = [_lock(full, day, 8) for day in (1, 2, 3, 4, 5)] + [_lock(snug, 1, hour) for hour in (10, 12)]
    payload = _week([_requirement(full, 6), _requirement(snug, 8)], locks, 2)

    body = _solve(payload)
    placed = _placed(payload, body)

    assert [placed[snug, day] for day in (1, 2, 3, 4, 5)] == [0, 2, 2, 2, 2]
    assert sorted(placed[full, day] for day in (1, 2, 3, 4, 5)) == [1, 1, 1, 1, 2]
    [(group, _, count, locked)] = _days_over(body, _NO_ROOM)
    assert (group, count, locked) == (full, 3, 1)
    assert _gave_way(body) == 0
    assert body["conflicts"]["conflicts"][0]["message"].endswith(
        "3 lessons, 1 of them locked. At most 2 a day is set, and the group's lessons do not fit within that "
        "beside its locked ones.",
    )


def test_a_week_of_a_class_that_has_to_go_over_on_every_day_is_searched_once(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ten lessons at two a day and a lock: the raise gives every day the maximum back, so there is one model to try."""
    group = str(uuid4())
    payload = _week([_requirement(group, 10)], [_lock(group, 1)], 2)
    searches = _watched(monkeypatch)
    client = TestClient(create_app(_settings(SOLVER_MAX_TIME_SECONDS=40)))

    body = client.post("/api/v1/optimize", json=payload, headers=_HEADERS).json()

    assert _days_over(body, _NO_ROOM) == [(group, 1, 3, 1)]
    assert _gave_way(body) == 0
    assert {(counted, more) for counted, more, _ in searches} == {(True, False)}
    assert searches[0][2] >= 39


def test_a_class_that_has_to_go_over_goes_over_by_as_little_as_it_can() -> None:
    """Nine lessons at two a day beside three locks on Monday and one on Tuesday: Monday takes one, never two."""
    group = str(uuid4())
    locks = [_lock(group, 1, hour) for hour in (8, 10, 12)] + [_lock(group, 2, 8)]
    payload = _week([_requirement(group, 9)], locks, 2)

    body = _solve(payload)

    assert [_placed(payload, body)[group, day] for day in (1, 2, 3, 4, 5)] == [1, 2, 2, 2, 2]
    assert _days_over(body, _NO_ROOM) == [(group, 1, 4, 3), (group, 2, 3, 1)]
    assert _gave_way(body) == 0


def test_more_lessons_than_every_day_can_take_is_refused_locks_or_none() -> None:
    group = str(uuid4())
    body = _solve(_week([_requirement(group, 11)], [_lock(group, 1)], 2))

    assert body["status"] == "INFEASIBLE", body
    assert _lines(body), body["conflicts"]


@pytest.mark.parametrize(
    ("lessons", "locks", "cap", "over"),
    [
        (None, [(1, hour, {"recurrence": "ODD_WEEKS"}) for hour in (8, 10, 12)], 2, (1, 3, 3)),
        ((1, {"recurrence": "EVEN_WEEKS"}), [(1, hour, {"recurrence": "ODD_WEEKS"}) for hour in (8, 10, 12)], 2, (1, 3, 3)),
        ((1, {"periods": [False, True]}), [(2, hour, {"periods": [True, False]}) for hour in (8, 10)], 1, (2, 2, 2)),
        (
            (5, {"recurrence": "EVEN_WEEKS"}),
            [(1, hour, {"recurrence": "ODD_WEEKS"}) for hour in (8, 10, 12)] + [(1, 14, {"recurrence": "EVEN_WEEKS"})],
            1,
            (1, 3, 3),
        ),
    ],
    ids=[
        "a class with odd-week locks only", "an even-week lesson beside odd-week locks",
        "autumn locks, spring lessons", "the fuller week is the one with no lesson placed",
    ],
)
def test_a_week_in_which_the_class_has_only_locks_is_named_too(
    lessons: tuple[int, dict[str, object]] | None,
    locks: list[tuple[int, int, dict[str, object]]],
    cap: int,
    over: tuple[int, int, int],
) -> None:
    group, other = str(uuid4()), str(uuid4())
    requirements = [_requirement(other, 1)] if lessons is None else [_requirement(group, lessons[0], **lessons[1])]

    body = _solve(_week(requirements, [_lock(group, day, hour, **more) for day, hour, more in locks], cap))

    assert body["status"] in {"OPTIMAL", "FEASIBLE"}, body
    found = [
        (line["params"]["day"], line["params"]["count"], line["params"]["locked"])
        for line in body["conflicts"]["conflicts"] if line["resourceIds"] == [group]
    ]
    assert found == [over]


def test_the_days_are_named_by_day_and_then_by_the_groups_place_in_the_request() -> None:
    """New ids every run give the same lines in the same order (L-5)."""
    groups = [str(uuid4()) for _ in range(SchedulerSolver.DAYS_OVER_NAMED // 2 + 2)]
    locks = [_lock(group, day, hour) for group in groups for day in (2, 1) for hour in (8, 10)]
    body = _solve(_week([_requirement(group, 1) for group in groups], locks, 1))

    named = [(line["params"]["day"], line["resourceIds"][0]) for line in body["conflicts"]["conflicts"]]
    assert named == [(day, group) for day in (1, 2) for group in groups][: SchedulerSolver.DAYS_OVER_NAMED]


def test_a_week_timed_out_in_one_pass_says_no_pass_went_before(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(engine, "_solve_guarded", lambda *args, **kwargs: cp_model.UNKNOWN)
    group = str(uuid4())
    request = OptimizeScheduleRequest.model_validate(_week([_requirement(group, 2)], [], 2))

    response = SchedulerSolver(_settings(SOLVER_PROBE_SECONDS=0)).solve(request)

    assert response.status == "TIMEOUT"
    assert response.report is not None and response.report.locked_pass_seconds is None


def _explained(monkeypatch: pytest.MonkeyPatch) -> list[tuple[bool, float]]:
    """(locks counted, seconds left to the explanation's deadline) of every explanation that is worked out."""
    seen: list[tuple[bool, float]] = []
    explain = SchedulerSolver._explain_infeasible

    def watched(self: SchedulerSolver, request: OptimizeScheduleRequest, **kwargs: float) -> object:
        if not self._bare_refusal:
            seen.append((self._count_locks, kwargs["deadline"] - time.monotonic()))
        return explain(self, request, **kwargs)

    monkeypatch.setattr(SchedulerSolver, "_explain_infeasible", watched)
    return seen


def test_the_pass_that_counts_the_locks_does_not_explain_its_no(monkeypatch: pytest.MonkeyPatch) -> None:
    seen = _explained(monkeypatch)

    body = _solve(_gives_way(str(uuid4())))

    assert _gave_way(body) == 1
    assert [counted for counted, _ in seen if counted] == []


def test_from_a_schedule_the_first_pass_explains_within_its_quarter(monkeypatch: pytest.MonkeyPatch) -> None:
    """Letting go of a held lesson reads the explanation, so that pass has one, on its own share of the budget."""
    group = str(uuid4())
    requirement = _requirement(group, 8)
    payload = _week(
        [requirement], [_lock(group, 1)], 2, constraints=[_closed(requirement, 2)],
        startLessons=[{"requirementId": requirement["id"], "dayOfWeek": 3, "startTime": "08:00:00", "endTime": "09:00:00"}],
    )
    seen = _explained(monkeypatch)
    client = TestClient(create_app(_settings(SOLVER_MAX_TIME_SECONDS=40)))

    body = client.post("/api/v1/optimize", json=payload, headers=_HEADERS).json()

    assert _gave_way(body) == 1
    first = [seconds for counted, seconds in seen if counted]
    assert first and max(first) <= 10


def test_a_held_lesson_that_the_locks_leave_no_room_is_let_go_and_no_day_goes_over() -> None:
    """The start schedule has a lesson on the locked day; counted, it has to move, and the first pass can tell which."""
    group = str(uuid4())
    requirement = _requirement(group, 4)
    body = _solve(_week(
        [requirement], [_lock(group, 1)], 1,
        startLessons=[{"requirementId": requirement["id"], "dayOfWeek": 1, "startTime": "10:00:00", "endTime": "11:00:00"}],
    ))

    assert body["status"] in {"OPTIMAL", "FEASIBLE"}, body
    assert _days_over(body) == []
    assert 1 not in {lesson["dayOfWeek"] for lesson in body["lessons"]}


def test_the_pass_that_counts_the_locks_does_not_probe_a_week_out_of_time(monkeypatch: pytest.MonkeyPatch) -> None:
    probed: list[bool] = []

    def relaxations(self: SchedulerSolver, request: OptimizeScheduleRequest) -> list:  # type: ignore[type-arg]
        probed.append(self._count_locks)
        return []

    monkeypatch.setattr(SchedulerSolver, "_timeout_relaxations", relaxations)
    monkeypatch.setattr(engine, "_solve_guarded", lambda *args, **kwargs: cp_model.UNKNOWN)
    group = str(uuid4())
    request = OptimizeScheduleRequest.model_validate(_week([_requirement(group, 5)], [_lock(group, 1)], 2))

    response = SchedulerSolver(_settings(SOLVER_PROBE_SECONDS=5)).solve(request)

    assert response.status == "TIMEOUT"
    assert probed == [False]


@pytest.mark.parametrize("subject_maximum", [2, 1], ids=["a week that goes as it is", "a subject maximum in the way"])
def test_the_change_suggestions_try_the_week_as_generera_lays_it(subject_maximum: int) -> None:
    """Generera gives way for this week; the analysis must not answer that no change helps (M-1 of the review of #798)."""
    group = str(uuid4())
    payload = _gives_way(group, maxLessonsPerDay=subject_maximum)

    found = suggest_changes(OptimizeScheduleRequest.model_validate(payload), _settings(), ceiling_seconds=60)

    assert found.verified is True, found
    if subject_maximum == 2:
        assert found.verdict == "SOLVABLE_AS_IS"
    else:
        assert found.verdict == "CHANGES"
        assert [(change.rule, change.needed) for change in found.changes] == [("SUBJECT_PER_DAY", 2)]


@pytest.mark.parametrize(
    ("locked", "lessons", "room"),
    [
        ([0, 0], 8, [0, 2, 2, 2, 2]),
        ([0, 0], 9, [1, 2, 2, 2, 2]),
        ([0, 0, 0, 1], 9, [1, 2, 2, 2, 2]),
        ([0, 0, 0, 1], 8, [0, 2, 2, 2, 2]),
        ([0], 30, [2, 2, 2, 2, 2]),
    ],
    ids=["they fit", "one more than fits", "the least raise that holds them", "they fit beside two locked days", "more than any week takes"],
)
def test_the_room_of_a_class_day_is_raised_only_as_far_as_the_lessons_need(locked: list[int], lessons: int, room: list[int]) -> None:
    """Never more than the maximum of PLACED lessons on a day, however far the class's day is raised."""
    assert _left_under_maximum(2, [(day, None) for day in locked], None, 5, lessons) == room
