"""M14: scripts/bench/first-schedule-own.py, the weeks of "a teacher of their own for each group post" that the measurement runs.

Only the parts that are arithmetic are held here: which posts get a teacher of their own and in which order, what happens to the old teacher's closed times, that nothing else in the week moves, and
the rows' table. The runs in count mode that the script ends in are a measurement (DEPLOYMENT §35.22), not a test.
"""

from __future__ import annotations

import copy
import importlib.util
import json
from pathlib import Path
from uuid import uuid4

from tests import test_week_load as wl

REPO = Path(__file__).resolve().parents[2]


def _module():
    spec = importlib.util.spec_from_file_location("first_schedule_own", REPO / "scripts" / "bench" / "first-schedule-own.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _closed(teacher: str, day: int) -> dict[str, object]:
    return {"id": str(uuid4()), "resourceKind": "TEACHER", "resourceId": teacher, "dayOfWeek": day, "startTime": "14:00:00", "endTime": "15:30:00", "kind": "UNAVAILABLE"}


def _doc(*, closed: bool = True) -> dict:
    """Year 8 at 95 % of its frame: five classes and five language groups, three of them one teacher's, who is closed two afternoons."""
    extra = {"constraints": [_closed(wl.SHARED_TEACHER, 1), _closed(wl.SHARED_TEACHER, 3)]} if closed else None
    return {"view": "year", "request": wl._year(class_lessons=27, extra=extra)}


def _normal(request: dict) -> dict:
    """The request as the engine reads it: through the model, which fills the defaults (a relaxed week is written out that way)."""
    module = _module()
    return json.loads(module.OptimizeScheduleRequest.model_validate(request).model_dump_json(by_alias=True, exclude_none=True))


def _group_posts(request: dict) -> list[dict]:
    homes = {group["id"] for group in request["groups"]}
    return [r for r in request["requirements"] if r["studentGroupId"] not in homes]


def test_the_group_posts_of_the_tight_year_are_the_ones_that_can_be_given_a_teacher() -> None:
    module = _module()
    doc = _doc()
    request = module.OptimizeScheduleRequest.model_validate(doc["request"])

    ordered = module.eligible_in_order(request)

    # The five language groups' posts: a class's own post is on a home group and is not one.
    assert {str(rid) for rid in ordered} == {r["id"] for r in _group_posts(doc["request"])}
    assert len(ordered) == 5


def test_a_share_of_the_posts_gets_new_teachers_and_nothing_else_in_the_week_moves() -> None:
    module = _module()
    doc = _doc()
    before = copy.deepcopy(doc)

    request, what = module.variant_request(doc, "own40-drop")

    assert doc == before  # the week it was asked of is left alone
    assert what["eligiblePosts"] == 5 and what["postsWithATeacherOfTheirOwn"] == 2  # round(5 x 0.4)
    assert what["postsWithATeacherOfTheirOwnShare"] == round(2 / 10, 4)
    was_all = _normal(doc["request"])
    changed = [after for after, was in zip(request["requirements"], was_all["requirements"]) if after["teacherId"] != was["teacherId"]]
    assert len(changed) == 2
    # Each changed post has a teacher that is no one else's in the week, and everything else in the post is as it was.
    teachers = [r["teacherId"] for r in request["requirements"]]
    assert all(teachers.count(r["teacherId"]) == 1 for r in changed)
    for after, was in zip(request["requirements"], was_all["requirements"]):
        assert {**after, "teacherId": None} == {**was, "teacherId": None}
    assert {key: value for key, value in request.items() if key not in ("requirements", "constraints")} == {key: value for key, value in was_all.items() if key not in ("requirements", "constraints")}


def test_the_new_teachers_are_the_same_in_every_run_and_never_a_real_one() -> None:
    module = _module()
    doc = _doc()

    first, _ = module.variant_request(doc, "own100-keep")
    second, _ = module.variant_request(doc, "own100-drop")

    real = {r["teacherId"] for r in doc["request"]["requirements"]}
    new = {r["teacherId"] for r in first["requirements"] if r["studentGroupId"] not in {g["id"] for g in doc["request"]["groups"]}}
    assert len(new) == 5 and not new & real
    assert new == {r["teacherId"] for r in second["requirements"] if r["studentGroupId"] not in {g["id"] for g in doc["request"]["groups"]}}


def test_keep_gives_a_new_teacher_the_old_ones_closed_times_and_drop_gives_none() -> None:
    module = _module()
    doc = _doc()
    old = doc["request"]["constraints"]

    kept, what_kept = module.variant_request(doc, "own100-keep")
    dropped, what_dropped = module.variant_request(doc, "own100-drop")

    # Three of the five group posts are the shared teacher's, and that teacher is closed two afternoons: six copies.
    assert what_kept["closedTimesCopied"] == 6 and what_kept["closedTimesOfTheOldTeachersKept"] is True
    assert what_dropped["closedTimesCopied"] == 0 and what_dropped["closedTimesOfTheOldTeachersKept"] is False
    assert dropped["constraints"] == old
    assert kept["constraints"][: len(old)] == old and len(kept["constraints"]) == len(old) + 6
    copies = kept["constraints"][len(old):]
    new_teachers = {r["teacherId"] for r in kept["requirements"]} - {r["teacherId"] for r in doc["request"]["requirements"]}
    assert {c["resourceId"] for c in copies} <= new_teachers
    assert all((c["dayOfWeek"], c["startTime"], c["endTime"], c["kind"], c["resourceKind"]) in {(1, "14:00:00", "15:30:00", "UNAVAILABLE", "TEACHER"), (3, "14:00:00", "15:30:00", "UNAVAILABLE", "TEACHER")} for c in copies)
    assert len({c["id"] for c in kept["constraints"]}) == len(kept["constraints"])  # no id twice
    # The old teacher is still closed, in both.
    assert all(c in kept["constraints"] for c in old)


def test_open_takes_every_closed_time_and_changes_no_post_and_as_is_changes_nothing() -> None:
    module = _module()
    doc = _doc()

    opened, what = module.variant_request(doc, "open")
    same, nothing = module.variant_request(doc, "as-is")

    assert opened["constraints"] == [] and what["closedTimesRemoved"] == 2
    assert opened["requirements"] == doc["request"]["requirements"]
    assert same == doc["request"] and nothing == {"variant": "as-is"}  # as it is: not even the model's defaults added


def test_the_variants_validate_as_requests_the_engine_takes() -> None:
    module = _module()
    doc = _doc()

    for variant in module.VARIANTS:
        request_doc, _ = module.variant_request(doc, variant)
        module.OptimizeScheduleRequest.model_validate(request_doc)


def test_the_table_counts_the_seeds_that_laid_the_week_and_writes_the_work_of_each(tmp_path, capsys) -> None:
    module = _module()
    rows = [
        {"week": "w", "variant": "as-is", "seed": 1, "status": "TIMEOUT"},
        {"week": "w", "variant": "as-is", "seed": 2, "status": "TIMEOUT"},
        {"week": "w", "variant": "own100-keep", "seed": 1, "status": "FIRST_SCHEDULE", "firstScheduleDeterministic": 12.5, "postsWithATeacherOfTheirOwnShare": 0.3311},
        {"week": "w", "variant": "own100-keep", "seed": 2, "status": "INFEASIBLE", "postsWithATeacherOfTheirOwnShare": 0.3311},
    ]
    path = tmp_path / "rows.jsonl"
    path.write_text("\n".join(json.dumps(row) for row in rows))

    module.table(type("Args", (), {"rows": str(path)})())

    out = capsys.readouterr().out
    assert "| as-is |  | – | – | 0 of 2 |" in out
    assert "| own100-keep | 33 % | 12.5 | omöjlig | 1 of 2 |" in out
