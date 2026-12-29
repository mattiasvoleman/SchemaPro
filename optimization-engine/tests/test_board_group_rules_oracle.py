"""WHOSE rule is it: the engine asked about a school with a teaching group of three classes and a class in halves, for the rules of a class's day.

The engine asks a lesson before a rast and a lunch break of the request's `groups`, which are the classes (a teaching group's and a half's lessons count for the classes of their
pupils), holds Max lektioner per dag to every group's own lessons and ämnesfördelningen to each post's own (its group's lessons of its subject). An oracle of a rule's arithmetic gives both sides one group and cannot see who is asked, so this one goes
the whole way:

  * THE WORLDS are made here, seeded: 6A, 7A and 7B, a teaching group with a pupil of each, 7B's halves (none, without pupils, or with some placed), locked lessons of any of the
    groups, one lesson to lay, posts for a whole week, and one of the four rules: the rasts of two stages, the daily maximum, the lunch window, or one subject's distribution. The
    distribution's worlds are of two kinds, the second with locked lessons read with more classes (samläsning).
  * THE REQUEST IS THE GATEWAY'S OWN, built by the proxy from database rows (board-group-rules-requests.json, written by src/calendar/board-group-rules.engine.spec.ts). Which groups
    are asked, who shares pupils with whom and which halves answer for their class are read there, not here.
  * THE ANSWERS ARE THE MODEL'S, solved: the weekdays on which the one lesson may lie at its hour, and one whole week of the posts, which the gateway's check before publication
    must find nothing in.
  * THE WEEK IS ONE OF MANY, and CP-SAT picks another on another machine. The held one is kept for as long as the model takes it, with every lesson pinned to its place; the
    weekdays are the same everywhere and are compared as they stand.
  * THE FIXTURE (src/calendar/__fixtures__/board-group-rules-cases.json) is what both sides read. To write it anew: this test with BOARD_GROUP_RULES_WRITE=1 (the worlds), the
    gateway's spec with it (their requests), then this again (the answers).
"""

from __future__ import annotations

import json
import os
import random
from collections import Counter
from pathlib import Path

import pytest
from ortools.sat.python import cp_model

from app.config import Settings
from app.schemas.schedule import OptimizeScheduleRequest
from app.solver import scheduler_solver
from app.solver.scheduler_solver import SchedulerSolver

FIXTURE = Path(__file__).resolve().parents[2] / "src/calendar/__fixtures__/board-group-rules-cases.json"
REQUESTS = FIXTURE.with_name("board-group-rules-requests.json")
SEED = 20261229
CASES = 80
#: Worlds of the daily maximum, and as many of the lunch break and of the distribution.
RULE_CASES = 24
DAYS = (1, 2, 3, 4, 5)
#: Where the locked lessons may start and how long they are: no two of them, and none of them and the laid lesson, share a minute.
LOCK_SLOTS = ((8 * 60, 40), (8 * 60 + 45, 40), (10 * 60, 40), (12 * 60, 40), (13 * 60 + 45, 40), (15 * 60 + 30, 40))
#: Where the one lesson is laid, after the morning's breaks.
LAID_AT = (11 * 60, 13 * 60, 14 * 60 + 30)


def _groups(halves: str) -> list[str]:
    return ["6A", "7A", "7B", "EV", *(["7B1", "7B2"] if halves != "none" else [])]


def _case(rng: random.Random) -> dict:
    halves = rng.choice(["none", "empty", "empty", "placed"])
    groups = _groups(halves)
    # [from year, to year, start, end, asks]: the stage's morning break, and sometimes one in everyone's afternoon.
    rasts = [[4, 6, 9 * 60 + 40, 10 * 60, rng.random() < 0.85], [7, 9, 10 * 60 + 40, 11 * 60, rng.random() < 0.85]]
    if rng.random() < 0.35:
        rasts.append([0, 12, 15 * 60 + 10, 15 * 60 + 25, True])
    taken: set[tuple[int, int]] = set()
    locks = []
    for _ in range(rng.randint(0, 7)):
        day, slot = rng.choice(DAYS), rng.randrange(len(LOCK_SLOTS))
        if (day, slot) in taken:
            continue
        taken.add((day, slot))
        start, minutes = LOCK_SLOTS[slot]
        locks.append([day, start, start + minutes, rng.choice(groups)])
    return {
        "halves": halves,
        "rasts": rasts,
        "locks": locks,
        "lay": [rng.choice(groups), 40],
        "at": rng.choice(LAID_AT),
        # [group, lessons a week, minutes]: every class has some of its own, so that each is asked.
        "week": [*([group, rng.randint(1, 4), 40] for group in ("6A", "7A", "7B")), *([group, rng.randint(1, 2), 40] for group in groups[3:])],
    }


