#!/usr/bin/env python3
"""The roads to a first timetable as corpus weeks (omgång 16, M10): one row of the nightly gate for each road the engine is part of.

    python benchmarks/roads.py --list
    python benchmarks/corpus_measure.py --profile roads --mode count --det-budget 4 --seeds 3 --json

THE ROADS. The product has more than one way to a first timetable, and only the first is Generera from nothing, which the gate's weeks already
are (`school_corpus.GATE_WEEKS`). The others hand the engine a week with part of it laid, and each is a different request to the same
engine; a change that breaks one of them breaks it for a school and not for the gate's weeks:

  hold<G>-<week>   *Håll resten* (E11): the lessons of the years up to G (the school laid them with the board's *Lägg det som går*, or by hand) are held as LOCKED
                   lessons (`fixedLessons`, as the gateway sends a locked lesson: `preservedLessons` in `optimization-proxy.service.ts`, the post's count reduced
                   by them), and the engine lays the years above. The held part is the corpus's own witness (`cliff_witnesses.json`), a timetable known to
                   exist, so the week is always one the engine can finish: a row that is TIMEOUT or REFUSED says what the engine did and not that the week
                   cannot be laid. A school's own held part has no such promise (DEPLOYMENT §35.11 measures what greedy laying leaves).
  ask<K>-<week>    *Fråga motorn* (E7b): the witness with K lessons taken out, scattered; every other lesson held as a PINNED lesson (`pinnedLessons`, the engine's
                   `STAY`, with its room) and the K open places the question. The service asks with 20 s, so a row is "how much work does the engine need for
                   a small question"; E7b's measurement is 100 % laid on about a second at K up to 20 and 45 % at K = 100.

WHAT A ROW IS NOT. It is not a measure of a school: the weeks are the corpus's, and the held part is a witness, the best a held part can be. What a row guards is the engine's
reading of `fixedLessons` and `pinnedLessons` on a week of the school's form (ten subjects in groups across the classes, half groups), in deterministic work, as the gate
guards the plain week. `scripts/bench/first-schedule-engine.py` measures the same roads in clock mode and on the PLANNER's held part.

NOTHING IN THE ENGINE IS CHANGED. The week is built here from `cliff_weeks.py`'s witness and the engine's own answer to it with every lesson pinned (which hands out the rooms:
the same run `cliff_weeks.py --verify` makes, with the same check of the rooms from the answer). A witness that no longer matches its week (`requestDigest`) raises: the corpus
changed and the witnesses are to be found again (CORPUS_VERSION).
"""

from __future__ import annotations

import argparse
import json
import os
import random
import sys
import uuid
from dataclasses import dataclass
from pathlib import Path

ENGINE_ROOT = Path(os.environ.get("ENGINE_ROOT") or Path(__file__).resolve().parent.parent).resolve()
sys.path.insert(0, str(ENGINE_ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))

os.environ.setdefault("API_KEY", "benchmark-key-0000000000000000000000")
os.environ.setdefault("ALLOWED_ORIGINS", "http://localhost")

import cliff_weeks  # noqa: E402
import school_corpus as corpus  # noqa: E402
from app.config import Settings  # noqa: E402
from app.schemas.schedule import OptimizeScheduleRequest  # noqa: E402
from app.solver.scheduler_solver import SchedulerSolver  # noqa: E402

_NS = uuid.UUID("0c5b2e8a-7a41-4d4e-b1a6-6f0f2b9e7d33")

#: The weeks the roads are measured on: cliff weeks (they have witnesses) of the school's form, nine classes (three years of three) with ten subjects in groups and
#: twelve classes with the same. `n9-g10-m0-s1-e1630` is the form nearest the school's that has a witness.
#: (week, the highest year held; 0 is every second post held, a school that laid a part of everything).
HOLD_WEEKS: tuple[tuple[str, int], ...] = (("n9-g10-m0-s1-e1630", 8), ("n12-g10-m0-s1-e1700", 8), ("n12-g10-m0-s1-e1700", 0))
#: (week, lessons taken out): E7b's two sizes, a small question and the one at the knee.
ASK_WEEKS: tuple[tuple[str, int], ...] = (("n9-g10-m0-s1-e1630", 20), ("n9-g10-m0-s1-e1630", 100))
#: The seed of the scatter that takes the K lessons out.
ASK_SEED = 1


