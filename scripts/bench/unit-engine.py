#!/usr/bin/env python3
"""E16: lägger motorn mer om ett ämnes grupper i en årskurs ligger vid samma tid? Mätt utan motorändring: enheterna skrivs som parallella block (`blockId`, som begäran redan har).

    ENGINE_ROOT=<träd>/optimization-engine <venv>/bin/python scripts/bench/unit-engine.py count <veckokatalog> [--weeks a,b]
    ENGINE_ROOT=... <venv>/bin/python scripts/bench/unit-engine.py run <veckokatalog> [--weeks a,b] [--arms base,units,units3,units2] [--seeds 2] [--budget 540] [--mode clock|count]
        [--det-budget 4] [--out f.jsonl]
    ENGINE_ROOT=... <venv>/bin/python scripts/bench/unit-engine.py hold <veckokatalog> <läggningskatalog> [--rounds grade-desc+u+g] [--weeks a,b] [--seeds 2] [--budget 540] [--out f.jsonl]

`<veckokatalog>` kommer ur first-schedule-export.py (eller form_week.py), `<läggningskatalog>` ur first-schedule-fill.ts --units --dump.

ENHETERNA (som E14:s, src/board-fill/fill-units.ts, så långt motorns block går): ett ämnes undervisningsgrupper i en årskurs, med lika många lektioner av samma längd, ingen lärare gemensam (medläraren och
varje ledare i ett delat uppdrag räknas), inga gemensamma elever och elever ur minst två klasser; krav som redan är i ett block eller har låsta dagar lämnas. En enhet har aldrig fler grupper än skolan har salar de får använda (platser, salstyp och salens årskurser): E14 ger varje grupp i en enhet en egen sal, och ett block
som inte har salar för sina medlemmar är omöjligt vilken veckan än är. `units` är alla sådana grupper, `units3` och `units2` delar dem i enheter om högst tre respektive två grupper.

ARMARNA: `base` är begäran som den är. Allt annat lika. Armarna VARVAS (för varje vecka och frö alla armar i tur och ordning), så att maskinens last slår lika på dem. Körningen stannar
om disken har mindre än 10 GB ledigt.

`hold` är Håll resten (M10 (b)): påfyllningens lektioner i enheterna hålls som `fixedLessons` (arm `held-units`) mot lika många andra lagda lektioner, slumpade (`held-others`).

Varje rad bär lasten (`loadBefore`, maskinens load average). Skriptet läser korpusen och motorn och ändrar ingenting i optimization-engine/.
"""

from __future__ import annotations

import argparse
import collections
import hashlib
import importlib.util
import json
import os
import random
import shutil
import sys
import uuid
from pathlib import Path

ENGINE_ROOT = Path(os.environ.get("ENGINE_ROOT") or Path(__file__).resolve().parents[2] / "optimization-engine").resolve()
sys.path.insert(0, str(ENGINE_ROOT))
sys.path.insert(0, str(ENGINE_ROOT / "benchmarks"))
os.environ.setdefault("API_KEY", "benchmark-key-0000000000000000000000")
os.environ.setdefault("ALLOWED_ORIGINS", "http://localhost")

ARMS = {"base": 0, "units": 99, "units3": 3, "units2": 2}


def teachers_of(row: dict) -> set[str]:
    """Alla som undervisar kravet, som motorns `_teachers_of` läser det: varje ledare i ett delat uppdrag och medläraren. Två medlemmar i ett block får inte dela någon (BLOCK_MEMBERS_SHARE_TEACHER)."""
    return {teacher for teacher in (*(row.get("lessonTeacherIds") or [row.get("teacherId")]), row.get("coTeacherId")) if teacher}


def room_grade_allowed(room: dict, row: dict) -> bool:
    """Motorns `_grade_allowed`: en sal begränsad till ett stadium får bara ta en grupp vars hela årskursspann ryms i den."""
    low, high = row.get("minGradeLevel"), row.get("maxGradeLevel")
    if (room.get("minGradeLevel") is None and room.get("maxGradeLevel") is None) or low is None or high is None:
        return True
    return not ((room.get("minGradeLevel") is not None and low < room["minGradeLevel"]) or (room.get("maxGradeLevel") is not None and high > room["maxGradeLevel"]))


