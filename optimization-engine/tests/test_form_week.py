"""A week built on a school's form, read from a file that stays outside the repository (omgång 17, M11).

The form here is MADE UP, small and nothing like any school: the point is what the builder does with a form, and that it never takes a path inside the repository.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

_BENCH = Path(__file__).resolve().parents[1] / "benchmarks"
if str(_BENCH) not in sys.path:
    sys.path.insert(0, str(_BENCH))

import form_week as fw  # noqa: E402

#: Two years of two and three classes, a subject by class, a subject in groups, two subjects that rotate the halves of the classes, one term post, every other week.
MADE_UP = """
  skola | del | a | b | c | antal | summa | min | max
  S1 | klasser | 05 |  |  | "2" | "40" | 20 | 20
  S1 | klasser | 06 |  |  | "3" | "63" | 21 | 21
  S1 | poster_klass | 05 | ämne 1 | SV_SVA | "2" | "360" | 180 | 180
  S1 | poster_klass | 06 | ämne 1 | SV_SVA | "3" | "540" | 180 | 180
  S1 | poster_klass | 06 | ämne 2 | MA | "3" | "480" | 160 | 160
  S1 | poster_grupp | 05 | ämne 3 | IDH | "2" | "240" | 120 | 120
  S1 | poster_grupp | 05 | ämne 4 | SL | "4" | "240" | 60 | 60
  S1 | poster_grupp | 05 | ämne 5 | SL | "4" | "240" | 60 | 60
  S1 | poster_grupp | 06 | ämne 3 | IDH | "3" | "360" | 120 | 120
  S1 | poster_grupp | 06 | ämne 6 | M2 | "2" | "240" | 120 | 120
  S1 | poster_grupp | 06 | ämne 7 | NO | "3" | "120" | 40 | 40
  S1 | grupp_klasser | 06 | 02 |  | "3" | "63" | 21 | 21
  S1 | grupp_klasser | 06 | 03 |  | "2" | "42" | 21 | 21
  S1 | larare_per_post | 02 |  |  | "2" | ∅ | ∅ | ∅
  S1 | larare_per_post | 03 |  |  | "2" | ∅ | ∅ | ∅
  S1 | larare_per_post | 9+ |  |  | "2" | ∅ | ∅ | ∅
  S1 | delade_larare | 02 |  |  | "1" | ∅ | ∅ | ∅
  S1 | delade_larare | 04 |  |  | "1" | ∅ | ∅ | ∅
  S1 | block | 02 | 02 |  | "4" | "960" | 2 | 2
  S1 | sprakval | 05 | ämne 4 |  | "4" | "1" | 10 | 10
  S1 | sprakval | 05 | ämne 5 |  | "4" | "1" | 10 | 10
  S1 | terminsposter | 05 | termin | - | "8" | "480" | ∅ | ∅
  S1 | terminsposter | 06 | varannan vecka | - | "3" | "120" | ∅ | ∅
  S1 | rum | CLASSROOM | nej |  | "6" | "132" | 20 | 24
  S1 | rum | GYMNASIUM | nej |  | "2" | "48" | 24 | 24
  S1 | rum | typ 3 | nej |  | "1" | "24" | 24 | 24
  S1 | ramtid | 05–06 | 0 | 08:00–15:30 | "1" | "5" | ∅ | ∅
  S1 | lektionslangd | 060 | minuter per lektion |  | "20" | "10" | ∅ | ∅
  S1 | lektionslangd | 040 | minuter per lektion |  | "30" | "10" | ∅ | ∅