#: Weeks worth naming (review g813): the teaching group of two years, and halves without a pupil.
WRITTEN = [
    {"halves": "none", "rasts": [[4, 6, 580, 600, True], [7, 9, 640, 660, True]], "locks": [], "lay": ["EV", 40], "at": 660,
     "week": [["6A", 4, 40], ["7A", 4, 40], ["EV", 3, 40]]},
    {"halves": "empty", "rasts": [[7, 9, 640, 660, True]], "locks": [[1, 600, 640, "7B"]], "lay": ["7B2", 40], "at": 780,
     "week": [["7B", 1, 40], ["7B2", 1, 40]]},
    {"halves": "empty", "rasts": [[7, 9, 640, 660, True]], "locks": [[1, 480, 520, "7B2"]], "lay": ["7B", 40], "at": 660,
     "week": [["7B", 3, 40], ["7B1", 2, 40]]},
]


#: The lunch worlds' places: the window 11:00–12:30 in three halves of an hour, for a break of thirty minutes.
MEAL_SLOTS = (11 * 60, 11 * 60 + 30, 12 * 60)


def _cap_case(rng: random.Random) -> dict:
    """The daily maximum: locked lessons, half of them of the group to lay and the others of any.

    Every group keeps room for what is asked of it beside its locks: where the locks leave none, the engine raises the days rather than refuse the week (_left_under_maximum), and the
    board's proposals and the check do not.
    """
    halves = rng.choice(["none", "empty", "placed"])
    groups = _groups(halves)
    cap = rng.choice([1, 1, 2])
    lay = rng.choice(groups)
    taken: set[tuple[int, int]] = set()
    held: dict[tuple[int, str], int] = {}
    locks = []
    for _ in range(rng.randint(6, 14)):
        day, slot = rng.choice(DAYS), rng.randrange(len(LOCK_SLOTS))
        group = lay if rng.random() < 0.5 else rng.choice(groups)
        if (day, slot) in taken or held.get((day, group), 0) >= cap or (group == lay and sum(held.get((other, lay), 0) >= cap for other in DAYS) >= 4):
            continue
        taken.add((day, slot))
        held[(day, group)] = held.get((day, group), 0) + 1
        start, minutes = LOCK_SLOTS[slot]
        locks.append([day, start, start + minutes, group])
    wanted = [*((group, rng.randint(1, 3)) for group in ("6A", "7A", "7B")), *((group, 1) for group in groups[3:])]
    room = {group: sum(cap - held.get((day, group), 0) for day in DAYS) for group, _ in wanted}
    week = [[group, min(lessons, room[group]), 40] for group, lessons in wanted if room[group] > 0]
    return {"halves": halves, "rasts": [], "locks": locks, "lay": [lay, 40], "at": rng.choice(LAID_AT), "week": week, "cap": cap}


def _lunch_case(rng: random.Random) -> dict:
    """The lunch break: the lesson to lay has one half hour of the window, and the locked lessons take of the two others, so a day is never without a break before it is laid."""
    halves = rng.choice(["none", "empty", "placed"])
    groups = _groups(halves)
    at = rng.choice(MEAL_SLOTS)
    locks = [[day, start, start + 30, rng.choice(groups)] for day in DAYS for start in MEAL_SLOTS if start != at and rng.random() < 0.65]
    week = [*([group, rng.randint(1, 3), 30] for group in ("6A", "7A", "7B")), *([group, 1, 30] for group in groups[3:])]
    return {"halves": halves, "rasts": [], "locks": locks, "lay": [rng.choice(groups), 30], "at": at, "week": week, "lunch": [11 * 60, 12 * 60 + 30, 30]}


def _distribution_case(rng: random.Random) -> dict:
    """Ämnesfördelningen: every group reads one subject, at most `spread` lessons a day. The locked lessons are of any group, and only the laid group's are its post's.

    A post's `lessonsPerWeek` here counts its locked lessons too, as a school writes it; the lesson to lay is the one its post has beside them.
    """
    halves = rng.choice(["none", "empty", "placed"])
    groups = _groups(halves)
    spread = rng.choice([1, 1, 2])
    lay = rng.choice(groups)
    taken: set[tuple[int, int]] = set()
    held: dict[tuple[int, str], int] = {}
    locks = []
    for _ in range(rng.randint(5, 14)):
        day, slot = rng.choice(DAYS), rng.randrange(len(LOCK_SLOTS))
        group = lay if rng.random() < 0.4 else rng.choice(groups)
        if (day, slot) in taken or held.get((day, group), 0) >= spread or (group == lay and sum(held.get((other, lay), 0) >= spread for other in DAYS) >= 4):
            continue
        taken.add((day, slot))
        held[(day, group)] = held.get((day, group), 0) + 1
        start, minutes = LOCK_SLOTS[slot]
        locks.append([day, start, start + minutes, group])
    room = {group: sum(spread - held.get((day, group), 0) for day in DAYS) for group in groups}
    week = [[group, sum(lock[3] == group for lock in locks) + min(rng.randint(1, 2), room[group]), 40] for group in groups if group != lay and room[group] > 0]
    return {"halves": halves, "rasts": [], "locks": locks, "lay": [lay, 40], "at": rng.choice(LAID_AT), "week": week, "spread": spread}


