"""Rasten som kräver en lektion före sig, på brädet: the engine asked what each such rast asks of a day, for the gateway to be held to.

THE BOARD HOLDS WHAT GENERERA HOLDS. A rast with requiresLessonBefore asks a group that is still at school after it for a lesson in the stretch that ends at it. The board's proposals read it in
src/calendar/board-rast-before.ts; this file is what holds that reading to the engine's.

  * THE DAYS are made here, seeded: the rasts of a school (rows that overlap, touch, shadow each other, lie off the grid), its frames, its lunch window and servings, the years of one class, and
    the lessons that class has standing, every week or every other week.
  * THE ANSWER IS THE ENGINE'S OWN READERS: _asked_stretches says where each asking rast's stretch lies, _locked_after and _locks_in_stretch whether a standing week leaves it unmet. Nothing is
    solved: these are the three the model builder asks of the lessons a school keeps.
  * THE FIXTURE (src/calendar/__fixtures__/board-rast-before-cases.json) is what both sides read: this file fails when the file is not what the engine says (BOARD_RAST_BEFORE_WRITE=1 writes it),
    and src/calendar/board-rast-before.engine.spec.ts asks the gateway's rule about the same cases.
"""

from __future__ import annotations

import json
import os
import random
import uuid
from pathlib import Path

from app.config import Settings
from app.schemas.schedule import OptimizeScheduleRequest
from app.solver.scheduler_solver import SchedulerSolver

FIXTURE = Path(__file__).resolve().parents[2] / "src/calendar/__fixtures__/board-rast-before-cases.json"
SEED = 20261228
CASES = 400
DAYS = (1, 2, 3, 4, 5)
#: The breaks a school writes, as (start, minutes): several may be drawn, and they overlap, touch and leave gaps.
BREAKS = ((8 * 60 + 40, 20), (9 * 60 + 35, 20), (9 * 60 + 55, 15), (10 * 60, 30), (11 * 60 + 50, 10), (13 * 60, 60), (14 * 60, 15), (14 * 60 + 2, 11), (15 * 60 + 10, 20))


def _clock(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}:00"


def _uuid(rng: random.Random) -> str:
    return str(uuid.UUID(int=rng.getrandbits(128), version=4))


def _years(rng: random.Random) -> tuple[int, int]:
    low = rng.choice([1, 4, 4, 7])
    return low, low + rng.choice([0, 0, 2])


def _case(rng: random.Random) -> dict:
    years = _years(rng)
    rasts = []
    for _ in range(rng.randint(1, 5)):
        start, minutes = rng.choice(BREAKS)
        if rng.random() < 0.2:
            start += rng.choice([-7, -5, 3, 5, 15])
        grades = rng.choice([(0, 12), (0, 12), (1, 3), (4, 6), (7, 9), (4, 4)])
        rasts.append(
            {
                "name": f"Rast {len(rasts) + 1}",
                "min": grades[0],
                "max": grades[1],
                "day": rng.choice([None, None, None, rng.choice(DAYS)]),
                "start": start,
                "end": start + minutes,
                "asks": rng.random() < 0.6,
            },
        )
    frames = []
    if rng.random() < 0.6:
        for _ in range(rng.randint(1, 2)):
            opens = rng.choice([8 * 60, 8 * 60 + 10, 8 * 60 + 32, 9 * 60 + 40])
            frames.append(
                {"min": 0, "max": 12, "day": rng.choice([None, None, rng.choice(DAYS)]), "start": opens, "end": rng.choice([end for end in (10 * 60, 13 * 60, 15 * 60 + 30, 17 * 60) if end > opens])},
            )
    lunch = None
    servings = []
    if rng.random() < 0.7:
        start = rng.choice([10 * 60 + 30, 11 * 60, 11 * 60 + 15])
        lunch = {"start": start, "end": start + rng.choice([60, 90, 150]), "minutes": rng.choice([20, 30, 60])}
        for _ in range(rng.choice([0, 0, 1, 2, 3])):
            grades = rng.choice([(0, 12), (1, 3), (4, 6), (7, 9)])
            opens = rng.choice([10 * 60 + 45, 11 * 60, 11 * 60 + 33, 12 * 60])
            servings.append({"min": grades[0], "max": grades[1], "day": rng.choice([None, None, rng.choice(DAYS)]), "start": opens, "end": opens + rng.choice([15, 45, 90])})
    lessons = []
    for _ in range(rng.randint(1, 8)):
        minutes = rng.choice([30, 40, 60, 80])
        start = rng.randrange(8 * 60, 16 * 60, 5)
        lessons.append([rng.choice((1, 1, 2)), start, start + minutes, rng.choice("AAAOE")])
    return {"years": list(years), "rasts": rasts, "frames": frames, "lunch": lunch, "servings": servings, "lessons": lessons}


