"""M14: scripts/bench/first-schedule-own.py, the weeks of "a teacher of their own for each group post" that the measurement runs.

Only the parts that are arithmetic are held here: which posts get a teacher of their own and in which order, what happens to the old teacher's closed times, that nothing else in the week moves, and
the rows' table. The runs in count mode that the script ends in are a measurement (DEPLOYMENT §35.24), not a test.
"""

from __future__ import annotations

import copy
import importlib.util
import json
from pathlib import Path
from uuid import uuid4

import pytest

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


def test_the_table_calls_the_columns_runs_when_the_seed_was_not_set(tmp_path, capsys) -> None:
    module = _module()
    for mode, column in (("clock", "run 1"), ("count", "seed 1")):
        path = tmp_path / f"{mode}.jsonl"
        path.write_text(json.dumps({"week": "w", "variant": "as-is", "seed": 1, "mode": mode, "status": "TIMEOUT"}))
        module.table(type("Args", (), {"rows": str(path)})())
        assert f"| {column} |" in capsys.readouterr().out, mode


def test_clock_mode_refuses_more_than_one_run_at_a_time_and_takes_one_by_default(tmp_path, capsys) -> None:
    module = _module()
    path = tmp_path / "w.json"
    path.write_text(json.dumps(_doc()))
    out = tmp_path / "rows.jsonl"
    # No variant and no seed leaves no job, so what is printed is only how many runs at a time would have been made.
    args = {"weeks": [str(path)], "variants": "as-is", "seeds": "", "budget": 540.0, "out": str(out)}

    with pytest.raises(SystemExit, match="--jobs 1"):
        module.run(type("Args", (), {**args, "mode": "clock", "jobs": 4})())
    module.run(type("Args", (), {**args, "mode": "clock", "jobs": None})())
    assert "0 runs, 1 at a time" in capsys.readouterr().out


def _two_years(year_8_lessons: int, year_9_lessons: int) -> dict:
    """Years 8 and 9, each with five classes and ten language groups, the year with more class lessons the tighter: 20 group posts in all."""
    classes_9 = [str(uuid4()) for _ in range(5)]
    first = wl._year(class_lessons=year_8_lessons, groups=[str(uuid4()) for _ in range(10)])
    second = wl._year(class_lessons=year_9_lessons, grade=9, classes=classes_9, groups=[str(uuid4()) for _ in range(10)], teacher_of_three=wl.SHARED_TEACHER)
    request = {
        **first,
        "requirements": [*first["requirements"], *second["requirements"]],
        "groups": [*first["groups"], *second["groups"]],
        "groupConflicts": [*first["groupConflicts"], *second["groupConflicts"]],
        "frameTimes": [*first["frameTimes"], *second["frameTimes"]],
    }
    return {"view": "year", "request": request}


def _given_a_teacher(doc: dict, variant: str) -> list[str]:
    """The ids of the posts a variant gave a teacher of their own, in the order the week lists them."""
    module = _module()
    request, _ = module.variant_request(doc, variant)
    was = {r["id"]: r["teacherId"] for r in _normal(doc["request"])["requirements"]}
    return [r["id"] for r in request["requirements"] if r["teacherId"] != was[r["id"]]]


@pytest.mark.parametrize(("year_8", "year_9", "tighter", "other"), [(27, 25, 8, 9), (25, 27, 9, 8)])
def test_the_tightest_year_is_given_its_teachers_first_and_by_post_id_inside_a_year(year_8: int, year_9: int, tighter: int, other: int) -> None:
    module = _module()
    doc = _two_years(year_8, year_9)
    request = module.OptimizeScheduleRequest.model_validate(doc["request"])
    assert [load.year for load in module.tight_loads(request)] == [tighter, other]
    homes = {group["id"] for group in doc["request"]["groups"]}
    posts = [r for r in doc["request"]["requirements"] if r["studentGroupId"] not in homes]
    in_order = [r["id"] for grade in (tighter, other) for r in sorted((r for r in posts if r["minGradeLevel"] == grade), key=lambda r: r["id"])]
    assert len(in_order) == 20

    # 25, 40, 65 and 100 % of 20 posts: 5, 8, 13 and 20, always the first ones of the same order, so each share holds the one before it.
    assert module.SHARES == (25, 40, 65, 100)  # the shares DEPLOYMENT §35.24 and the manual name
    for share, count in ((25, 5), (40, 8), (65, 13), (100, 20)):
        given = _given_a_teacher(doc, f"own{share}-drop")
        assert set(given) == set(in_order[:count]), f"own{share}"
        _, what = module.variant_request(doc, f"own{share}-drop")
        assert what["postsWithATeacherOfTheirOwn"] == count and what["eligiblePosts"] == 20


