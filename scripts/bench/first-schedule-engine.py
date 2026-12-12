#!/usr/bin/env python3
"""M10 (b) och (c): motorn på det som påfyllningen (a) lämnade, och motorn på en vecka där en del av grundschemat hålls.

    ENGINE_ROOT=<träd>/optimization-engine <venv>/bin/python scripts/bench/first-schedule-engine.py hold <veckokatalog> <läggningskatalog>
        [--weeks a,b] [--rounds grade] [--fractions 0,0.25,0.5,0.75,0.9,laid] [--order laid|scatter] [--seeds 1] [--budget 540] [--mode clock|count] [--det-budget 4] [--out f.jsonl]
    ENGINE_ROOT=... <venv>/bin/python scripts/bench/first-schedule-engine.py ask <veckokatalog> <läggningskatalog> [--weeks a,b] [--rounds grade] [--max 80] [--budget 20] [--out f.jsonl]

`<veckokatalog>` kommer ur `first-schedule-export.py`, `<läggningskatalog>` ur `first-schedule-fill.ts --dump` (det påfyllningen lade från en tom vecka, i den ordning den lade det).

Flaggor som delas: `--rounds` är läggningens namn i `<läggningskatalog>` (`grade`, `grade-desc`, `group`, `school`, med `+c5` för läggningar från före E12, då påfyllningsskriptet efterliknade växlingstiden med `--changeover 5`).
`--fractions` för `hold` är en lista av: ett tal 0–1 (andel av veckans lektioner, i läggningens ordning eller utspridda med `--order scatter`), `laid` (allt som lades), `grade:N` (de årskurser som är N eller lägre),
`from:N` (N eller högre), `complete` (lektionerna i de poster som lades hela, de som fastnade släppta). `--source witness` håller korpusens vittne i stället för det som lades.

hold --held-as start (E13 b, V12): påfyllningens lektioner som START för motorn i stället för som lås: `startLessons` (requirementId, dag, start, slut; ingen sal, ingen lärare), alla posters hela krav kvar, och
  motorn håller varje lektion där den låg tills veckan visar att den inte kan stå kvar (`staged.py`, DEPLOYMENT §35.8). Det är vad *Årets grundschema som det är* skickar för lektioner som
  `Lås upp omgången` lämnat över (fill-release.service.ts). Samma flaggor som `hold` (`--fractions`, `--rounds`, `--budget`, `--mode`), samma mått: sekunderna till motorns första schema, eller
  TIMEOUT vid budgeten; raden säger `road: START`.
hold (b): *Håll resten*. Grundschemats lektioner hålls som LÅSTA lektioner, som tjänsten gör (`fixedLessons`: `preservedLessons` i `optimization-proxy.service.ts`, kravets antal
  minskat med dem, dag, start, slut och sal), och motorn lägger det som saknas. Utan nytt motorfält: det är det gatewayen redan skickar för en låst lektion. Hur stor del som hålls
  väljs med `--fractions` (andel av veckans lektioner): de första lagda i läggningens egen ordning (`--order laid`: årskurs för årskurs, som en skola lägger) eller slumpade ur det som lades
  (`--order scatter`: samma andel, utspridd; ett jämförelsetal), och `laid` är allt påfyllningen lade. Måttet är sekunderna till motorns FÖRSTA schema (`corpus_measure.py`:
  stoppar vid det första schema någon sökning hittar; fas 2 skulle bara spendera resten av budgeten), eller TIMEOUT vid budgeten (clock: 540 s som produktionen, med alla kärnor).
ask (c): *Fråga motorn* på det som blev över. Allt påfyllningen lade står stilla, de bricker som blev över är de fria, högst `--max` åt gången (taket 80), med tjänstens budget (20 s).
  Svaret är LAID (OPTIMAL eller FEASIBLE), IMPOSSIBLE (INFEASIBLE: bevisat omöjligt med resten stilla) eller UNDECIDED (TIMEOUT). TVÅ SÄTT ATT HÅLLA DET SOM STÅR, och de ger olika svar:
    `--held-as pins` (förval): `pinnedLessons`, E7b:s `STAY`, som tjänsten håller MOTORNS EGNA olåsta lektioner (`ask-pins.ts`). Motorn jämför fästena med varandra (och med ramtidens växlingstid)
        och namnger lektionerna som står i vägen (`inTheWay`).
    `--held-as locks`: `fixedLessons`, som tjänsten håller det en bricka lagt (*Ta in* skriver `isLocked: true`; `generatedMastersWhere` släpper låsta lektioner ur frågans fästen). Motorn jämför inte lås
        med varandra och namnger inga lektioner; beviset är en räkning av luckor. Det är DET HÄR som är Fråga motorn på en vecka lagd med brickor.

Lasten (`uptime`) skrivs vid varje rad. Skriptet läser korpusen och motorn och ändrar ingenting i `optimization-engine/`.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import random
import subprocess
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

ENGINE_ROOT = Path(os.environ.get("ENGINE_ROOT") or Path(__file__).resolve().parents[2] / "optimization-engine").resolve()
sys.path.insert(0, str(ENGINE_ROOT))
sys.path.insert(0, str(ENGINE_ROOT / "benchmarks"))
os.environ.setdefault("API_KEY", "benchmark-key-0000000000000000000000")
os.environ.setdefault("ALLOWED_ORIGINS", "http://localhost")

import corpus_measure  # noqa: E402
from app.config import Settings  # noqa: E402
from app.exceptions import InvalidScheduleInputError  # noqa: E402
from app.schemas.schedule import OptimizeScheduleRequest  # noqa: E402
from app.solver.scheduler_solver import SchedulerSolver  # noqa: E402


def _ask_module():
    """E7b:s frågebyggare (`ask-engine-corpus.py`): samma `question` och `ask_engine` som mätningen av *Fråga motorn* använde, importerade och inte kopierade."""
    path = Path(__file__).resolve().parent / "ask-engine-corpus.py"
    spec = importlib.util.spec_from_file_location("ask_engine_corpus", path)
    module = importlib.util.module_from_spec(spec)  # type: ignore[arg-type]
    spec.loader.exec_module(module)  # type: ignore[union-attr]
    return module


def uptime() -> str:
    return subprocess.run(["uptime"], capture_output=True, text=True).stdout.strip().split("load averages: ")[-1]


def minutes_of(clock_text: str) -> int:
    return int(clock_text[:2]) * 60 + int(clock_text[3:5])


def clock(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}:00"


def standing_of(laid: list[dict]) -> list[dict]:
    """Läggningens lektioner i den form `question` tar: kravet, dag, start och slut som klocka, sal."""
    return [
        {"requirementId": row["requirementId"], "dayOfWeek": row["dayOfWeek"], "startTime": clock(row["startMinutes"]), "endTime": clock(row["endMinutes"]), "roomId": row["roomId"]}
        for row in laid
    ]


def load_pairs(weeks_dir: Path, laid_dir: Path, only: list[str], rounds: str, *, witness_only: bool = False) -> list[tuple[str, dict, dict]]:
    """(name, week, what was laid). With `witness_only` a week with no läggning is read too (a week that has a witness, with nothing laid and nothing left)."""
    out = []
    for file in sorted(weeks_dir.glob("*.json")):
        name = file.stem
        if only and name not in only:
            continue
        dump = laid_dir / f"{name}.{rounds}.json"
        if not dump.exists():
            if witness_only:
                out.append((name, json.loads(file.read_text()), {"laid": [], "left": []}))
            continue
        out.append((name, json.loads(file.read_text()), json.loads(dump.read_text())))
    return out


def held_part(laid: list[dict], total: int, fraction: str, order: str, seed: int, stuck: frozenset[str] = frozenset()) -> list[dict]:
    """De lagda lektioner som hålls: `laid` är allt, annars en andel av VECKANS lektioner (ett tal mellan 0 och 1) tagen i läggningens ordning eller slumpad."""
    if fraction == "laid":
        return laid
    if fraction == "complete":
        # Posterna som lades HELA: det som hålls är de lektioner vars post inte har någon bricka kvar. Posterna med en bricka kvar (de som fastnade) släpps, med det de lade.
        return [row for row in laid if row["requirementId"] not in stuck]
    if fraction.startswith("from:"):
        # Hela årskurser från och med N och uppåt (när läggningen gått från den högsta årskursen).
        limit = int(fraction.split(":", 1)[1])
        return [row for row in laid if row.get("grade") is not None and row["grade"] >= limit]
    if fraction.startswith("grade:"):
        # Hela årskurser, de lägsta först: en skola som lägger år för år och sedan säger Håll resten.
        limit = int(fraction.split(":", 1)[1])
        return [row for row in laid if row.get("grade") is not None and row["grade"] <= limit]
    count = min(len(laid), round(float(fraction) * total))
    if order == "scatter":
        return random.Random(seed).sample(laid, count)
    return laid[:count]


def laid_of(doc: dict, dump: dict, source: str) -> list[dict]:
    """Det som kan hållas: det påfyllningen lade (`laid`, i läggningens ordning), eller korpusens VITTNE (`witness`: ett fullständigt schema som säkert går att fullborda), årskurs för årskurs."""
    if source == "laid":
        return dump["laid"]
    if not doc.get("witness"):
        return []
    grade_of = {requirement["id"]: requirement.get("minGradeLevel") for requirement in doc["request"]["requirements"]}
    rows = [
        {"requirementId": row["requirementId"], "dayOfWeek": row["dayOfWeek"], "startMinutes": minutes_of(row["startTime"]), "endMinutes": minutes_of(row["endTime"]), "roomId": row["roomId"], "grade": grade_of.get(row["requirementId"])}
        for row in doc["witness"]
    ]
    return sorted(rows, key=lambda row: (row["grade"] if row["grade"] is not None else 99, row["requirementId"], row["dayOfWeek"], row["startMinutes"]))


def hold(args: argparse.Namespace) -> None:
    ask = _ask_module()
    out = open(args.out, "w") if args.out else None
    for name, doc, dump in load_pairs(Path(args.weeks_dir), Path(args.laid_dir), [w for w in args.weeks.split(",") if w], args.rounds, witness_only=args.source == "witness"):
        total = sum(requirement["lessonsPerWeek"] for requirement in doc["request"]["requirements"])
        for fraction in args.fractions.split(","):
            for seed in range(1, args.seeds + 1):
                stuck = frozenset(key.split("#")[0] for key in dump["left"])
                held = held_part(laid_of(doc, dump, args.source), total, fraction, args.order, seed, stuck)
                as_start = getattr(args, "held_as", "fixed") == "start"
                # A start asks for the whole week: the lessons are where the engine begins, not what it need not lay.
                request_json = ask.question(doc, standing_of(held), "START" if as_start else "FIXED", "free")
                load = uptime()
                row: dict = {
                    "week": name, "view": doc["view"], "road": "START" if as_start else "HOLD", "rounds": args.rounds, "order": args.order, "source": args.source, "fraction": fraction, "seed": seed,
                    "lessons": total, "held": len(held), "free": total if as_start else total - len(held), "mode": args.mode, "budget": args.budget if args.mode == "clock" else None,
                    "detBudget": args.det_budget if args.mode == "count" else None, "load": load,
                }
                if len(held) == total and not as_start:
                    row.update({"status": "NOTHING_TO_LAY"})
                else:
                    try:
                        request = OptimizeScheduleRequest.model_validate(request_json)
                        result = corpus_measure.measure_request(request, mode=args.mode, budget=args.budget, deterministic_budget=args.det_budget, seed=seed)
                        row.update({key: result[key] for key in ("status", "conflictCodes", "firstScheduleSeconds", "firstScheduleDeterministic", "totalSeconds", "stages", "load") if key in result})
                        row["searches"] = [{key: search[key] for key in ("status", "seconds")} for search in result["searches"]]
                    except InvalidScheduleInputError as refusal:
                        row.update({"status": "REFUSED", "code": getattr(refusal, "code", None), "params": getattr(refusal, "params", None)})
                print(json.dumps(row), flush=True)
                if out:
                    out.write(json.dumps(row) + "\n")
                    out.flush()


def ask_request(doc: dict, laid: list[dict], asked_keys: list[str], held_as: str = "pins") -> dict:
    """Frågan som tjänsten ställer den (`ask-pins.ts`): det som står hålls (`held_as` "pins": `pinnedLessons`, E7b:s `STAY`; "locks": `fixedLessons`, som en låst lektion), de bricker som
    frågas om är de öppna platserna och allt annat saknar plats i frågan. Ett krav utan plats kvar skickas inte."""
    import copy

    if held_as == "locks":
        request = _ask_module().question(doc, standing_of(laid), "FIXED", "free")
        opened = Counter(key.split("#")[0] for key in asked_keys)
        request["requirements"] = [
            {**requirement, "lessonsPerWeek": opened[requirement["id"]]} for requirement in copy.deepcopy(doc["request"]["requirements"]) if opened.get(requirement["id"], 0) > 0
        ]
        return request
    request = copy.deepcopy(doc["request"])
    held_by: dict[str, list[dict]] = defaultdict(list)
    for lesson in standing_of(laid):
        held_by[lesson["requirementId"]].append(lesson)
    asked_by = Counter(key.split("#")[0] for key in asked_keys)
    kept = []
    for requirement in request["requirements"]:
        held = held_by.get(requirement["id"], [])
        opened = asked_by.get(requirement["id"], 0)
        places = len(held) + opened
        if places == 0:
            continue
        pins = [{"dayOfWeek": l["dayOfWeek"], "startTime": l["startTime"], "endTime": l["endTime"], **({"roomId": l["roomId"]} if l.get("roomId") else {})} for l in held]
        requirement["lessonsPerWeek"] = places
        # A post with nothing held has no pins at all: "nothing pinned is the field left out" (the engine refuses a list of nulls).
        if pins:
            requirement["pinnedLessons"] = pins + [None] * opened
        else:
            requirement.pop("pinnedLessons", None)
        kept.append(requirement)
    request["requirements"] = kept
    return request


OUTCOME = {"OPTIMAL": "LAID", "FEASIBLE": "LAID", "INFEASIBLE": "IMPOSSIBLE", "TIMEOUT": "UNDECIDED"}


def ask_left(args: argparse.Namespace) -> None:
    out = open(args.out, "w") if args.out else None
    for name, doc, dump in load_pairs(Path(args.weeks_dir), Path(args.laid_dir), [w for w in args.weeks.split(",") if w], args.rounds):
        left = dump["left"]
        if not left:
            print(json.dumps({"week": name, "road": "ASK", "left": 0, "status": "NOTHING_LEFT"}), flush=True)
            continue
        # De som blev över, högst `max` åt gången i den ordning påfyllningen lämnade dem; en omgång som lades läggs till det som står för nästa.
        laid = list(dump["laid"])
        remaining = list(left)
        step = 0
        while remaining and step < args.passes:
            step += 1
            asked = remaining[: args.max]
            request = OptimizeScheduleRequest.model_validate(ask_request(doc, laid, asked, args.held_as))
            solver = SchedulerSolver(Settings(SOLVER_MAX_TIME_SECONDS=args.budget, SOLVER_PROBE_SECONDS=0))  # type: ignore[call-arg]
            row: dict = {"week": name, "view": doc["view"], "road": "ASK", "pass": step, "left": len(remaining), "asked": len(asked), "held": len(laid), "heldAs": args.held_as, "budget": args.budget, "load": uptime()}
            started = time.perf_counter()
            try:
                response = solver.solve(request)
                row["status"] = str(response.status)
                row["outcome"] = OUTCOME.get(row["status"], row["status"])
                row["ms"] = round((time.perf_counter() - started) * 1000)
                row["laid"] = max(0, len(response.lessons) - len(laid)) if response.lessons else 0
                if response.conflicts is not None:
                    codes = Counter(d.code for d in response.conflicts.conflicts)
                    row["conflictCodes"] = dict(codes.most_common(4))
                    row["inTheWay"] = sum(n for c, n in codes.items() if c.startswith("PLACED_LESSON_IN_THE_WAY"))
            except InvalidScheduleInputError as refusal:
                row.update({"status": "REFUSED", "outcome": "REFUSED", "code": getattr(refusal, "code", None), "ms": round((time.perf_counter() - started) * 1000)})
            print(json.dumps(row), flush=True)
            if out:
                out.write(json.dumps(row) + "\n")
                out.flush()
            if row.get("outcome") != "LAID":
                break
            # Det motorn lade står nu (som efter Ta in): nästa omgång frågar om det som är kvar med allt i svaret stilla.
            laid = [
                {"requirementId": str(lesson.requirement_id), "dayOfWeek": lesson.day_of_week, "startMinutes": minutes_of(lesson.start_time), "endMinutes": minutes_of(lesson.end_time), "roomId": None if lesson.room_id is None else str(lesson.room_id)}
                for lesson in response.lessons
            ]
            remaining = remaining[len(asked):]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("hold", "ask"):
        p = sub.add_parser(name)
        p.add_argument("weeks_dir")
        p.add_argument("laid_dir")
        p.add_argument("--weeks", default="")
        p.add_argument("--rounds", default="grade")
        p.add_argument("--out", default="")
        if name == "hold":
            p.add_argument("--fractions", default="0,0.25,0.5,0.75,0.9,laid")
            p.add_argument("--order", choices=("laid", "scatter"), default="laid")
            p.add_argument("--source", choices=("laid", "witness"), default="laid")
            p.add_argument("--seeds", type=int, default=1)
            p.add_argument("--budget", type=float, default=540.0)
            p.add_argument("--mode", choices=("clock", "count"), default="clock")
            p.add_argument("--det-budget", type=float, default=4.0)
            p.add_argument("--held-as", choices=("fixed", "start"), default="fixed", help="what is held is fixedLessons (a lock, as the service sends one) or startLessons (the start Årets grundschema som det är sends)")
        else:
            p.add_argument("--max", type=int, default=80)
            p.add_argument("--held-as", choices=("pins", "locks"), default="pins", help="what stands is held as pinnedLessons (the machine's own lessons) or fixedLessons (what a brick laid)")
            p.add_argument("--passes", type=int, default=1)
            p.add_argument("--budget", type=float, default=20.0)
    args = parser.parse_args()
    started = time.time()
    hold(args) if args.command == "hold" else ask_left(args)
    print(f"# klart på {time.time() - started:.0f} s", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
