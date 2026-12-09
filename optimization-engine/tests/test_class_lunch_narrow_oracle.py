"""Klassens lunchrast med STÄNGDA TIMMAR OCH RAMTID: the engine's own refusal, asked of worlds whose class has a reservation in a part of the lunch window or a frame that cuts it.

test_class_lunch_oracle.py and test_class_lunch_dated_oracle.py hold the gateway's arithmetic (src/common/class-lunch.ts) to the engine for the locked lessons and the placed meals, every
week and period by period. Two more things narrow where a class's break may start, and the engine refuses on them together with the locks (`_verify_lunch`):

  * A CLASS'S OWN RESERVATION (`_lunch_starts_blocked_by_constraints`): an undated UNAVAILABLE row of the class. A row that covers the whole window is the class not being here (an
    EXEMPT day: no meal is owed it and nothing is refused); a row that covers a part of it forbids the starts it clashes with. Rows of another kind (a teacher, a room) are not read,
    a row of a year range (GRADE_LEVEL) is deliberately NOT read for lunch (scheduler_solver.py: "a GRADE_LEVEL row deliberately does NOT subtract"), and a dated row is skipped ("the
    model is one generic week"). A row without a weekday is every teaching day's. Its times are floored to the engine's five-minute grid at both ends (`clamp_to_grid`).
  * A FRAME (`_declared_lunch_domain`, `frames.day_windows`): the hours a stage may be taught in. The frames whose years overlap the class's years all apply, and the window the class is bound
    by is their INTERSECTION (the latest opening, the earliest closing; the opening rounded up and the closing down to the grid); the break has to fit inside it. A class whose years are
    unknown matches no frame. A day the frames close for the stage, or a frame too short for the break, leaves nowhere to eat.

Neither has dates or periods of its own (`_period_view` leaves `constraints` and `frame_times` alone), so both hold in EVERY period: what is period by period is the locks.

WHAT THE ENGINE SAYS, AND WHAT THE GATEWAY ANSWERS FOR. The engine's first refusal of a (class, weekday, period) is, in the order it asks: the locks alone leave no start (LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK),
the frames alone (LUNCH_NO_SERVING_FOR_GROUP), the reservations alone (LUNCH_AVAILABILITY_LEAVES_NO_BREAK), all together (LUNCH_CAUSES_LEAVE_NO_BREAK, with the `causes` it names); and a meal the school
placed lying on a lock or on a reservation or on a day the class is not here (LUNCH_PLACEMENT_COLLIDES, with `what`). A pinned (class, weekday) is skipped by every loop but the last, and an exempt one by all.
The fixture records each (class, weekday, period)'s refusal as the engine gives it (`expected`) AND what the engine says of the same cell with no locked lesson and no placed meal in the world
(`base`): when the narrowing alone leaves nothing the school has been refused whatever lesson lands, so no landing is the one that took the break ("låt stå", as in #557). The gateway's answer is
read off those two: a verdict (NO_BREAK, MEAL_ON_LOCK) when the engine refuses a cell for a lock and the cell's base is clean, nothing otherwise.

The worlds are those of test_class_lunch_dated_oracle.py (a third with windows and a calendar of weeks, the rest every week) with a narrowing added: the classes get years, and the world gets
reservations and frames of the kinds above.
"""

from __future__ import annotations

import json
import os
import random
from pathlib import Path
from typing import Any

from app.config import Settings
from app.exceptions import InvalidScheduleInputError
from app.schemas.schedule import AnonymousConstraint, FrameTime, LunchServing, OptimizeScheduleRequest
from app.solver.scheduler_solver import SchedulerSolver, _period_view
from app.solver.weeks import part_weeks
from tests import test_class_lunch_dated_oracle as dated
from tests import test_class_lunch_oracle as base

FIXTURE = Path(__file__).resolve().parents[2] / "src/common/__fixtures__/class-lunch-narrow-cases.json"
SEED = 20261209
CASES = 2000
_id = base._id
_clock = base._clock

