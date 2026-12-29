"""Ämnesfördelningen och lärarens dag på brädet: the engine asked, day by day, where one lesson may be laid, for the gateway to be held to.

THE BOARD HOLDS WHAT GENERERA HOLDS. A post's "högst N om dagen" and "minst D dagar mellan", a teacher's minutes a day and days a week are
hard rules of Generera. The board's proposals (the fill, Gör plats, the swaps, Möjliga tider, Ta in) count them in
src/common/week-rules.ts; this file is what holds that reading to the engine's.

  * THE WORLDS are made here, seeded: one post, one teacher, a few lessons already standing (some of the post, some of the teacher, some
    co-taught, some every other week) and one lesson to lay. A few more are written, where the weeks decide.
  * THE VERDICT IS THE ENGINE'S: the model built from the request the gateway's own builder makes of the world
    (board-week-rules-requests.json, written by src/optimization/week-rules-request.engine.spec.ts), the one lesson pinned to a day and solved.
  * THE TWO ARE NOT THE SAME SENTENCE in one place, and the gateway's test says which way they may differ: a post's lockedDays name weekdays
    with no weeks (a lock of odd weeks and one of even weeks are two on the day), the board counts week by week. The teacher's day both read
    week by week. The board may therefore allow more than the engine, and never less; with every lesson held every week the two answer alike.
  * THE FIXTURE (src/common/__fixtures__/board-week-rules-cases.json) is what both sides read: this file fails when the file is not what the
    engine says (BOARD_WEEK_RULES_WRITE=1 writes it), and src/swaps/week-rules.engine.spec.ts asks the gateway's rule about the same cases.
"""

from __future__ import annotations

import json
import os
import random
from pathlib import Path

import pytest
from ortools.sat.python import cp_model

from app.config import Settings
from app.schemas.schedule import OptimizeScheduleRequest
from app.solver.scheduler_solver import SchedulerSolver

FIXTURE = Path(__file__).resolve().parents[2] / "src/common/__fixtures__/board-week-rules-cases.json"
#: The gateway's request about each of the fixture's worlds, in the same order.
REQUESTS = FIXTURE.with_name("board-week-rules-requests.json")
SEED = 20261228
CASES = 160
DAYS = (1, 2, 3, 4, 5)
#: The one lesson to lay starts here on whichever day; nothing standing reaches it, so only the rules can say no.
LAID_AT = 16 * 60
#: Where the standing lessons lie: clear of the laid one, and of any lunch.
WINDOWS = ((8 * 60, 10 * 60 + 30), (13 * 60 + 30, 16 * 60))


def _case(rng: random.Random) -> dict:
    weekly = rng.random() < 0.6
    locks = []
    for _ in range(rng.randint(0, 7)):
        minutes = rng.choice([40, 60, 80])
        low, high = rng.choice(WINDOWS)
        start = rng.randrange(low, high - minutes + 1, 5)
        weeks = "A" if weekly else rng.choice("AAOE")
        # [day, start, end, weeks, of the post, the teacher: 0 not on it, 1 leads it, 2 co-teaches it]
        locks.append([rng.choice(DAYS), start, start + minutes, weeks, int(rng.random() < 0.5), rng.choice([0, 0, 1, 1, 1, 2])])
    rules = {
        "maxPerDay": rng.choice([None, None, 1, 1, 2]),
        "minDaysBetween": rng.choice([None, None, None, 2, 3]),
        "cap": rng.choice([None, None, None, 100, 160, 240]),
        "days": rng.choice([None, None, None, 1, 2, 3, 4]),
    }
    if all(value is None for value in rules.values()):
        rules["maxPerDay"] = 1
    return {**rules, "minutes": rng.choice([40, 60, 80]), "locks": locks}


