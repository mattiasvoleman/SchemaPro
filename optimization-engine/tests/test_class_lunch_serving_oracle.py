"""Klassens lunchrast med SERVERING (matsalens sittningar): the engine's own refusal, asked of worlds whose class has a serving to eat in beside the frames, the reservations and the locks.

test_class_lunch_narrow_oracle.py holds the gateway's arithmetic (src/common/class-lunch.ts) to the engine for a class's own reservations and the frames. A SERVING (`lunchServings`, `servings.py`
`allowed_starts`, `_declared_lunch_domain`) is the third thing that narrows where a class's break may start, and the engine reads it with the other two:

  * MATCHING IS OVERLAP, as for a frame: a serving whose years touch the class's years may be eaten in. A class whose years are unknown matches none.
  * WINDOWS UNION, the opposite of what frames do: a frame bounds a day and several intersect, a serving permits a meal and several widen to their union.
  * A DAY-SPECIFIC ROW REPLACES THE EVERY-DAY ROW for that day: "years 7-9 every day 12:20-13:00" with "years 7-9 on Friday 11:40-12:20" is a school saying Friday is different.
  * Each window is cut to the grid INWARD (the first start rounded up, the end rounded down) and has to hold the break; one that cannot contributes nothing, and when none can the class has nowhere
    to eat (LUNCH_NO_SERVING_FOR_GROUP). The domain a class may eat in is the serving's union cut by the frames' window, and then by the school's lunch window.

Neither has dates or periods (`_period_view` leaves `lunch_servings` alone), so a serving narrows every period alike, as a frame does. The seats of a sitting (`seats`, `diningSeats`: LUNCH_SERVING_CANNOT_FEED_STAGE,
LUNCH_GROUP_LARGER_THAN_HALL) are a school's own arithmetic over its pupils that no landing changes, so they are no verdict here; the worlds have none.

The worlds are the narrow oracle's (a third with a calendar and windows, the rest every week, with reservations and frames) with servings added; the fixture is
`src/common/__fixtures__/class-lunch-serving-cases.json`, which this file asks the engine about and `src/common/class-lunch.serving.spec.ts` asks the gateway, in the way the narrow oracle's header says.
"""

from __future__ import annotations

import json
import os
import random
from pathlib import Path
from typing import Any

from app.config import Settings
from app.solver.scheduler_solver import SchedulerSolver
from tests import test_class_lunch_narrow_oracle as narrow

FIXTURE = Path(__file__).resolve().parents[2] / "src/common/__fixtures__/class-lunch-serving-cases.json"
SEED = 20261210
CASES = 2000


def _servings(rng: random.Random, world: dict[str, Any]) -> list[list[Any]]:
    """The school's servings: years (low, high), weekday or None, begin and end in minutes of the day."""
    start, end, minutes = world["window"]
    rows: list[list[Any]] = []
    for _ in range(rng.choice([0, 1, 1, 1, 2, 2, 3])):
        span = rng.choice(narrow.FRAME_SPANS)
        # Every weekday of the week (the cells asked are Monday and Tuesday; the others are closed for every class, as the narrow oracle's are, so a row of theirs reaches no verdict, and a gateway that
        # read its weekday as every day's would show on a Monday).
        day = rng.choice([None, None, None, 1, 1, 2, 2, 3, 4, 5])
        begin = rng.randrange(max(480, start - 45), max(start - 45, end - minutes) + 5, 5)
        begin = narrow._wobble(rng, begin, 0.12)
        if rng.random() < 0.08:
            # A sitting that begins before eight, long enough to reach into the window: the gateway reads minutes of the day and the engine reads a time, so the start is no start of the grid's first slot.
            begin = rng.randrange(0, 480, 5)
            finish = rng.randrange(max(begin + 5, start - 30), end + 45, 5)
        elif rng.random() < 0.12:
            # A sitting too short to hold the break: it contributes nothing, and a class with no other has nowhere to eat.
            finish = begin + rng.randint(5, max(5, minutes - 5))
        else:
            finish = begin + rng.choice([minutes, minutes + 5, 30, 45, 60, 90, 120])
        finish = max(narrow._wobble(rng, finish, 0.12), begin + 1)
        rows.append([span[0], span[1], day, begin, min(finish, 1430)])
    return rows


