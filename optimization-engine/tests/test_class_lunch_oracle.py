"""Klassens lunchrast i elevrymden: the engine's own refusal, asked of thousands of small worlds, for the gateway to be held to.

THE GATEWAY ASKS WHAT THE ENGINE ASKS. Generera is refused before any search when the locked lessons leave a class no break inside the lunch window on a weekday
(LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK) and when a meal the school placed lies on a locked lesson that reaches its class (LUNCH_PLACEMENT_COLLIDES). The gateway's judge,
Möjliga tider, the swaps and the fill held a lesson to its own groups' meals and nothing else, so they said yes to a lesson of a teaching group that took a class's last
break, and the next Generera refused the week. src/common/class-lunch.ts is that arithmetic on the gateway's side.

This file is the oracle that holds the two to each other, in the style of week-check-choice-cases.json: a fixture both sides read.

  * THE WORLDS are made here, seeded, and small: two to four home classes, up to three teaching groups that share pupils with one to three of them (and some with each
    other), up to nine locked lessons on Monday and Tuesday (some off the five-minute grid, some of two classes, some of the odd weeks), a lunch window and a break of
    their own, and up to two meals the school placed by hand (some outside the window).
  * THE VERDICT IS THE ENGINE'S, read of `_verify_lunch` as a black box and per (class, day): every other (class, day) is closed for the whole window by a reservation of
    the class (an exempt day: no meal is owed it, and no other lunch rule reads it) and its meal is dropped, so that what is refused is that class on that day and nothing
    else. A world's `first` is what the engine says of the whole world at once: its first refusal, the one a school would be shown.
  * THE FIXTURE (src/common/__fixtures__/class-lunch-cases.json) is what both sides read: this file asks the engine about every world and fails when the file is not what
    it says (CLASS_LUNCH_WRITE=1 writes it), and src/common/class-lunch.spec.ts asks the gateway's arithmetic about the same worlds and fails on any difference, either way.

WHAT THE WORLDS LEAVE OUT, as class-lunch.ts says: lessons with dates (read period by period), a class's own reservations, servings and frames (the engine refuses on those
together with the locks), and a lock that is exempt from the lunch. The engine asks only when it has something to place; every world here has a post for it to place.
"""

from __future__ import annotations

import hashlib
import json
import os
import random
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest

from app.config import Settings
from app.exceptions import InvalidScheduleInputError
from app.schemas.schedule import OptimizeScheduleRequest
from app.solver.scheduler_solver import SchedulerSolver

FIXTURE = Path(__file__).resolve().parents[2] / "src/common/__fixtures__/class-lunch-cases.json"
SEED = 20261129
CASES = 2500
CLOCK = "{:02d}:{:02d}:00".format


def _id(name: str) -> str:
    return str(UUID(bytes=hashlib.md5(name.encode()).digest(), version=4))


