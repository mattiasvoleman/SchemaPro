#!/usr/bin/env python3
"""E7b: mätning av en liten fråga till motorn, på korpusens veckor med vittnen.

    ENGINE_ROOT=<träd>/optimization-engine <venv>/bin/python ask-engine-corpus.py exp1 <veckokatalog> [--weeks a,b] [--k 1,5,10,20] [--modes scatter,class]
                                                                            [--seeds 1,2,3] [--budget 20] [--lunch pinned|free] [--ask STAY,MOVE] [--out f.jsonl]
    ENGINE_ROOT=... <venv>/bin/python ask-engine-corpus.py exp2 <veckokatalog> <fill-dump.jsonl> [--budget 20] [--lunch free] [--ask STAY,FIXED,MOVE,STAYT] [--out f.jsonl]
    ... exp3 <veckokatalog> <fill-dump.jsonl> --budget 1     lämnar påfyllningens resultat varje klass en lunchrast motorn tar? (kontroll: vittnet ensamt)
    ... exp4 <veckokatalog> <fill-dump.jsonl> [--rounds 3] [--cap 30]   kärnstyrd frigöring: be, läs vilka lagda lektioner beviset namnger, släpp dem, be igen
    ... exp5 <veckokatalog> <fill-dump.jsonl> [--ask STAY,FIXED]        HELA frågan (alla borttagna) på de körningar där påfyllningen lämnade något över
    (fill-dump.jsonl kommer ur fill-corpus-dump.ts; fill-corpus-move.ts mäter vad "får flytta" (#546) lägger av samma rester)

FRÅGAN. Vittnet är ett fullständigt schema, så k borttagna lektioner KAN ligga kvar där de låg. Motorn får veckan med resten stilla och de k
fria, och vi mäter tid och utfall. Två lägen, de två E7b har:

  STAYT som STAY men utan salar i fästen: tiderna står, salarna väljer motorn om ("lägg om salarna för att få plats").
  FIXED det som ligger är `fixedLessons` som en låst lektion är i dag (gatewayen: preservedLessons), kravets antal minskat.
  STAY  varje lektion som ligger är ett fast faktum: `pinnedLessons` på kravet (lektionens dag, start och sal), platserna för de borttagna är
        `null`. Vittnets luncher skickas som `lunchPlacements` (--lunch pinned, förvalet) eller lämnas åt motorn (--lunch free).
  MOVE  det som ligger är en start: `startLessons`. Motorn håller dem tills veckan visar att de inte kan stå kvar. Luncherna är motorns.

exp1  de k borttagna väljs här (scatter: k slumpade; class: hela klassveckor tills k är nått) och är alltid läggbara (vittnet).
exp2  de brickor påfyllningen (E7a) INTE lade, ur en fill-corpus-dump.ts-körning; resten, E7a:s egna placeringar med, står stilla. Det är
      frågan E7b faktiskt får: "påfyllningen la 98 av 100; går de två sista?". Här finns ingen garanti att en väg finns.

Svaret skrivs en rad per fråga: status, väggtid, vad som lades, hur många som flyttades (MOVE), och om motorn inte tog det, vad den säger står i vägen.
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import random
import subprocess
import sys
import time
import uuid
import zlib
from collections import Counter, defaultdict
from pathlib import Path

ENGINE_ROOT = Path(os.environ.get("ENGINE_ROOT") or Path(__file__).resolve().parents[2] / "optimization-engine").resolve()
sys.path.insert(0, str(ENGINE_ROOT))
os.environ.setdefault("API_KEY", "benchmark-key-0000000000000000000000")
os.environ.setdefault("ALLOWED_ORIGINS", "http://localhost")

from app.config import Settings  # noqa: E402
from app.exceptions import InvalidScheduleInputError  # noqa: E402
from app.schemas.schedule import OptimizeScheduleRequest  # noqa: E402
from app.solver.scheduler_solver import SchedulerSolver  # noqa: E402


def load(directory: Path, only: list[str]) -> dict[str, dict]:
    docs = {}
    for file in sorted(directory.glob("*.json")):
        name = file.stem
        if only and name not in only:
            continue
        docs[name] = json.loads(file.read_text())
    return docs


def keyed(doc: dict) -> list[dict]:
    """The witness's lessons with the key `<requirement>#<nth>` the fill uses (nth counted in the document's order)."""
    seen: Counter = Counter()
    out = []
    for row in doc["lessons"]:
        seen[row["requirementId"]] += 1
        out.append({**row, "key": f"{row['requirementId']}#{seen[row['requirementId']]}"})
    return out


def uptime() -> str:
    return subprocess.run(["uptime"], capture_output=True, text=True).stdout.strip().split("load averages: ")[-1]


def removal(doc: dict, count: int, mode: str, seed: int) -> list[str]:
    """k lessons out of the witness: scattered over the school, or whole class weeks (a class week is every lesson its pupils sit)."""
    rng = random.Random(seed)
    lessons = keyed(doc)
    if mode == "scatter":
        return [lesson["key"] for lesson in rng.sample(lessons, min(count, len(lessons)))]
    class_ids = {group["id"] for group in doc["request"]["groups"]}
    requirement_group = {q["id"]: q["studentGroupId"] for q in doc["request"]["requirements"]}
    groups_of_class: dict[str, set[str]] = {}
    for cohort in doc["cohorts"]:
        for class_id in (g for g in cohort if g in class_ids):
            groups_of_class.setdefault(class_id, {class_id}).update(cohort)
    taken: dict[str, None] = {}
    order = sorted(groups_of_class)
    rng.shuffle(order)
    for class_id in order:
        week = [lesson["key"] for lesson in lessons if requirement_group[lesson["requirementId"]] in groups_of_class[class_id] and lesson["key"] not in taken]
        room = count - len(taken)
        for key in (week if len(week) <= room else rng.sample(week, room)):
            taken[key] = None
        if len(taken) >= count:
            break
    return list(taken)


def clock(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}:00"


def question(doc: dict, standing: list[dict], ask: str, lunch: str) -> dict:
    """The week as the engine takes it, with `standing` (dicts: requirementId, dayOfWeek, startTime, endTime, roomId) held in the mode `ask`."""
    request = copy.deepcopy(doc["request"])
    if ask in ("STAY", "STAYT"):
        by_requirement: dict[str, list[dict]] = defaultdict(list)
        for lesson in standing:
            by_requirement[lesson["requirementId"]].append(lesson)
        for requirement in request["requirements"]:
            held = by_requirement.get(requirement["id"], [])
            if not held:
                continue
            pins = [{"dayOfWeek": l["dayOfWeek"], "startTime": l["startTime"], "endTime": l["endTime"], **({"roomId": l["roomId"]} if (l.get("roomId") and ask == "STAY") else {})} for l in held]
            requirement["pinnedLessons"] = pins + [None] * (requirement["lessonsPerWeek"] - len(held))
        if lunch == "pinned":
            request["lunchPlacements"] = [{"studentGroupId": row["studentGroupId"], "dayOfWeek": row["dayOfWeek"], "startTime": row["startTime"]} for row in doc["lunches"]]
    elif ask == "FIXED":
        # What the gateway does today for a LOCKED lesson (optimization-proxy.service.ts, `preservedLessons`): the lesson is a fixed lesson,
        # a blocker with its teacher, class and room, and the post's demand shrinks by it; a post with nothing left is not sent.
        by_id = {requirement["id"]: requirement for requirement in request["requirements"]}
        fixed = []
        left_of: Counter = Counter()
        for index, lesson in enumerate(standing):
            requirement = by_id[lesson["requirementId"]]
            left_of[requirement["id"]] += 1
            fixed.append({
                "id": str(uuid.UUID(int=random.Random(index).getrandbits(128), version=4)),
                "teacherId": requirement.get("teacherId"),
                "coTeacherId": requirement.get("coTeacherId"),
                "studentGroupId": requirement["studentGroupId"],
                "roomId": lesson.get("roomId"),
                "dayOfWeek": lesson["dayOfWeek"],
                "startTime": lesson["startTime"],
                "endTime": lesson["endTime"],
            })
        kept = []
        for requirement in request["requirements"]:
            remaining = requirement["lessonsPerWeek"] - left_of[requirement["id"]]
            if remaining > 0:
                kept.append({**requirement, "lessonsPerWeek": remaining})
        request["requirements"] = kept
        request["fixedLessons"] = fixed
        if lunch == "pinned":
            request["lunchPlacements"] = [{"studentGroupId": row["studentGroupId"], "dayOfWeek": row["dayOfWeek"], "startTime": row["startTime"]} for row in doc["lunches"]]
    else:
        request["startLessons"] = [{"requirementId": l["requirementId"], "dayOfWeek": l["dayOfWeek"], "startTime": l["startTime"], "endTime": l["endTime"]} for l in standing]
    return request


def conflicts_of(response) -> dict | None:
    if response.conflicts is None:
        return None
    details = response.conflicts.conflicts
    return {
        "summaryCode": response.conflicts.summary_code,
        "details": len(details),
        "codes": sorted({d.code for d in details if getattr(d, "code", None)})[:6],
        "inTheWay": [len(d.requirement_ids) for d in details if d.code.startswith("PLACED_LESSON_IN_THE_WAY")],
        "core": [
            {"requirementId": str(d.requirement_ids[0]), "dayOfWeek": int(d.params["day"]), "startTime": str(d.params["start"])}
            for d in details
            if d.code.startswith("PLACED_LESSON_IN_THE_WAY") and d.requirement_ids
        ],
        "samples": [{"code": d.code, "requirements": len(d.requirement_ids), "message": d.message[:160]} for d in details[:3]],
    }


def ask_engine(doc: dict, standing: list[dict], free_count: int, ask: str, budget: float, lunch: str, reference: list[dict] | None = None) -> dict:
    request = OptimizeScheduleRequest.model_validate(question(doc, standing, ask, lunch))
    solver = SchedulerSolver(Settings(SOLVER_MAX_TIME_SECONDS=budget, SOLVER_PROBE_SECONDS=0))  # type: ignore[call-arg]
    load_before = uptime()
    started = time.perf_counter()
    try:
        response = solver.solve(request)
    except InvalidScheduleInputError as refusal:
        # The request is refused BEFORE any search, by name: what the school would be told (e.g. LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK).
        return {"ask": ask, "status": "REFUSED", "ms": round((time.perf_counter() - started) * 1000), "free": free_count, "standing": len(standing), "load": load_before, "code": refusal.code, "params": refusal.params}
    elapsed = time.perf_counter() - started
    row: dict = {"ask": ask, "status": str(response.status), "ms": round(elapsed * 1000), "free": free_count, "standing": len(standing), "load": load_before}
    if response.lessons and ask == "FIXED":
        # The answer holds only what was free; the fixed lessons are not in it and cannot move.
        row["moved"] = 0
        row["lessons"] = len(response.lessons)
        row["laid"] = len(response.lessons)
    elif response.lessons:
        answer: dict[str, Counter] = defaultdict(Counter)
        for lesson in response.lessons:
            answer[str(lesson.requirement_id)][(lesson.day_of_week, lesson.start_time[:5])] += 1
        held: dict[str, Counter] = defaultdict(Counter)
        for lesson in (reference if reference is not None else standing):
            held[lesson["requirementId"]][(lesson["dayOfWeek"], lesson["startTime"][:5])] += 1
        # A standing lesson the answer does not have at its place is MOVED (a multiset difference per requirement: the places of one requirement are alike).
        row["moved"] = sum(sum((held[r] - answer[r]).values()) for r in held)
        row["lessons"] = len(response.lessons)
        row["laid"] = len(response.lessons) - len(standing)
    c = conflicts_of(response)
    if c:
        row["conflicts"] = c
    if getattr(response, "report", None) is not None:
        row["timeout"] = response.report.model_dump(mode="json", by_alias=True)
    return row


def exp1(args: argparse.Namespace) -> None:
    docs = load(Path(args.weeks_dir), [w for w in args.weeks.split(",") if w])
    for name, doc in docs.items():
        lessons = keyed(doc)
        for mode in args.modes.split(","):
            for count in map(int, args.k.split(",")):
                for seed in map(int, args.seeds.split(",")):
                    gone = set(removal(doc, count, mode, seed))
                    standing = [l for l in lessons if l["key"] not in gone]
                    for ask in args.ask.split(","):
                        row = {"exp": 1, "week": name, "mode": mode, "k": len(gone), "seed": seed, **ask_engine(doc, standing, len(gone), ask, args.budget, args.lunch)}
                        emit(args, row)


def exp2(args: argparse.Namespace) -> None:
    docs = load(Path(args.weeks_dir), [])
    for line in Path(args.dump).read_text().splitlines():
        run = json.loads(line)
        if not run["left"]:
            continue
        doc = docs[run["week"]]
        lessons = keyed(doc)
        gone = set(run["removed"])
        placed = {p["key"]: p for p in run["placed"]}
        standing = [l for l in lessons if l["key"] not in gone]
        for key, p in placed.items():
            requirement_id = key.split("#")[0]
            standing.append({"requirementId": requirement_id, "key": key, "dayOfWeek": p["dayOfWeek"], "startTime": clock(p["startMinutes"]), "endTime": clock(p["endMinutes"]), "roomId": p["roomId"]})
        for ask in args.ask.split(","):
            row = {"exp": 2, "week": run["week"], "mode": run["mode"], "n": run["n"], "seed": run["seed"], "left": [reason for _key, reason in run["left"]], **ask_engine(doc, standing, len(run["left"]), ask, args.budget, args.lunch)}
            emit(args, row)


def exp3(args: argparse.Namespace) -> None:
    """Does what the fill laid leave every class a lunch break the engine accepts? The engine checks it BEFORE any search, on the fixed lessons
    alone, so the question asked is the fill's whole result as fixed lessons with ONE witness lesson free (the control: the witness alone, same
    lesson free). A refusal on the fill's and not on the control's is the fill's doing. Budget 1 s: only the refusal is read."""
    docs = load(Path(args.weeks_dir), [])
    for line in Path(args.dump).read_text().splitlines():
        run = json.loads(line)
        doc = docs[run["week"]]
        lessons = keyed(doc)
        gone = set(run["removed"])
        witness = [l for l in lessons if l["key"] not in gone]
        free_key = sorted(l["key"] for l in witness)[zlib.crc32((run["week"] + str(run["seed"]) + run["mode"] + str(run["n"])).encode()) % len(witness)]
        control = [l for l in witness if l["key"] != free_key]
        placed = [
            {"requirementId": p["key"].split("#")[0], "key": p["key"], "dayOfWeek": p["dayOfWeek"], "startTime": clock(p["startMinutes"]), "endTime": clock(p["endMinutes"]), "roomId": p["roomId"]}
            for p in run["placed"]
        ]
        fill = control + placed
        for label, standing in (("control", control), ("fill", fill)):
            row = {"exp": 3, "week": run["week"], "mode": run["mode"], "n": run["n"], "seed": run["seed"], "which": label, "laidByFill": len(placed), **ask_engine(doc, standing, 1, "FIXED", args.budget, "free")}
            emit(args, row)


