"""`verified` in benchmarks/m8_paths.py (M8): what it says, and that it can say no.

The design note stands on one word: a road's result is `verified` when the engine itself accepts the
whole week with EVERY lesson pinned where the road laid it. test_m8_paths.py only ever asks for
`verified is True`, so a `_verify` that always answered yes, one that pinned nothing, or one that
left a lesson free would have passed every test there. These hold the three halves of the word:

  * the request `_verify` hands the engine pins every lesson of every requirement, once, where it was laid;
  * a schedule with two of a class's lessons at one time is NOT verified (the engine says no, and the
    script carries it);
  * a schedule with a lesson missing or laid twice is refused before the engine is asked.
"""

from __future__ import annotations

import sys
import types
from collections import Counter
from itertools import combinations
from pathlib import Path

import pytest

_BENCH = Path(__file__).resolve().parents[1] / "benchmarks"
if str(_BENCH) not in sys.path:
    sys.path.insert(0, str(_BENCH))

import m8_paths as paths  # noqa: E402
from school_corpus import SchoolShape, build_week  # noqa: E402

TINY = SchoolShape(classes_per_year=2, group_subjects=2, mixing=1.0)
ARGS = types.SimpleNamespace(det_budget=5.0)

_LAID: dict[str, tuple] = {}


def _week_and_lessons():
    """TINY and a timetable the engine laid for it (once: it is the same for every test here)."""
    if "tiny" not in _LAID:
        week = build_week(TINY)
        stage = paths.run_stage(
            week.request, label="laid", free=0, encoding="pairs", cohorts=week.cohorts, mode="count",
            budget=0, deterministic_budget=5, seed=1,
        )
        assert stage.status == "FIRST_SCHEDULE", stage.row()
        _LAID["tiny"] = (week, list(stage.lessons))
    week, lessons = _LAID["tiny"]
    return week, list(lessons)


def _minutes(clock: str) -> int:
    return int(clock[:2]) * 60 + int(clock[3:5])


def _clock(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}:00"


def test_the_engines_own_timetable_is_verified() -> None:
    week, lessons = _week_and_lessons()
    assert paths._verify(week, lessons, ARGS) is True


def test_verify_asks_the_engine_with_every_lesson_pinned_where_it_was_laid(monkeypatch: pytest.MonkeyPatch) -> None:
    week, lessons = _week_and_lessons()
    asked: list = []

    def fake_stage(request, **_ignored):
        asked.append(request)
        return paths.Stage(
            label="verify", status="FIRST_SCHEDULE", lessons_asked=0, lessons_free=0, seconds=None, work=None,
            wall=0.0, load=(0.0, 0.0), codes=[],
        )

    monkeypatch.setattr(paths, "run_stage", fake_stage)
    assert paths._verify(week, lessons, ARGS) is True
    assert len(asked) == 1
    request = asked[0]
    # The whole week, not a part of it.
    assert [r.id for r in request.requirements] == [r.id for r in week.request.requirements]
    laid = Counter()
    for lesson in lessons:
        laid[(lesson.requirement_id, lesson.day_of_week, lesson.start_time, lesson.end_time)] += 1
    pinned = Counter()
    for requirement in request.requirements:
        places = requirement.pinned_lessons
        assert places is not None, f"{requirement.id}: nothing is pinned"
        assert len(places) == requirement.lessons_per_week
        assert all(place is not None for place in places), f"{requirement.id}: a lesson is left free"
        for place in places:
            pinned[(requirement.id, place.day_of_week, place.start_time, place.end_time)] += 1
    assert pinned == laid, "the engine is asked about a timetable other than the one the road laid"


