"""Lärarens lunch och vila på brädet: the engine asked, place by place, where one lesson may be laid, for the gateway to be held to.

THE BOARD HOLDS WHAT GENERERA HOLDS. A teacher's lunch inside its window and the rest between two school days are hard rules of Generera
(_add_teacher_lunch, _add_teacher_rest). The board's proposals count them in src/common/teacher-times.ts; this file is what holds that reading
to the engine's.

  * THE WORLDS are made here, seeded: one teacher with a lunch, a rest or both, a few lessons of theirs already standing (some co-taught, some
    every other week, in some schools before the day opens or in the evening), sometimes a weekly reservation, and one lesson to lay. A few more
    are written, where an edge decides.
  * THE VERDICT IS THE ENGINE'S: the model built from the request the gateway's own builder makes of the world
    (board-teacher-times-requests.json, written by src/optimization/teacher-times-request.engine.spec.ts), the one lesson pinned to each place
    asked and solved.
  * THE TWO ARE THE SAME SENTENCE where the standing week keeps the rules already, and where two locked lessons already break a night: both
    let a lesson lie only where it makes that night no shorter. Where the standing week is short of a lunch, the engine refuses every place
    and the board allows what takes nothing more: the gateway's test (src/swaps/teacher-times.engine.spec.ts) tells the kinds apart.
  * THE FIXTURE (src/common/__fixtures__/board-teacher-times-cases.json) is what both sides read: this file fails when the file is not what the
    engine says (BOARD_TEACHER_TIMES_WRITE=1 writes it).
"""

from __future__ import annotations

import json
import os
import random
from pathlib import Path

import pytest
from ortools.sat.python import cp_model

from app.config import Settings
from app.exceptions import InvalidScheduleInputError
from app.schemas.schedule import OptimizeScheduleRequest
from app.solver import scheduler_solver
from app.solver.scheduler_solver import SchedulerSolver

FIXTURE = Path(__file__).resolve().parents[2] / "src/common/__fixtures__/board-teacher-times-cases.json"
#: The gateway's request about each of the fixture's worlds, in the same order.
REQUESTS = FIXTURE.with_name("board-teacher-times-requests.json")
SEED = 20261229
CASES = 120
#: Worlds built round two locked lessons that leave a night short, or would in a week that never comes.
NIGHT_CASES = 30
DAYS = (1, 2, 3, 4, 5)
#: Where a lesson of the teacher stands or is asked to lie: around the lunch, and at both ends of the day.
STARTS = (8 * 60, 8 * 60 + 30, 10 * 60 + 40, 11 * 60, 11 * 60 + 20, 12 * 60, 12 * 60 + 30, 14 * 60, 16 * 60, 17 * 60)
LENGTHS = (40, 60, 80)
#: Lessons the grid's 08:00-18:00 does not hold, or not whole: before it opens, across its close, and in the evening.
OUTSIDE = ((6 * 60 + 30, 7 * 60 + 30), (7 * 60, 7 * 60 + 50), (17 * 60, 19 * 60), (18 * 60, 20 * 60), (19 * 60, 21 * 60 + 30), (20 * 60, 22 * 60))


def _overlaps(a: tuple[int, int], b: tuple[int, int]) -> bool:
    return a[0] < b[1] and b[0] < a[1]


def _weeks_meet(a: str, b: str) -> bool:
    return a == "A" or b == "A" or a == b