def test_a_count_that_ran_into_its_deadline_is_an_error_and_not_a_week_with_fewer_tight_years(monkeypatch, tmp_path) -> None:
    module = _module()
    doc = _two_years(27, 25)
    request = module.OptimizeScheduleRequest.model_validate(doc["request"])
    assert len(module.eligible_in_order(request)) == 20

    monkeypatch.setattr(module.SchedulerSolver, "WEEK_LOAD_SECONDS", 0.0)  # a count that has no time: the years it never reached have no row

    with pytest.raises(module.WeekLoadCut):
        module.tight_loads(request)
    path = tmp_path / "week.json"
    path.write_text(json.dumps(doc))
    row = module.one((str(path), "w", "own100-drop", 1, 1.0, "count"))
    assert row["status"] == "ERROR" and "deadline" in row["error"] and "postsWithATeacherOfTheirOwn" not in row


def test_the_table_warns_when_the_runs_of_a_week_did_not_start_from_the_same_posts(tmp_path, capsys) -> None:
    module = _module()
    own = {"week": "w", "variant": "own100-drop", "status": "TIMEOUT", "postsWithATeacherOfTheirOwnShare": 0.3}
    same = [{**own, "seed": 1, "eligiblePosts": 20}, {**own, "seed": 2, "eligiblePosts": 20}]
    differ = [{**own, "seed": 1, "eligiblePosts": 20}, {**own, "seed": 2, "eligiblePosts": 10}]
    for name, rows in (("same", same), ("differ", differ)):
        path = tmp_path / f"{name}.jsonl"
        path.write_text("\n".join(json.dumps(row) for row in rows))
        module.table(type("Args", (), {"rows": str(path)})())
    out = capsys.readouterr().out
    assert out.count("WARNING") == 1 and "eligiblePosts [10, 20]" in out


def test_the_lists_proposal_gives_a_teacher_to_every_shared_group_post_but_the_one_that_keeps_it() -> None:
    module = _module()
    doc = _two_years(27, 25)
    request = module.OptimizeScheduleRequest.model_validate(doc["request"])
    homes = {group["id"] for group in doc["request"]["groups"]}
    shared = [r for r in doc["request"]["requirements"] if r["teacherId"] == wl.SHARED_TEACHER and r["studentGroupId"] not in homes]
    assert len(shared) == 6, "three groups of each year are one person's, across the two years"

    given = _given_a_teacher(doc, "listed-drop")

    assert len(given) == 5 and set(given) < {r["id"] for r in shared}, "one of the six keeps the teacher, who then has nothing else"
    _, what = module.variant_request(doc, "listed-drop")
    assert what["postsWithATeacherOfTheirOwn"] == 5 and what["eligiblePosts"] == 20
    assert len(module.eligible_in_order(request)) == 20


def _sharing(doc: dict, variant: str) -> set[frozenset[str]]:
    """Which posts are one person's, in the week a variant makes: the sets of two or more post ids, whoever the person is."""
    module = _module()
    request, _ = module.variant_request(doc, variant)
    by_teacher: dict[str, set[str]] = {}
    for r in request["requirements"]:
        by_teacher.setdefault(r["teacherId"], set()).add(r["id"])
    return {frozenset(ids) for ids in by_teacher.values() if len(ids) > 1}


def test_the_lists_proposal_is_the_full_reliefs_week_up_to_who_the_teachers_are() -> None:
    doc = _two_years(27, 25)

    # §35.25 reads the runs of the two against each other on this: the same posts are one person's in both, so only the names differ.
    assert _sharing(doc, "listed-drop") == _sharing(doc, "own100-drop")
    assert _given_a_teacher(doc, "listed-drop") != _given_a_teacher(doc, "own100-drop"), "while they do not give a new teacher to the same posts"
