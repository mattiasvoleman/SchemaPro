"""benchmarks/unplaced.py (M15): the measurement's own model, which may leave lessons out, on small made-up weeks. What it lays must be what the engine would lay."""

from __future__ import annotations

import hashlib
import sys
import uuid
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "benchmarks"))

import unplaced  # noqa: E402
import unplaced_engine  # noqa: E402

MONDAY_TO_FRIDAY = (1, 2, 3, 4, 5)


def made_up(key: str) -> str:
    """A version 4 id (the schema takes no other) that is the same for the same key."""
    return str(uuid.UUID(bytes=hashlib.sha256(f"unplaced/{key}".encode()).digest()[:16], version=4))


def post(name: str, *, group: str, teacher: str, lessons: int, minutes: int = 60, block: str | None = None) -> dict:
    row = {
        "id": made_up(f"post/{name}"),
        "subjectId": made_up(f"subject/{name}"),
        "studentGroupId": made_up(f"group/{group}"),
        "teacherId": made_up(f"teacher/{teacher}"),
        "lessonsPerWeek": lessons,
        "minutesPerLesson": minutes,
        "studentGroupSize": 20,
        "minGradeLevel": 7,
        "maxGradeLevel": 7,
    }
    if block:
        row["blockId"] = made_up(f"block/{block}")
    return row


def week_of(requirements: list[dict], *, closes: str = "09:00:00", conflicts: list[tuple[str, str]] = (), rules: dict | None = None, closed: dict[str, tuple[int, ...]] | None = None) -> dict:
    """A school open from 08:00 to `closes` every day, with a room for every post."""
    request = {
        "requestId": made_up("request"),
        "academicYearId": made_up("year"),
        "requirements": requirements,
        "rooms": [{"id": made_up(f"room/{n}"), "capacity": 30, "type": "CLASSROOM"} for n in range(len(requirements))],
        "constraints": [
            {"id": made_up(f"closed/{teacher}/{day}"), "resourceKind": "TEACHER", "resourceId": made_up(f"teacher/{teacher}"), "dayOfWeek": day, "startTime": "08:00:00", "endTime": "17:00:00", "kind": "UNAVAILABLE"}
            for teacher, days in (closed or {}).items()
            for day in days
        ],
        "frameTimes": [{"minGradeLevel": 7, "maxGradeLevel": 7, "dayOfWeek": day, "startTime": "08:00:00", "endTime": closes, "changeoverMinutes": 0} for day in MONDAY_TO_FRIDAY],
        "groupConflicts": [[made_up(f"group/{a}"), made_up(f"group/{b}")] for a, b in conflicts],
    }
    if rules:
        request["rules"] = rules
    return {"name": "made-up", "request": request}


def most(document: dict) -> tuple[list[dict], dict]:
    week = unplaced.Week(document)
    state, _ = unplaced.whole(week, None, 20.0, 1, 1)
    lessons = unplaced.lessons_of(week, state)
    return lessons, unplaced.check(document, lessons, engine_seconds=20.0)


def test_it_lays_as_many_as_fit_and_leaves_the_rest_out():
    lessons, verdict = most(week_of([post("maths", group="7a", teacher="t", lessons=7)]))
    assert len(lessons) == 5  # one hour a day is open
    assert (verdict["problems"], verdict["engine"]) == (0, "OPTIMAL")


def test_the_lunch_counts_the_lessons_of_a_group_that_shares_pupils():
    document = week_of(
        [post("maths", group="7a", teacher="t", lessons=5), post("french", group="fr7", teacher="u", lessons=5)],
        closes="10:00:00",
        conflicts=[("7a", "fr7")],
        rules={"lunchStartTime": "08:00:00", "lunchEndTime": "10:00:00", "lunchMinutes": 30},
    )
    lessons, verdict = most(document)
    assert len(lessons) == 5  # two hours and a lunch: one lesson a day between the two groups
    assert (verdict["problems"], verdict["engine"]) == (0, "OPTIMAL")


def test_a_block_is_left_out_whole():
    document = week_of(
        [post("german", group="ty7", teacher="t", lessons=2, block="languages"), post("french", group="fr7", teacher="u", lessons=2, block="languages")],
        closed={"u": MONDAY_TO_FRIDAY},
    )
    lessons, verdict = most(document)
    assert lessons == []
    assert verdict["problems"] == 0


def test_the_lessons_of_a_block_stand_at_one_time():
    document = week_of(
        [post("german", group="ty7", teacher="t", lessons=1, block="languages"), post("french", group="fr7", teacher="u", lessons=1, block="languages")],
        closed={"t": (2, 3, 4, 5), "u": (1, 3, 4, 5)},  # one is free on Monday only, the other on Tuesday only
    )
    lessons, verdict = most(document)
    assert lessons == []
    assert verdict["problems"] == 0


def test_a_half_laid_block_is_a_problem_and_no_start():
    document = week_of([post("german", group="ty7", teacher="t", lessons=1, block="languages"), post("french", group="fr7", teacher="u", lessons=1, block="languages")])
    week = unplaced.Week(document)
    one = document["request"]["requirements"][0]["id"]
    half = [{"requirementId": one, "roomId": document["request"]["rooms"][0]["id"], "dayOfWeek": 1, "startTime": "08:00:00", "endTime": "09:00:00"}]
    assert unplaced.check(document, half, engine_seconds=20.0)["problems"] == 1
    laid = [{"requirementId": one, "roomId": document["request"]["rooms"][0]["id"], "dayOfWeek": 1, "startMinutes": 480, "endMinutes": 540}]
    assert unplaced.state_of(week, laid).placed == {}