def _payload(case: dict, group: str, rng: random.Random) -> dict:
    payload = {
        "requestId": _uuid(rng),
        "academicYearId": _uuid(rng),
        "requirements": [
            {
                "id": _uuid(rng),
                "subjectId": _uuid(rng),
                "studentGroupId": group,
                "teacherId": _uuid(rng),
                "lessonsPerWeek": 1,
                "minutesPerLesson": 60,
                "studentGroupSize": 24,
            },
        ],
        "rooms": [{"id": _uuid(rng), "capacity": 30}],
        "rasts": [
            {
                "minGradeLevel": rast["min"],
                "maxGradeLevel": rast["max"],
                "dayOfWeek": rast["day"],
                "startTime": _clock(rast["start"]),
                "endTime": _clock(rast["end"]),
                "requiresLessonBefore": rast["asks"],
            }
            for rast in case["rasts"]
        ],
        "frameTimes": [
            {"minGradeLevel": frame["min"], "maxGradeLevel": frame["max"], "dayOfWeek": frame["day"], "startTime": _clock(frame["start"]), "endTime": _clock(frame["end"])} for frame in case["frames"]
        ],
        "lunchServings": [
            {"minGradeLevel": row["min"], "maxGradeLevel": row["max"], "dayOfWeek": row["day"], "startTime": _clock(row["start"]), "endTime": _clock(row["end"])} for row in case["servings"]
        ],
        "fixedLessons": [
            {"id": _uuid(rng), "studentGroupId": group, "dayOfWeek": day, "startTime": _clock(start), "endTime": _clock(end)} for day, start, end, _weeks in case["lessons"]
        ],
    }
    if case["lunch"] is not None:
        payload["rules"] = {"lunchStartTime": _clock(case["lunch"]["start"]), "lunchEndTime": _clock(case["lunch"]["end"]), "lunchMinutes": case["lunch"]["minutes"]}
    return payload


def _answer(case: dict, rng: random.Random) -> dict:
    """What the engine asks of the case's Monday and Tuesday, and which of those the odd and the even week leave unmet."""
    settings = Settings(SCHEDULE_DAYS="1,2,3,4,5", SCHEDULE_DAY_END_MINUTES=1080)
    group = _uuid(rng)
    payload = _payload(case, group, rng)
    request = OptimizeScheduleRequest.model_validate(payload)
    solver = SchedulerSolver(settings)
    grid = solver._grid

    def minutes(slot: int) -> int:
        return grid.day_start_minutes + slot * grid.slot_minutes

    member = {uuid.UUID(group)}
    stretches = []
    unmet = []
    for day_index, _opens, room, first, last, _meal in solver._asked_stretches(request, tuple(case["years"])):
        day = DAYS[day_index]
        stretches.append([day, minutes(room), minutes(first), minutes(last)])
        for parity in ("O", "E"):
            held = [lock for lock, lesson in zip(payload["fixedLessons"], case["lessons"], strict=True) if lesson[3] in ("A", parity)]
            week = OptimizeScheduleRequest.model_validate({**payload, "fixedLessons": held})
            if solver._locked_after(week, member, day_index, last) and not solver._locks_in_stretch(week, member, day_index, room, first):
                unmet.append([day, minutes(first), parity])
    return {"stretches": stretches, "unmet": unmet}


def _cases() -> list[dict]:
    rng = random.Random(SEED)
    cases = []
    for _ in range(CASES):
        case = _case(rng)
        cases.append({**case, "engine": _answer(case, rng)})
    return cases


def _dump(cases: list[dict]) -> str:
    about = (
        "What the engine asks a class of its day where a rast wants a lesson before it: each stretch [weekday, from, to, after] in minutes, and [weekday, to, parity] where the standing lessons "
        "of odd (O) or even (E) weeks leave it unmet. Written by optimization-engine/tests/test_board_rast_before_oracle.py (BOARD_RAST_BEFORE_WRITE=1) and read by "
        "src/calendar/board-rast-before.engine.spec.ts."
    )
    return json.dumps({"about": about, "seed": SEED, "cases": cases}, separators=(",", ":"), ensure_ascii=False) + "\n"


def test_the_fixture_is_what_the_engine_says() -> None:
    cases = _cases()
    if os.environ.get("BOARD_RAST_BEFORE_WRITE") == "1":
        FIXTURE.write_text(_dump(cases), encoding="utf-8")
    assert FIXTURE.read_text(encoding="utf-8") == _dump(cases), "Run with BOARD_RAST_BEFORE_WRITE=1 and ask the gateway again."
    # The days ask something: many stretches, many of them unmet, many met, and a good part under the lunch.
    asked = sum(len(case["engine"]["stretches"]) for case in cases)
    unmet = sum(len(case["engine"]["unmet"]) for case in cases)
    assert asked > 800, asked
    assert 100 < unmet < asked, unmet
    assert sum(1 for case in cases if case["lunch"] is not None) > 150