def exp4(args: argparse.Namespace) -> None:
    """Core-guided release, with the contract as it is: ask with the rest standing (STAY); when the engine proves it impossible it names the placed lessons in
    the way (PLACED_LESSON_IN_THE_WAY: requirement, day, start); release exactly those (their places become free) and ask again, up to `--rounds` times and
    `--cap` released lessons. What moves is at most what was released: a cap on the moves that needs nothing added to the engine."""
    docs = load(Path(args.weeks_dir), [])
    for line in Path(args.dump).read_text().splitlines():
        run = json.loads(line)
        if not run["left"]:
            continue
        doc = docs[run["week"]]
        lessons = keyed(doc)
        gone = set(run["removed"])
        standing = [l for l in lessons if l["key"] not in gone]
        for p in run["placed"]:
            standing.append({"requirementId": p["key"].split("#")[0], "key": p["key"], "dayOfWeek": p["dayOfWeek"], "startTime": clock(p["startMinutes"]), "endTime": clock(p["endMinutes"]), "roomId": p["roomId"]})
        free = len(run["left"])
        released: list[tuple[str, int, str]] = []
        total_ms = 0
        for round_no in range(args.rounds + 1):
            held = [l for l in standing if (l["requirementId"], l["dayOfWeek"], l["startTime"][:5]) not in set(released)]
            row = ask_engine(doc, held, free + len(released), "STAY", args.budget, "free", reference=standing)
            total_ms += row["ms"]
            out = {"exp": 4, "week": run["week"], "mode": run["mode"], "n": run["n"], "seed": run["seed"], "left": [r for _k, r in run["left"]], "round": round_no, "released": len(released), "status": row["status"], "ms": row["ms"], "totalMs": total_ms, "load": row["load"]}
            if row["status"] in ("OPTIMAL", "FEASIBLE"):
                out["moved"] = row.get("moved", 0)  # of ALL the lessons that stood before the question (reference), those the answer does not hold at their place
                emit(args, out)
                break
            core = [(c["requirementId"], c["dayOfWeek"], c["startTime"][:5]) for c in (row.get("conflicts") or {}).get("core", [])]
            new = [c for c in core if c not in set(released)]
            out["core"] = len(core)
            if not new or len(released) + len(new) > args.cap:
                out["stopped"] = "NO_NEW_CORE" if not new else "CAP"
                emit(args, out)
                break
            emit(args, out)
            released.extend(new)


