#!/usr/bin/env python3
"""M13: hur mycket som ska frigöras. Motorns första kontroll på en vecka, och om "minst så många minuter" räcker för att få ett schema.

    ENGINE_ROOT=<träd>/optimization-engine <venv>/bin/python scripts/bench/first-schedule-free.py check <veckokatalog> [--weeks a,b] [--out f.jsonl]
    ENGINE_ROOT=<träd>/optimization-engine <venv>/bin/python scripts/bench/first-schedule-free.py widen <veckokatalog> [--weeks a,b] [--loads 0.85,0.8,0.7]
        [--budget 540] [--seed 1] [--out f.jsonl]
    ENGINE_ROOT=<träd>/optimization-engine <venv>/bin/python scripts/bench/first-schedule-free.py own <veckokatalog> [--weeks a,b] [--only all|tightest|every|every-tightest] [--blocks yes|no]
        [--budget 540] [--seed 1] [--out f.jsonl]

`<veckokatalog>` kommer ur `first-schedule-export.py` (eller `optimization-engine/benchmarks/form_week.py`, för en vecka byggd på en skolas form som ligger utanför repot).

`check`: `SchedulerSolver.check_week` på veckan, utan lösning. Per trång årskurs: last, minuter att frigöra (`freeMinutes`: minst så många ska bort ur veckan för att komma under
TIGHT_WEEK_LOAD) och minuter som ramtiderna skulle ge mer (`widenMinutes`); och de fulla lärarna (`TIGHT_TEACHER_LOAD`): hur många, och hur många av lärarna det är. Raderna skriver både
minuter och andelar; för en vecka som inte ligger i repot är det andelarna som får skrivas vidare (lasten i procent, minuter att frigöra som andel av årskursens ramtid, fulla lärare som
andel av lärarna).

`widen`: räcker talet? Veckan körs med ramtiderna vidgade så att den tyngsta årskursen kommer ner till varje given last (`--loads`, 0,85 är kontrollens egen gräns), Generera en gång per
last, med klockan som produktionen (`--budget` 540 s, alla kärnor, `corpus_measure.measure_request`). Ramtiderna vidgas för ALLA årskurser lika (dagens slut flyttas `e` minuter, avrundat
uppåt till fem), så att det som mäts är årskursernas slack och inte en omfördelning mellan dem: en bit av det vidgade kommer årskurserna till del som inte var trånga. Svaret är en rad per
last: status (OPTIMAL/FEASIBLE: ett schema; TIMEOUT: inget funnet inom klockan; INFEASIBLE: bevisat omöjligt), sekunder till första schema, och lasten på maskinen.

`own`: kortets första råd, *egen lärare per parallell grupp och block*, mätt. Veckan görs om som motorns egen sond gör den (`SchedulerSolver._parallel_groups_probe`, "skolans eget knep"): i varje trång
årskurs får varje post en delad lärare står på, utöver den första, en lärare för sig (ett id gjort av dess eget, så ingen verklig rörs), och de grupper i årskursen som då kan gå samtidigt
deklareras som ETT block per årskurs. Allt annat är som förut. `--only all` gör det för alla trånga årskurser, `--only tightest` bara för den trängsta (för att se om det räcker); `--blocks no` tar tillbaka blocken sonden deklarerar och låter bara lärarna vara egna; `--only every` (och `every-tightest`, bara den trängsta årskursen) är en diagnos och inte skolans knep: varje gruppost i de trånga årskurserna, delad lärare eller inte, får en lärare för sig, utan block (håller lärarna veckan alls?). Generera en gång
på `--budget` s som i `widen`. Raden säger hur stor del av veckans poster som fick en egen lärare och av lektionerna som kom i ett block (andelar, för en vecka som inte ligger i repot).

Skriptet läser korpusen och motorn och ändrar ingenting i `optimization-engine/`. Lasten (`uptime`) skrivs vid varje rad: en körning på 540 s vid last över kärnantalet är ingen körning
med alla kärnor, och sekunderna är då övre gränser.
"""

