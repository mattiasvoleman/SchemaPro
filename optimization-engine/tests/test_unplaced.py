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


def week_of(requirements: list[dict], *, closes: str = "09:00:00", conflicts: list[tuple[str, str]] = (), rules: dict | None = None, closed: dict[str, tuple[int, ...]] | None = None, changeover: int = 0, rooms: int | None = None) -> dict:
    """A school open from 08:00 to `closes` every day, with a room for every post."""
    request = {
        "requestId": made_up("request"),
        "academicYearId": made_up("year"),
        "requirements": requirements,
        "rooms": [{"id": made_up(f"room/{n}"), "capacity": 30, "type": "CLASSROOM"} for n in range(len(requirements) if rooms is None else rooms)],
        "constraints": [
            {"id": made_up(f"closed/{teacher}/{day}"), "resourceKind": "TEACHER", "resourceId": made_up(f"teacher/{teacher}"), "dayOfWeek": day, "startTime": "08:00:00", "endTime": "17:00:00", "kind": "UNAVAILABLE"}
            for teacher, days in (closed or {}).items()
            for day in days
        ],
        "frameTimes": [{"minGradeLevel": 7, "maxGradeLevel": 7, "dayOfWeek": day, "startTime": "08:00:00", "endTime": closes, "changeoverMinutes": changeover} for day in MONDAY_TO_FRIDAY],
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


@pytest.mark.parametrize(("group", "teacher"), [("7b", "t"), ("7a", "u")])
def test_the_corridor_holds_the_teacher_and_the_group(group, teacher):
    two = [post("maths", group="7a", teacher="t", lessons=5), post("english", group=group, teacher=teacher, lessons=5)]
    lessons, verdict = most(week_of(two, closes="10:00:00", changeover=5))
    assert len(lessons) == 5  # two hours and a corridor between them: one a day
    assert (verdict["problems"], verdict["engine"]) == (0, "OPTIMAL")


@pytest.mark.parametrize(("margin", "closes"), [("minutesBefore", "10:15:00"), ("minutesAfter", "10:05:00")])
def test_the_time_before_and_after_a_lesson_is_the_pupils(margin, closes):
    two = [post("maths", group="7a", teacher="t", lessons=5), post("english", group="7a", teacher="u", lessons=5)]
    for row in two:
        row[margin] = 10
    lessons, verdict = most(week_of(two, closes=closes))
    assert len(lessons) == 5
    assert (verdict["problems"], verdict["engine"]) == (0, "OPTIMAL")


def test_rooms_are_counted_and_only_a_room_that_takes_the_lesson():
    two = [post("maths", group="7a", teacher="t", lessons=5), post("english", group="7b", teacher="u", lessons=5)]
    assert len(most(week_of(two, rooms=1))[0]) == 5
    crowded = post("music", group="7a", teacher="t", lessons=2)
    crowded["studentGroupSize"] = 40
    assert most(week_of([crowded, post("maths", group="7b", teacher="u", lessons=1)]))[0] == most(week_of([post("maths", group="7b", teacher="u", lessons=1)], rooms=2))[0]


def test_no_class_has_more_lessons_a_day_than_the_rule_says():
    lessons, _ = most(week_of([post("maths", group="7a", teacher="t", lessons=10)], closes="10:00:00", rules={"maxLessonsPerDayPerGroup": 1}))
    assert len(lessons) == 5


@pytest.mark.parametrize(("group", "teacher", "rooms"), [("7a", "u", 2), ("7b", "t", 2), ("7b", "u", 1)])
def test_a_lesson_that_stands_holds_its_group_its_teacher_and_its_room(group, teacher, rooms):
    week = unplaced.Week(week_of([post("maths", group="7a", teacher="t", lessons=1), post("english", group=group, teacher=teacher, lessons=1)], rooms=rooms))
    state = unplaced.State(placed={0: (0, week.lessons[0].classes[0])})
    model, (placed, start, _, _) = unplaced.build(week, state, {1}, hint=False)
    model.Add(start[1] == 0)
    solver = unplaced.solver_of(10.0, 1, 1)
    solver.Solve(model)
    assert solver.Value(placed[1]) == 0


def test_the_search_lays_what_fits_and_keeps_every_rule():
    document = week_of([post("maths", group="7a", teacher="t", lessons=7)])
    week = unplaced.Week(document)
    state, _ = unplaced.search(week, None, 2.0, 1, 1)
    lessons = unplaced.lessons_of(week, state)
    verdict = unplaced.check(document, lessons, engine_seconds=20.0)
    assert (len(lessons), verdict["problems"], verdict["engine"]) == (5, 0, "OPTIMAL")


@pytest.mark.parametrize(
    ("change", "named"),
    [
        (lambda r: r.update(rules={"diningSeats": 30}), "dining_seats"),
        (lambda r: r["requirements"][0].update(coTeacherId=made_up("teacher/v")), "co_teacher_id"),
        (lambda r: r["requirements"][0].update(maxLessonsPerDay=1), "max_lessons_per_day"),
        (lambda r: r.update(constraints=[{"id": made_up("c"), "resourceKind": "ROOM", "resourceId": r["rooms"][0]["id"], "dayOfWeek": 1, "startTime": "08:00:00", "endTime": "09:00:00", "kind": "UNAVAILABLE"}]), "UNAVAILABLE"),
    ],
)
def test_a_rule_the_model_does_not_build_is_named(change, named):
    document = week_of([post("maths", group="7a", teacher="t", lessons=1)])
    change(document["request"])
    with pytest.raises(SystemExit, match=named):
        unplaced.Week(document)


def test_a_lesson_of_every_week_gets_one_room_beside_the_odd_and_the_even_ones():
    # Two rooms, and by the half hour: every week 0-2, odd 0-5, even 1-3, even 2-6, every week 4-6. No week holds more than two at once, and the last has no room.
    shape = [("a", None, 0, 2), ("b", "ODD_WEEKS", 0, 5), ("c", "EVEN_WEEKS", 1, 3), ("d", "EVEN_WEEKS", 2, 6), ("e", None, 4, 6)]
    clock = lambda half: f"{8 + half // 2:02d}:{30 * (half % 2):02d}:00"  # noqa: E731
    rows, frames = [], []
    for year, (name, parity, low, high) in enumerate(shape, start=1):
        row = post(name, group=name, teacher=name, lessons=1, minutes=(high - low) * 30)
        row.update(minGradeLevel=year, maxGradeLevel=year, **({"recurrence": parity} if parity else {}))
        rows.append(row)
        frames += [{"minGradeLevel": year, "maxGradeLevel": year, "dayOfWeek": day, "startTime": clock(low), "endTime": clock(high), "changeoverMinutes": 0} for day in MONDAY_TO_FRIDAY]
    document = week_of(rows, closed={name: (2, 3, 4, 5) for name, *_ in shape}, rooms=2)
    document["request"]["frameTimes"] = frames
    week = unplaced.Week(document)
    state, _ = unplaced.whole(week, None, 20.0, 1, 1)
    assert (len(state.placed), len(unplaced.lessons_of(week, state))) == (4, 4)
    # Counted by class, as the first part of an empty start does, the model places all five and the answer has the four that get a room.
    pooled = unplaced.Week(document, pooled_rooms=True)
    state, _ = unplaced.whole(pooled, None, 20.0, 1, 1)
    assert (len(state.placed), len(unplaced.lessons_of(pooled, state))) == (5, 4)


def test_a_block_with_a_half_without_a_room_is_left_out_whole():
    week = unplaced.Week(week_of([post("maths", group="7a", teacher="t", lessons=1, block="b"), post("english", group="7b", teacher="u", lessons=1, block="b")], rooms=1))
    state = unplaced.State(placed={0: (0, week.lessons[0].classes[0]), 1: (0, week.lessons[1].classes[0])})
    assert unplaced.lessons_of(week, state) == []


def test_a_day_with_no_start_for_lunch_stops_the_run_by_name():
    document = week_of([post("maths", group="7a", teacher="t", lessons=1)], closes="11:00:00", rules={"lunchStartTime": "11:30:00", "lunchEndTime": "12:30:00", "lunchMinutes": 30})
    document["request"]["groups"] = [{"id": made_up("group/7a"), "lunchHeadcount": 20, "minGradeLevel": 7, "maxGradeLevel": 7}]
    with pytest.raises(SystemExit, match="no lunch start"):
        unplaced.Week(document)


def test_two_lessons_at_one_time_get_a_room_each():
    lessons, verdict = most(week_of([post("maths", group="7a", teacher="t", lessons=5), post("english", group="7b", teacher="u", lessons=5)]))
    assert (len(lessons), verdict["problems"], verdict["engine"]) == (10, 0, "OPTIMAL")


def test_a_lesson_that_stands_counts_in_its_day():
    week = unplaced.Week(week_of([post("maths", group="7a", teacher="t", lessons=2)], closes="10:00:00", rules={"maxLessonsPerDayPerGroup": 1}))
    state = unplaced.State(placed={0: (0, week.lessons[0].classes[0])})
    model, (placed, start, _, _) = unplaced.build(week, state, {1}, hint=False)
    model.Add(start[1] == 12)  # 09:00 the same day
    solver = unplaced.solver_of(10.0, 1, 1)
    solver.Solve(model)
    assert solver.Value(placed[1]) == 0


def test_a_laid_schedule_is_read_back_as_it_stands():
    # Two kinds of room, so that which kind a lesson got matters, and a frame that closes at 10:00.
    music = post("music", group="7a", teacher="t", lessons=2)
    music["requiredRoomType"] = "MUSIC"
    document = week_of([music, post("maths", group="7a", teacher="u", lessons=5)], closes="10:00:00")
    document["request"]["rooms"] = [{"id": made_up("room/0"), "capacity": 30, "type": "CLASSROOM"}, {"id": made_up("room/1"), "capacity": 30, "type": "MUSIC"}]
    week = unplaced.Week(document)
    first, _ = unplaced.search(week, None, 2.0, 1, 1)
    lessons = unplaced.lessons_of(week, first)
    laid = [
        {"requirementId": l["requirementId"], "roomId": l["roomId"], "dayOfWeek": l["dayOfWeek"], "startMinutes": unplaced.minutes_of(l["startTime"]), "endMinutes": unplaced.minutes_of(l["endTime"])}
        for l in lessons
    ]
    again = unplaced.state_of(week, laid)
    assert again.not_read == {}
    key = lambda l: (l["requirementId"], l["dayOfWeek"], l["startTime"])  # noqa: E731
    assert sorted(unplaced.lessons_of(week, again), key=key) == sorted(lessons, key=key)
    early = dict(laid[0], startMinutes=7 * 60, endMinutes=8 * 60)
    assert unplaced.state_of(week, [early]).not_read == {"a start the week does not allow": 1}


def test_the_search_never_trades_down(monkeypatch):
    week = unplaced.Week(week_of([post("maths", group="7a", teacher="t", lessons=7)]))  # five fit
    start, _ = unplaced.search(week, None, 2.0, 1, 1)
    assert len(start.placed) == 5

    def worse(week, state, free, variables, solver):
        return unplaced.State(placed=dict(list(state.placed.items())[1:]), lunch=dict(state.lunch))

    monkeypatch.setattr(unplaced, "read_back", worse)
    state, info = unplaced.search(week, start, 1.0, 1, 1)
    assert info["rounds"] > 0
    assert len(state.placed) == 5


def test_the_check_reads_the_independent_validator():
    # One teacher in two rooms at once: the engine refuses it as pins, and the validator has to say it on its own.
    document = week_of([post("maths", group="7a", teacher="t", lessons=1), post("english", group="7b", teacher="t", lessons=1)])
    at = {"dayOfWeek": 1, "startTime": "08:00:00", "endTime": "09:00:00"}
    lessons = [{"requirementId": made_up(f"post/{name}"), "roomId": made_up(f"room/{n}"), **at} for n, name in enumerate(("maths", "english"))]
    verdict = unplaced.check(document, lessons, engine_seconds=20.0)
    assert verdict["problems"] >= 1
    assert verdict["engine"] != "OPTIMAL"
