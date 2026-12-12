"""A week built on a school's form, read from a file that stays outside the repository (omgång 17, M11).

The form here is MADE UP, small and nothing like any school: the point is what the builder does with a form, and that it never takes a path inside the repository.
"""

from __future__ import annotations

import json
import os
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
  S1 | klasser | 05 |  |  | "2" | "36" | 18 | 18
  S1 | klasser | 06 |  |  | "3" | "63" | 21 | 21
  S1 | poster_klass | 05 | ämne 1 | SV_SVA | "2" | "360" | 180 | 180
  S1 | poster_klass | 06 | ämne 1 | SV_SVA | "3" | "540" | 180 | 180
  S1 | poster_klass | 06 | ämne 2 | MA | "3" | "480" | 160 | 160
  S1 | poster_grupp | 05 | ämne 3 | IDH | "2" | "240" | 120 | 120
  S1 | poster_grupp | 05 | ämne 4 | SL | "4" | "220" | 55 | 55
  S1 | poster_grupp | 05 | ämne 5 | SL | "4" | "220" | 55 | 55
  S1 | poster_grupp | 06 | ämne 3 | IDH | "3" | "360" | 120 | 120
  S1 | poster_grupp | 06 | ämne 6 | M2 | "3" | "360" | 120 | 120
  S1 | poster_grupp | 06 | ämne 7 | NO | "3" | "120" | 40 | 40
  S1 | grupp_klasser | 06 | 02 |  | "3" | "63" | 21 | 21
  S1 | grupp_klasser | 06 | 03 |  | "2" | "42" | 21 | 21
  S1 | larare_per_post | 02 |  |  | "2" | ∅ | ∅ | ∅
  S1 | larare_per_post | 03 |  |  | "2" | ∅ | ∅ | ∅
  S1 | larare_per_post | 9+ |  |  | "2" | ∅ | ∅ | ∅
  S1 | delade_larare | 02 |  |  | "1" | ∅ | ∅ | ∅
  S1 | delade_larare | 04 |  |  | "1" | ∅ | ∅ | ∅
  S1 | block | 02 | 02 |  | "4" | "960" | 2 | 2
  S1 | sprakval | 05 | ämne 4 |  | "4" | "1" | 9 | 9
  S1 | sprakval | 05 | ämne 5 |  | "4" | "1" | 9 | 9
  S1 | terminsposter | 05 | termin | - | "8" | "440" | ∅ | ∅
  S1 | terminsposter | 06 | varannan vecka | - | "3" | "120" | ∅ | ∅
  S1 | rum | CLASSROOM | nej |  | "6" | "132" | 20 | 24
  S1 | rum | GYMNASIUM | nej |  | "2" | "48" | 24 | 24
  S1 | rum | typ 3 | nej |  | "1" | "28" | 28 | 28
  S1 | ramtid | 05–06 | 0 | 08:00–15:30 | "1" | "5" | ∅ | ∅
  S1 | lektionslangd | 060 | minuter per lektion |  | "20" | "10" | ∅ | ∅
  S1 | lektionslangd | 040 | minuter per lektion |  | "30" | "10" | ∅ | ∅