from __future__ import annotations

import argparse
import copy
import json
import math
import os
import subprocess
import sys
import time
import uuid
from pathlib import Path

ENGINE_ROOT = Path(os.environ.get("ENGINE_ROOT") or Path(__file__).resolve().parents[2] / "optimization-engine").resolve()
sys.path.insert(0, str(ENGINE_ROOT))
sys.path.insert(0, str(ENGINE_ROOT / "benchmarks"))
os.environ.setdefault("API_KEY", "benchmark-key-0000000000000000000000")
os.environ.setdefault("ALLOWED_ORIGINS", "http://localhost")

import corpus_measure  # noqa: E402
from app.config import Settings  # noqa: E402
from app.schemas.schedule import OptimizeScheduleRequest  # noqa: E402
from app.solver.scheduler_solver import SchedulerSolver, _weeks_and_requests  # noqa: E402


def uptime() -> str:
    return subprocess.run(["uptime"], capture_output=True, text=True).stdout.strip().split("load averages: ")[-1]


def weeks(directory: str, only: list[str]) -> list[tuple[str, dict]]:
    found = []
    for path in sorted(Path(directory).glob("*.json")):
        if only and path.stem not in only:
            continue
        found.append((path.stem, json.loads(path.read_text())))
    return found


def check_row(name: str, doc: dict) -> dict:
    request = OptimizeScheduleRequest.model_validate(doc["request"])
    solver = SchedulerSolver(Settings(SOLVER_MAX_TIME_SECONDS=60, SOLVER_PROBE_SECONDS=0))
    started = time.monotonic()
    response = solver.check_week(request)
    teachers = {requirement.teacher_id for requirement in request.requirements if requirement.teacher_id is not None}
    rows = [row for row in (response.conflicts.conflicts if response.conflicts else []) if row.code == "TIGHT_TEACHER_LOAD"]
    return {
        "week": name,
        "view": doc.get("view"),
        "verdict": response.verdict,
        "years": [
            {
                "year": year.year,
                "demandMinutes": year.demand_minutes,
                "capacityMinutes": year.capacity_minutes,
                "percent": year.percent,
                "over": year.over,
                "freeMinutes": year.free_minutes,
                "widenMinutes": year.widen_minutes,
                "shortMinutes": year.short_minutes,
                # The shares that may be said of a week outside the repository (decision 1 of the round).
                "freeShare": round(year.free_minutes / year.capacity_minutes, 4) if year.capacity_minutes else None,
            }
            for year in response.years
        ],
        "fullTeachers": rows[0].params["fullTeachers"] if rows else 0,
        "fullTeachersShown": len(rows),
        "teachers": len(teachers),
        "fullTeachersShare": round(rows[0].params["fullTeachers"] / len(teachers), 4) if rows and teachers else 0.0,
        "fullestTeacherPercent": rows[0].params["percent"] if rows else None,
        "elapsedMs": response.elapsed_ms,
        "wall": round(time.monotonic() - started, 2),
        "load": uptime(),
    }


def widened(doc: dict, days_minutes: int) -> dict:
    """The week with every frame's end moved `days_minutes` later: all years get the same slack, whichever the frame covers."""
    copy_of = copy.deepcopy(doc)
    for frame in copy_of["request"]["frameTimes"]:
        hours, minutes, *_ = (int(part) for part in frame["endTime"].split(":"))
        total = hours * 60 + minutes + days_minutes
        frame["endTime"] = f"{total // 60:02d}:{total % 60:02d}:00"
    return copy_of


def extension_for(doc: dict, load: float) -> tuple[int, dict]:
    """How many minutes a day every frame must end later for the heaviest year to be at `load` (rounded up to five), and the check's own row for it."""
    row = check_row("probe", doc)
    need = 0.0
    for year in row["years"]:
        need = max(need, year["demandMinutes"] / load - year["capacityMinutes"])
    days = len({frame.get("dayOfWeek") for frame in doc["request"]["frameTimes"] if frame.get("dayOfWeek") is not None}) or 5
    return (math.ceil(need / days / 5) * 5 if need > 0 else 0), row


