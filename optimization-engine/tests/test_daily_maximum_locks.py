"""Max lessons per day counts the locked lessons too.

A locked lesson is one lesson of the class's day, whether the solver places it
or the school did. The cases here are through the API, as the gateway asks;
the grid is Monday to Friday from 08:00.
"""

from __future__ import annotations

import random
from collections import Counter
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from tests.test_optimize import API_KEY, _settings

_HEADERS = {"X-API-Key": API_KEY}
_CODE = "GROUP_DAILY_MAXIMUM_CANNOT_BE_KEPT"
_SENTENCE = "Locked lessons count toward it."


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


def test_a_day_whose_locks_reach_the_maximum_takes_no_lesson_more() -> None:
    group = str(uuid4())
    payload = _week([_requirement(group, 8)], [_lock(group, 1, 8), _lock(group, 1, 10)], 2)

    placed = _placed(payload, _solve(payload))

    assert [placed[group, day] for day in (1, 2, 3, 4, 5)] == [0, 2, 2, 2, 2]


def test_a_day_with_one_lock_takes_one_lesson_less() -> None:
    group = str(uuid4())
    payload = _week([_requirement(group, 9)], [_lock(group, 1)], 2)

    placed = _placed(payload, _solve(payload))

    assert [placed[group, day] for day in (1, 2, 3, 4, 5)] == [1, 2, 2, 2, 2]


def test_locks_alone_over_the_maximum_refuse_nothing() -> None:
    group = str(uuid4())
    locks = [_lock(group, 1, hour) for hour in (8, 10, 12)]
    payload = _week([_requirement(group, 8)], locks, 2)

    placed = _placed(payload, _solve(payload))

    assert [placed[group, day] for day in (1, 2, 3, 4, 5)] == [0, 2, 2, 2, 2]


def test_a_lock_counts_for_every_class_it_names() -> None:
    named, beside = str(uuid4()), str(uuid4())
    lock = _lock(named, 1, extraGroupIds=[beside])

    fits = _week([_requirement(named, 1), _requirement(beside, 4)], [lock], 1)
    assert _placed(fits, _solve(fits))[beside, 1] == 0

    full = _week([_requirement(named, 1), _requirement(beside, 5)], [lock], 1)
    body = _solve(full)
    assert body["status"] == "INFEASIBLE", body
    [line] = _lines(body)
    # `named` may stand beside it: the line names every class the timetable
    # without the maximum gives more than it, and that one may lay its lesson
    # on the locked day.
    assert beside in line["resourceIds"]
    assert line["params"] == {"maxPerDay": 1, "measured": 1, "locked": 1}
    assert _SENTENCE in line["message"]


def test_a_week_impossible_without_a_lock_says_nothing_of_locks() -> None:
    group = str(uuid4())
    body = _solve(_week([_requirement(group, 6)], [], 1))

    assert body["status"] == "INFEASIBLE", body
    [line] = _lines(body)
    assert line["params"] == {"maxPerDay": 1, "measured": 1, "locked": 0}
    assert _SENTENCE not in line["message"]


def test_a_lock_of_the_odd_weeks_counts_in_the_odd_weeks_alone() -> None:
    group = str(uuid4())
    locks = [_lock(group, day, recurrence="ODD_WEEKS") for day in (1, 2, 3, 4, 5)]

    even = _week([_requirement(group, 5, recurrence="EVEN_WEEKS")], locks, 1)
    assert [_placed(even, _solve(even))[group, day] for day in (1, 2, 3, 4, 5)] == [1, 1, 1, 1, 1]

    every = _week([_requirement(group, 1)], locks, 1)
    body = _solve(every)
    assert body["status"] == "INFEASIBLE", body
    assert [line["params"]["locked"] for line in _lines(body)] == [1]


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
    ("lock_day", "lock_hour", "status"),
    [(1, 6, "INFEASIBLE"), (6, 8, "OPTIMAL")],
    ids=["before the day's hours: a lesson of that day", "on a day with no school: none"],
)
def test_a_lock_counts_by_its_day(lock_day: int, lock_hour: int, status: str) -> None:
    group = str(uuid4())
    body = _solve(_week([_requirement(group, 5)], [_lock(group, lock_day, lock_hour)], 1))

    assert body["status"] in ({"OPTIMAL", "FEASIBLE"} if status == "OPTIMAL" else {status}), body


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


def test_a_group_the_locks_leave_too_few_days_is_named_though_the_week_has_other_causes() -> None:
    """Measured 2: impossible without the maximum too, and this group fits its days without it and not with it."""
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
    [line] = _lines(body)
    assert line["resourceIds"] == [held]
    assert line["params"] == {"maxPerDay": 2, "measured": 2, "locked": 1}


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

    for week in ("ODD_WEEKS", "EVEN_WEEKS"):
        day_of = Counter(
            (by_id[lesson["requirementId"]]["studentGroupId"], lesson["dayOfWeek"])
            for lesson in [*held, *body["lessons"]]
            if by_id[lesson["requirementId"]].get("recurrence", week) == week
        )
        assert set(day_of.values()) == {2}, (week, day_of)


def test_the_estimate_charges_for_a_class_the_locks_bring_under_the_maximum() -> None:
    from app.schemas.schedule import OptimizeScheduleRequest
    from app.solver.scheduler_solver import SchedulerSolver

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
