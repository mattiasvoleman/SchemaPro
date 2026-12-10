#!/usr/bin/env python3
"""M10: korpusens veckor som JSON för vägarna till ett första grundschema (`first-schedule-fill.ts`, `first-schedule-engine.py`).

    ENGINE_ROOT=<träd>/optimization-engine <venv>/bin/python scripts/bench/first-schedule-export.py <ut-katalog> [vecka ...]

Skillnaden mot `fill-corpus-export.py` (E7a): där är veckan ett FULLSTÄNDIGT schema (ett vittne) med lektioner borttagna. Här är den en TOM vecka, som en
skolas grundschema är innan någon lagt något: begäran som motorn tar den, grupperna och elevernas listor över dem, och inga lektioner. Veckor med
terminer (`periods`) skrivs som HÖSTTERMINENS vecka: de poster som löper hösten (och året runt), och masken borttagen. Det är veckan motorn lägger för
en period, och veckan brädet visar för ett datum i terminen; vårens vecka är samma form med de andra termposterna. Utan det skulle en postens
höstlektioner och en annan posts vårlektioner räknas som samtidiga, som de aldrig är.

Namnen är korpusens (`school_corpus.py`: `sweep`, `gate`, `cliff`). Utan namn skrivs standardveckorna (DEFAULT_WEEKS).

Dokumentet har samma form som `fill-corpus-export.py` (`name`, `request`, `lessons`, `lunches`, `cohorts`) så att `worldOfWeek` i `fill-corpus.ts` läser det,
med tre tillägg: `view` ("year" eller "autumn"), `lessonCount` (lektioner att lägga) och `witness` (korpusens vittne om veckan har ett, annars null:
vittnets lektioner med de salar motorn delade ut, för (b) när veckan är en av klippveckorna).
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ENGINE_ROOT = Path(os.environ.get("ENGINE_ROOT") or Path(__file__).resolve().parents[2] / "optimization-engine").resolve()
sys.path.insert(0, str(ENGINE_ROOT))
sys.path.insert(0, str(ENGINE_ROOT / "benchmarks"))
os.environ.setdefault("API_KEY", "benchmark-key-0000000000000000000000")
os.environ.setdefault("ALLOWED_ORIGINS", "http://localhost")

import school_corpus  # noqa: E402

#: Veckorna M10 mäter: skolans form (tio ämnen i grupper, halvgrupper, terminer) i tre storlekar, hela skolan (868 lektioner) och de tre korpusveckor
#: utan terminer som E7a/E7b mätte på (207 och 270 lektioner, med vittnen).
DEFAULT_WEEKS = (
    "n9-g6-m0-s1",
    "n9-g10-m0-s1",
    "n9-g10-m0-s1-t5-h",
    "n12-g10-m0-s1",
    "n18-g3-m0-s1",
    "n24-g0-m0-s1",
    "n30-g10-m0-s1-t5-y0.0.0.3.10.10-h",
)


def shape_named(name: str):
    for profile in ("sweep", "gate", "cliff"):
        for shape in school_corpus.profile(profile):
            if shape.name() == name:
                return shape
    raise SystemExit(f"ingen vecka heter {name} i sweep, gate eller cliff")


def autumn_view(request: dict) -> tuple[dict, str]:
    """Höstterminens vecka: poster som löper period 0 (eller alla), utan masker. Ger (begäran, "autumn"|"year")."""
    if not any(requirement.get("periods") for requirement in request["requirements"]):
        return request, "year"
    kept = []
    for requirement in request["requirements"]:
        mask = requirement.get("periods")
        if mask is not None and not mask[0]:
            continue
        kept.append({key: value for key, value in requirement.items() if key != "periods"})
    return {**request, "requirements": kept}, "autumn"


def witness_of(name: str, request_plain: dict) -> list[dict] | None:
    """Vittnets lektioner med motorns salar, om veckan är en klippvecka vars begäran är den vittnet hittades för; annars null."""
    import cliff_weeks
    from app.config import Settings
    from app.solver.scheduler_solver import SchedulerSolver

    witnesses = cliff_weeks.load_witnesses()
    if name not in witnesses:
        return None
    week = cliff_weeks.week_of(name)
    if cliff_weeks.request_digest(week.request) != witnesses[name]["requestDigest"]:
        return None
    request = cliff_weeks.witness_request(week, witnesses[name])
    response = SchedulerSolver(Settings(SOLVER_MAX_TIME_SECONDS=60, SOLVER_PROBE_SECONDS=0)).solve(request)  # type: ignore[call-arg]
    if response.status not in ("OPTIMAL", "FEASIBLE") or cliff_weeks.room_faults(request, response.lessons):
        return None
    return [
        {
            "requirementId": str(lesson.requirement_id),
            "roomId": None if lesson.room_id is None else str(lesson.room_id),
            "dayOfWeek": lesson.day_of_week,
            "startTime": lesson.start_time,
            "endTime": lesson.end_time,
        }
        for lesson in response.lessons
    ]


def export_week(name: str, out_dir: Path) -> str:
    shape = shape_named(name)
    week = school_corpus.build_week(shape)
    plain = week.request.model_dump(mode="json", by_alias=True, exclude_none=True)
    for requirement in plain["requirements"]:
        requirement.pop("pinnedLessons", None)
    request, view = autumn_view(plain)
    lessons = sum(requirement["lessonsPerWeek"] for requirement in request["requirements"])
    document = {
        "name": name,
        "view": view,
        "corpusVersion": school_corpus.CORPUS_VERSION,
        "lessonCount": lessons,
        "request": request,
        "lessons": [],
        "lunches": [],
        "cohorts": [sorted(str(group) for group in cohort) for cohort in week.cohorts],
        "witness": witness_of(name, plain) if view == "year" else None,
    }
    (out_dir / f"{name}.json").write_text(json.dumps(document, separators=(",", ":")))
    return f"{view}, {len(request['requirements'])} poster, {lessons} lektioner, {len(request['groupConflicts'])} gruppar, vittne {'ja' if document['witness'] else 'nej'}"


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    out_dir = Path(sys.argv[1])
    out_dir.mkdir(parents=True, exist_ok=True)
    for name in sys.argv[2:] or DEFAULT_WEEKS:
        print(f"{name:40s} {export_week(name, out_dir)}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
