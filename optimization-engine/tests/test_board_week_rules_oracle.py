"""Ämnesfördelningen och lärarens dag på brädet: the engine asked, day by day, where one lesson may be laid, for the gateway to be held to.

THE BOARD HOLDS WHAT GENERERA HOLDS. A post's "högst N om dagen" and "minst D dagar mellan", a teacher's minutes a day and days a week are
hard rules of Generera. The board's proposals (the fill, Gör plats, the swaps, Möjliga tider, Ta in) count them in
src/common/week-rules.ts; this file is what holds that reading to the engine's.

  * THE WORLDS are made here, seeded: one post, one teacher, a few lessons already standing (some of the post, some of the teacher, some
    co-taught, some every other week) and one lesson to lay.
  * THE VERDICT IS THE ENGINE'S: the model built from the payload the gateway would send, the one lesson pinned to a day and solved.
  * THE TWO ARE NOT THE SAME SENTENCE, and the gateway's test says which way they may differ: the engine reads the standing lessons with no
    weeks (a lock of odd weeks and one of even weeks are two on the day, and their minutes are one day's), the board counts week by week.
    The board may therefore allow more than the engine, and never less; with every lesson held every week the two answer alike.
  * THE FIXTURE (src/common/__fixtures__/board-week-rules-cases.json) is what both sides read: this file fails when the file is not what the
    engine says (BOARD_WEEK_RULES_WRITE=1 writes it), and src/swaps/week-rules.engine.spec.ts asks the gateway's rule about the same cases.
"""

from __future__ import annotations

import json
import os
import random
import uuid
from pathlib import Path

from ortools.sat.python import cp_model

from app.config import Settings
from app.schemas.schedule import OptimizeScheduleRequest
from app.solver.scheduler_solver import SchedulerSolver

FIXTURE = Path(__file__).resolve().parents[2] / "src/common/__fixtures__/board-week-rules-cases.json"
SEED = 20261228
CASES = 160
DAYS = (1, 2, 3, 4, 5)
#: The one lesson to lay starts here on whichever day; nothing standing reaches it, so only the rules can say no.
LAID_AT = 16 * 60
#: Where the standing lessons lie: clear of the laid one, and of any lunch.
WINDOWS = ((8 * 60, 10 * 60 + 30), (13 * 60 + 30, 16 * 60))


def _clock(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}:00"


def _uuid(rng: random.Random) -> str:
    return str(uuid.UUID(int=rng.getrandbits(128), version=4))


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


def _weeks_of(locks: list[list]) -> list[list[int]]:
    """The post's lockedWeekdays as the gateway reads them off the teacher's locks: each distinct week's set of weekdays."""
    held = [lock for lock in locks if lock[5] != 0]
    parities = ("O", "E") if any(lock[3] != "A" for lock in held) else ("A",)
    sets = {tuple(sorted({lock[0] for lock in held if lock[3] in ("A", parity)})) for parity in parities}
    return [list(days) for days in sorted(sets)]


def _payload(case: dict, rng: random.Random) -> dict:
    teacher, other, group, requirement = (_uuid(rng) for _ in range(4))
    post: dict[str, object] = {
        "id": requirement,
        "subjectId": _uuid(rng),
        "studentGroupId": group,
        "teacherId": teacher,
        "lessonsPerWeek": 1,
        "minutesPerLesson": case["minutes"],
        "studentGroupSize": 24,
    }
    if case["maxPerDay"] is not None:
        post["maxLessonsPerDay"] = case["maxPerDay"]
    if case["minDaysBetween"] is not None:
        post["minDaysBetween"] = case["minDaysBetween"]
    ruled = case["maxPerDay"] is not None or case["minDaysBetween"] is not None
    locked_days = sorted(lock[0] for lock in case["locks"] if lock[4])
    if ruled and locked_days:
        post["lockedDays"] = locked_days
    fixed = [
        {
            "id": _uuid(rng),
            "teacherId": teacher if role == 1 else other,
            "coTeacherId": teacher if role == 2 else None,
            "studentGroupId": group if of_post else _uuid(rng),
            "dayOfWeek": day,
            "startTime": _clock(start),
            "endTime": _clock(end),
        }
        for day, start, end, _weeks, of_post, role in case["locks"]
    ]
    return {
        "requestId": _uuid(rng),
        "academicYearId": _uuid(rng),
        "requirements": [post],
        "rooms": [{"id": _uuid(rng), "capacity": 30}],
        "fixedLessons": fixed,
        "teacherWorkRules": [] if case["cap"] is None else [{"id": _uuid(rng), "teacherId": teacher, "maxTeachingMinutesPerDay": case["cap"]}],
        "teacherDayLimits": [] if case["days"] is None else [
            {"id": _uuid(rng), "teacherId": teacher, "maxTeachingDaysPerWeek": case["days"], "lockedWeekdays": _weeks_of(case["locks"])}
        ],
    }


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


def _cases() -> list[dict]:
    rng = random.Random(SEED)
    cases = []
    for _ in range(CASES):
        case = _case(rng)
        cases.append({**case, "engine": _allowed(_payload(case, rng))})
    return cases


def _dump(cases: list[dict]) -> str:
    about = (
        "The weekdays the engine lets one lesson be laid on, beside standing lessons and under a post's distribution and a teacher's day. "
        "Written by optimization-engine/tests/test_board_week_rules_oracle.py (BOARD_WEEK_RULES_WRITE=1) and read by src/swaps/week-rules.engine.spec.ts."
    )
    return json.dumps({"about": about, "seed": SEED, "laidAt": LAID_AT, "cases": cases}, separators=(",", ":"), ensure_ascii=False) + "\n"


def test_the_fixture_is_what_the_engine_says() -> None:
    cases = _cases()
    if os.environ.get("BOARD_WEEK_RULES_WRITE") == "1":
        FIXTURE.write_text(_dump(cases), encoding="utf-8")
    assert FIXTURE.read_text(encoding="utf-8") == _dump(cases), "Run with BOARD_WEEK_RULES_WRITE=1 and ask the gateway again."
    # Neither all yes nor all no: the worlds ask something of every rule.
    refused = sum(len(DAYS) - len(case["engine"]) for case in cases)
    assert 150 < refused < len(cases) * len(DAYS) - 150, refused