def _shared_case(rng: random.Random) -> dict:
    """Samläsning under ämnesfördelningen: as _distribution_case, but a locked lesson may be read with a class or two more, and counts in each of their posts.

    A lock is [weekday, start, end, group, extra class...]. The group to lay is a class, so that lessons of others are read with it; a half of 7B takes no 7B beside it.
    """
    halves = rng.choice(["none", "empty", "placed"])
    groups = _groups(halves)
    spread = rng.choice([1, 1, 2])
    classes = ("6A", "7A", "7B")
    lay = rng.choice(classes)
    taken: set[tuple[int, int]] = set()
    held: dict[tuple[int, str], int] = {}
    locks = []
    for _ in range(rng.randint(5, 14)):
        day, slot = rng.choice(DAYS), rng.randrange(len(LOCK_SLOTS))
        group = rng.choice(groups)
        beside = [other for other in classes if other != group and not (group in ("7B1", "7B2") and other == "7B")]
        extras = sorted(rng.sample(beside, rng.randint(1, 2))) if rng.random() < 0.6 else []
        of = [group, *extras]
        if (day, slot) in taken or any(held.get((day, one), 0) >= spread for one in of) or (lay in of and sum(held.get((other, lay), 0) >= spread for other in DAYS) >= 4):
            continue
        taken.add((day, slot))
        for one in of:
            held[(day, one)] = held.get((day, one), 0) + 1
        start, minutes = LOCK_SLOTS[slot]
        locks.append([day, start, start + minutes, *of])
    room = {group: sum(spread - held.get((day, group), 0) for day in DAYS) for group in groups}
    week = [[group, sum(group in lock[3:] for lock in locks) + min(rng.randint(1, 2), room[group]), 40] for group in groups if group != lay and room[group] > 0]
    return {"halves": halves, "rasts": [], "locks": locks, "lay": [lay, 40], "at": rng.choice(LAID_AT), "week": week, "spread": spread, "shared": True}


def _worlds() -> list[dict]:
    rng = random.Random(SEED)
    rasts = [_case(rng) for _ in range(CASES)]
    caps = random.Random(SEED + 1)
    lunches = random.Random(SEED + 2)
    spreads = random.Random(SEED + 3)
    shared = random.Random(SEED + 4)
    return [
        *rasts,
        *WRITTEN,
        *(_cap_case(caps) for _ in range(RULE_CASES)),
        *(_lunch_case(lunches) for _ in range(RULE_CASES)),
        *(_distribution_case(spreads) for _ in range(RULE_CASES)),
        *(_shared_case(shared) for _ in range(RULE_CASES)),
    ]


def _settings() -> Settings:
    return Settings(SOLVER_MAX_TIME_SECONDS=10.0, SCHEDULE_DAYS="1,2,3,4,5", SCHEDULE_DAY_END_MINUTES=1080)


def _solved(request: OptimizeScheduleRequest, pin: tuple[int, int] | None = None, week: list[list] | None = None):
    """The model of the request solved for any week that holds its rules: (solver, decisions, cp) or None where there is none. `pin` holds the first lesson at (day index, minutes),
    `week` every lesson at the places of a week as _week writes it."""
    solver = SchedulerSolver(_settings())
    model, _registry, decisions, _plan, _lunches = solver._build_model(request, use_assumptions=False, include_objective=False)
    if pin is not None:
        day_index, minutes = pin
        slot = (minutes - solver._grid.day_start_minutes) // solver._grid.slot_minutes
        model.Add(decisions[0].start == day_index * solver._grid.slots_per_day + slot)
    if week is not None:
        grid = solver._grid
        number = {requirement.id: at for at, requirement in enumerate(request.requirements)}
        lessons = [(number[decision.lesson.requirement.id], decision.duration * grid.slot_minutes) for decision in decisions]
        if Counter(lessons) != Counter((post, end - start) for _day, start, end, post in week):
            return None
        # A post's lessons are of one class and teacher and never overlap: as many places as lessons, each lesson on one of them, fills them all.
        for decision, (post, minutes_long) in zip(decisions, lessons, strict=True):
            places = [
                DAYS.index(weekday) * grid.slots_per_day + (start - grid.day_start_minutes) // grid.slot_minutes
                for weekday, start, end, of in week
                if of == post and end - start == minutes_long
            ]
            model.AddLinearExpressionInDomain(decision.start, cp_model.Domain.FromValues(places))
    cp = cp_model.CpSolver()
    cp.parameters.num_workers = 1
    cp.parameters.max_time_in_seconds = 10.0
    status = cp.StatusName(cp.Solve(model))
    assert status in {"OPTIMAL", "FEASIBLE", "INFEASIBLE"}, status
    return None if status == "INFEASIBLE" else (solver, decisions, cp)