def widen(args: argparse.Namespace) -> None:
    out = open(args.out, "a") if args.out else None
    for name, doc in weeks(args.weeks_dir, [w for w in args.weeks.split(",") if w]):
        for load in (float(part) for part in args.loads.split(",")):
            extra, _before = extension_for(doc, load)
            variant = widened(doc, extra)
            after = check_row(name, variant)
            request = OptimizeScheduleRequest.model_validate(variant["request"])
            row: dict = {
                "week": name,
                "view": doc.get("view"),
                "targetLoad": load,
                "dayEndsLaterByMinutes": extra,
                "afterCheck": {"verdict": after["verdict"], "years": [{"year": y["year"], "percent": y["percent"], "freeMinutes": y["freeMinutes"]} for y in after["years"]], "fullTeachers": after["fullTeachers"]},
                "budget": args.budget,
                "seed": args.seed,
                "load": uptime(),
            }
            try:
                result = corpus_measure.measure_request(request, mode="clock", budget=args.budget, deterministic_budget=4.0, seed=args.seed)
                row.update({key: result[key] for key in ("status", "conflictCodes", "firstScheduleSeconds", "totalSeconds", "load") if key in result})
            except Exception as failure:  # a week the engine refuses is an answer too
                row.update({"status": "REFUSED", "error": f"{type(failure).__name__}: {failure}"})
            print(json.dumps(row), flush=True)
            if out:
                out.write(json.dumps(row) + "\n")
                out.flush()


def relaxed_week(doc: dict, only: str, blocks: bool = True) -> tuple[dict | None, dict]:
    """The week with a teacher of its own on each group a shared teacher stands on, in the years that are tight (all of them, or the tightest alone); and what that changed."""
    request = OptimizeScheduleRequest.model_validate(doc["request"])
    solver = SchedulerSolver(Settings(SOLVER_MAX_TIME_SECONDS=60, SOLVER_PROBE_SECONDS=0))
    solver.check_week(request)  # builds the grid the week load reads
    loads = sorted(
        (load for _, week in solver._solved_weeks(_weeks_and_requests(request)) for load in solver._week_loads(week)),
        key=lambda load: -load.load,
    )
    chosen = loads[:1] if only in ("tightest", "every-tightest") else loads
    if only.startswith("every") and chosen:
        # A diagnostic and not the school's fix: EVERY group post of the tight years, shared teacher or not, gets a teacher of its own (an id made from the post's own and its teacher's),
        # with no block. It asks whether the teachers are what holds the week at all. The teacher's closed times do not follow the new one, which relaxes them for these posts too.
        homes = {group.id for group in request.groups}
        held = {requirement_id for load in chosen for requirement_id in load.requirement_ids}
        gave = [
            r.model_copy(update={"teacher_id": uuid.UUID(int=uuid.uuid5(r.teacher_id, str(r.id)).int, version=4)})
            if r.id in held and r.student_group_id not in homes and r.teacher_id is not None and r.lesson_teacher_ids is None
            else r
            for r in request.requirements
        ]
        relaxed = request.model_copy(update={"requirements": gave})
        changed_ids = [r.id for r, was in zip(gave, request.requirements) if r.teacher_id != was.teacher_id]
        return json.loads(relaxed.model_dump_json(by_alias=True, exclude_none=True)), {
            "tightYears": len(loads),
            "yearsRelaxed": len(chosen),
            "postsWithATeacherOfTheirOwnShare": round(len(changed_ids) / len(gave), 4),
            "lessonsInNewBlocksShare": 0.0,
            "postsWithATeacherOfTheirOwn": len(changed_ids),
            "blocksMade": 0,
        }
    if not chosen or not any(load.shared for load in chosen):
        return None, {"tightYears": len(loads), "sharedTeachersInThem": 0}
    relaxed = solver._parallel_groups_probe(request, chosen)
    if relaxed is None:
        return None, {"tightYears": len(loads), "sharedTeachersInThem": sum(len(load.shared) for load in chosen)}
    before = {requirement.id: requirement for requirement in request.requirements}
    if not blocks:
        # The teachers alone: the blocks the probe declared are taken off again, and every post is where it was but for its teacher.
        relaxed = relaxed.model_copy(update={
            "requirements": [
                r.model_copy(update={"block_id": before[r.id].block_id}) if r.block_id != before[r.id].block_id else r for r in relaxed.requirements
            ],
        })
    changed = [r for r in relaxed.requirements if (r.teacher_id, r.co_teacher_id) != (before[r.id].teacher_id, before[r.id].co_teacher_id)]
    made = {r.id for r in relaxed.requirements if r.block_id is not None and before[r.id].block_id is None}
    lessons = sum(r.lessons_per_week for r in relaxed.requirements)
    return json.loads(relaxed.model_dump_json(by_alias=True, exclude_none=True)), {
        "tightYears": len(loads),
        "yearsRelaxed": len(chosen),
        "postsWithATeacherOfTheirOwnShare": round(len(changed) / len(relaxed.requirements), 4),
        "lessonsInNewBlocksShare": round(sum(r.lessons_per_week for r in relaxed.requirements if r.id in made) / lessons, 4),
        "postsWithATeacherOfTheirOwn": len(changed),
        "blocksMade": len({r.block_id for r in relaxed.requirements if r.id in made}),
    }


