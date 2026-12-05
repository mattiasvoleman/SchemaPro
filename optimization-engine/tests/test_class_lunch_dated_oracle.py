"""Klassens lunchrast PER PERIOD: the engine's own refusal, asked of worlds whose locked lessons and placed meals have dates, for the gateway to be held to.

test_class_lunch_oracle.py holds the gateway's arithmetic (src/common/class-lunch.ts) to the engine for lessons that run every week. A lesson with dates (a term's lesson, one
half of a lesson that was split, a lesson from the 3rd of October) runs in some PERIODS of the year, and the engine asks its question of each period on its own (`lunchPerPeriod`:
`_validate_request` calls `_verify_lunch` on `_period_view`, the locks and the placed meals that run in the period). This file is the same oracle for that, in the same style: a
fixture both sides read, `src/common/__fixtures__/class-lunch-dated-cases.json`, which this file asks the engine about and `src/common/class-lunch.dated.spec.ts` asks the gateway.

  * THE CALENDAR IS A TOY, and real: a läsår of eight to twelve whole ISO weeks from Monday 2026-08-17, with up to two weeks of lov (a SchoolBreak that closes every weekday of the
    week, so that the week has no school and is no week of the cut). Windows are days of the toy year ('day 0' is the 17th of August), open ends as null.
  * THE CUT IS MADE HERE as the gateway makes it (optimization/year-periods.ts `yearPeriodsOf`; the spec asks the gateway's function and requires the same periods, masks, weeks and
    odd weeks, which is a third equality: dates to masks). A period is the weeks that have the same dated entries; a week is Monday to Sunday and an entry holds in a week it has a day in.
  * THE WORLDS are the oracle's (two to four classes, teaching groups that share pupils, locks of two classes, locks off the grid, locks of the odd weeks) with windows: a half of the
    locks have none, the others a term (the autumn up to a day in the middle of a week, or the spring after it), a stretch, a window open at one end; a lock that is SPLIT into
    two or three halves at days of the year (the same hour, the same groups: a split changes dates and nothing else), and some halves that differ (a longer second half). A
    placed meal has a window about one time in four. A world that holds only pure splits has a TWIN: the same world with every split put back as the lock it was, whose answer, week by week,
    is the split world's (a split or a merge never changes the answer: the spec holds it, for the engine and for the gateway).
  * THE VERDICT IS THE ENGINE'S, read of `_verify_lunch` of each period's view as a black box and per (class, weekday, period), every other (class, weekday) closed by a reservation of
    the class so that only the asked one can refuse.

What the worlds leave out is what test_class_lunch_oracle.py leaves out (a class's own reservations in part of the window, servings, frames, locks exempt from the lunch), and the weeks
of a läsår that a lovskola alone keeps (a post dated into a lov only): the gateway asks the cut of the entries that reach the class, so a week that only an entry of another class keeps
is a week the engine reads and the gateway does not (written in the manual and in docs/schedule-editing.md).
"""

from __future__ import annotations

import hashlib
import json
import os
import random
from datetime import date, timedelta
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest

from app.config import Settings
from app.exceptions import InvalidScheduleInputError
from app.schemas.schedule import OptimizeScheduleRequest
from app.solver.scheduler_solver import SchedulerSolver, _period_view
from app.solver.weeks import part_weeks
from tests import test_class_lunch_oracle as base

FIXTURE = Path(__file__).resolve().parents[2] / "src/common/__fixtures__/class-lunch-dated-cases.json"
SEED = 20261201
CASES = 700
START = date(2026, 8, 17)  # a Monday, in ISO week 34
CLOCK = base.CLOCK
_id = base._id
_clock = base._clock

# A window is days of the toy year, [first, last], either end None for the läsår's own; None for no window at all.


def _calendar(rng: random.Random) -> dict[str, Any]:
    weeks = rng.choice([8, 10, 12])
    closed = sorted(rng.sample(range(1, weeks - 1), rng.choice([0, 0, 1, 1, 2])))
    return {"weeks": weeks, "closed": closed}


def _touches(window: list[int | None] | None, week: int) -> bool:
    """A window holds in a week when it has a day in it (Monday to Sunday); an open end is the läsår's own."""
    if window is None:
        return True
    first, last = window
    return (first is None or first <= 7 * week + 6) and (last is None or last >= 7 * week)