def _world(rng: random.Random) -> dict[str, Any]:
    world = narrow._world(rng)
    world["servings"] = _servings(rng, world)
    return world


def _cases() -> list[dict[str, Any]]:
    solver = SchedulerSolver(Settings(SOLVER_PROBE_SECONDS=0))  # type: ignore[call-arg]
    rng = random.Random(SEED)
    cases = []
    for _ in range(CASES):
        world = _world(rng)
        cases.append({**world, **narrow._verdict(solver, world, world["locks"])})
    return cases


def _dump(cases: list[dict[str, Any]]) -> str:
    about = (
        "Klassens lunchrast med servering: the narrow oracle's worlds (classes' years, reservations, frames, locks and placed meals, a third with a calendar and windows) with the school's servings added "
        "(`servings`: years low, high, weekday or null, begin, end in minutes), and what the engine's _verify_lunch says of each (class, weekday, period): `expected` (class, weekday, period, code, what or "
        "causes; period -1 for a year without periods) and `alone` (class, weekday, code, causes: the same cell with no locked lesson and no placed meal) and `mealsAlone` (for a cell where the engine names a meal on a lock: the same cell with the placed meals and no locked lesson). Written by "
        "optimization-engine/tests/test_class_lunch_serving_oracle.py (CLASS_LUNCH_WRITE=1) and read by src/common/class-lunch.serving.spec.ts."
    )
    return json.dumps({"about": about, "seed": SEED, "cases": cases}, separators=(",", ":"), ensure_ascii=False) + "\n"


def test_the_fixture_is_what_the_engine_says() -> None:
    cases = _cases()
    if os.environ.get("CLASS_LUNCH_WRITE") == "1":
        FIXTURE.write_text(_dump(cases))
    assert FIXTURE.read_text() == _dump(cases), "class-lunch-serving-cases.json is not what the engine says of these worlds: CLASS_LUNCH_WRITE=1 writes it"


def test_the_worlds_are_not_vacuous() -> None:
    """The oracle says something only if the servings change the answers: a class with nowhere to eat for a serving alone, a lock and a serving together, and the three rules of the matching at work."""
    cases = json.loads(FIXTURE.read_text())["cases"]
    assert len(cases) == CASES
    assert sum(1 for case in cases if case["servings"]) > 1500
    # What a serving alone does: no window that holds the break (LUNCH_NO_SERVING_FOR_GROUP in a cell with no frame to blame), and what it does with the locks.
    causes = [row[4] for case in cases for row in case["expected"] if row[3] == "LUNCH_CAUSES_LEAVE_NO_BREAK" and row[4].startswith("locked")]
    assert len(causes) > 350, len(causes)
    alone = [row for case in cases for row in case["alone"] if row[2] == "LUNCH_NO_SERVING_FOR_GROUP"]
    assert len(alone) > 300, len(alone)

    def reaches(case: dict[str, Any], klass: str, serving: list[Any]) -> bool:
        span = case["narrow"]["spans"][klass]
        return span is not None and not (span[1] < serving[0] or span[0] > serving[1])

    def at_work(case: dict[str, Any], rule: str) -> bool:
        for klass in case["classes"]:
            matching = [serving for serving in case["servings"] if reaches(case, klass, serving)]
            # The weekdays the oracle asks are Monday and Tuesday; the rows of the others reach no verdict.
            for day in (1, 2):
                of_the_day = [serving for serving in matching if serving[2] == day]
                every_day = [serving for serving in matching if serving[2] is None]
                if rule == "union" and len(of_the_day or every_day) > 1:
                    return True
                if rule == "replace" and of_the_day and every_day:
                    return True
            if rule == "unknown" and case["narrow"]["spans"][klass] is None and case["servings"]:
                return True
        return False

    for rule in ("union", "replace", "unknown"):
        assert sum(1 for case in cases if at_work(case, rule)) > 100, rule
    assert sum(1 for case in cases if case["servings"] and case["narrow"]["frames"]) > 800
    assert sum(1 for case in cases if case["cut"]["periods"] > 1 and case["servings"]) > 150