def own(args: argparse.Namespace) -> None:
    out = open(args.out, "a") if args.out else None
    for name, doc in weeks(args.weeks_dir, [w for w in args.weeks.split(",") if w]):
        relaxed, what = relaxed_week(doc, args.only, args.blocks == "yes")
        row: dict = {"week": name, "view": doc.get("view"), "only": args.only, "newBlocks": args.blocks, **what, "budget": args.budget, "seed": args.seed, "load": uptime()}
        if relaxed is None:
            row["status"] = "NOTHING_TO_RELAX"
        else:
            after = check_row(name, {**doc, "request": relaxed})
            row["afterCheck"] = {"verdict": after["verdict"], "years": [{"year": y["year"], "percent": y["percent"], "freeMinutes": y["freeMinutes"]} for y in after["years"]], "fullTeachers": after["fullTeachers"]}
            try:
                result = corpus_measure.measure_request(OptimizeScheduleRequest.model_validate(relaxed), mode="clock", budget=args.budget, deterministic_budget=4.0, seed=args.seed)
                row.update({key: result[key] for key in ("status", "conflictCodes", "firstScheduleSeconds", "totalSeconds", "load") if key in result})
            except Exception as failure:
                row.update({"status": "REFUSED", "error": f"{type(failure).__name__}: {failure}"})
        print(json.dumps(row), flush=True)
        if out:
            out.write(json.dumps(row) + "\n")
            out.flush()


def check(args: argparse.Namespace) -> None:
    out = open(args.out, "w") if args.out else None
    for name, doc in weeks(args.weeks_dir, [w for w in args.weeks.split(",") if w]):
        row = check_row(name, doc)
        print(json.dumps(row), flush=True)
        if out:
            out.write(json.dumps(row) + "\n")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    for name, handler in (("check", check), ("widen", widen), ("own", own)):
        one = sub.add_parser(name)
        one.add_argument("weeks_dir")
        one.add_argument("--weeks", default="")
        one.add_argument("--out", default="")
        if name == "widen":
            one.add_argument("--loads", default="0.85,0.8,0.7")
        if name in ("widen", "own"):
            one.add_argument("--budget", type=float, default=540.0)
            one.add_argument("--seed", type=int, default=1)
        if name == "own":
            one.add_argument("--only", choices=("all", "tightest", "every", "every-tightest"), default="all")
            one.add_argument("--blocks", choices=("yes", "no"), default="yes", help="no: only the teachers, without the blocks the probe declares")
        one.set_defaults(handler=handler)
    args = parser.parse_args()
    args.handler(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