CODES = {
    "LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK",
    "LUNCH_PLACEMENT_COLLIDES",
    "LUNCH_AVAILABILITY_LEAVES_NO_BREAK",
    "LUNCH_CAUSES_LEAVE_NO_BREAK",
    "LUNCH_NO_SERVING_FOR_GROUP",
}
SPANS = [[7, 7], [7, 7], [6, 7], [7, 9], [4, 6], [1, 3], None]
FRAME_SPANS = [[7, 7], [7, 7], [7, 7], [6, 7], [7, 9], [4, 6], [0, 12], [1, 3], [8, 9]]


def _wobble(rng: random.Random, minutes: int, chance: float, span: int = 4) -> int:
    """A time off the five-minute grid, sometimes."""
    return minutes + rng.randint(1, span) if rng.random() < chance else minutes


def _narrow(rng: random.Random, world: dict[str, Any]) -> dict[str, Any]:
    """The classes' years, the reservations (`closed`: kind, target, weekday or None, begin, end, date or None) and the frames (years, weekday or None, begin, end)."""
    start, end, minutes = world["window"]
    spans = {klass: rng.choice(SPANS) for klass in world["classes"]}
    closed: list[list[Any]] = []
    for _ in range(rng.choice([0, 1, 1, 2, 2, 3])):
        kind = rng.choice(["GROUP", "GROUP", "GROUP", "GROUP", "GROUP", "GRADE"])
        if kind == "GROUP":
            target: Any = rng.choice(world["classes"])
        else:
            low = rng.randint(0, 12)
            target = [low, rng.randint(low, 12)]
        day = rng.choice([1, 1, 1, 2, 2, 2, None])
        if rng.random() < 0.15:
            # Covers the whole window: the class is not here that day.
            begin = start - rng.choice([0, 0, 5, 20, 60, 200]) + (rng.randint(1, 4) if rng.random() < 0.12 else 0)
            finish = end + rng.choice([0, 0, 5, 40, 600]) - (rng.randint(1, 4) if rng.random() < 0.12 else 0)
        else:
            begin = _wobble(rng, rng.randrange(start - 45, end + 15, 5), 0.15)
            finish = _wobble(rng, begin + rng.choice([10, 15, 20, 30, 45, 60, 90, 120]), 0.15) - (0 if rng.random() < 0.8 else rng.randint(1, 4))
        finish = min(max(finish, begin + 1), 1430)
        closed.append([kind, target, day, begin, finish, "2026-09-02" if rng.random() < 0.1 else None])
    frames: list[list[Any]] = []
    for _ in range(rng.choice([0, 1, 1, 1, 2])):
        span = rng.choice(FRAME_SPANS)
        day = rng.choice([None, None, None, 1, 2])
        begin = 480 if rng.random() < 0.6 else _wobble(rng, rng.randrange(max(480, start - 30), start + 35, 5), 0.12)
        if rng.random() < 0.8:
            # A frame that leaves room for the break and cuts the window (the school day ends inside it, or opens late in it).
            finish = _wobble(rng, rng.randrange(max(begin + minutes, start + minutes), end + 70, 5), 0.12)
        else:
            finish = _wobble(rng, rng.randrange(max(begin + 5, start - 40), end + 80, 5), 0.12)
        finish = max(finish, begin + 1)
        frames.append([span[0], span[1], day, begin, finish])
    return {"spans": spans, "closed": closed, "frames": frames}


def _world(rng: random.Random) -> dict[str, Any]:
    if rng.random() < 0.35:
        world = dated._world(rng)
        world.pop("twin", None)
    else:
        world = base._world(rng)
        world["calendar"] = {"weeks": 8, "closed": []}
        world["locks"] = [[groups, day, begin, finish, odd, None, False] for groups, day, begin, finish, odd in world["locks"]]
        world["meals"] = [[klass, day, at, None] for klass, day, at in world["meals"]]
    world["narrow"] = _narrow(rng, world) if rng.random() < 0.93 else {"spans": {klass: [7, 7] for klass in world["classes"]}, "closed": [], "frames": []}
    world["meals"] = world["meals"] + _more_meals(rng, world)
    return world