def test_a_rule_the_model_does_not_build_stops_the_run():
    document = week_of([post("maths", group="7a", teacher="t", lessons=1)])
    document["request"]["requirements"][0]["lockedDays"] = [1]
    try:
        unplaced.Week(document)
    except SystemExit as stopped:
        assert "locked_days" in str(stopped)
    else:
        raise AssertionError("the week was taken")


def one_teacher_too_many() -> dict:
    """Six hours of one teacher for two groups, and one hour a day: five is all there is."""
    return week_of([post("maths", group="7a", teacher="t", lessons=3), post("physics", group="7b", teacher="t", lessons=3)])


def test_the_ceiling_says_how_many_a_teacher_can_hold():
    found = unplaced.teacher_ceiling(unplaced.Week(one_teacher_too_many()), seconds=10.0, workers=1)
    assert (found["ceiling"], found["of"]) == (5, 6)
    assert found["teachersShort"] == [{"lessons": 6, "most": 5, "proved": True, "minutes": [60]}]


def test_what_stops_a_lesson_is_read_off_the_schedule():
    week = unplaced.Week(one_teacher_too_many())
    state, _ = unplaced.whole(week, None, 20.0, 1, 1)
    [left] = unplaced.what_stops(week, state)
    assert left["starts"] == 5
    assert left.get("teacherFree", 0) == 0  # every hour of the week has that teacher in it
    assert "open" not in left and left["teacherHolds"] == "5 of 6"


def test_what_is_kept_counts_the_time_and_then_the_room_too():
    before = [{"requirementId": "a", "dayOfWeek": 1, "startMinutes": 480, "roomId": "x"}, {"requirementId": "a", "dayOfWeek": 2, "startMinutes": 480, "roomId": "x"}]
    after = [{"requirementId": "a", "dayOfWeek": 1, "startMinutes": 480, "roomId": "y"}, {"requirementId": "a", "dayOfWeek": 3, "startMinutes": 480, "roomId": "x"}]
    kept = unplaced.kept(before, after)
    assert (kept["sameTime"]["lessons"], kept["sameTime"]["of"], kept["sameTimeAndRoom"]["lessons"]) == (1, 2, 0)


@pytest.mark.parametrize(("rooms", "batch"), [("held", False), ("free", True), ("adaptive", True)])
def test_road_e_keeps_the_lunch_of_a_class_whose_lessons_are_all_in_teaching_groups(rooms, batch):
    # 7a has no lesson of its own: what bounds its day is the lessons of the two groups its pupils sit in. A step that kept only the pairs of groups with a lesson of
    # their own laid ten here, and the class had no lunch on any day.
    document = week_of(
        [post("french", group="fr7", teacher="u", lessons=5), post("german", group="ge7", teacher="u", lessons=5)],
        closes="10:00:00",
        conflicts=[("7a", "fr7"), ("7a", "ge7")],
        rules={"lunchStartTime": "08:00:00", "lunchEndTime": "10:00:00", "lunchMinutes": 30},
    )
    document["request"]["groups"] = [{"id": made_up("group/7a"), "lunchHeadcount": 20, "minGradeLevel": 7, "maxGradeLevel": 7}]
    lessons, info = unplaced_engine.search(document, [], budget=60.0, workers=1, seed=1, each=2.0, rounds=40, rooms=rooms, batch=batch)
    assert len(lessons) == 5  # two hours and a lunch: one of the class's lessons a day
    assert (info["start"], sum(info["gains"].values())) == (0, 5)
    verdict = unplaced.check(document, lessons, engine_seconds=20.0)
    assert (verdict["problems"], verdict["engine"]) == (0, "OPTIMAL")


def test_road_e_holds_the_rooms_when_free_rooms_run_out_of_time_and_tries_again_later(monkeypatch):
    # The step is replaced: with the rooms free it never answers in time, held it always does and finds nothing. The third and the sixth step add nothing.
    asked = []

    def step(self, add, size, seconds, hold_rooms):
        asked.append((add is None, hold_rooms))
        return "day", "OPTIMAL" if hold_rooms else "UNKNOWN", 0.0, 0.0, None

    monkeypatch.setattr(unplaced_engine._Search, "step", step)
    document = week_of([post("maths", group="7a", teacher="t", lessons=1)])
    _, info = unplaced_engine.search(document, [], budget=60.0, workers=1, seed=1, rounds=200, rooms="adaptive", batch=True)
    assert [rooms for _, rooms in info["switches"]] == ["held"]
    free = [index for index, (_, held) in enumerate(asked) if not held]
    # Free up to the second step that adds nothing (the sixth), then held, and only a step that adds nothing tries free rooms again, after 30, 60 and 120 steps at least.
    assert free[:6] == [0, 1, 2, 3, 4, 5]
    assert all(asked[index][0] for index in free[6:])
    assert [later - earlier >= wait for earlier, later, wait in zip(free[5:], free[6:], (30, 60, 120))] == [True] * len(free[6:])
    assert 2 <= len(free[6:]) <= 3