def _cut(calendar: dict[str, Any], windows: list[list[int | None] | None]) -> dict[str, Any] | None:
    """`yearPeriodsOf`: the läsår cut into periods by the entries' windows, and each entry's mask (None for an entry in every period). None when no entry tells two weeks apart."""
    weeks, closed = calendar["weeks"], set(calendar["closed"])
    school = [week not in closed for week in range(weeks)]
    runs = [[_touches(window, week) for week in range(weeks)] for window in windows]
    # The weeks the cut reads: those with school, and a week with none that some entry is in and in no week with school (a lovskola).
    kept = [
        school[week] or any(held[week] and not any(there and school[other] for other, there in enumerate(held)) for held in runs)
        for week in range(weeks)
    ]
    dated = []
    for held in runs:
        read = [there for week, there in enumerate(held) if kept[week]]
        dated.append(any(read) and not all(read))
    if not any(dated):
        return None
    period_of: dict[tuple[str, ...], int] = {}
    first_week: list[int] = []
    weeks_in: list[list[int]] = []
    week_periods: list[int | None] = []
    for week in range(weeks):
        if not kept[week]:
            week_periods.append(None)
            continue
        signature = tuple("1" if dated[entry] and held[week] else "0" for entry, held in enumerate(runs))
        if signature not in period_of:
            period_of[signature] = len(first_week)
            first_week.append(week)
            weeks_in.append([])
        weeks_in[period_of[signature]].append(week)
        week_periods.append(period_of[signature])
    odd = [sum(1 for week in inside if (START + timedelta(days=7 * week)).isocalendar().week % 2 == 1) for inside in weeks_in]
    masks = [[held[week] for week in first_week] if dated[entry] else None for entry, held in enumerate(runs)]
    return {"weeks": [len(inside) for inside in weeks_in], "odd": odd, "weekPeriods": week_periods, "masks": masks}


def _world(rng: random.Random) -> dict[str, Any]:
    """The oracle's world, with a calendar and windows. Locks are [groups, day, begin, end, odd, window, split]; meals [class, day, at, window]."""
    world = base._world(rng)
    calendar = _calendar(rng)
    last = calendar["weeks"] * 7 - 1
    middle = rng.randrange(8, last - 8)

    def window() -> list[int | None] | None:
        kind = rng.random()
        if kind < 0.42:
            return None
        if kind < 0.6:
            return [None, middle] if rng.random() < 0.5 else [middle + 1, None]
        if kind < 0.72:
            return [None, rng.randrange(3, last)] if rng.random() < 0.5 else [rng.randrange(0, last - 3), None]
        first = rng.randint(0, last)
        return [first, rng.randint(first, min(last, first + rng.choice([2, 6, 13, 27, 60])))]

    locks: list[list[Any]] = []
    twin: list[list[Any]] = []
    pure = True
    for groups, day, begin, end, odd in world["locks"]:
        held = window()
        if rng.random() < 0.35:
            # A lesson that is split into two or three halves at days of the year: the same hour and groups, windows that follow each other. A merge is the way back.
            first = 0 if held is None or held[0] is None else held[0]
            finish = last if held is None or held[1] is None else held[1]
            if finish - first >= 2:
                cuts = sorted(rng.sample(range(first + 1, finish + 1), min(rng.choice([1, 1, 2]), finish - first)))
                bounds = [first, *cuts, finish + 1]
                differ = rng.random() < 0.25
                for part in range(len(bounds) - 1):
                    stretch = [None if part == 0 and held is not None and held[0] is None else bounds[part], None if part == len(bounds) - 2 and held is not None and held[1] is None else bounds[part + 1] - 1]
                    longer = end + 15 if differ and part > 0 else end
                    locks.append([groups, day, begin, min(longer, 1080), odd, stretch, True])
                    inside = [week for week in range(calendar["weeks"]) if _touches(stretch, week)]
                    if inside and all(week in calendar["closed"] for week in inside):
                        # A half that lies in a lov only is a lovskola to the cut (`yearPeriodsOf`): the week stays a week of it, and the engine asks it, which it did not of the whole lesson, whose other weeks have school.
                        pure = False
                if differ:
                    pure = False
                twin.append([groups, day, begin, end, odd, held, False])
                continue
        locks.append([groups, day, begin, end, odd, held, False])
        twin.append([groups, day, begin, end, odd, held, False])
    meals = [[klass, day, at, window() if rng.random() < 0.25 else None] for klass, day, at in world["meals"]]
    # The periods are the whole year's, and a lock of the odd weeks is taken out of a period of only even weeks by the engine (`drop_weeks_that_are_not_there`): a split ANYWHERE in a world
    # with such a lock can make a period of only even weeks, and loosen the answer for a lock it did not touch. A split changes nothing only in a world of locks that run every week, and
    # only that world has a twin; the others are asked of the engine as any other and the gateway follows it.
    parity = any(lock[4] for lock in locks)
    world.update({"calendar": calendar, "locks": locks, "meals": meals, "twin": twin if pure and not parity and any(lock[6] for lock in locks) else None})
    return world