def _clock(minutes: int) -> str:
    return CLOCK(minutes // 60, minutes % 60)


def _world(rng: random.Random) -> dict[str, Any]:
    """One small school, as the fixture writes it: ids are short names, times are minutes of the day."""
    start = rng.choice([600, 630, 660, 690, 720])
    length = rng.choice([45, 60, 75, 90, 120])
    minutes = rng.choice([m for m in (15, 20, 25, 30, 40, 45) if m <= length])
    if rng.random() < 0.04:
        # A rule the engine refuses by name before it reads a lock (LUNCH_WINDOW_OFF_GRID, LUNCH_WINDOW_SHORTER_THAN_BREAK): the gateway reads none.
        start, length, minutes = rng.choice([(1020, 60, 30), (603, 60, 30), (660, 60, 32), (660, 20, 30), (1035, 45, 30)])
    classes = [f"c{index}" for index in range(rng.randint(2, 4))]
    teaching = [f"t{index}" for index in range(rng.randint(0, 3))]
    pairs: list[list[str]] = []
    for group in teaching:
        for klass in rng.sample(classes, rng.randint(1, min(3, len(classes)))):
            pairs.append([klass, group])
    for first in range(len(teaching)):
        for second in range(first + 1, len(teaching)):
            if rng.random() < 0.25:
                pairs.append([teaching[first], teaching[second]])
    named = classes + teaching
    locks: list[list[Any]] = []
    for _ in range(rng.randint(1, 9)):
        groups = [rng.choice(named)]
        if rng.random() < 0.2:
            groups.append(rng.choice(classes))
        groups = list(dict.fromkeys(groups))
        day = rng.choice([1, 2, 1, 2, 1, 2, 1, 2, 6, 7])
        begin = rng.randrange(start - 60, start + length + 30, 5)
        if rng.random() < 0.15:
            begin += rng.randint(1, 4)
        end = min(begin + rng.choice([30, 40, 45, 50, 55, 60, 75, 90]), 1080)
        if rng.random() < 0.15:
            end -= rng.randint(1, 4)
        if end > begin:
            locks.append([groups, day, begin, end, rng.random() < 0.2])
    meals: list[list[Any]] = []
    for _ in range(rng.choice([0, 0, 0, 1, 1, 2])):
        meals.append([rng.choice(classes), rng.choice([1, 2]), rng.randrange(max(480, start - 30), min(1080 - minutes, start + length + 30) + 1, 5)])
    return {"window": [start, start + length, minutes], "classes": classes, "teaching": teaching, "pairs": pairs, "locks": locks, "meals": meals}


def _request(world: dict[str, Any], keep: tuple[str, int] | None = None) -> OptimizeScheduleRequest:
    """The world as the engine takes it. With `keep`, every other (class, day) is an exempt day and has no placed meal."""
    start, end, minutes = world["window"]
    classes, teaching = world["classes"], world["teaching"]

    def post(group: str) -> dict[str, Any]:
        return {
            "id": _id(f"post-{group}"), "subjectId": _id(f"subject-{group}"), "studentGroupId": _id(group), "teacherId": _id(f"teacher-{group}"),
            "lessonsPerWeek": 1, "minutesPerLesson": 60, "studentGroupSize": 20,
        }

    constraints = []
    if keep is not None:
        for klass in classes:
            for day in (1, 2):
                if (klass, day) != keep:
                    constraints.append({
                        "id": _id(f"closed-{klass}-{day}"), "resourceKind": "STUDENT_GROUP", "resourceId": _id(klass), "dayOfWeek": day,
                        "startTime": "08:00:00", "endTime": "17:55:00", "kind": "UNAVAILABLE",
                    })
    fixed = []
    for index, (groups, day, begin, finish, _odd) in enumerate(world["locks"]):
        row: dict[str, Any] = {
            "id": _id(f"lock-{index}"), "studentGroupId": _id(groups[0]), "dayOfWeek": day, "startTime": _clock(begin), "endTime": _clock(finish),
        }
        if len(groups) > 1:
            row["extraGroupIds"] = [_id(group) for group in groups[1:]]
        # The odd weeks only: the meal is every week's, so the engine reads it as every week's (and so does the gateway).
        if _odd:
            row["recurrence"] = "ODD_WEEKS"
        fixed.append(row)
    placements = [
        {"studentGroupId": _id(klass), "dayOfWeek": day, "startTime": _clock(at)}
        for klass, day, at in world["meals"]
        if keep is None or (klass, day) == keep
    ]
    payload: dict[str, Any] = {
        "requestId": _id("request"), "academicYearId": _id("year"),
        "requirements": [post(group) for group in classes + teaching],
        "groups": [{"id": _id(klass), "lunchHeadcount": 20, "minGradeLevel": 7, "maxGradeLevel": 7} for klass in classes],
        "rooms": [{"id": _id("room"), "capacity": 30}],
        "rules": {"lunchStartTime": _clock(start), "lunchEndTime": _clock(end), "lunchMinutes": minutes},
        "groupConflicts": [[_id(first), _id(second)] for first, second in world["pairs"]],
        "fixedLessons": fixed,
        "constraints": constraints,
        "lunchPlacements": placements,
    }
    return OptimizeScheduleRequest.model_validate(payload)


def _refusal(solver: SchedulerSolver, request: OptimizeScheduleRequest) -> tuple[str, str, int] | None:
    """What `_verify_lunch` says of the request: (code, the class's id, the weekday), or None when it lets it through. A refusal of the rule itself names no class."""
    try:
        solver._verify_lunch(request, request.rules)
    except InvalidScheduleInputError as refused:
        params = refused.params
        if refused.code in RULE_REFUSALS:
            return (refused.code, "", 0)
        return (refused.code, str(params["group"]), int(params["day"]))
    return None


KINDS = {"LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK": "NO_BREAK", "LUNCH_PLACEMENT_COLLIDES": "MEAL_ON_LOCK"}
RULE_REFUSALS = {"LUNCH_WINDOW_OFF_GRID", "LUNCH_WINDOW_SHORTER_THAN_BREAK"}


def _verdict(solver: SchedulerSolver, world: dict[str, Any]) -> dict[str, Any]:
    names = {_id(name): name for name in world["classes"]}
    names[""] = "-"
    expected: list[list[Any]] = []
    for klass in world["classes"]:
        for day in (1, 2):
            found = _refusal(solver, _request(world, (klass, day)))
            if found is None:
                continue
            code, group, weekday = found
            if code in RULE_REFUSALS:
                # The rule is refused by name whatever the lessons: no class is named, and this reads none.
                return {"expected": [], "first": ["-", 0, "RULE"]}
            assert code in KINDS, f"{code} is a lunch refusal this oracle does not model: {world}"
            assert (names[group], weekday) == (klass, day), f"the engine named {names[group]} on day {weekday} for {klass} on day {day}: {world}"
            expected.append([klass, day, KINDS[code]])
    first = _refusal(solver, _request(world))
    return {
        "expected": sorted(expected, key=lambda row: (row[1], row[0], row[2])),
        "first": None if first is None else [names[first[1]], first[2], KINDS[first[0]]],
    }


def _cases() -> list[dict[str, Any]]:
    solver = SchedulerSolver(Settings(SOLVER_PROBE_SECONDS=0))  # type: ignore[call-arg]
    rng = random.Random(SEED)
    return [{**world, **_verdict(solver, world)} for world in (_world(rng) for _ in range(CASES))]


def _dump(cases: list[dict[str, Any]]) -> str:
    about = (
        "Klassens lunchrast i elevrymden: small worlds (a lunch window and a break, home classes, teaching groups sharing pupils with them, locked lessons, meals the school placed) "
        "and what the engine's _verify_lunch says of each, class by class and weekday by weekday (`expected`) and of the whole world at once (`first`). Written by "
        "optimization-engine/tests/test_class_lunch_oracle.py (CLASS_LUNCH_WRITE=1) and read by src/common/class-lunch.spec.ts."
    )
    return json.dumps({"about": about, "seed": SEED, "cases": cases}, separators=(",", ":"), ensure_ascii=False) + "\n"


def test_the_fixture_is_what_the_engine_says() -> None:
    cases = _cases()
    if os.environ.get("CLASS_LUNCH_WRITE") == "1":
        FIXTURE.write_text(_dump(cases))
    assert FIXTURE.read_text() == _dump(cases), "class-lunch-cases.json is not what the engine says of these worlds: CLASS_LUNCH_WRITE=1 writes it"


def test_the_worlds_are_not_vacuous() -> None:
    """The oracle says something only if the worlds are refused on both arms and let through in many ways."""
    cases = json.loads(FIXTURE.read_text())["cases"]
    kinds = [row[2] for case in cases for row in case["expected"]]
    assert len(cases) == CASES
    assert kinds.count("NO_BREAK") > 1000
    assert kinds.count("MEAL_ON_LOCK") > 100
    assert sum(1 for case in cases if not case["expected"]) > 500
    refused_rules = [case for case in cases if case["first"] is not None and case["first"][2] == "RULE"]
    assert len(refused_rules) > 50
    assert sum(1 for case in cases if case["first"] is None) == sum(1 for case in cases if not case["expected"]) - len(refused_rules)
    assert sum(1 for case in cases if any(lock[1] > 5 for lock in case["locks"])) > 400
    # A teaching group's lock that takes a class's break, the case this exists for: no lock of the class's own names it.
    reached = 0
    for case in cases:
        for klass, day, kind in case["expected"]:
            if kind != "NO_BREAK":
                continue
            own = [lock for lock in case["locks"] if lock[1] == day and klass in lock[0]]
            if len(own) < len([lock for lock in case["locks"] if lock[1] == day]) and any(
                set(lock[0]) & {pair[1] for pair in case["pairs"] if pair[0] == klass} for lock in case["locks"] if lock[1] == day
            ):
                reached += 1
    assert reached > 300


@pytest.mark.parametrize("spot", [0, 1, 2])
def test_a_whole_world_is_refused_when_any_class_is(spot: int) -> None:
    """The engine's first refusal of the whole world is one of the (class, weekday) the isolated questions say, and a world with none is let through."""
    for case in json.loads(FIXTURE.read_text())["cases"][spot::3]:
        if case["first"] is None:
            assert case["expected"] == []
        elif case["first"][2] == "RULE":
            assert case["expected"] == []
        else:
            assert case["first"] in case["expected"]