def _uid(label: str) -> str:
    return str(uuid.UUID(int=uuid.uuid5(_NS, label).int, version=4))


def _clock(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}:00"


_ROOMS_CACHE: dict[str, list[dict[str, object]]] = {}


def _on_one_worker(request: OptimizeScheduleRequest) -> OptimizeScheduleRequest:
    """The request for the witness's own solve, on ONE worker: the rooms the engine hands out when every lesson is pinned are a CP-SAT solution, and with more than
    one worker which solution comes first depends on how many there are (measured: `n12-g10-m0-s1-e1700` gives one hand-out at 1, 4 and 8 workers and another, at random,
    at 2 and 3). The held part of a road week carries these rooms, so a machine with other cores would measure another week than the one the floor measured. One worker
    gives the hand-out the default gave on the Mac the rows were chosen on (same rooms for both weeks), on every machine."""
    try:
        from app.schemas.schedule import SearchOptions
    except ImportError:  # an engine from before `search` (2026-10-18): the default stands, as it did
        return request
    return request.model_copy(update={"search": SearchOptions(workers=1)})


def laid_witness(name: str) -> tuple[corpus.CorpusWeek, list[dict[str, object]]]:
    """The cliff week and its witness's lessons with the rooms the engine hands out when every lesson is pinned (the run `cliff_weeks.py --verify` makes).

    Each lesson: requirementId, dayOfWeek, startTime, endTime ("HH:MM:SS") and roomId, in the engine's order."""
    week = cliff_weeks.week_of(name)
    witness = cliff_weeks.load_witnesses()[name]
    if cliff_weeks.request_digest(week.request) != witness["requestDigest"]:
        msg = f"the witness of {name} was found for another week (requestDigest): the corpus changed, find the witnesses again"
        raise ValueError(msg)
    if name not in _ROOMS_CACHE:
        pinned = _on_one_worker(cliff_weeks.witness_request(week, witness))
        response = SchedulerSolver(Settings(SOLVER_MAX_TIME_SECONDS=60, SOLVER_PROBE_SECONDS=0)).solve(pinned)  # type: ignore[call-arg]
        if response.status not in ("OPTIMAL", "FEASIBLE"):
            msg = f"the engine answers {response.status} for the witness of {name} with every lesson pinned"
            raise ValueError(msg)
        faults = cliff_weeks.room_faults(pinned, response.lessons)
        if faults:
            msg = f"the rooms of the witness of {name} do not hold: {'; '.join(faults[:3])}"
            raise ValueError(msg)
        _ROOMS_CACHE[name] = [
            {
                "requirementId": str(lesson.requirement_id), "dayOfWeek": lesson.day_of_week, "startTime": lesson.start_time,
                "endTime": lesson.end_time, "roomId": None if lesson.room_id is None else str(lesson.room_id),
            }
            for lesson in response.lessons
        ]
    return week, _ROOMS_CACHE[name]