"""


def _week(seed: int = 1) -> dict:
    # A few swaps only: the engine's check costs a fraction of a second each, and the made-up form is not made to pass it.
    return fw.build(fw.read_form(fw.parse_rows(MADE_UP)), "made-up", seed, engine_steps=3)


def test_a_made_up_form_builds_a_valid_week_with_the_form_s_classes_and_posts():
    document = _week()
    year_request = document["yearRequest"]
    # Classes: the form's, and nothing the form does not say.
    assert len(year_request["groups"]) == 5
    # A post for every class post and every group post (the posts of one subject are as many as its groups).
    assert len(year_request["requirements"]) == 2 + 3 + 3 + 2 + 4 + 4 + 3 + 3 + 3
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
    halves = [r for r in requirements if r["minGradeLevel"] == 5 and r["studentGroupSize"] == 9]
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
    class_post = next(r for r in requirements if r["minGradeLevel"] == 5 and r["studentGroupSize"] == 18 and r["lessonsPerWeek"] * r["minutesPerLesson"] == 180)
    assert (class_post["lessonsPerWeek"], class_post["minutesPerLesson"]) == (3, 60)
    # Minutes no exact split of a length the school uses fills are cut into lessons of the length it uses most, to a multiple of five: 165 is four lessons of 40.
    assert fw.split_minutes(165, {40: 30}) == (4, 40)
    # A length the school does use, that divides the minutes, is taken whole.
    assert fw.split_minutes(160, {40: 30}) == (4, 40)
    # A post has one length: no week of this builder carries a list of lengths.
    assert not any("lessonLengths" in r for r in requirements)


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


def test_the_places_of_the_rooms_of_a_row_are_the_form_s_smallest_and_largest_in_the_proportion_that_makes_its_total():
    rooms = [r for r in _week()["yearRequest"]["rooms"] if r["type"] == "CLASSROOM"]
    # Six rooms of 20 to 24 places that hold 132 in all: three of 24 and three of 20, not six of 22 (the largest group would then fit none).
    assert sorted(r["capacity"] for r in rooms) == [20, 20, 20, 24, 24, 24]


def test_the_arrangement_of_the_teachers_is_asked_of_the_engine_s_first_check_and_the_outcome_is_written_down():
    document = _week()
    lines = [line for line in document["assumptions"] if line.startswith("engine's first check")]
    assert len(lines) == 1 and "swaps" in lines[0]
    # The made-up form's blocks cannot all be placed, which the engine finds in the second it is given: that is a proof it does find, and counts for one minute.
    assert document["engineGap"] == 1


#: Nothing in it makes the engine say no at once.
LIGHT = """
  skola | del | a | b | c | antal | summa | min | max
  S1 | klasser | 05 |  |  | "2" | "36" | 18 | 18
  S1 | klasser | 06 |  |  | "3" | "63" | 21 | 21
  S1 | poster_klass | 05 | ämne 1 | SV_SVA | "2" | "360" | 180 | 180
  S1 | poster_klass | 06 | ämne 1 | SV_SVA | "3" | "540" | 180 | 180
  S1 | poster_klass | 06 | ämne 2 | MA | "3" | "480" | 160 | 160
  S1 | poster_grupp | 05 | ämne 3 | IDH | "2" | "240" | 120 | 120
  S1 | poster_grupp | 06 | ämne 3 | IDH | "3" | "360" | 120 | 120
  S1 | grupp_klasser | 06 | 02 |  | "3" | "63" | 21 | 21
  S1 | larare_per_post | 02 |  |  | "4" | ∅ | ∅ | ∅
  S1 | larare_per_post | 03 |  |  | "2" | ∅ | ∅ | ∅
  S1 | rum | CLASSROOM | nej |  | "6" | "132" | 20 | 24
  S1 | rum | GYMNASIUM | nej |  | "2" | "48" | 24 | 24
  S1 | ramtid | 05–06 | 0 | 08:00–15:30 | "1" | "5" | ∅ | ∅
  S1 | lektionslangd | 060 | minuter per lektion |  | "20" | "10" | ∅ | ∅
  S1 | lektionslangd | 040 | minuter per lektion |  | "30" | "10" | ∅ | ∅
"""
#: The same with a subject of one class that takes more minutes than a week of the frame has: the engine's first check finds the year's demand over its frame.
OVER_THE_FRAME = LIGHT.replace('S1 | poster_klass | 06 | ämne 2 | MA | "3" | "480" | 160 | 160', 'S1 | poster_klass | 06 | ämne 2 | MA | "3" | "6600" | 2200 | 2200')


def _built(text: str) -> "fw.Builder":
    builder = fw.Builder(fw.read_form(fw.parse_rows(text)), 1)
    builder.build_groups_and_posts()
    builder.mark_terms_and_blocks()
    builder.assign_teachers()
    return builder


def test_the_engine_s_first_check_is_0_for_a_week_it_does_not_refuse_and_the_minutes_over_for_a_year_that_needs_more_than_its_frame():
    assert _built(LIGHT)._engine_gap("light") == (0, "")
    gap, _grades = _built(OVER_THE_FRAME)._engine_gap("over")
    # More than the one minute any other proof counts for: the minutes the year's lessons need over the minutes its frame has.
    assert gap > 1


def _stub_gaps(builder, gaps):
    """The engine's check answers `gaps` in turn, and the last for ever; the number of times it was asked is kept."""
    asked = []

    def gap(_name):
        asked.append(1)
        return gaps[min(len(asked) - 1, len(gaps) - 1)], ""

    builder._engine_gap = gap
    return asked