def _more_meals(rng: random.Random, world: dict[str, Any]) -> list[list[Any]]:
    """Cells with more than one placed meal (g665: the engine names the first placement it reaches, so a cell with a meal on a lock and one on the class's own reservation is the case `mealsAlone` is for; the
    base worlds have at most two meals in the whole school): one to three more, most of them for a cell that already has a meal, none dated (a dated meal has its window in the dated oracle's worlds). The window is `[start, end, minutes]`: the starts are drawn from half an hour before it to half an hour after its end (g666: they were drawn up to 17:30, as `end` was read as a length)."""
    if rng.random() >= 0.15:
        return []
    start, end, minutes = world["window"]
    extra: list[list[Any]] = []
    for _ in range(rng.choice([1, 1, 2, 3])):
        placed = rng.choice(world["meals"] + extra) if (world["meals"] or extra) and rng.random() < 0.7 else None
        klass, day = (placed[0], placed[1]) if placed is not None else (rng.choice(world["classes"]), rng.choice([1, 2]))
        extra.append([klass, day, rng.randrange(max(480, start - 30), min(1080 - minutes, end + 30) + 1, 5), None])
    return extra


def _request(world: dict[str, Any], locks: list[list[Any]], cut: dict[str, Any], keep: tuple[str, int]) -> OptimizeScheduleRequest:
    """The dated oracle's request with the narrowing added: the classes' years, the reservations and the frames."""
    request = dated._request(world, locks, cut, keep)
    narrow = world["narrow"]
    rows = list(request.constraints)
    # A frame holds every teaching day (and the engine asks every one), so the days the other oracles never ask are closed for every class, as the other cells are.
    for klass in world["classes"]:
        for day in (3, 4, 5):
            rows.append(AnonymousConstraint.model_validate({
                "id": _id(f"closed-{klass}-{day}"), "resourceKind": "STUDENT_GROUP", "resourceId": _id(klass), "dayOfWeek": day,
                "startTime": "08:00:00", "endTime": "17:55:00", "kind": "UNAVAILABLE",
            }))
    for index, (kind, target, day, begin, finish, date) in enumerate(narrow["closed"]):
        row: dict[str, Any] = {"id": _id(f"narrow-{index}"), "kind": "UNAVAILABLE", "startTime": f"{begin // 60:02d}:{begin % 60:02d}:00", "endTime": f"{finish // 60:02d}:{finish % 60:02d}:00"}
        if kind == "GROUP":
            row.update({"resourceKind": "STUDENT_GROUP", "resourceId": _id(target)})
        else:
            row.update({"resourceKind": "GRADE_LEVEL", "minGradeLevel": target[0], "maxGradeLevel": target[1]})
        if day is not None:
            row["dayOfWeek"] = day
        if date is not None:
            row["date"] = date
        rows.append(AnonymousConstraint.model_validate(row))
    frames = [
        FrameTime.model_validate({"minGradeLevel": low, "maxGradeLevel": high, "dayOfWeek": day, "startTime": f"{begin // 60:02d}:{begin % 60:02d}:00", "endTime": f"{finish // 60:02d}:{finish % 60:02d}:00"})
        for low, high, day, begin, finish in narrow["frames"]
    ]
    # The stage's servings (matsalens sittningar), when the world has any (test_class_lunch_serving_oracle.py; this oracle's own worlds have none).
    servings = [
        LunchServing.model_validate({"minGradeLevel": low, "maxGradeLevel": high, "dayOfWeek": day, "startTime": f"{begin // 60:02d}:{begin % 60:02d}:00", "endTime": f"{finish // 60:02d}:{finish % 60:02d}:00"})
        for low, high, day, begin, finish in world.get("servings", [])
    ]
    by_id = {_id(klass): klass for klass in world["classes"]}
    groups = []
    for group in request.groups:
        span = narrow["spans"][by_id[str(group.id)]]
        groups.append(group.model_copy(update={"min_grade_level": None if span is None else span[0], "max_grade_level": None if span is None else span[1]}))
    return request.model_copy(update={"constraints": rows, "frame_times": frames, "groups": groups, **({"lunch_servings": servings} if servings else {})})


def _alone(request: OptimizeScheduleRequest) -> OptimizeScheduleRequest:
    """The same cell with no locked lesson and no placed meal in the world: what the narrowing alone says."""
    return request.model_copy(update={"fixed_lessons": [], "lunch_placements": [], "period_weeks": None, "period_odd_weeks": None, "lunch_per_period": False})