def _allowed(payload: dict) -> list[int]:
    """The weekdays the engine lets the one lesson lie on."""
    settings = Settings(SOLVER_MAX_TIME_SECONDS=10.0, SCHEDULE_DAYS="1,2,3,4,5", SCHEDULE_DAY_END_MINUTES=1080)
    request = OptimizeScheduleRequest.model_validate(payload)
    allowed = []
    for day_index, weekday in enumerate(DAYS):
        solver = SchedulerSolver(settings)
        model, _registry, decisions, _plan, _lunches = solver._build_model(request, use_assumptions=False, include_objective=False)
        slot = (LAID_AT - solver._grid.day_start_minutes) // solver._grid.slot_minutes
        model.Add(decisions[0].start == day_index * solver._grid.slots_per_day + slot)
        cp = cp_model.CpSolver()
        cp.parameters.num_workers = 1
        cp.parameters.max_time_in_seconds = 10.0
        status = cp.StatusName(cp.Solve(model))
        assert status in {"OPTIMAL", "FEASIBLE", "INFEASIBLE"}, status
        if status != "INFEASIBLE":
            allowed.append(weekday)
    return allowed


#: Worlds where the weeks decide, which the seeded ones seldom reach: locks as [day, start, end, weeks, of the post, the teacher].
WRITTEN = [
    # The teacher's minutes are a week's own: an hour of odd Mondays and one of even Mondays leave Monday open under a cap of 100.
    {"maxPerDay": None, "minDaysBetween": None, "cap": 100, "days": None, "minutes": 40,
     "locks": [[1, 480, 540, "O", 0, 1], [1, 540, 600, "E", 0, 1]]},
    # The post's locked weekdays have no weeks in the request: the same two hours, both of the post, are two lessons on Monday to the engine.
    {"maxPerDay": 2, "minDaysBetween": None, "cap": None, "days": None, "minutes": 40,
     "locks": [[1, 480, 540, "O", 1, 0], [1, 540, 600, "E", 1, 0]]},
    # And the teacher's days are each week's own set: Monday and Tuesday odd, Monday and Wednesday even, two days a week.
    {"maxPerDay": None, "minDaysBetween": None, "cap": None, "days": 2, "minutes": 40,
     "locks": [[1, 480, 540, "A", 0, 1], [2, 480, 540, "O", 0, 1], [3, 480, 540, "E", 0, 1]]},
]


def _worlds() -> list[dict]:
    rng = random.Random(SEED)
    return [*(_case(rng) for _ in range(CASES)), *WRITTEN]


def _dump(cases: list[dict]) -> str:
    about = (
        "The weekdays the engine lets one lesson be laid on, beside standing lessons and under a post's distribution and a teacher's day. "
        "Written by optimization-engine/tests/test_board_week_rules_oracle.py (BOARD_WEEK_RULES_WRITE=1) and read by src/swaps/week-rules.engine.spec.ts."
    )
    return json.dumps({"about": about, "seed": SEED, "laidAt": LAID_AT, "cases": cases}, separators=(",", ":"), ensure_ascii=False) + "\n"


def test_the_fixture_is_what_the_engine_says() -> None:
    """To write it anew: this test with BOARD_WEEK_RULES_WRITE=1 (the worlds), the gateway's spec with it (their requests), then this again."""
    write = os.environ.get("BOARD_WEEK_RULES_WRITE") == "1"
    worlds = _worlds()
    held = [{key: value for key, value in case.items() if key != "engine"} for case in json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]]
    if held != worlds:
        if write:
            FIXTURE.write_text(_dump([{**world, "engine": []} for world in worlds]), encoding="utf-8")
        pytest.fail("The fixture holds other worlds than these. BOARD_WEEK_RULES_WRITE=1 here, then for src/optimization/week-rules-request.engine.spec.ts, then here again.")
    requests = json.loads(REQUESTS.read_text(encoding="utf-8"))["requests"]
    cases = [{**world, "engine": _allowed(request)} for world, request in zip(worlds, requests, strict=True)]
    if write:
        FIXTURE.write_text(_dump(cases), encoding="utf-8")
    assert FIXTURE.read_text(encoding="utf-8") == _dump(cases), "Run with BOARD_WEEK_RULES_WRITE=1 and ask the gateway again."
    # Neither all yes nor all no: the worlds ask something of every rule.
    refused = sum(len(DAYS) - len(case["engine"]) for case in cases)
    assert 150 < refused < len(cases) * len(DAYS) - 150, refused