def exp5(args: argparse.Namespace) -> None:
    """The WHOLE question on the runs the fill left something over in: the engine is asked for every lesson that was taken out (not for what the fill left), with the
    witness's other lessons standing and none of the fill's own placements held. A way exists (the witness); the question is whether the engine finds it, and when."""
    docs = load(Path(args.weeks_dir), [])
    for line in Path(args.dump).read_text().splitlines():
        run = json.loads(line)
        if not run["left"]:
            continue
        doc = docs[run["week"]]
        lessons = keyed(doc)
        gone = set(run["removed"])
        standing = [l for l in lessons if l["key"] not in gone]
        for ask in args.ask.split(","):
            row = {"exp": 5, "week": run["week"], "mode": run["mode"], "n": run["n"], "seed": run["seed"], "left": [r for _k, r in run["left"]], "fillLaid": len(run["placed"]), **ask_engine(doc, standing, len(gone), ask, args.budget, "free")}
            emit(args, row)


def emit(args: argparse.Namespace, row: dict) -> None:
    print(json.dumps(row, separators=(",", ":")), flush=True)
    if args.out:
        with open(args.out, "a") as handle:
            handle.write(json.dumps(row, separators=(",", ":")) + "\n")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("exp", choices=["exp1", "exp2", "exp3", "exp4", "exp5"])
    parser.add_argument("weeks_dir")
    parser.add_argument("dump", nargs="?")
    parser.add_argument("--weeks", default="")
    parser.add_argument("--k", default="1,5,10,20")
    parser.add_argument("--modes", default="scatter,class")
    parser.add_argument("--seeds", default="1,2,3")
    parser.add_argument("--budget", type=float, default=20.0)
    parser.add_argument("--lunch", default="pinned", choices=["pinned", "free"])
    parser.add_argument("--ask", default="STAY,MOVE")
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--cap", type=int, default=30)
    parser.add_argument("--out", default="")
    args = parser.parse_args()
    {"exp1": exp1, "exp2": exp2, "exp3": exp3, "exp4": exp4, "exp5": exp5}[args.exp](args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