def _refusal(solver: SchedulerSolver, request: OptimizeScheduleRequest, period: int | None, periods: int) -> tuple[str, str, int, str] | None:
    """What the request says of one period (None: the request as a year with none): (code, class, weekday, detail), or None when it lets it through."""
    try:
        if period is None:
            solver._verify_lunch(request, request.rules)
        else:
            solver._verify_lunch(_period_view(request, period), request.rules, part_weeks([period], periods))
    except InvalidScheduleInputError as refused:
        if refused.code in base.RULE_REFUSALS:
            return (refused.code, "", 0, "")
        params = refused.params
        detail = params.get("what", "") if refused.code == "LUNCH_PLACEMENT_COLLIDES" else params.get("causes", "")
        return (refused.code, str(params["group"]), int(params["day"]), str(detail))
    return None


def _without_locks(request: OptimizeScheduleRequest) -> OptimizeScheduleRequest:
    """The same cell with the school's placed meals kept and no locked lesson: what the meals alone say, which is what a landing's lock cannot change (g662 L-3)."""
    return request.model_copy(update={"fixed_lessons": []})


def _verdict(solver: SchedulerSolver, world: dict[str, Any], locks: list[list[Any]]) -> dict[str, Any]:
    cut = dated._masks(world, locks)
    names = {_id(name): name for name in world["classes"]}
    expected: list[list[Any]] = []
    alone: list[list[Any]] = []
    meals_alone: list[list[Any]] = []
    for klass in world["classes"]:
        for day in (1, 2):
            request = _request(world, locks, cut, (klass, day))
            found = _refusal(solver, _alone(request), None, 1)
            if found is not None:
                code, group, weekday, detail = found
                if code in base.RULE_REFUSALS:
                    return {"cut": cut, "expected": [], "alone": [], "mealsAlone": [], "rule": True}
                assert code in CODES and (names[group], weekday) == (klass, day), f"{code} for {group} on {weekday} where {klass} on {day} was asked: {world}"
                alone.append([klass, day, code, detail])
            per_period = request.lunch_per_period
            for period in range(cut["periods"]) if cut["periods"] > 1 else [None]:
                found = _refusal(solver, request, period if per_period else None, cut["periods"])
                if found is None:
                    continue
                code, group, weekday, detail = found
                if code in base.RULE_REFUSALS:
                    return {"cut": cut, "expected": [], "alone": [], "mealsAlone": [], "rule": True}
                assert code in CODES, f"{code} is a lunch refusal this oracle does not model: {world}"
                assert (names[group], weekday) == (klass, day), f"the engine named {names[group]} on day {weekday} for {klass} on day {day}: {world}"
                expected.append([klass, day, -1 if period is None else period, code, detail])
                # A meal the school placed that lies on a lock is the landing's only when the engine does not refuse a meal of the cell without the locks too: with two meals in a cell, one on a lock and one on the
                # class's own reservation, the engine names the first it reaches, and the refusal stands without the lock (the reservation's), so no landing took anything (g662 L-3).
                if code == "LUNCH_PLACEMENT_COLLIDES" and detail == "locked":
                    again = _refusal(solver, _without_locks(request), period if per_period else None, cut["periods"])
                    if again is not None and again[0] == "LUNCH_PLACEMENT_COLLIDES":
                        meals_alone.append([klass, day, -1 if period is None else period, again[0], again[3]])
    key = lambda row: (row[1], row[0], row[2], row[3])  # noqa: E731
    return {"cut": cut, "expected": sorted(expected, key=key), "alone": sorted(alone, key=lambda row: (row[1], row[0])), "mealsAlone": sorted(meals_alone, key=key), "rule": False}


def _cases() -> list[dict[str, Any]]:
    solver = SchedulerSolver(Settings(SOLVER_PROBE_SECONDS=0))  # type: ignore[call-arg]
    rng = random.Random(SEED)
    cases = []
    for _ in range(CASES):
        world = _world(rng)
        cases.append({**world, **_verdict(solver, world, world["locks"])})
    return cases