def _masks(world: dict[str, Any], locks: list[list[Any]]) -> dict[str, Any]:
    """The cut for these locks and the world's meals: what the gateway sends the engine."""
    windows = [lock[5] for lock in locks] + [meal[3] for meal in world["meals"]]
    cut = _cut(world["calendar"], windows)
    if cut is None:
        return {"periods": 1, "weeks": [], "odd": [], "weekPeriods": [], "locks": [None] * len(locks), "meals": [None] * len(world["meals"])}
    return {
        "periods": len(cut["weeks"]), "weeks": cut["weeks"], "odd": cut["odd"], "weekPeriods": cut["weekPeriods"],
        "locks": cut["masks"][: len(locks)], "meals": cut["masks"][len(locks):],
    }


def _request(world: dict[str, Any], locks: list[list[Any]], cut: dict[str, Any], keep: tuple[str, int] | None = None) -> OptimizeScheduleRequest:
    """The world as the engine takes it, the way the gateway sends a year with periods and a lunch rule. With `keep`, every other (class, day) is an exempt day and has no placed meal."""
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
    for index, (groups, day, begin, finish, odd, _window, _split) in enumerate(locks):
        row: dict[str, Any] = {
            "id": _id(f"lock-{index}"), "studentGroupId": _id(groups[0]), "dayOfWeek": day, "startTime": _clock(begin), "endTime": _clock(finish),
        }
        if len(groups) > 1:
            row["extraGroupIds"] = [_id(group) for group in groups[1:]]
        if odd:
            row["recurrence"] = "ODD_WEEKS"
        if cut["locks"][index] is not None:
            row["periods"] = cut["locks"][index]
        fixed.append(row)
    placements = []
    for index, (klass, day, at, _window) in enumerate(world["meals"]):
        if keep is not None and (klass, day) != keep:
            continue
        row = {"studentGroupId": _id(klass), "dayOfWeek": day, "startTime": _clock(at)}
        if cut["meals"][index] is not None:
            row["periods"] = cut["meals"][index]
        placements.append(row)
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
    # The periods go with the masks: a request none of whose entries is dated (the other meals are left out of a question about one class and day) is a year with nothing dated, which every
    # period reads alike.
    carries = any("periods" in row for row in fixed) or any("periods" in row for row in placements)
    if cut["periods"] > 1 and carries:
        payload.update({"periodWeeks": cut["weeks"], "periodOddWeeks": cut["odd"], "lunchPerPeriod": True})
    return OptimizeScheduleRequest.model_validate(payload)


def _refusal(solver: SchedulerSolver, request: OptimizeScheduleRequest, period: int | None, periods: int) -> tuple[str, str, int] | None:
    """What the request says of one period (None: the request as a year with none): (code, class, weekday), or None when it lets it through."""
    try:
        if period is None:
            solver._verify_lunch(request, request.rules)
        else:
            solver._verify_lunch(_period_view(request, period), request.rules, part_weeks([period], periods))
    except InvalidScheduleInputError as refused:
        if refused.code in base.RULE_REFUSALS:
            return (refused.code, "", 0)
        params = refused.params
        return (refused.code, str(params["group"]), int(params["day"]))
    return None


def _verdict(solver: SchedulerSolver, world: dict[str, Any], locks: list[list[Any]]) -> dict[str, Any]:
    cut = _masks(world, locks)
    names = {_id(name): name for name in world["classes"]}
    expected: list[list[Any]] = []
    for klass in world["classes"]:
        for day in (1, 2):
            request = _request(world, locks, cut, (klass, day))
            per_period = request.lunch_per_period
            for period in (range(cut["periods"]) if cut["periods"] > 1 else [None]):
                found = _refusal(solver, request, period if per_period else None, cut["periods"])
                if found is None:
                    continue
                code, group, weekday = found
                if code in base.RULE_REFUSALS:
                    return {"cut": cut, "expected": [], "rule": True}
                assert code in base.KINDS, f"{code} is a lunch refusal this oracle does not model: {world}"
                assert (names[group], weekday) == (klass, day), f"the engine named {names[group]} on day {weekday} for {klass} on day {day}: {world}"
                expected.append([klass, day, -1 if period is None else period, base.KINDS[code]])
    return {"cut": cut, "expected": sorted(expected, key=lambda row: (row[1], row[0], row[2], row[3])), "rule": False}


