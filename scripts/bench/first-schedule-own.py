#!/usr/bin/env python3
"""M14: Frigör tid skarpare. Hjälper en egen lärare för varje gruppost i de trånga årskurserna, och är det lärarna eller deras stängda tider som gör det?

    ENGINE_ROOT=<träd>/optimization-engine <venv>/bin/python scripts/bench/first-schedule-own.py plan <veckofil>...
    ENGINE_ROOT=<träd>/optimization-engine <venv>/bin/python scripts/bench/first-schedule-own.py run  <veckofil>... [--variants a,b] [--seeds 1,2,3] [--mode count|clock]
        [--budget 60] [--jobs N] --out raderna.jsonl
    ENGINE_ROOT=<träd>/optimization-engine <venv>/bin/python scripts/bench/first-schedule-own.py table raderna.jsonl

En `<veckofil>` är en vecka ur `first-schedule-export.py` (eller `optimization-engine/benchmarks/form_week.py`, för en vecka byggd på en skolas form som ligger utanför repot): en JSON
med `request`. Skriptet läser veckorna och motorn och ändrar ingenting i `optimization-engine/`.

VAD DET SVARAR PÅ (omgång 19, M14, efter M13, DEPLOYMENT §35.16). M13 lade en vecka en gång, på gränsen av tiden, när varje gruppost i de trånga årskurserna fick en egen lärare, och
inte M10:s vecka. Den körningen tog också bort lärarnas stängda tider (en ny lärare har ingen), den gjordes en gång, i klocktid på en belastad dator. Här mäts det om, så att svaret
inte hänger på det:

  * **Räkneläge** (`--mode count`, förval; `corpus_measure`, mode `count`): en tråd, ett fast frö, och en budget i CP-SAT:s DETERMINISTISKA tid (operationer som räknas, inte sekunder; `--budget`
    är då deterministiska sekunder per sökning). Talet är detsamma på varje dator och vid varje last, så belastningen avgör ingenting. Sekunderna skrivs ändå, och lasten, som övre gränser.
  * **Klocktid** (`--mode clock`): alla kärnor, som produktionen, och `--budget` är klocksekunder (540 som produktionen). En körning använder hela datorn, så `--jobs` är 1; sekunderna och lasten
    skrivs vid varje rad, och ett TIMEOUT på en belastad dator bevisar inget om en ledig. Behövs för de två stora veckorna: i räkneläge kostade en sökning av dem timmar (se DEPLOYMENT §35.24).
  * **Flera körningar**: i räkneläge är ett frö (`--seeds`) ett kast med sökningens tärning. I klockläge sätts inte CP-SAT:s frö, så fröna är bara nummer på upprepningar, och det som skiljer dem är den
    parallella sökningen själv. Varje variant körs en gång per nummer, och svaret är hur många körningar som lade en vecka. `run` hoppar över en (vecka, variant, frö, läge, budget) som redan står
    i utfilen, så en ny upprepning behöver ett nytt nummer.
  * **Stängda tider åtskilda från lärarna**: varje variant med egna lärare finns i två skepnader, `keep` (den nya läraren får den gamla lärarens stängda tider, så att det enda som
    skiljer är att lärarens poster inte längre delar lärare) och `drop` (som M13: den nya läraren har inga). `keep` kopierar bara `constraints` (de stängda tiderna), inte lärarnycklade `teacherWorkRules` eller `teacherDayLimits`, så på en vecka
    som har sådana är påståendet inte hela sanningen. Dessutom `open`: veckan som den är men utan en enda stängd tid, för att se om
    de är hindret ensamma.
  * **Hur många poster**: den andel av de trånga årskursernas gruppostar som får en egen lärare är 25, 40, 65 och 100 % (`own25` … `own100`), i den trängsta årskursens ordning först, och
    inom en årskurs efter post-id; skriptet skriver ut vilken andel av ALLA veckans poster det blev. En mindre andel samlas därför i den trängsta årskursen i stället för att spridas över
    de trånga.
  * **Listans förslag** (omgång 20, T1, DEPLOYMENT §35.25): `listed-keep` och `listed-drop` ger en egen lärare (ledaren och medläraren) åt just de poster som produktens lista markerar, ur motorns
    `app/solver/own_teachers.shared_posts` per trång årskurs: den i undervisningsgrupper som skulle behöva en annan för att ingen ska dela lärare med en annan post, i någon årskurs, i en vecka där båda går.

En post räknas som en gruppost när den inte står på en klass (`student_group_id` är en undervisningsgrupp), har en lärare och inte har en lärare per lektion (`lesson_teacher_ids`): som
`first-schedule-free.py own --only every`, vars `keep` det här är utan avdraget. Den nya lärarens id är `uuid5(gammalt id, postens id)`, så att ingen verklig lärare rörs och varje körning av
samma vecka gör samma id.

En vecka som inte ligger i repot (M11:s) får bara skriva vidare andelar och utfall: raderna och `plan` skriver också antal poster och lärare, och de ska stanna i den privata mappen.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import copy
import json
import multiprocessing
import os
import resource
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
from app.solver.own_teachers import shared_posts  # noqa: E402
from app.solver.scheduler_solver import SchedulerSolver, _weeks_and_requests  # noqa: E402

SHARES = (25, 40, 65, 100)
VARIANTS = ["as-is", "open"] + [f"own{share}-{closed}" for share in SHARES for closed in ("keep", "drop")] + ["listed-keep", "listed-drop"]


def uptime() -> str:
    return subprocess.run(["uptime"], capture_output=True, text=True).stdout.strip().split("load averages: ")[-1]


def week_name(path: str) -> str:
    return Path(path).stem


class WeekLoadCut(RuntimeError):
    """The engine's count of the tight years ran into its deadline (`WEEK_LOAD_SECONDS`, four seconds a week)."""


