"""Rasterna på brädet: the engine's own start rule, asked of two thousand lessons, for the gateway to be held to.

THE BOARD HOLDS WHAT GENERERA HOLDS. A rast is a hard rule of Generera (app/solver/rasts.py: every start that would put a lesson on one is
gone from the lesson's domain), and the board's proposals (the fill, Gör plats, the swaps, Möjliga tider, Ta in) may lay no lesson where
Generera could not. src/calendar/board-rasts.ts is the board's reading of it; this file is what holds the two to each other.

  * THE WORLDS are made here, seeded: up to six rasts over years 0-9, every day or one weekday, some overlapping, some off the five-minute grid,
    a group's years as a span, a weekday, and a lesson on the grid of the day the engine plans (08:00-18:00).
  * THE VERDICT IS THE ENGINE'S: ``blocks_for`` and ``forbidden_starts``, the two functions that cut a lesson's start domain.
  * THE FIXTURE (src/calendar/__fixtures__/board-rast-cases.json) is what both sides read: this file fails when the file is not what the engine says
    (BOARD_RAST_WRITE=1 writes it), and src/calendar/board-rasts.spec.ts asks the gateway's rule about the same cases and fails on any difference.
"""

from __future__ import annotations

import json
import os
import random
from pathlib import Path

from app.schemas.schedule import Rast
from app.solver.rasts import blocks_for, forbidden_starts
from app.solver.time_grid import TimeGrid

FIXTURE = Path(__file__).resolve().parents[2] / "src/calendar/__fixtures__/board-rast-cases.json"
SEED = 20261226
CASES = 2000
GRID = TimeGrid(day_start_minutes=480, day_end_minutes=1080, slot_minutes=5, schedule_days=(1, 2, 3, 4, 5))


def _clock(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}:00"


def _rasts(rng: random.Random) -> list[dict]:
    rows = []
    for _ in range(rng.randint(1, 6)):
        low = rng.randint(0, 9)
        start = rng.choice([rng.randrange(8 * 60, 15 * 60, 5), rng.randrange(8 * 60, 15 * 60)])
        length = rng.choice([1, 3, 10, 15, 20, 30, 60])
        rows.append(
            {
                "minGradeLevel": low,
                "maxGradeLevel": min(9, low + rng.choice([0, 0, 1, 2, 5])),
                "dayOfWeek": rng.choice([None, None, None, 1, 2]),
                "startTime": _clock(start),
                "endTime": _clock(start + length),
            }
        )
    return rows


def _case(rng: random.Random) -> dict:
    rows = _rasts(rng)
    row = rng.choice(rows)
    # Mostly a year some row is written for, or the worlds would mostly be rows that bind nobody.
    low = rng.randint(row["minGradeLevel"], row["maxGradeLevel"]) if rng.random() < 0.75 else rng.randint(0, 9)
    span = [low, min(9, low + rng.choice([0, 0, 0, 1, 3]))]
    day = row["dayOfWeek"] if row["dayOfWeek"] is not None and rng.random() < 0.7 else rng.choice([1, 1, 1, 2, 3])
    duration = rng.choice([20, 40, 45, 50, 60, 80])
    # Half of the lessons start where a rast begins or ends, a minute or a slot either side of it: that is where two readings part.
    if rng.random() < 0.6:
        hours, minutes, _ = (int(part) for part in rng.choice([row["startTime"], row["endTime"]]).split(":"))
        edge = hours * 60 + minutes
        start = edge - rng.choice([0, duration]) + rng.choice([-10, -5, -1, 0, 1, 5, 10])
    else:
        start = rng.randrange(8 * 60, 17 * 60)
    start = min(max((start // 5) * 5, 8 * 60), 18 * 60 - duration)
    blocks = blocks_for([Rast.model_validate(row) for row in rows], (span[0], span[1]), day, GRID)
    slot = (start - GRID.day_start_minutes) // 5
    taken = any(first <= slot <= last for first, last in forbidden_starts(blocks, duration // 5))
    return {"rasts": rows, "span": span, "day": day, "start": start, "end": start + duration, "onARast": taken}


def _cases() -> list[dict]:
    rng = random.Random(SEED)
    return [_case(rng) for _ in range(CASES)]


def _dump(cases: list[dict]) -> str:
    about = (
        "Whether a lesson of a group of these years lies on a rast, by the engine (app/solver/rasts.py). Written by "
        "optimization-engine/tests/test_board_rast_oracle.py (BOARD_RAST_WRITE=1) and read by src/calendar/board-rasts.spec.ts."
    )
    return json.dumps({"about": about, "seed": SEED, "cases": cases}, separators=(",", ":"), ensure_ascii=False) + "\n"


def test_the_fixture_is_what_the_engine_says() -> None:
    cases = _cases()
    if os.environ.get("BOARD_RAST_WRITE") == "1":
        FIXTURE.write_text(_dump(cases))
    assert FIXTURE.read_text() == _dump(cases), "board-rast-cases.json is not what the engine says: BOARD_RAST_WRITE=1 writes it"


def test_the_worlds_are_not_vacuous() -> None:
    cases = json.loads(FIXTURE.read_text())["cases"]
    taken = sum(case["onARast"] for case in cases)
    assert 0.2 < taken / len(cases) < 0.8
    # Weekday rows that shadow, off-grid rows and spans of several years are all in the worlds.
    assert sum(any(row["dayOfWeek"] is not None for row in case["rasts"]) for case in cases) > 250
    assert sum(any(int(row["startTime"][3:5]) % 5 for row in case["rasts"]) for case in cases) > 250
    assert sum(case["span"][0] != case["span"][1] for case in cases) > 250