def hold_request(name: str, grade: int) -> tuple[OptimizeScheduleRequest, dict[str, object]]:
    """*Håll resten*: the lessons of the requirements of the years up to `grade` are `fixedLessons`, and the engine lays the rest.

    `grade` 0 is the other way of holding part of a week: every second requirement, in the request's order, a school that laid a part of everything."""
    week, lessons = laid_witness(name)
    plain = week.request.model_dump(mode="json", by_alias=True, exclude_none=True)
    if grade == 0:
        held_ids = {requirement["id"] for index, requirement in enumerate(plain["requirements"]) if index % 2 == 0}
    else:
        held_ids = {requirement["id"] for requirement in plain["requirements"] if (requirement.get("minGradeLevel") or 0) <= grade}
    by_id = {requirement["id"]: requirement for requirement in plain["requirements"]}
    fixed = []
    for index, lesson in enumerate(row for row in lessons if row["requirementId"] in held_ids):
        requirement = by_id[str(lesson["requirementId"])]
        fixed.append({
            "id": _uid(f"{name}:hold{grade}:{index}"),
            "teacherId": requirement.get("teacherId"), "coTeacherId": requirement.get("coTeacherId"),
            "studentGroupId": requirement["studentGroupId"], "roomId": lesson["roomId"],
            "dayOfWeek": lesson["dayOfWeek"], "startTime": lesson["startTime"], "endTime": lesson["endTime"],
        })
    plain["requirements"] = [requirement for requirement in plain["requirements"] if requirement["id"] not in held_ids]
    plain["fixedLessons"] = [{key: value for key, value in row.items() if value is not None} for row in fixed]
    free = sum(requirement["lessonsPerWeek"] for requirement in plain["requirements"])
    return OptimizeScheduleRequest.model_validate(plain), {"road": "hold", "heldYears": f"<={grade}" if grade else "every second post", "held": len(fixed), "free": free}


def ask_request(name: str, taken: int) -> tuple[OptimizeScheduleRequest, dict[str, object]]:
    """*Fråga motorn*: `taken` lessons of the witness are the open places, every other lesson is held as a pinned lesson with its room."""
    week, lessons = laid_witness(name)
    plain = week.request.model_dump(mode="json", by_alias=True, exclude_none=True)
    order = list(range(len(lessons)))
    random.Random(ASK_SEED).shuffle(order)
    open_places = set(order[:taken])
    by_requirement: dict[str, list[dict[str, object] | None]] = {}
    for index, lesson in enumerate(lessons):
        pin = None if index in open_places else {
            "dayOfWeek": lesson["dayOfWeek"], "startTime": lesson["startTime"], "endTime": lesson["endTime"],
            **({"roomId": lesson["roomId"]} if lesson["roomId"] else {}),
        }
        by_requirement.setdefault(str(lesson["requirementId"]), []).append(pin)
    for requirement in plain["requirements"]:
        pins = by_requirement[requirement["id"]]
        # A post with nothing held has no pins at all ("nothing pinned is the field left out"); one place is one lesson.
        requirement.pop("pinnedLessons", None)
        if any(pin is not None for pin in pins):
            requirement["pinnedLessons"] = pins
    return OptimizeScheduleRequest.model_validate(plain), {"road": "ask", "open": taken, "held": len(lessons) - taken}


@dataclass(frozen=True)
class RoadShape:
    """A road week in the gate's terms: a name and a `build()` (corpus_measure.measure_shape reads either a SchoolShape or this)."""

    base: str
    road: str  # 'hold' or 'ask'
    amount: int  # hold: the highest year held; ask: the lessons taken out

    def name(self) -> str:
        return f"{self.road}{self.amount}-{self.base}"

    def build(self) -> corpus.CorpusWeek:
        base_week = cliff_weeks.week_of(self.base)
        request, facts = hold_request(self.base, self.amount) if self.road == "hold" else ask_request(self.base, self.amount)
        return corpus.CorpusWeek(
            name=self.name(), shape=base_week.shape, request=request, cohorts=base_week.cohorts,
            facts={"corpusVersion": corpus.CORPUS_VERSION, "base": self.base, **facts},
        )


def road_shapes() -> list[RoadShape]:
    """The roads' weeks, in a fixed order (the order of the rows)."""
    return [RoadShape(week, "hold", grade) for week, grade in HOLD_WEEKS] + [RoadShape(week, "ask", taken) for week, taken in ASK_WEEKS]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--list", action="store_true", help="print the facts of every road week")
    args = parser.parse_args()
    if not args.list:
        parser.print_help()
        return 2
    for shape in road_shapes():
        week = shape.build()
        print(json.dumps({"name": week.name, **week.facts}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