def tight_loads(request: OptimizeScheduleRequest) -> list:
    """The tight years' loads, the tightest first, as the engine's first check reads them (`first-schedule-free.py`).

    The count stops at its deadline and returns the years it reached, without a word (`week_loads`: "what is not proved is not said"). On a loaded machine that would
    drop the later years, and with them their posts, from a variant that is then labelled own100 and is something less. It is an error here and not a week with fewer tight years.
    """
    solver = SchedulerSolver(Settings(SOLVER_MAX_TIME_SECONDS=60, SOLVER_PROBE_SECONDS=0))
    solver.check_week(request)  # builds the grid the week load reads
    loads: list = []
    for _, week in solver._solved_weeks(_weeks_and_requests(request)):
        cut: list[bool] = []
        loads.extend(solver._week_loads(week, cut=cut))
        if cut:
            raise WeekLoadCut("the count of the tight years ran into its deadline: a tight year, and its posts, may be missing; run again when the machine is quieter")
    return sorted(loads, key=lambda load: -load.load)


def eligible_in_order(request: OptimizeScheduleRequest) -> list:
    """The group posts of the tight years that can be given a teacher of their own, the tightest year first and by post id inside a year."""
    homes = {group.id for group in request.groups}
    by_id = {r.id: r for r in request.requirements}
    seen: set = set()
    ordered = []
    for load in tight_loads(request):
        year = sorted(
            (rid for rid in load.requirement_ids if rid not in seen),
            key=str,
        )
        for rid in year:
            seen.add(rid)
            r = by_id[rid]
            if r.student_group_id not in homes and r.teacher_id is not None and r.lesson_teacher_ids is None:
                ordered.append(rid)
    return ordered


def variant_request(doc: dict, variant: str) -> tuple[dict, dict]:
    """The week's request document for `variant`, and what was changed, as shares."""
    base = copy.deepcopy(doc["request"])
    what: dict = {"variant": variant}
    if variant == "as-is":
        return base, what
    if variant == "open":
        what["closedTimesRemoved"] = len(base.get("constraints") or [])
        base["constraints"] = []
        return base, what
    listed = variant.startswith("listed-")
    assert listed or variant.startswith("own"), variant
    request = OptimizeScheduleRequest.model_validate(base)
    ordered = eligible_in_order(request)
    by_id = {r.id: r for r in request.requirements}
    if listed:
        closed = variant.split("-")[1]
        homes = {group.id for group in request.groups}
        years = [load.year for load in tight_loads(request)]
        weeks = [{r.id for r in week.requirements} for _, week in _weeks_and_requests(request)]
        # In the order the gateway sends a school's posts, by their own ids: which of several as small sets is marked follows the order.
        in_order = sorted(request.requirements, key=lambda r: str(r.id))
        chosen = {rid for found in shared_posts(in_order, list(dict.fromkeys(years)), homes, weeks).values() for rid in found.needing}
    else:
        share, closed = variant[3:].split("-")
        chosen = set(ordered[: round(len(ordered) * int(share) / 100)])

    def fresh(teacher: uuid.UUID, rid: uuid.UUID) -> uuid.UUID:
        return uuid.UUID(int=uuid.uuid5(teacher, str(rid)).int, version=4)

    new_teacher = {rid: fresh(by_id[rid].teacher_id, rid) for rid in chosen}
    # The list's "a teacher of its own" is every teacher of the post; a share is the lead alone, as M13 and M14 ran it.
    new_co = {rid: fresh(by_id[rid].co_teacher_id, rid) for rid in chosen if listed and by_id[rid].co_teacher_id is not None}
    gave = [
        r.model_copy(update={"teacher_id": new_teacher[r.id], **({"co_teacher_id": new_co[r.id]} if r.id in new_co else {})}) if r.id in chosen else r
        for r in request.requirements
    ]
    relaxed = json.loads(request.model_copy(update={"requirements": gave}).model_dump_json(by_alias=True, exclude_none=True))
    constraints = list(relaxed.get("constraints") or [])
    copies = 0
    if closed == "keep":
        old_of = {str(new_teacher[rid]): str(by_id[rid].teacher_id) for rid in chosen}
        old_of.update({str(new_co[rid]): str(by_id[rid].co_teacher_id) for rid in new_co})
        closed_of: dict[str, list[dict]] = {}
        for c in constraints:
            if c.get("resourceKind") == "TEACHER":
                closed_of.setdefault(str(c["resourceId"]), []).append(c)
        for new_id, old_id in sorted(old_of.items()):
            for c in closed_of.get(old_id, []):
                copies += 1
                constraints.append({**c, "id": str(uuid.UUID(int=uuid.uuid5(uuid.UUID(new_id), str(c["id"])).int, version=4)), "resourceId": new_id})
    relaxed["constraints"] = constraints
    what.update({
        "eligiblePosts": len(ordered),
        "postsWithATeacherOfTheirOwn": len(chosen),
        "postsWithATeacherOfTheirOwnShare": round(len(chosen) / len(request.requirements), 4),
        "closedTimesCopied": copies if closed == "keep" else 0,
        "closedTimesOfTheOldTeachersKept": closed == "keep",
    })
    return relaxed, what