def units_of(request: dict, max_size: int) -> list[list[dict]]:
    """Enheterna i en begäran, var och en högst `max_size` krav."""
    classes = {group["id"] for group in request.get("groups", [])}
    conflicts: dict[str, set[str]] = collections.defaultdict(set)
    for a, b in request.get("groupConflicts", []):
        conflicts[a].add(b)
        conflicts[b].add(a)
    families: dict[tuple, list[dict]] = collections.defaultdict(list)
    for row in request["requirements"]:
        if row["studentGroupId"] in classes or row.get("blockId") or row.get("lockedDays") or not row.get("teacherId"):
            continue
        key = (row["subjectId"], row.get("minGradeLevel"), row.get("maxGradeLevel"), row["lessonsPerWeek"], row["minutesPerLesson"], row.get("recurrence", "ALL_WEEKS"),
               row.get("minutesBefore", 0), row.get("minutesAfter", 0), json.dumps(row.get("periods")), json.dumps(sorted(row.get("lessonLengths") or [])))
        families[key].append(row)
    units: list[list[dict]] = []
    for rows in families.values():
        left = sorted(rows, key=lambda row: row["id"])
        # A room for each group of a unit: the rooms that hold the family's largest group, are of the subject's type and take its years (the engine's own `_room_allowed`).
        size = max(row["studentGroupSize"] for row in rows)
        kind = rows[0].get("requiredRoomType")
        rooms = sum(1 for room in request.get("rooms", []) if (room.get("capacity") is None or room["capacity"] >= size) and (kind is None or room.get("type") == kind) and room_grade_allowed(room, rows[0]))
        cap = min(max_size, rooms)
        while len(left) >= 2 and cap >= 2:
            unit: list[dict] = []
            for row in list(left):
                if len(unit) >= cap:
                    break
                clash = any(teachers_of(row) & teachers_of(other) or row["studentGroupId"] == other["studentGroupId"] or other["studentGroupId"] in conflicts[row["studentGroupId"]] for other in unit)
                if not clash:
                    unit.append(row)
                    left.remove(row)
            pupils_of = set().union(*[conflicts[row["studentGroupId"]] & classes for row in unit]) if unit else set()
            if len(unit) >= 2 and len(pupils_of) >= 2:
                units.append(unit)
    return units


def with_units(document: dict, max_size: int) -> tuple[dict, list[list[dict]]]:
    """Veckan med enheterna som block. `max_size` 0 lämnar den som den är."""
    request = json.loads(json.dumps(document["request"]))
    units = units_of(request, max_size) if max_size else []
    # A fixed block id from the unit's first row, so that a week is the same request every time. It names a block and guards nothing: MD5 gives the 16 bytes a UUID has.
    ids = {row["id"]: str(uuid.UUID(bytes=hashlib.md5(f"e16-unit-{unit[0]['id']}".encode(), usedforsecurity=False).digest(), version=4)) for unit in units for row in unit}
    for row in request["requirements"]:
        if row["id"] in ids:
            row["blockId"] = ids[row["id"]]
    return {**document, "request": request}, units


def weeks_of(weeks_dir: Path, only: str) -> list[tuple[str, dict]]:
    wanted = [name for name in only.split(",") if name]
    return [(file.stem, json.loads(file.read_text())) for file in sorted(weeks_dir.glob("*.json")) if not wanted or file.stem in wanted]


def load_average() -> str:
    return " ".join(f"{value:.2f}" for value in os.getloadavg())


def guard_disk() -> None:
    free = shutil.disk_usage("/").free / 1e9
    if free < 10:
        raise SystemExit(f"stopped: {free:.1f} GB free on the disk, under 10")


def emit(row: dict, out) -> None:
    print(json.dumps(row), flush=True)
    if out:
        out.write(json.dumps(row) + "\n")
        out.flush()


def measured(request_json: dict, args: argparse.Namespace, seed: int) -> dict:
    import corpus_measure
    from app.exceptions import InvalidScheduleInputError
    from app.schemas.schedule import OptimizeScheduleRequest

    try:
        request = OptimizeScheduleRequest.model_validate(request_json)
        result = corpus_measure.measure_request(request, mode=args.mode, budget=args.budget, deterministic_budget=args.det_budget, seed=seed)
    except InvalidScheduleInputError as refusal:
        return {"status": "REFUSED", "code": getattr(refusal, "code", None), "params": getattr(refusal, "params", None)}
    return {key: result[key] for key in ("status", "conflictCodes", "firstScheduleSeconds", "firstScheduleDeterministic", "totalSeconds", "load") if key in result}