def _case(rng: random.Random) -> dict:
    weekly = rng.random() < 0.6
    window = rng.choice([(11 * 60, 13 * 60), (11 * 60, 12 * 60 + 30), (10 * 60 + 30, 13 * 60 + 30)])
    lunch = rng.choice([None, [*window, 20], [*window, 30], [*window, 40], [*window, 60]])
    rest = rng.choice([None, None, 660, 840, 960, 1020])
    if lunch is None and rest is None:
        lunch = [*window, 30]
    minutes = rng.choice(LENGTHS)
    # [day, start, end, weeks]; no two of them overlap in a week they share.
    locks: list[list] = []
    for _ in range(rng.randint(1, 8)):
        start, length = rng.choice(STARTS), rng.choice(LENGTHS)
        lock = [rng.choice(DAYS), start, min(start + length, 18 * 60), "A" if weekly else rng.choice("AAOE")]
        if any(lock[0] == o[0] and _weeks_meet(lock[3], o[3]) and _overlaps((lock[1], lock[2]), (o[1], o[2])) for o in locks):
            continue
        locks.append(lock)
    # A school with evening classes, or an early lesson: they shorten the night by their own times.
    if rng.random() < 0.35:
        for _ in range(rng.randint(1, 3)):
            start, end = rng.choice(OUTSIDE)
            lock = [rng.choice(DAYS), start, end, "A" if weekly else rng.choice("AAOE")]
            if not any(lock[0] == o[0] and _weeks_meet(lock[3], o[3]) and _overlaps((start, end), (o[1], o[2])) for o in locks):
                locks.append(lock)
    # A weekly reservation of the teacher's, clear of their lessons: it takes the lunch and shortens no night.
    reserved: list[list] = []
    if rng.random() < 0.3:
        day = rng.choice(DAYS)
        start, end = rng.choice([(11 * 60, 11 * 60 + 40), (10 * 60, 14 * 60), (12 * 60, 13 * 60), (16 * 60, 18 * 60)])
        if not any(o[0] == day and _overlaps((start, end), (o[1], o[2])) for o in locks):
            reserved.append([day, start, end])
    # The places asked, [day, start]: none where the teacher is taught or reserved already, which the rules are not about.
    asked = []
    for day in DAYS:
        for start in STARTS:
            span = (start, start + minutes)
            if span[1] > 18 * 60:
                continue
            if any(o[0] == day and _overlaps(span, (o[1], o[2])) for o in locks):
                continue
            if any(o[0] == day and _overlaps(span, (o[1], o[2])) for o in reserved):
                continue
            asked.append([day, start])
    return {"lunch": lunch, "rest": rest, "minutes": minutes, "locks": locks, "reserved": reserved, "asked": asked}