def one(job: tuple[str, str, str, int, float, str]) -> dict:
    """One run: a week, a variant, a seed, in count or clock mode. A fresh process for each (the pool never reuses one), so that the memory goes back."""
    path, name, variant, seed, budget, mode = job
    doc = json.loads(Path(path).read_text())
    started = time.monotonic()
    row: dict = {"week": name, "variant": variant, "seed": seed, "mode": mode, "budget": budget, "loadAtStart": uptime()}
    try:
        request_doc, what = variant_request(doc, variant)
        row.update(what)
        request = OptimizeScheduleRequest.model_validate(request_doc)
        if mode == "count":
            result = corpus_measure.measure_request(request, mode="count", deterministic_budget=budget, seed=seed)
        else:
            result = corpus_measure.measure_request(request, mode="clock", budget=budget, deterministic_budget=4.0, seed=seed)
        # `stages` (the engine's own seconds in each step) and `searches` (each CP-SAT search's status, seconds and deterministic seconds) say which search laid the week, and when.
        row.update({key: result[key] for key in ("status", "conflictCodes", "firstScheduleDeterministic", "deterministicSeconds", "firstScheduleSeconds", "totalSeconds", "stages", "searches") if key in result})
    except WeekLoadCut as cut:  # not an answer of the week: the variant was not built
        row.update({"status": "ERROR", "error": str(cut)})
    except Exception as failure:  # a week the engine refuses is an answer too
        row.update({"status": "REFUSED", "error": f"{type(failure).__name__}: {failure}"[:300]})
    row["wallSeconds"] = round(time.monotonic() - started, 1)
    row["loadAtEnd"] = uptime()
    row["maxRssMB"] = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024 * 1024 if sys.platform == "darwin" else 1024))  # bytes on macOS, KiB on Linux
    return row


def plan(args: argparse.Namespace) -> None:
    for path in args.weeks:
        doc = json.loads(Path(path).read_text())
        request = OptimizeScheduleRequest.model_validate(doc["request"])
        loads = tight_loads(request)
        ordered = eligible_in_order(request)
        print(json.dumps({
            "week": week_name(path),
            "posts": len(request.requirements),
            "teachers": len({r.teacher_id for r in request.requirements if r.teacher_id is not None}),
            "closedTimes": len(doc["request"].get("constraints") or []),
            "tightYears": len(loads),
            "eligiblePosts": len(ordered),
            "eligibleShareOfPosts": round(len(ordered) / len(request.requirements), 4),
            "shareOfPostsAt": {f"own{s}": round(round(len(ordered) * s / 100) / len(request.requirements), 4) for s in SHARES},
        }))