def test_the_swaps_go_on_while_the_engine_refuses_and_stop_when_it_does_not_and_the_gap_left_is_given_back():
    builder = _built(LIGHT)
    asked = _stub_gaps(builder, [3, 2, 1, 0])
    assert builder.refine_with_engine("light", steps=50) == 0
    # The first question is the start; each swap that brings the gap down is kept; at 0 it stops, with no swap beyond it.
    assert len(asked) == 4
    assert any("gap 3 -> 0 minutes after 3 swaps" in line for line in builder.assumptions)


def test_it_stops_at_the_steps_given_and_says_how_much_gap_is_left():
    builder = _built(LIGHT)
    asked = _stub_gaps(builder, [5])
    assert builder.refine_with_engine("light", steps=4) == 5
    assert len(asked) <= 5
    assert any("gap 5 -> 5 minutes after 4 swaps" in line for line in builder.assumptions)


def test_a_swap_that_makes_the_gap_worse_is_undone():
    builder = _built(LIGHT)
    before = {post.key: post.teacher for post in builder.posts}
    # The start is 4, and every swap is judged worse: no teacher has changed posts.
    _stub_gaps(builder, [4, 9])
    assert builder.refine_with_engine("light", steps=6) == 4
    assert {post.key: post.teacher for post in builder.posts} == before


def _post(key: str, group: str, classes: set[int], minutes: int, block: str | None = None) -> "fw.Post":
    return fw.Post(key=key, year=5, label="x", code="MA", group=group, minutes=minutes, kind="group", classes_of_group=frozenset(classes), size=10, block=block)


def test_the_score_of_an_arrangement_is_the_distance_to_the_form_s_parallel_groups_and_a_fifth_of_every_minute_over_the_ceiling():
    builder = fw.Builder(fw.read_form(fw.parse_rows(LIGHT)), 1)
    # Teacher 0 has two groups that share class 1 (two parallel groups), teacher 1 has none.
    sharing = {0: [_post("a", "g1", {1}, 100), _post("b", "g2", {1, 2}, 100)], 1: [_post("c", "g3", {3}, 100)]}
    assert builder._score(sharing, [2, 0]) == 0
    assert builder._score(sharing, [0, 0]) == 2
    assert builder._score(sharing, [1, 1]) == 2
    over = {0: [_post("a", "g1", {1}, 1000), _post("b", "g2", {2}, 600)], 1: [_post("c", "g3", {3}, 100)]}
    # 1600 minutes is 200 over the ceiling of 1400, a fifth of it is 40.
    assert fw.TEACHER_MINUTES_CEILING == 1400
    assert builder._score(over, [0, 0]) == 40


def test_the_improvement_moves_posts_off_a_teacher_over_the_ceiling_and_leaves_the_posts_of_a_block_where_they_are():
    builder = fw.Builder(fw.read_form(fw.parse_rows(LIGHT)), 1)
    import random

    def arrangement(block: str | None):
        return {
            0: [_post("a", "g1", {1}, 600, block), _post("b", "g2", {2}, 600, block), _post("c", "g3", {3}, 600, block)],
            1: [_post("d", "g4", {4}, 100), _post("e", "g5", {5}, 100), _post("f", "g6", {6}, 100)],
        }

    loose = arrangement(None)
    assert builder._score(loose, [0, 0]) == 80
    builder._improve(loose, [0, 0], random.Random(1), steps=400)
    assert builder._score(loose, [0, 0]) == 0
    assert all(builder._load(posts) <= fw.TEACHER_MINUTES_CEILING for posts in loose.values())
    # A post of a block is not swapped (two posts of one block never share a teacher, and a swap is not made to prove it).
    fixed = arrangement("block")
    builder._improve(fixed, [0, 0], random.Random(1), steps=400)
    assert [post.key for post in fixed[0]] == ["a", "b", "c"]


def _argv(monkeypatch, *args: str) -> None:
    monkeypatch.setattr(sys, "argv", ["form_week.py", *args])