def _dump(cases: list[dict[str, Any]]) -> str:
    about = (
        "Klassens lunchrast med stängda timmar och ramtid: small worlds (the dated oracle's, a third of them with a calendar and windows) with the classes' years, reservations of a class, of a year range and "
        "dated ones, and frames, and what the engine's _verify_lunch says of each (class, weekday, period): `expected` (class, weekday, period, code, what or causes; period -1 for a year without periods) "
        "and `alone` (class, weekday, code, causes: what it says of the same cell with no locked lesson and no placed meal in the world), and `mealsAlone` (class, weekday, period, code, what: for a cell where "
        "the engine names a meal on a lock, what it says of the same cell with the placed meals and no locked lesson: a meal that lies on the class's own reservation is refused without any lock). Written by "
        "optimization-engine/tests/test_class_lunch_narrow_oracle.py (CLASS_LUNCH_WRITE=1) and read by src/common/class-lunch.narrow.spec.ts."
    )
    return json.dumps({"about": about, "seed": SEED, "cases": cases}, separators=(",", ":"), ensure_ascii=False) + "\n"


def test_the_fixture_is_what_the_engine_says() -> None:
    cases = _cases()
    if os.environ.get("CLASS_LUNCH_WRITE") == "1":
        FIXTURE.write_text(_dump(cases))
    assert FIXTURE.read_text() == _dump(cases), "class-lunch-narrow-cases.json is not what the engine says of these worlds: CLASS_LUNCH_WRITE=1 writes it"


def test_the_worlds_are_not_vacuous() -> None:
    """The oracle says something only if every refusal the engine can give for the narrowing is given, and the narrowing is let through in many ways."""
    cases = json.loads(FIXTURE.read_text())["cases"]
    assert len(cases) == CASES
    codes = [row[3] for case in cases for row in case["expected"]]
    for code in CODES:
        assert codes.count(code) > 30, f"{code} is refused only {codes.count(code)} times"
    assert codes.count("LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK") > 800
    causes = {row[4] for case in cases for row in case["expected"] if row[3] == "LUNCH_CAUSES_LEAVE_NO_BREAK"}
    assert {"locked_closed", "locked_declared", "locked_closed_declared"} <= causes, causes
    # The cells this exists for: the locks alone leave a start and the narrowing takes the last one.
    assert sum(1 for case in cases for row in case["expected"] if row[3] == "LUNCH_CAUSES_LEAVE_NO_BREAK" and row[4].startswith("locked")) > 250
    whats = {row[4] for case in cases for row in case["expected"] if row[3] == "LUNCH_PLACEMENT_COLLIDES"}
    assert {"locked", "closed", "day"} <= whats, whats
    # The narrowing alone refuses a cell (the school is refused whatever lands), and a cell whose locks refuse it too.
    assert sum(len(case["alone"]) for case in cases) > 400
    # A meal on a lock that the engine refuses without the locks too (a second meal of the cell on the class's own reservation): the cells `mealsAlone` is for (g662 L-3).
    assert sum(len(case["mealsAlone"]) for case in cases) > 30
    multi = [case for case in cases if any(sum(1 for meal in case["meals"] if (meal[0], meal[1]) == cell) > 1 for cell in {(meal[0], meal[1]) for meal in case["meals"]})]
    assert len(multi) > 200, len(multi)
    assert sum(len(case["mealsAlone"]) for case in multi) > 15
    refused_both = sum(1 for case in cases for row in case["expected"] if any(alone[0] == row[0] and alone[1] == row[1] for alone in case["alone"]))
    assert refused_both > 300
    # A reservation of the year range or a dated one never narrows; a frame that matches no class never does.
    assert sum(1 for case in cases for row in case["narrow"]["closed"] if row[0] == "GRADE") > 300
    assert sum(1 for case in cases for row in case["narrow"]["closed"] if row[5] is not None) > 100
    assert sum(1 for case in cases for row in case["narrow"]["closed"] if row[2] is None) > 200
    assert sum(1 for case in cases if case["narrow"]["frames"]) > 800
    assert sum(1 for case in cases if case["cut"]["periods"] > 1 and case["narrow"]["frames"] + case["narrow"]["closed"]) > 150
    assert sum(1 for case in cases if not case["expected"]) > 300
