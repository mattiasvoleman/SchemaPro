"""The week the repo holds for `db:seed-provskola` (prisma/provskola-vecka.json) is the generator's own, with its names (M12).

The file is made by `scripts/bench/first-schedule-export.py --compact`; this holds it to the generator, so that a change of the corpus is seen here and not as a school
that is no longer the week M10 and M12 measured. When it fails after a change of `school_corpus.py` on purpose, make the file again:

    ENGINE_ROOT=optimization-engine optimization-engine/.venv/bin/python scripts/bench/first-schedule-export.py \
        --compact prisma/provskola-vecka.json n30-g10-m0-s1-t5-y0.0.0.3.10.10-h

and run `npx jest src/demo-school/provskola.spec.ts`, which holds the file to the rows a school is made of.
"""

from __future__ import annotations

import importlib.util
import json
import re
import sys
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[2]
WEEK = "n30-g10-m0-s1-t5-y0.0.0.3.10.10-h"
FIXTURE = REPO / "prisma" / "provskola-vecka.json"

_BENCH = REPO / "optimization-engine" / "benchmarks"
if str(_BENCH) not in sys.path:
    sys.path.insert(0, str(_BENCH))


def _exporter():
    spec = importlib.util.spec_from_file_location("first_schedule_export", REPO / "scripts" / "bench" / "first-schedule-export.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def made(tmp_path_factory: pytest.TempPathFactory) -> dict:
    out = tmp_path_factory.mktemp("week")
    exporter = _exporter()
    exporter.export_week(WEEK, out)
    return json.loads((out / f"{WEEK}.json").read_text())


def test_the_committed_week_is_what_the_generator_makes(made: dict) -> None:
    committed = json.loads(FIXTURE.read_text())
    assert committed == _exporter().compact(made)


def test_every_pupil_is_counted_and_every_id_the_week_uses_has_a_label(made: dict) -> None:
    assert sum(made["cohortSizes"]) == 660
    assert len(made["cohortSizes"]) == len(made["cohorts"])
    used = set(re.findall(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", json.dumps(made["request"])))
    missing = used - set(made["labels"]) - {made["request"]["requestId"], made["request"]["academicYearId"]}
    assert not missing


def test_a_pupil_list_has_one_class_and_the_pairs_are_the_lists_pairs(made: dict) -> None:
    classes = {group["id"] for group in made["request"]["groups"]}
    assert all(len(classes & set(cohort)) == 1 for cohort in made["cohorts"])
    pairs = {tuple(sorted(pair)) for cohort in made["cohorts"] for pair in ((a, b) for a in cohort for b in cohort if a < b)}
    assert len(pairs) == len(made["request"]["groupConflicts"]) == 4154


def test_the_committed_file_names_no_school_a_kommun_or_a_person() -> None:
    text = FIXTURE.read_text()
    assert "@" not in text
    assert all(label.split("-")[0] in {"subject", "group", "room", "constraint", "teacher", "req", "year", "request", "block"} for label in json.loads(text)["labels"].values())