"""


def _week(seed: int = 1) -> dict:
    return fw.build(fw.read_form(fw.parse_rows(MADE_UP)), "made-up", seed)


def test_a_made_up_form_builds_a_valid_week_with_the_form_s_classes_and_posts():
    document = _week()
    year_request = document["yearRequest"]
    # Classes: the form's, and nothing the form does not say.
    assert len(year_request["groups"]) == 5
    # A post for every class post and every group post (the posts of one subject are as many as its groups).
    assert len(year_request["requirements"]) == 2 + 3 + 3 + 2 + 4 + 4 + 3 + 2 + 3
    assert all(r["teacherId"] is not None for r in year_request["requirements"])
    # The engine's own check ran: the week is a valid request, and the autumn's has no masks.
    assert not any("periods" in r for r in document["request"]["requirements"])


def test_the_same_form_and_seed_give_the_same_week_byte_for_byte_and_another_seed_another():
    assert json.dumps(_week(1), sort_keys=True) == json.dumps(_week(1), sort_keys=True)
    assert json.dumps(_week(1)["request"], sort_keys=True) != json.dumps(_week(2)["request"], sort_keys=True)


def test_the_rotation_of_two_half_group_subjects_is_blocks_of_two_posts_with_two_teachers_one_a_term():
    document = _week()
    requirements = document["yearRequest"]["requirements"]
    by_block: dict[str, list[dict]] = {}
    for requirement in requirements:
        if "blockId" in requirement:
            by_block.setdefault(requirement["blockId"], []).append(requirement)
    # Two classes, two terms: four blocks, each of two posts that run the same term and have two teachers.
    assert len(by_block) == 4
    for members in by_block.values():
        assert len(members) == 2
        assert members[0]["periods"] == members[1]["periods"]
        assert members[0]["teacherId"] != members[1]["teacherId"]
    # A half group is a group of its own, the same for both subjects, and the term posts alternate so that a half has each subject once, in different terms.
    halves = [r for r in requirements if r["minGradeLevel"] == 5 and r["studentGroupSize"] == 10]
    assert len(halves) == 8
    for group in {r["studentGroupId"] for r in halves}:
        masks = [tuple(r["periods"]) for r in halves if r["studentGroupId"] == group]
        assert sorted(masks) == [(False, True), (True, False)]


def test_posts_every_other_week_and_the_minutes_cut_into_lessons_the_school_uses():
    requirements = _week()["yearRequest"]["requirements"]
    every_other = [r for r in requirements if r.get("recurrence")]
    assert len(every_other) == 3
    assert {r["recurrence"] for r in every_other} == {"ODD_WEEKS", "EVEN_WEEKS"}
    # 180 minutes of one class post, cut into the lessons the school uses most among the exact splits: 3 x 60 (its length table has 40 and 60, and 60 is more of it).
    class_post = next(r for r in requirements if r["minGradeLevel"] == 5 and r["studentGroupSize"] == 20 and r["lessonsPerWeek"] * r["minutesPerLesson"] == 180)
    assert (class_post["lessonsPerWeek"], class_post["minutesPerLesson"]) == (3, 60)
    # Minutes no exact split of a length the school uses fills are cut into near-equal lessons of a multiple of five, the longest first.
    lessons, longest, lengths = fw.split_minutes(175, {40: 30})
    assert lengths is not None and lessons == len(lengths) == 4 and longest == lengths[0] == 45 and sum(lengths) == 175
    assert lengths == sorted(lengths, reverse=True) and all(x % 5 == 0 for x in lengths)
    # A length the school does use, that divides the minutes, is taken whole.
    assert fw.split_minutes(160, {40: 30}) == (4, 40, None)


def test_how_many_posts_each_teacher_has_is_the_form_s_table_and_the_heaviest_keep_to_the_ceiling():
    requirements = _week()["yearRequest"]["requirements"]
    per_teacher = sorted((sum(1 for r in requirements if r["teacherId"] == t) for t in {r["teacherId"] for r in requirements}), reverse=True)
    assert len(per_teacher) == 6
    assert per_teacher[-2:] == [2, 2]
    assert per_teacher[2:4] == [3, 3]
    assert sum(per_teacher) == len(requirements)


def test_a_specialist_room_type_is_asked_for_only_where_the_form_has_rooms_of_it():
    requirements = _week()["yearRequest"]["requirements"]
    # The form has two gymnasium rooms and no laboratory: Idrott asks for the gymnasium, Naturorienterande ämnen for no room type.
    by_subject = {}
    for requirement in requirements:
        by_subject.setdefault(requirement["subjectId"], set()).add(requirement.get("requiredRoomType"))
    assert {"GYMNASIUM"} in by_subject.values()
    assert "LABORATORY" not in {room for kinds in by_subject.values() for room in kinds}


def test_a_file_inside_the_repository_is_refused_and_so_is_a_form_of_two_schools():
    inside = Path(__file__).resolve()
    with pytest.raises(SystemExit):
        fw._outside_repository(inside, "the form file")
    with pytest.raises(SystemExit):
        fw._outside_repository(fw.REPOSITORY, "the output directory")
    outside = fw._outside_repository(Path("/tmp") / "form.txt", "the form file")
    assert outside.name == "form.txt"
    with pytest.raises(ValueError, match="one school"):
        fw.parse_rows(MADE_UP + '  S2 | klasser | 05 |  |  | "2" | "40" | 20 | 20\n')