def run(args: argparse.Namespace) -> None:
    workers = args.jobs if args.jobs is not None else (1 if args.mode == "clock" else 4)
    if args.mode == "clock" and workers != 1:
        sys.exit("--mode clock uses every core for each run: --jobs 1")
    variants = [v for v in args.variants.split(",") if v] or VARIANTS
    seeds = [int(s) for s in args.seeds.split(",") if s]
    out = Path(args.out)
    done = set()
    if out.exists():
        for line in out.read_text().splitlines():
            if line.strip():
                r = json.loads(line)
                done.add((r["week"], r["variant"], r["seed"], r.get("mode", "count"), r.get("budget", r.get("budgetDeterministic"))))
    jobs = []
    for path in args.weeks:
        name = week_name(path)
        has_closed_times = bool(json.loads(Path(path).read_text())["request"].get("constraints"))
        for seed in seeds:
            for variant in variants:
                # Without a single closed time `keep`, `drop` and `open` are one and the same week: only `drop` is run, and `open` is not.
                if not has_closed_times and (variant == "open" or variant.endswith("-keep")):
                    continue
                if (name, variant, seed, args.mode, args.budget) not in done:
                    jobs.append((path, name, variant, seed, args.budget, args.mode))
    unit = "deterministic seconds a search" if args.mode == "count" else "clock seconds"
    print(f"{len(jobs)} runs, {workers} at a time, {args.mode} mode, budget {args.budget} {unit}; load {uptime()}", flush=True)
    context = multiprocessing.get_context("spawn")
    with concurrent.futures.ProcessPoolExecutor(max_workers=workers, mp_context=context, max_tasks_per_child=1) as pool, out.open("a") as sink:
        futures = [pool.submit(one, job) for job in jobs]
        for future in concurrent.futures.as_completed(futures):
            row = future.result()
            sink.write(json.dumps(row) + "\n")
            sink.flush()
            work = row.get("firstScheduleDeterministic") if row["mode"] == "count" else row.get("firstScheduleSeconds")
            print(f"{row['week']} {row['variant']} seed {row['seed']}: {row.get('status')} {work} ({row['wallSeconds']} s, {row['maxRssMB']} MB, load {row['loadAtEnd']})", flush=True)


def table(args: argparse.Namespace) -> None:
    rows = [json.loads(line) for line in Path(args.rows).read_text().splitlines() if line.strip()]
    for week in sorted({r["week"] for r in rows}):
        mine = [r for r in rows if r["week"] == week]
        seeds = sorted({r["seed"] for r in mine})
        print(f"\n{week}\n")
        # The posts a variant gives a teacher come from the engine's count of the tight years, which stops at a deadline and at a pricing step it could not prove (a second each) and says nothing of
        # what it did not reach, so on a loaded machine it can give fewer years. WeekLoadCut catches the deadline; this catches the rest: every run of a week must have started from the same posts.
        eligible = sorted({r["eligiblePosts"] for r in mine if "eligiblePosts" in r})
        if len(eligible) > 1:
            print(f"WARNING: the runs did not start from the same posts (eligiblePosts {eligible}); the count of the tight years depended on the load, and the shares below are not one share\n")
        # In clock mode the number is only the number of a repeat (CP-SAT's seed is not set), so it is not called a seed.
        column = "run" if all(r.get("mode") == "clock" for r in mine) else "seed"
        print("| variant | posts with their own teacher | " + " | ".join(f"{column} {s}" for s in seeds) + " | laid |")
        print("|---|---|" + "---|" * (len(seeds) + 1))
        for variant in [v for v in VARIANTS if any(r["variant"] == v for r in mine)]:
            cells, laid, total = [], 0, 0
            share = ""
            for s in seeds:
                found = [r for r in mine if r["variant"] == variant and r["seed"] == s]
                if not found:
                    cells.append("")
                    continue
                r = found[0]
                total += 1
                share = f"{round(100 * r['postsWithATeacherOfTheirOwnShare'])} %" if "postsWithATeacherOfTheirOwnShare" in r else ""
                if r.get("status") == "FIRST_SCHEDULE":
                    laid += 1
                    cells.append(f"{r['firstScheduleDeterministic'] if r.get('mode', 'count') == 'count' else r['firstScheduleSeconds']}")
                else:
                    cells.append({"TIMEOUT": "–", "INFEASIBLE": "omöjlig"}.get(str(r.get("status")), str(r.get("status"))))
            print(f"| {variant} | {share} | " + " | ".join(cells) + f" | {laid} of {total} |")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    one_plan = sub.add_parser("plan")
    one_plan.add_argument("weeks", nargs="+")
    one_plan.set_defaults(handler=plan)
    one_run = sub.add_parser("run")
    one_run.add_argument("weeks", nargs="+")
    one_run.add_argument("--variants", default="", help=f"a comma list of {', '.join(VARIANTS)}; all by default")
    one_run.add_argument("--seeds", default="1,2,3")
    one_run.add_argument("--mode", choices=("count", "clock"), default="count")
    one_run.add_argument("--budget", type=float, default=60.0, help="count: deterministic seconds a search may use; clock: seconds on the clock (540 is production's)")
    one_run.add_argument("--jobs", type=int, default=None, help="runs at a time; 4 in count mode, 1 (the only value allowed) in clock mode")
    one_run.add_argument("--out", required=True)
    one_run.set_defaults(handler=run)
    one_table = sub.add_parser("table")
    one_table.add_argument("rows")
    one_table.set_defaults(handler=table)
    args = parser.parse_args()
    args.handler(args)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