#: Worlds where an edge decides, which the seeded ones seldom reach.
WRITTEN = [
    # The exact fit: a lunch of 30 between 11:30 and 12:00, and five minutes less.
    {"lunch": [660, 780, 30], "rest": None, "minutes": 60, "locks": [[1, 630, 690, "A"]], "reserved": [], "asked": [[1, 720], [1, 715]]},
    # A reservation over the whole window owes no lunch that day.
    {"lunch": [660, 780, 30], "rest": None, "minutes": 60, "locks": [[1, 480, 540, "A"]], "reserved": [[1, 600, 840]], "asked": [[1, 540]]},
    # Sixteen hours of rest after an evening that ends 17:00: 09:00 is the first morning, and Friday asks nothing of Monday.
    {"lunch": None, "rest": 960, "minutes": 60, "locks": [[1, 960, 1020, "A"], [5, 960, 1020, "A"]], "reserved": [],
     "asked": [[2, 480], [2, 535], [2, 540], [1, 480], [3, 480]]},
    # The evening of the odd weeks shortens no morning of the even ones.
    {"lunch": None, "rest": 960, "minutes": 60, "locks": [[1, 960, 1020, "O"], [2, 720, 780, "E"]], "reserved": [], "asked": [[2, 480]]},
    # An evening class until 22:00: 09:00 is the first morning of eleven hours.
    {"lunch": None, "rest": 660, "minutes": 60, "locks": [[1, 1140, 1320, "A"]], "reserved": [], "asked": [[2, 480], [2, 535], [2, 540]]},
    # One that began inside the day and ends the same.
    {"lunch": None, "rest": 660, "minutes": 60, "locks": [[1, 1020, 1320, "A"]], "reserved": [], "asked": [[2, 535], [2, 540]]},
    # A lesson from 07:00: fourteen hours before it the last lesson of the evening before has ended at 17:00.
    {"lunch": None, "rest": 840, "minutes": 60, "locks": [[2, 420, 470, "A"]], "reserved": [], "asked": [[1, 960], [1, 965]]},
    # Locked until 22:00 and from 10:00, twelve hours where fourteen are asked: the morning after may begin no earlier than 10:00, and the night after that one is held.
    {"lunch": None, "rest": 840, "minutes": 60, "locks": [[1, 1260, 1320, "A"], [2, 600, 660, "A"], [2, 960, 1020, "A"]], "reserved": [],
     "asked": [[2, 480], [2, 540], [2, 660], [1, 960], [3, 480], [3, 420], [4, 480]]},
    # Locked until 17:00 and from 08:00, fifteen hours where sixteen are asked: the evening before may end no later than 17:00.
    {"lunch": None, "rest": 960, "minutes": 60, "locks": [[1, 960, 1020, "A"], [2, 480, 540, "A"]], "reserved": [], "asked": [[1, 900], [1, 1020], [2, 540], [3, 480]]},
    # Broken in the odd weeks alone: the even ones are held to the whole rest.
    {"lunch": None, "rest": 960, "minutes": 60, "locks": [[1, 960, 1020, "O"], [2, 480, 540, "A"]], "reserved": [], "asked": [[1, 840], [1, 900], [1, 1020], [2, 540]]},
    # An evening of the odd weeks and a morning of the even ones break nothing together.
    {"lunch": None, "rest": 840, "minutes": 60, "locks": [[1, 1260, 1320, "O"], [2, 600, 660, "E"]], "reserved": [], "asked": [[2, 480], [2, 540], [2, 660], [1, 960]]},
    # Twenty-one hours between the only two lessons where twenty-two are asked: nothing may come earlier on the second day.
    {"lunch": None, "rest": 1320, "minutes": 60, "locks": [[1, 1260, 1320, "A"], [2, 1140, 1200, "A"]], "reserved": [],
     "asked": [[1, 960], [2, 480], [2, 960], [2, 1020], [3, 480], [4, 480]]},
]


def _places(minutes: int, locks: list[list], reserved: list[list]) -> list[list[int]]:
    """Every start on every day where the teacher is neither taught nor reserved, inside the grid's day."""
    return [
        [day, start]
        for day in DAYS
        for start in STARTS
        if start + minutes <= 18 * 60
        and not any(o[0] == day and _overlaps((start, start + minutes), (o[1], o[2])) for o in locks)
        and not any(o[0] == day and _overlaps((start, start + minutes), (o[1], o[2])) for o in reserved)
    ]


def _night_case(rng: random.Random) -> dict:
    """An evening and a morning locked closer than the rest asks, in weeks that meet or not, and a few lessons more: whole nights beside it."""
    rest = rng.choice([840, 960, 1020, 1200])
    day = rng.choice(DAYS[:-1])
    end = rng.choice([17 * 60, 18 * 60, 19 * 60, 21 * 60 + 30, 22 * 60])
    latest = end + rest - 24 * 60
    morning = rng.choice([start for start in (390, 480, 540, 600, 660, 720, 840, 960) if start < latest] or [390])
    minutes = rng.choice(LENGTHS)
    locks = [[day, end - 60, end, rng.choice("AAAOE")], [day + 1, morning, morning + 50, rng.choice("AAAOE")]]
    for _ in range(rng.randint(0, 4)):
        start, length = rng.choice(STARTS), rng.choice(LENGTHS)
        lock = [rng.choice(DAYS), start, min(start + length, 18 * 60), rng.choice("AAAOE")]
        if not any(lock[0] == o[0] and _weeks_meet(lock[3], o[3]) and _overlaps((lock[1], lock[2]), (o[1], o[2])) for o in locks):
            locks.append(lock)
    return {"lunch": None, "rest": rest, "minutes": minutes, "locks": locks, "reserved": [], "asked": _places(minutes, locks, [])}