def _refused(build) -> bool:
    """Whether the engine refuses the whole week by name before it solves: no timetable exists, which is an answer too."""
    from app.exceptions import InvalidScheduleInputError

    try:
        return build() is None
    except InvalidScheduleInputError:
        return True


def _allowed(world: dict, request: dict) -> list[int]:
    """The weekdays on which the engine lets the one lesson (the request's first post, alone) lie at the world's hour."""
    alone = OptimizeScheduleRequest.model_validate({**request, "requirements": request["requirements"][:1]})
    return [day for index, day in enumerate(DAYS) if not _refused(lambda index=index: _solved(alone, (index, world["at"])))]


def _week(request: dict, held: list[list] | None) -> list[list] | None:
    """One week of the other posts, [day, start, end, post] with the post's number among them, or None where the engine finds none. The held week where the model still takes it."""
    whole = OptimizeScheduleRequest.model_validate({**request, "requirements": request["requirements"][1:]})
    if held is not None and not _refused(lambda: _solved(whole, week=held)):
        return held
    found: list = []
    if _refused(lambda: found.append(_solved(whole)) or found[0]):
        return None
    solver, decisions, cp = found[0]
    grid = solver._grid
    number = {requirement.id: at for at, requirement in enumerate(whole.requirements)}
    placed = []
    for decision in decisions:
        day, slot = divmod(cp.Value(decision.start), grid.slots_per_day)
        start = grid.day_start_minutes + slot * grid.slot_minutes
        placed.append([DAYS[day], start, start + decision.duration * grid.slot_minutes, number[decision.lesson.requirement.id]])
    return sorted(placed)


def _dump(cases: list[dict]) -> str:
    about = (
        "A school with a teaching group of three classes and a class in halves, under one of four day rules: the weekdays the engine lets one lesson lie on at its hour (engine), and one week it lays of the posts (solved, "
        "[weekday, start, end, post]). A locked lesson may be read with more classes (samläsning). Written by optimization-engine/tests/test_board_group_rules_oracle.py (BOARD_GROUP_RULES_WRITE=1) and read by src/calendar/board-group-rules.engine.spec.ts."
    )
    return f'{{"about":{json.dumps(about, ensure_ascii=False)},"cases":[\n' + ",\n".join(json.dumps(case, separators=(",", ":")) for case in cases) + "\n]}\n"


def test_the_fixture_is_what_the_engine_says(monkeypatch: pytest.MonkeyPatch) -> None:
    # The board lays on the five-minute grid. The model's start step is a narrowing of the search and no rule (_start_step), and would refuse a pinned hour that is off it.
    monkeypatch.setattr(scheduler_solver, "_start_step", lambda request, grid: 1)
    write = os.environ.get("BOARD_GROUP_RULES_WRITE") == "1"
    worlds = _worlds()
    held = [{key: value for key, value in case.items() if key not in ("engine", "solved")} for case in json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]] if FIXTURE.exists() else []
    if held != worlds:
        if write:
            FIXTURE.write_text(_dump([{**world, "engine": [], "solved": None} for world in worlds]), encoding="utf-8")
        pytest.fail("The fixture holds other worlds than these. BOARD_GROUP_RULES_WRITE=1 here, then for src/calendar/board-group-rules.engine.spec.ts, then here again.")
    requests = json.loads(REQUESTS.read_text(encoding="utf-8"))["requests"]
    standing = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]
    cases = [
        {**world, "engine": _allowed(world, request), "solved": _week(request, None if write else case["solved"])}
        for world, request, case in zip(worlds, requests, standing, strict=True)
    ]
    if write:
        FIXTURE.write_text(_dump(cases), encoding="utf-8")
    assert FIXTURE.read_text(encoding="utf-8") == _dump(cases), "Run with BOARD_GROUP_RULES_WRITE=1 and ask the gateway again."
    # The worlds ask something: of each rule, days refused and days taken, and weeks that exist.
    for kind, asked in (("rasts", lambda case: case["rasts"]), ("cap", lambda case: "cap" in case), ("lunch", lambda case: "lunch" in case), ("spread", lambda case: "spread" in case), ("shared", lambda case: "shared" in case)):
        of_kind = [case for case in cases if asked(case)]
        refused = sum(len(DAYS) - len(case["engine"]) for case in of_kind)
        assert 10 < refused < len(of_kind) * len(DAYS) - 10, (kind, refused)
    assert sum(case["solved"] is not None for case in cases) > len(cases) // 2