def test_a_class_with_two_lessons_at_one_time_is_not_verified() -> None:
    week, lessons = _week_and_lessons()
    group_of = {r.id: r.student_group_id for r in week.request.requirements}
    # Two posts of one class (a group of a subject in groups has one post, a class has a post for each subject).
    first, other = next(
        (a, b) for a, b in combinations(lessons, 2)
        if a.requirement_id != b.requirement_id and group_of[a.requirement_id] == group_of[b.requirement_id]
    )
    length = _minutes(other.end_time) - _minutes(other.start_time)
    moved = [
        lesson.model_copy(update={
            "day_of_week": first.day_of_week, "start_time": first.start_time,
            "end_time": _clock(_minutes(first.start_time) + length),
        }) if lesson is other else lesson
        for lesson in lessons
    ]
    assert paths._verify(week, moved, ARGS) is False


def test_a_lesson_missing_or_laid_twice_is_refused_before_the_engine_is_asked() -> None:
    week, lessons = _week_and_lessons()
    with pytest.raises(ValueError, match="lessons laid"):
        paths._verify(week, lessons[1:], ARGS)
    with pytest.raises(ValueError, match="lessons laid"):
        paths._verify(week, [*lessons, lessons[0]], ARGS)


def test_a_room_double_booked_by_the_roads_own_lessons_is_not_verified(monkeypatch: pytest.MonkeyPatch) -> None:
    """`_verify` pins the starts and leaves the rooms to the engine: the road's own rooms are read from its lessons (g437 L-4)."""
    week, lessons = _week_and_lessons()
    args = types.SimpleNamespace(verify=True, mode="count", det_budget=5.0)
    stage = paths.Stage(
        label="laid", status="FIRST_SCHEDULE", lessons_asked=0, lessons_free=0, seconds=None, work=None, wall=0.0, load=(0.0, 0.0), codes=[],
    )
    # The engine accepts the starts (it lays the rooms itself): what is checked is what the road laid.
    monkeypatch.setattr(paths, "_verify", lambda *_given: True)
    whole = paths._road_row(week, "years:x", 1, args, [stage], None, lessons)
    assert whole["roomFaults"] == [] and whole["verified"] is True, whole["roomFaults"]
    first = lessons[0]
    other = next(lesson for lesson in lessons[1:] if lesson.requirement_id != first.requirement_id)
    clashing = [
        lesson.model_copy(update={"room_id": first.room_id, "day_of_week": first.day_of_week, "start_time": first.start_time, "end_time": first.end_time})
        if lesson is other else lesson
        for lesson in lessons
    ]
    broken = paths._road_row(week, "years:x", 1, args, [stage], None, clashing)
    assert broken["verified"] is False
    assert any("overlap" in fault for fault in broken["roomFaults"]), broken["roomFaults"]
    # A road that was not verified (`--no-verify`) says nothing of its rooms either.
    skipped = paths._road_row(week, "years:x", 1, types.SimpleNamespace(verify=False, mode="count", det_budget=5.0), [stage], None, clashing)
    assert skipped["verified"] is None and skipped["roomFaults"] is None


def test_a_room_double_booked_in_a_later_period_only_is_not_verified() -> None:
    """The rooms are read period by period (g437 L-4): two lessons that clash only in the LAST period are a fault too, and the engine's own timetable of a week with terms has none."""
    week = build_week(SchoolShape(classes_per_year=2, group_subjects=2, mixing=1.0, term_subjects=2))
    stage = paths.run_stage(
        week.request, label="laid", free=0, encoding="pairs", cohorts=week.cohorts, mode="count", budget=0, deterministic_budget=5, seed=1,
    )
    assert stage.status == "FIRST_SCHEDULE", stage.row()
    lessons = list(stage.lessons)
    assert paths._room_faults(week, lessons) == []
    later_only = next(r for r in week.request.requirements if r.periods is not None and r.periods[0] is False)
    all_year = next(r for r in week.request.requirements if r.periods is None)
    anchor = next(lesson for lesson in lessons if lesson.requirement_id == all_year.id)
    moved = next(lesson for lesson in lessons if lesson.requirement_id == later_only.id)
    clash = moved.model_copy(update={"room_id": anchor.room_id, "day_of_week": anchor.day_of_week, "start_time": anchor.start_time, "end_time": anchor.end_time})
    faults = paths._room_faults(week, [clash if lesson is moved else lesson for lesson in lessons])
    assert any("overlap" in fault for fault in faults), faults