def _worlds() -> list[dict]:
    rng = random.Random(SEED)
    seeded = [_case(rng) for _ in range(CASES)]
    nights = random.Random(SEED + 1)
    return [*seeded, *WRITTEN, *(_night_case(nights) for _ in range(NIGHT_CASES))]


@pytest.fixture(autouse=True)
def every_start(monkeypatch: pytest.MonkeyPatch) -> None:
    """The model asked about every start of the grid: the engine searches a coarser step where that loses no timetable (_start_step), and a pinned place may be off it."""
    monkeypatch.setattr(scheduler_solver, "_start_step", lambda _request, _grid: 1)


def _allowed(payload: dict, asked: list[list[int]]) -> list[int]:
    """The indices of the places the engine lets the one lesson be laid at."""
    settings = Settings(SOLVER_MAX_TIME_SECONDS=10.0, SCHEDULE_DAYS="1,2,3,4,5", SCHEDULE_DAY_END_MINUTES=1080)
    request = OptimizeScheduleRequest.model_validate(payload)
    try:
        solver = SchedulerSolver(settings)
        model, _registry, decisions, _plan, _lunches = solver._build_model(request, use_assumptions=False, include_objective=False)
    except InvalidScheduleInputError:
        # A week whose locks leave no lunch or no night is refused before it is built.
        return []
    cp = cp_model.CpSolver()
    cp.parameters.num_workers = 1
    cp.parameters.max_time_in_seconds = 10.0
    allowed = []
    for at, (weekday, start) in enumerate(asked):
        pinned = model.Clone()
        slot = (start - solver._grid.day_start_minutes) // solver._grid.slot_minutes
        pinned.Add(pinned.GetIntVarFromProtoIndex(decisions[0].start.Index()) == DAYS.index(weekday) * solver._grid.slots_per_day + slot)
        status = cp.StatusName(cp.Solve(pinned))
        assert status in {"OPTIMAL", "FEASIBLE", "INFEASIBLE"}, status
        if status != "INFEASIBLE":
            allowed.append(at)
    return allowed


def _dump(cases: list[dict]) -> str:
    about = (
        "The places the engine lets one lesson be laid at, beside a teacher's standing lessons and under their lunch and rest. "
        "Written by optimization-engine/tests/test_board_teacher_times_oracle.py (BOARD_TEACHER_TIMES_WRITE=1) and read by src/swaps/teacher-times.engine.spec.ts."
    )
    return json.dumps({"about": about, "seed": SEED, "cases": cases}, separators=(",", ":"), ensure_ascii=False) + "\n"


def test_the_fixture_is_what_the_engine_says() -> None:
    """To write it anew: this test with BOARD_TEACHER_TIMES_WRITE=1 (the worlds), the gateway's spec with it (their requests), then this again."""
    write = os.environ.get("BOARD_TEACHER_TIMES_WRITE") == "1"
    worlds = _worlds()
    held = []
    if FIXTURE.exists():
        held = [{key: value for key, value in case.items() if key != "engine"} for case in json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]]
    if held != worlds:
        if write:
            FIXTURE.write_text(_dump([{**world, "engine": []} for world in worlds]), encoding="utf-8")
        pytest.fail("The fixture holds other worlds than these. BOARD_TEACHER_TIMES_WRITE=1 here, then for src/optimization/teacher-times-request.engine.spec.ts, then here again.")
    requests = json.loads(REQUESTS.read_text(encoding="utf-8"))["requests"]
    cases = [{**world, "engine": _allowed(request, world["asked"])} for world, request in zip(worlds, requests, strict=True)]
    if write:
        FIXTURE.write_text(_dump(cases), encoding="utf-8")
    assert FIXTURE.read_text(encoding="utf-8") == _dump(cases), "Run with BOARD_TEACHER_TIMES_WRITE=1 and ask the gateway again."
    # Neither all yes nor all no: the worlds ask something of both rules.
    asked = sum(len(case["asked"]) for case in cases)
    allowed = sum(len(case["engine"]) for case in cases)
    assert asked // 8 < allowed < asked - asked // 8, (allowed, asked)