def count(args: argparse.Namespace) -> None:
    for name, document in weeks_of(Path(args.weeks_dir), args.weeks):
        total = sum(row["lessonsPerWeek"] for row in document["request"]["requirements"])
        for arm, size in ARMS.items():
            if not size:
                continue
            units = units_of(document["request"], size)
            inside = sum(row["lessonsPerWeek"] for unit in units for row in unit)
            print(f"{name}\t{arm}\t{len(units)} enheter\t{sum(len(unit) for unit in units)} krav\t{inside} av {total} lektioner", flush=True)


def run(args: argparse.Namespace) -> None:
    out = open(args.out, "a") if args.out else None
    for name, document in weeks_of(Path(args.weeks_dir), args.weeks):
        variants = {arm: with_units(document, ARMS[arm]) for arm in args.arms.split(",")}
        # An arm whose request is another's (no family larger than its cap) is not run again: the row says which it is.
        same: dict[str, str] = {}
        for arm, (variant, _units) in variants.items():
            first = next(other for other, (earlier, _) in variants.items() if earlier["request"] == variant["request"])
            if first != arm:
                same[arm] = first
        proven: set[str] = set()  # INFEASIBLE is a proof: no other seed changes it, and the arm is not run again
        for seed in range(1, args.seeds + 1):
            for arm, (variant, units) in variants.items():
                if arm in proven:
                    emit({"week": name, "arm": arm, "seed": seed, "status": "INFEASIBLE", "proven": True}, out)
                    continue
                if arm in same:
                    emit({"week": name, "arm": arm, "seed": seed, "sameAs": same[arm]}, out)
                    continue
                guard_disk()
                load = load_average()
                row = {"week": name, "arm": arm, "units": len(units), "seed": seed, "mode": args.mode, "budget": args.budget if args.mode == "clock" else None, "detBudget": args.det_budget if args.mode == "count" else None, "loadBefore": load}
                row.update(measured(variant["request"], args, seed))
                if row.get("status") == "INFEASIBLE":
                    proven.add(arm)
                emit(row, out)


def hold(args: argparse.Namespace) -> None:
    spec = importlib.util.spec_from_file_location("first_schedule_engine", Path(__file__).with_name("first-schedule-engine.py"))
    engine = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(engine)
    ask = engine._ask_module()
    out = open(args.out, "a") if args.out else None
    for name, document in weeks_of(Path(args.weeks_dir), args.weeks):
        dump = Path(args.laid_dir) / f"{name}.{args.rounds}.json"
        if not dump.exists():
            print(f"hold: {name} skipped, there is no {dump.name} in {args.laid_dir}", file=sys.stderr, flush=True)
            continue
        laid = json.loads(dump.read_text())["laid"]
        members = {row["id"] for unit in units_of(document["request"], ARMS["units"]) for row in unit}
        inside = [row for row in laid if row["requirementId"] in members]
        # The others are drawn from lessons of no parallel block: the engine refuses a held lesson of one member of a block without the same lesson of the rest.
        blocked = {row["id"] for row in document["request"]["requirements"] if row.get("blockId")}
        outside = [row for row in laid if row["requirementId"] not in members and row["requirementId"] not in blocked]
        for seed in range(1, args.seeds + 1):
            for arm, held in (("held-units", inside), ("held-others", random.Random(seed).sample(outside, min(len(inside), len(outside))))):
                guard_disk()
                request = ask.question(document, engine.standing_of(held), "FIXED", "free")
                row = {"week": name, "arm": arm, "held": len(held), "seed": seed, "mode": args.mode, "budget": args.budget, "loadBefore": load_average()}
                row.update(measured(request, args, seed))
                emit(row, out)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("count", "run", "hold"):
        command = commands.add_parser(name)
        command.add_argument("weeks_dir")
        if name == "hold":
            command.add_argument("laid_dir")
            command.add_argument("--rounds", default="grade-desc+u+g")
        command.add_argument("--weeks", default="")
        if name != "count":
            command.add_argument("--seeds", type=int, default=2)
            command.add_argument("--budget", type=float, default=540.0)
            command.add_argument("--mode", choices=("clock", "count"), default="clock")
            command.add_argument("--det-budget", type=float, default=4.0)
            command.add_argument("--out", default="")
        if name == "run":
            command.add_argument("--arms", default="base,units,units3,units2")
    args = parser.parse_args()
    {"count": count, "run": run, "hold": hold}[args.command](args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