def _form_file(tmp_path: Path, text: str = LIGHT) -> Path:
    path = tmp_path / "private" / "form.txt"
    path.parent.mkdir(exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def test_a_week_the_engine_still_refuses_after_the_swaps_is_not_written_unless_it_is_allowed(tmp_path, monkeypatch, capsys):
    form = _form_file(tmp_path, OVER_THE_FRAME)
    out = tmp_path / "out"
    _argv(monkeypatch, str(form), str(out), "--steps", "2")
    assert fw.main() == 1
    assert not out.exists()
    refused = capsys.readouterr().err
    assert "nothing is written" in refused and "minutes over" in refused
    _argv(monkeypatch, str(form), str(out), "--steps", "2", "--allow-gap")
    assert fw.main() == 0
    assert json.loads((out / "form-week.json").read_text())["engineGap"] > 1
    # A week written over a gap says so on the terminal, with the minutes the year needs over its frame.
    warned = capsys.readouterr().err
    assert "WARNING" in warned and "minutes over" in warned


def test_a_week_the_engine_does_not_refuse_is_written_with_its_gap_at_zero(tmp_path, monkeypatch):
    out = tmp_path / "out"
    _argv(monkeypatch, str(_form_file(tmp_path)), str(out), "--steps", "2", "--name", "light")
    assert fw.main() == 0
    assert json.loads((out / "light.json").read_text())["engineGap"] == 0


def _checkout(path: Path, *, worktree: bool = False) -> Path:
    path.mkdir(parents=True)
    if worktree:
        (path / ".git").write_text("gitdir: /elsewhere/.git/worktrees/x\n")
    else:
        (path / ".git").mkdir()
    return path


def test_a_path_in_the_repository_is_refused_and_a_path_outside_every_checkout_is_not(tmp_path, monkeypatch):
    inside = Path(__file__).resolve()
    with pytest.raises(SystemExit):
        fw._outside_repository(inside, "the form file")
    with pytest.raises(SystemExit):
        fw._outside_repository(fw.REPOSITORY, "the output directory")
    outside = fw._outside_repository(tmp_path / "form.txt", "the form file")
    assert outside.name == "form.txt"
    # A directory that does not exist yet, in one that does and is nobody's checkout.
    assert fw._outside_repository(tmp_path / "a" / "b" / "c", "the output directory") == (tmp_path / "a" / "b" / "c").resolve()


@pytest.mark.parametrize("worktree", [False, True], ids=["a clone", "a worktree, whose .git is a file"])
def test_any_git_checkout_is_refused_the_main_one_and_the_siblings_too(tmp_path, worktree):
    other = _checkout(tmp_path / "other-checkout", worktree=worktree)
    with pytest.raises(SystemExit):
        fw._outside_repository(other / "docs" / "week", "the output directory")
    with pytest.raises(SystemExit):
        fw._outside_repository(other / "form.txt", "the form file")


def test_a_way_out_and_back_in_by_dot_dot_is_the_same_directory(tmp_path):
    other = _checkout(tmp_path / "other-checkout")
    (tmp_path / "elsewhere").mkdir()
    with pytest.raises(SystemExit):
        fw._outside_repository(tmp_path / "elsewhere" / ".." / "other-checkout" / "week", "the output directory")


def test_a_symbolic_link_into_a_checkout_is_followed_to_where_it_goes(tmp_path):
    other = _checkout(tmp_path / "other-checkout")
    (tmp_path / "link").symlink_to(other, target_is_directory=True)
    with pytest.raises(SystemExit):
        fw._outside_repository(tmp_path / "link" / "week", "the output directory")
    # A link inside a checkout that leads out is a way out, and the week lands outside.
    outside = tmp_path / "outside"
    outside.mkdir()
    (other / "way-out").symlink_to(outside, target_is_directory=True)
    assert fw._outside_repository(other / "way-out" / "week", "the output directory") == (outside / "week").resolve()


def test_the_same_directory_in_other_letters_is_the_repository_where_the_disk_does_not_tell_them_apart(tmp_path, monkeypatch):
    repository = tmp_path / "Repository"
    repository.mkdir()
    shouted = tmp_path / "REPOSITORY"
    if not shouted.exists():
        pytest.skip("this disk tells capital letters from small ones: there is no other spelling of the directory")
    # The repository here has no .git, so that only the comparison of the directories themselves can tell.
    monkeypatch.setattr(fw, "REPOSITORY", repository)
    with pytest.raises(SystemExit):
        fw._outside_repository(shouted / "week", "the output directory")


@pytest.mark.parametrize("name", ["../x", "a/b", "..", ".", "", "a\\b", "/abs"])
def test_the_name_is_a_plain_file_name(tmp_path, monkeypatch, name):
    _argv(monkeypatch, str(_form_file(tmp_path)), str(tmp_path / "out"), "--name", name)
    with pytest.raises(SystemExit) as stop:
        fw.main()
    assert stop.value.code == 2
    assert not (tmp_path / "out").exists()


def test_a_symbolic_link_in_the_place_of_the_week_is_not_written_through(tmp_path, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    target = tmp_path / "elsewhere.json"
    target.write_text("kept")
    (out / "form-week.json").symlink_to(target)
    _argv(monkeypatch, str(_form_file(tmp_path)), str(out), "--steps", "2")
    with pytest.raises(SystemExit, match="symbolic link"):
        fw.main()
    assert target.read_text() == "kept"


def test_two_schools_in_one_form_are_refused():
    with pytest.raises(ValueError, match="one school"):
        fw.parse_rows(MADE_UP + '  S2 | klasser | 05 |  |  | "2" | "44" | 22 | 22\n')


def test_a_proof_of_another_kind_is_not_called_a_minute_over(tmp_path, monkeypatch, capsys):
    # The made-up form's blocks cannot all be placed: the engine's proof is not a demand over a frame, and counts for 1.
    assert fw._gap_words(1) == "a proof of another kind than a demand over a frame"
    assert fw._gap_words(270) == "270 minutes over"
    _argv(monkeypatch, str(_form_file(tmp_path, MADE_UP)), str(tmp_path / "out"), "--steps", "1")
    assert fw.main() == 1
    assert "proof of another kind" in capsys.readouterr().err


def test_a_hard_link_in_the_place_of_the_week_is_replaced_and_not_written_through(tmp_path, monkeypatch):
    out = tmp_path / "out"
    out.mkdir()
    elsewhere = tmp_path / "elsewhere.json"
    elsewhere.write_text("kept")
    os.link(elsewhere, out / "form-week.json")
    _argv(monkeypatch, str(_form_file(tmp_path)), str(out), "--steps", "2")
    assert fw.main() == 0
    assert elsewhere.read_text() == "kept"
    assert json.loads((out / "form-week.json").read_text())["engineGap"] == 0
    assert list(out.glob(".*.part")) == []


@pytest.mark.parametrize(("flags", "steps"), [(["--steps", "7"], 7), ([], 400)])
def test_the_steps_asked_for_are_the_steps_the_build_is_given(tmp_path, monkeypatch, flags, steps):
    seen = {}

    def fake_build(_form, _name, _seed, engine_steps=400):
        seen["steps"] = engine_steps
        return {"engineGap": 0, "view": "autumn", "lessonCount": 0, "request": {"requirements": [], "groupConflicts": []}, "assumptions": []}

    monkeypatch.setattr(fw, "build", fake_build)
    _argv(monkeypatch, str(_form_file(tmp_path)), str(tmp_path / "out"), *flags)
    assert fw.main() == 0
    assert seen["steps"] == steps


def test_the_improvement_of_the_teachers_is_part_of_assigning_them():
    def distance(document):
        line = next(line for line in document["assumptions"] if line.startswith("teachers"))
        return int(line.split("distance ")[1].split(" ")[0])

    # The best of the first arrangements of the made-up form is 11 from the form's table of teachers, and the swaps of the improvement bring it to 7: with the improvement unplugged, it is 11.
    assert distance(_week(1)) <= 8


@pytest.mark.parametrize(("worse", "kept"), [(True, False), (False, True)], ids=["a worse table is undone", "a better table is kept"])
def test_a_swap_the_engine_judges_alike_is_kept_only_when_the_teachers_table_does_not_get_worse(monkeypatch, worse, kept):
    builder = _built(LIGHT)
    before = {post.key: post.teacher for post in builder.posts}
    _stub_gaps(builder, [5])
    counter = iter(range(10_000))
    monkeypatch.setattr(builder, "_score", lambda _posts_of, _target: next(counter) * (1 if worse else -1))
    builder.refine_with_engine("light", steps=8)
    assert ({post.key: post.teacher for post in builder.posts} != before) is kept