def _cases() -> list[dict[str, Any]]:
    solver = SchedulerSolver(Settings(SOLVER_PROBE_SECONDS=0))  # type: ignore[call-arg]
    rng = random.Random(SEED)
    cases = []
    for _ in range(CASES):
        world = _world(rng)
        twin = world.pop("twin")
        verdict = _verdict(solver, world, world["locks"])
        case = {**world, **verdict}
        if twin is not None:
            # The world with its splits put back: the same answer week by week.
            case["twinLocks"] = twin
            case["twinVerdict"] = _verdict(solver, world, twin)
        cases.append(case)
    return cases


def _dump(cases: list[dict[str, Any]]) -> str:
    about = (
        "Klassens lunchrast per period: small worlds with dates (a calendar of whole ISO weeks from 2026-08-17 with lov weeks, locked lessons and placed meals with windows of days, splits and "
        "terms, lessons of the odd weeks) and what the engine's _verify_lunch says of each period of each, class by class and weekday by weekday (`expected`: class, weekday, period, kind; "
        "period -1 for a year without periods). `cut` is the läsår cut into periods as optimization/year-periods.ts cuts it. A world with splits has a `twin`: the same world with the "
        "splits put back. Written by optimization-engine/tests/test_class_lunch_dated_oracle.py (CLASS_LUNCH_WRITE=1) and read by src/common/class-lunch.dated.spec.ts."
    )
    return json.dumps({"about": about, "seed": SEED, "cases": cases}, separators=(",", ":"), ensure_ascii=False) + "\n"


def test_the_fixture_is_what_the_engine_says() -> None:
    cases = _cases()
    if os.environ.get("CLASS_LUNCH_WRITE") == "1":
        FIXTURE.write_text(_dump(cases))
    assert FIXTURE.read_text() == _dump(cases), "class-lunch-dated-cases.json is not what the engine says of these worlds: CLASS_LUNCH_WRITE=1 writes it"


def test_the_worlds_are_not_vacuous() -> None:
    """The oracle says something only if the periods tell worlds apart: refused in some periods and not in others, splits that change nothing, a lock that is only one parity."""
    cases = json.loads(FIXTURE.read_text())["cases"]
    assert len(cases) == CASES
    periodic = [case for case in cases if case["cut"]["periods"] > 1]
    assert len(periodic) > 400
    mixed = 0
    for case in periodic:
        for klass in case["classes"]:
            for day in (1, 2):
                held = {row[2] for row in case["expected"] if row[0] == klass and row[1] == day}
                if held and len(held) < case["cut"]["periods"]:
                    mixed += 1
    assert mixed > 150, "a class refused in some periods and not in the others"
    assert sum(1 for case in cases if case.get("twinVerdict") is not None) > 100
    assert sum(1 for case in cases if any(lock[6] for lock in case["locks"])) > 150
    assert sum(1 for case in periodic if any(lock[4] and lock[5] is not None for lock in case["locks"])) > 80
    assert sum(1 for case in periodic if any(meal[3] is not None for meal in case["meals"])) > 60
    assert sum(1 for case in periodic if case["calendar"]["closed"]) > 150
    kinds = [row[3] for case in cases for row in case["expected"]]
    assert kinds.count("NO_BREAK") > 500 and kinds.count("MEAL_ON_LOCK") > 30


def _weeks_answer(case: dict[str, Any], verdict: dict[str, Any]) -> set[tuple[int, str, int, str]]:
    """What the verdicts say of each school week of the läsår: (week, class, weekday, kind), whatever the cut that said it."""
    cut = verdict["cut"]
    out: set[tuple[int, str, int, str]] = set()
    for klass, day, period, kind in verdict["expected"]:
        if cut["periods"] <= 1:
            weeks = [week for week in range(case["calendar"]["weeks"]) if week not in case["calendar"]["closed"]]
        else:
            weeks = [week for week, held in enumerate(cut["weekPeriods"]) if held == period]
        out.update((week, klass, day, kind) for week in weeks)
    return out


def test_a_pure_split_never_changes_the_engine_s_answer() -> None:
    """A lesson split into halves (the same hour, the same groups, windows that follow each other) is as it was, week by week, and so is the merge: the answer of the world with the splits is that
    of the world with the lesson whole. The cut is another (a split day is a new period), the answer is not."""
    cases = json.loads(FIXTURE.read_text())["cases"]
    twins = [case for case in cases if case.get("twinVerdict") is not None]
    assert len(twins) > 100
    for case in twins:
        if case["rule"] or case["twinVerdict"]["rule"]:
            continue
        assert _weeks_answer(case, case) == _weeks_answer(case, case["twinVerdict"]), f"a split changed what the engine says: {case['calendar']} {case['locks']}"
