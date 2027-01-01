"""Lay as many lessons as go (M15 A1, app/solver/unplaced*.py): what the model holds, what it refuses, and the engine's word on its answers.

Made-up weeks only. Each rule is a week where keeping it and breaking it give different numbers; the oracle at the end draws random weeks and holds the model and the engine to
one another: what the engine lays the model's rows accept, and what the model answers the engine accepts.
"""

from __future__ import annotations

import hashlib
import logging
import random
import sys
import typing
import uuid
from collections import Counter
from enum import Enum
from pathlib import Path

import pytest
from ortools.sat.python import cp_model
from pydantic import BaseModel

from app.config import Settings
from app.exceptions import InvalidScheduleInputError
from app.schemas.schedule import OptimizeScheduleRequest, PinnedLesson, ScheduledLesson, SearchOptions
from app.solver import unplaced
from app.solver import weeks as weeks_module
from app.solver.scheduler_solver import SchedulerSolver
from app.solver.unplaced_fields import FIELDS, VALUES, UnplacedRuleNotBuilt, Use, unbuilt_rules
from app.solver.unplaced_week import UnplacedRefusal, Week

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "benchmarks"))
import validate_schedule  # noqa: E402

SETTINGS = Settings(API_KEY="test-key-0000000000000000000000000000", ALLOWED_ORIGINS="http://localhost", SOLVER_PROBE_SECONDS=0, SOLVER_MAX_TIME_SECONDS=30)  # type: ignore[call-arg]
WEEKDAYS = (1, 2, 3, 4, 5)


def made_up(key: str) -> str:
    """A version 4 id that is the same for the same key."""
    return str(uuid.UUID(bytes=hashlib.sha256(f"unplaced-model/{key}".encode()).digest()[:16], version=4))


def clock(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}:00"


def post(name: str, *, group: str, teacher: str | None, lessons: int, minutes: int = 60, **more) -> dict:
    row = {
        "id": made_up(f"post/{name}"), "subjectId": made_up(f"subject/{name}"), "studentGroupId": made_up(f"group/{group}"), "teacherId": None if teacher is None else made_up(f"teacher/{teacher}"),
        "lessonsPerWeek": lessons, "minutesPerLesson": minutes, "studentGroupSize": 20, "minGradeLevel": 7, "maxGradeLevel": 7,
    }
    row.update(more)
    return row


def rooms_of(n: int) -> list[dict]:
    return [{"id": made_up(f"room/{k}"), "capacity": 30, "type": "CLASSROOM"} for k in range(n)]


def week(requirements: list[dict], *, opens: str = "08:00:00", closes: str = "10:00:00", changeover: int = 0, rooms: int = 4, **more) -> dict:
    """A school open from `opens` to `closes` every day."""
    request = {
        "requestId": made_up("request"), "academicYearId": made_up("year"), "requirements": requirements, "rooms": rooms_of(rooms),
        "frameTimes": [{"minGradeLevel": 0, "maxGradeLevel": 12, "dayOfWeek": day, "startTime": opens, "endTime": closes, "changeoverMinutes": changeover} for day in WEEKDAYS],
    }
    request.update(more)
    return request


def fixed(key: str, *, day: int, start: str, end: str, group: str = "other", **more) -> dict:
    row = {"id": made_up(f"fixed/{key}"), "studentGroupId": made_up(f"group/{group}"), "dayOfWeek": day, "startTime": start, "endTime": end}
    row.update(more)
    return row


def closed_teacher(teacher: str, day: int, start: str, end: str, **more) -> dict:
    row = {"id": made_up(f"closed/{teacher}/{day}/{start}"), "resourceKind": "TEACHER", "resourceId": made_up(f"teacher/{teacher}"), "dayOfWeek": day, "startTime": start, "endTime": end, "kind": "UNAVAILABLE"}
    row.update(more)
    return row


def lay(request: dict, **more) -> unplaced.UnplacedAnswer:
    answer = unplaced.lay_what_fits(OptimizeScheduleRequest.model_validate(request), SETTINGS, **{"rounds": 12, "workers": 1, **more})
    assert answer.approved, answer.codes
    return answer


def placed(request: dict, **more) -> int:
    return len(lay(request, **more).lessons)


def days_of(answer: unplaced.UnplacedAnswer) -> Counter:
    return Counter((lesson.day_of_week, lesson.start_time[:5]) for lesson in answer.lessons)


# ---- what is laid -------------------------------------------------------------------------------------------------------------------------------------------


def test_what_does_not_fit_is_left_out_and_counted():
    answer = lay(week([post("maths", group="7a", teacher="t", lessons=7)], closes="09:00:00"))
    assert (len(answer.lessons), list(answer.unplaced.values()), answer.phases) == (5, [2], 1)


def test_more_lessons_beat_more_minutes_and_at_equal_count_the_longer_one_goes():
    one_day = {"constraints": [closed_teacher(t, day, "08:00:00", "17:00:00") for t in ("t", "u") for day in (2, 3, 4, 5)]}
    long = post("long", group="7a", teacher="t", lessons=1, minutes=90)
    short = post("short", group="7a", teacher="u", lessons=1, minutes=60)
    longest = lay(week([short, long], closes="10:00:00", **one_day))
    assert [(lesson.requirement_id, lesson.start_time) for lesson in longest.lessons] == [(uuid.UUID(long["id"]), "08:00:00")]
    two_short = post("short", group="7a", teacher="u", lessons=2, minutes=45)
    assert Counter(lesson.requirement_id for lesson in lay(week([two_short, long], closes="10:00:00", **one_day)).lessons) == {uuid.UUID(two_short["id"]): 2}
    longer = post("long", group="7a", teacher="t", lessons=1, minutes=120)  # more minutes than the two short ones together
    assert Counter(lesson.requirement_id for lesson in lay(week([two_short, longer], closes="10:00:00", **one_day)).lessons) == {uuid.UUID(two_short["id"]): 2}


@pytest.mark.parametrize(
    ("standing", "laid"),
    [
        ({"group": "7a"}, 4),  # its own class: Monday is gone
        ({"group": "other", "teacherId": made_up("teacher/t")}, 4),  # its teacher
        ({"group": "other", "coTeacherId": made_up("teacher/t")}, 4),  # its teacher as the second adult
        ({"group": "other", "extraGroupIds": [made_up("group/7a")]}, 4),
        ({"group": "shared"}, 4),  # a group that shares a pupil
        ({"group": "7a", "pupilGroupIds": []}, 5),  # no pupil sits it: the class is free of it
        ({"group": "other", "roomId": made_up("room/0")}, 4),  # its only room
        ({"group": "other"}, 5),  # nothing shared
    ],
)
def test_a_lesson_that_stands_takes_its_time_from_everyone_it_holds(standing, laid):
    group = standing.pop("group")
    request = week([post("maths", group="7a", teacher="t", lessons=5)], closes="09:00:00", rooms=1, groupConflicts=[[made_up("group/shared"), made_up("group/7a")]],
                   fixedLessons=[fixed("monday", day=1, start="08:00:00", end="09:00:00", group=group, **standing)])
    assert placed(request) == laid


def test_a_teacher_closed_all_week_leaves_their_lessons_out_and_the_others_are_laid():
    closed = [closed_teacher("t", day, "08:00:00", "17:00:00") for day in WEEKDAYS]
    two = [post("maths", group="7a", teacher="t", lessons=2), post("english", group="7a", teacher=None, lessons=2)]
    answer = lay(week(two, constraints=closed))
    assert Counter(entry.requirement_id for entry in answer.lessons) == {uuid.UUID(two[1]["id"]): 2}
    assert answer.unplaced == {uuid.UUID(two[0]["id"]): 2}


@pytest.mark.parametrize("wrong", [{"dayOfWeek": 6}, {"startTime": "08:00:30"}, {"startTime": "08:00:30", "kind": "PREFERRED_FREE"}])
def test_a_time_the_grid_does_not_have_is_refused_as_the_engine_refuses_it_before_anything_is_searched(wrong, monkeypatch):
    monkeypatch.setattr(unplaced, "search", lambda *args, **more: pytest.fail("searched"))
    request = week([post("maths", group="7a", teacher="t", lessons=1)], constraints=[{**closed_teacher("t", 1, "08:00:00", "09:00:00"), **wrong}])
    for run in (lambda: SchedulerSolver(SETTINGS).solve(OptimizeScheduleRequest.model_validate(request)), lambda: lay(request)):
        with pytest.raises(InvalidScheduleInputError) as refused:
            run()
        assert refused.value.code == "INPUT_CONSTRAINT_TIME_OFF_GRID"


def test_a_room_that_stands_full_all_week_is_not_given_and_the_other_one_is():
    full = [fixed(f"full/{day}", day=day, start="08:00:00", end="10:00:00", roomId=made_up("room/0")) for day in WEEKDAYS]
    answer = lay(week([post("maths", group="7a", teacher="t", lessons=5)], rooms=2, fixedLessons=full))
    assert {str(entry.room_id) for entry in answer.lessons} == {made_up("room/1")} and len(answer.lessons) == 5


def test_a_lesson_of_the_other_weeks_takes_nothing():
    request = week([post("maths", group="7a", teacher="t", lessons=5, recurrence="ODD_WEEKS")], closes="09:00:00", fixedLessons=[fixed("monday", day=1, start="08:00:00", end="09:00:00", group="7a", recurrence="EVEN_WEEKS")])
    assert placed(request) == 5


def test_a_lesson_outside_the_grid_takes_no_slot():
    request = week([post("maths", group="7a", teacher="t", lessons=5)], closes="09:00:00", fixedLessons=[fixed("saturday", day=6, start="08:00:00", end="09:00:00", group="7a")])
    assert placed(request) == 5


@pytest.mark.parametrize(
    ("stands", "closes", "margins", "laid"),
    [
        (("08:00:00", "09:00:00"), "10:05:00", {}, 5),  # after it: 09:05, the corridor's five
        (("08:00:00", "09:00:00"), "10:00:00", {}, 4),
        (("08:00:00", "09:00:00"), "10:10:00", {"minutesBefore": 10}, 4),  # and the pupils' ten before the lesson: 09:15
        (("08:00:00", "09:00:00"), "10:10:00", {"minutesAfter": 15}, 5),  # their minutes after are no matter to a lesson that comes later
        (("09:15:00", "10:15:00"), "10:15:00", {}, 5),  # before it: done at 09:00, the corridor to 09:05
        (("09:15:00", "10:15:00"), "10:15:00", {"minutesAfter": 15}, 4),
        (("09:15:00", "10:15:00"), "10:15:00", {"minutesBefore": 10}, 5),  # 08:10-09:10: the minutes before come out of the morning
    ],
)
def test_the_corridor_and_the_pupils_minutes_stand_round_a_lesson_that_stands(stands, closes, margins, laid):
    # A lesson of an hour on Monday beside the one that stands; the teacher has one more hour each other day.
    lesson = post("maths", group="7a", teacher="t", lessons=5, **margins)
    request = week([lesson], closes=closes, changeover=5, constraints=[closed_teacher("t", day, "09:10:00", "17:00:00") for day in (2, 3, 4, 5)],
                   fixedLessons=[fixed("monday", day=1, start=stands[0], end=stands[1], group="7a")])
    assert placed(request) == laid


def test_a_teachers_closed_time_takes_the_starts_that_run_into_it():
    request = week([post("maths", group="7a", teacher="t", lessons=5)], closes="09:00:00", constraints=[closed_teacher("t", 3, "08:30:00", "09:00:00")])
    assert placed(request) == 4


def test_a_pinned_lesson_keeps_its_start_and_its_room():
    pins = [{"dayOfWeek": 2, "startTime": "09:00:00", "endTime": "10:00:00", "roomId": made_up("room/1")}, None, None]
    answer = lay(week([post("maths", group="7a", teacher="t", lessons=3, pinnedLessons=pins)], rooms=2))
    held = [lesson for lesson in answer.lessons if (lesson.day_of_week, lesson.start_time) == (2, "09:00:00")]
    assert (len(answer.lessons), [str(lesson.room_id) for lesson in held]) == (3, [made_up("room/1")])


def test_a_pin_that_a_standing_lesson_takes_is_refused():
    pins = [{"dayOfWeek": 1, "startTime": "08:00:00", "endTime": "09:00:00"}]
    request = week([post("maths", group="7a", teacher="t", lessons=1, pinnedLessons=pins)], fixedLessons=[fixed("monday", day=1, start="08:00:00", end="09:00:00", group="7a")])
    with pytest.raises(UnplacedRefusal, match="pinned lesson"):
        lay(request)


def test_two_pins_at_once_for_one_teacher_are_refused_by_the_search():
    pin = [{"dayOfWeek": 1, "startTime": "08:00:00", "endTime": "09:00:00"}]
    request = week([post("maths", group="7a", teacher="t", lessons=1, pinnedLessons=pin), post("english", group="7b", teacher="t", lessons=1, pinnedLessons=pin)])
    with pytest.raises(UnplacedRefusal, match="cannot all be held"):
        lay(request)


def test_a_block_is_laid_at_one_time_or_not_at_all():
    block = made_up("block/b")
    two = [post("slojd", group="7a", teacher="t", lessons=3, blockId=block), post("hem", group="7b", teacher="u", lessons=3, blockId=block)]
    answer = lay(week(two, closes="09:00:00", constraints=[closed_teacher("u", day, "08:00:00", "17:00:00") for day in (4, 5)]))
    at = [sorted((lesson.day_of_week, lesson.start_time) for lesson in answer.lessons if str(lesson.requirement_id) == row["id"]) for row in two]
    assert len(answer.lessons) == 6 and at[0] == at[1]


def monday(key: str = "monday", *, group: str = "7a", **more) -> dict:
    return fixed(key, day=1, start="11:00:00", end="12:00:00", group=group, **more)


@pytest.mark.parametrize(
    ("standing", "laid"),
    [
        ([], 5),
        ([monday()], 4),  # Monday's one lesson is the locked one
        ([monday(group="other", extraGroupIds=[made_up("group/7a")])], 4),  # a lock counts for every class it names
        ([monday(), monday("monday-again")], 4),  # locks alone over the number take the day and no more
        ([monday(group="other")], 5),
        ([monday(group="other", pupilGroupIds=[made_up("group/7a")])], 5),  # the number is about the class a lock names
        ([fixed("saturday", day=6, start="11:00:00", end="12:00:00", group="7a")], 5),  # no day of the school week
        ([fixed("evening", day=1, start="19:00:00", end="20:00:00", group="7a")], 4),  # by its day, not by its hours
    ],
)
def test_no_class_has_more_lessons_a_day_than_the_rule_says_the_locked_ones_among_them(standing, laid):
    rules = {"maxLessonsPerDayPerGroup": 1}
    answer = lay(week([post("maths", group="7a", teacher="t", lessons=10)], closes="12:00:00", rules=rules, fixedLessons=standing))
    assert len(answer.lessons) == laid and max(Counter(lesson.day_of_week for lesson in answer.lessons).values()) == 1
    # The engine counts the same way: it lays exactly as many beside what stands.
    wanted = week([post("maths", group="7a", teacher="t", lessons=laid)], closes="12:00:00", rules=rules, fixedLessons=standing)
    assert SchedulerSolver(SETTINGS).solve(OptimizeScheduleRequest.model_validate(wanted)).status == "OPTIMAL"


@pytest.mark.parametrize(("new", "stands", "laid"), [("ODD_WEEKS", "EVEN_WEEKS", 5), ("ODD_WEEKS", "ODD_WEEKS", 4), (None, "EVEN_WEEKS", 4)])
def test_a_locked_lesson_counts_in_the_weeks_it_runs(new, stands, laid):
    more = {} if new is None else {"recurrence": new}
    request = week([post("maths", group="7a", teacher="t", lessons=10, **more)], closes="12:00:00", rules={"maxLessonsPerDayPerGroup": 1}, fixedLessons=[monday(recurrence=stands)])
    assert placed(request) == laid


def test_a_pinned_lesson_stays_beside_the_locked_ones_and_nothing_more_goes_that_day():
    pins = [{"dayOfWeek": 1, "startTime": "08:00:00", "endTime": "09:00:00"}] + [None] * 9
    request = week([post("maths", group="7a", teacher="t", lessons=10, pinnedLessons=pins)], closes="12:00:00", rules={"maxLessonsPerDayPerGroup": 1}, fixedLessons=[monday()])
    answer = lay(request)
    assert sorted(Counter(lesson.day_of_week for lesson in answer.lessons).values()) == [1, 1, 1, 1, 1]


def test_pinned_lessons_over_the_number_are_refused_as_before():
    pins = [{"dayOfWeek": 1, "startTime": "08:00:00", "endTime": "09:00:00"}, {"dayOfWeek": 1, "startTime": "09:00:00", "endTime": "10:00:00"}]
    request = week([post("maths", group="7a", teacher="t", lessons=2, pinnedLessons=pins)], closes="12:00:00", rules={"maxLessonsPerDayPerGroup": 1})
    with pytest.raises((UnplacedRefusal, InvalidScheduleInputError)):
        lay(request)


@pytest.mark.parametrize(("workers", "capped"), [(1, False), (2, True)])
def test_one_step_of_several_workers_is_held_to_a_few_seconds(workers, capped, monkeypatch):
    seconds: list[float] = []
    built = unplaced._solver_of

    def recorded(limit, *args):
        seconds.append(limit)
        return built(limit, *args)

    monkeypatch.setattr(unplaced, "_solver_of", recorded)
    exact = Week(SchedulerSolver(SETTINGS), OptimizeScheduleRequest.model_validate(week([post("maths", group="7a", teacher="t", lessons=7)], closes="09:00:00")))
    _, done = unplaced.search(exact, unplaced.pins_only(exact), rounds=2, workers=workers, seed=0, deadline=unplaced.time.monotonic() + 100)
    assert done == 2 and len(seconds) == 2
    assert all(limit <= unplaced.STEP_SECONDS for limit in seconds) if capped else all(limit > unplaced.STEP_SECONDS for limit in seconds)


@pytest.mark.parametrize(("said", "used"), [(None, unplaced.DEFAULT_WORKERS), (3, 3)])
def test_the_number_of_workers_is_always_said(said, used, monkeypatch):
    seen: list[int] = []

    def recorded(week_, state, *, workers, **more):
        seen.append(workers)
        return state, 0

    monkeypatch.setattr(unplaced, "search", recorded)
    request = week([post("maths", group="7a", teacher="t", lessons=1)])
    if said is not None:
        request["search"] = {"workers": said}
    unplaced.lay_what_fits(OptimizeScheduleRequest.model_validate(request), SETTINGS)
    assert seen and set(seen) == {used}


@pytest.mark.parametrize(("said", "used"), [(None, unplaced.DEFAULT_WORKERS), (3, 3)])
def test_the_check_of_the_answer_says_the_number_of_workers_too(said, used, monkeypatch):
    asked: list[int | None] = []
    solved = SchedulerSolver.solve

    def recorded(self, request):
        asked.append(request.search.workers if request.search else None)
        return solved(self, request)

    monkeypatch.setattr(SchedulerSolver, "solve", recorded)
    request = week([post("maths", group="7a", teacher="t", lessons=1)])
    if said is not None:
        request["search"] = {"workers": said}
    answer = unplaced.lay_what_fits(OptimizeScheduleRequest.model_validate(request), SETTINGS, rounds=1)
    assert answer.approved and len(answer.lessons) == 1 and asked == [used]


def test_the_lunch_is_kept_clear_of_new_and_standing_lessons():
    rules = {"lunchStartTime": "10:00:00", "lunchEndTime": "11:00:00", "lunchMinutes": 30}
    request = week([post("maths", group="7a", teacher="t", lessons=10)], closes="12:00:00", rules=rules, fixedLessons=[fixed("monday", day=1, start="10:30:00", end="12:00:00", group="7a")])
    request["groups"] = [{"id": made_up("group/7a"), "minGradeLevel": 7, "maxGradeLevel": 7}]
    answer = lay(request)
    # Monday: 10:00-10:30 is the only meal left, so lessons at 08:00, 09:00; the other days 08:00, 09:00 and 11:00.
    assert (Counter(lesson.day_of_week for lesson in answer.lessons)[1], len(answer.lessons)) == (2, 10)


def test_a_class_with_no_lunch_left_is_refused():
    rules = {"lunchStartTime": "10:00:00", "lunchEndTime": "10:30:00", "lunchMinutes": 30}
    request = week([post("maths", group="7a", teacher="t", lessons=1)], closes="12:00:00", rules=rules, fixedLessons=[fixed("monday", day=1, start="09:00:00", end="11:00:00", group="7a")])
    request["groups"] = [{"id": made_up("group/7a"), "minGradeLevel": 7, "maxGradeLevel": 7}]
    with pytest.raises(InvalidScheduleInputError):  # the engine's own refusal comes first
        lay(request)


def test_a_room_lock_is_held_and_a_wish_is_not():
    lesson = post("music", group="7a", teacher="t", lessons=3)
    preference = {"id": made_up("pref/music"), "subjectId": lesson["subjectId"], "roomIds": [made_up("room/1")]}
    locked = lay(week([lesson], rooms=3, roomPreferences=[{**preference, "kind": "LOCK"}]))
    assert {str(entry.room_id) for entry in locked.lessons} == {made_up("room/1")}
    assert placed(week([lesson], rooms=3, roomPreferences=[{**preference, "kind": "WISH"}])) == 3


def test_replacing_groups_are_read_by_their_pupils():
    # SvA of 7a's replaces 7a's svenska: it takes none of 7a's pupils that keep 7a's maths, so both may stand at once.
    maths = post("maths", group="7a", teacher="t", lessons=5, pupilGroupId=made_up("group/7a-rest"))
    sva = post("sva", group="7a", teacher="u", lessons=5, pupilGroupId=made_up("group/sva"))
    apart = week([maths, sva], closes="09:00:00", groupConflicts=[[made_up("group/7a-rest"), made_up("group/7a")], [made_up("group/sva"), made_up("group/7a")]])
    assert placed(apart) == 10
    together = week([maths, sva], closes="09:00:00", groupConflicts=[[made_up("group/7a-rest"), made_up("group/sva")]])
    assert placed(together) == 5


def test_two_halves_of_a_class_may_be_taught_at_once_on_a_day_with_a_lunch():
    halves = [post(name, group="7a", teacher=teacher, lessons=5, pupilGroupId=made_up(f"group/{name}")) for name, teacher in (("maths", "t"), ("sva", "u"))]
    conflicts = [[made_up(f"group/{name}"), made_up("group/7a")] for name in ("maths", "sva")]
    rules = {"lunchStartTime": "09:00:00", "lunchEndTime": "09:30:00", "lunchMinutes": 30}
    request = week(halves, closes="09:30:00", groupConflicts=conflicts, rules=rules, groups=[{"id": made_up("group/7a"), "minGradeLevel": 7, "maxGradeLevel": 7}])
    assert SchedulerSolver(SETTINGS).solve(OptimizeScheduleRequest.model_validate(request)).status == "OPTIMAL"
    assert placed(request) == 10


# ---- two parts ----------------------------------------------------------------------------------------------------------------------------------------------


def parity_request() -> dict:
    """Two rooms; a lesson of every week 0-2, an odd one 0-5, an even one 1-3, an even one 2-6 and one of every week 4-6, in half hours. No week holds more than two at
    once, and the rooms cannot take all five."""
    shape = [("a", None, 0, 2), ("b", "ODD_WEEKS", 0, 5), ("c", "EVEN_WEEKS", 1, 3), ("d", "EVEN_WEEKS", 2, 6), ("e", None, 4, 6)]
    rows, frames = [], []
    for year, (name, parity, low, high) in enumerate(shape, start=1):
        more = {"minGradeLevel": year, "maxGradeLevel": year, **({"recurrence": parity} if parity else {})}
        rows.append(post(name, group=name, teacher=name, lessons=1, minutes=(high - low) * 30, **more))
        frames += [{"minGradeLevel": year, "maxGradeLevel": year, "dayOfWeek": day, "startTime": clock(480 + 30 * low), "endTime": clock(480 + 30 * high), "changeoverMinutes": 0} for day in WEEKDAYS]
    request = week(rows, rooms=2, constraints=[closed_teacher(name, day, "08:00:00", "17:00:00") for name, *_ in shape for day in (2, 3, 4, 5)])
    request["frameTimes"] = frames
    return request


def test_rooms_that_every_week_and_odd_or_even_weeks_share_are_searched_in_two_parts():
    answer = lay(parity_request())
    assert (answer.phases, len(answer.lessons)) == (2, 4)


def test_the_pooled_count_gives_an_extra_lesson_no_room_and_it_is_left_out():
    request = OptimizeScheduleRequest.model_validate(parity_request())
    solver = SchedulerSolver(SETTINGS)
    pooled, exact = Week(solver, request, pooled=True), Week(solver, request)
    assert len(pooled.room_classes) < len(exact.room_classes)
    state, _ = unplaced.search(pooled, unplaced.pins_only(pooled), rounds=6, workers=1, seed=0, deadline=float("inf"))
    assert (len(state.placed), len(unplaced.lessons_of(pooled, state))) == (5, 4)


def test_a_block_with_a_half_without_a_room_is_left_out_whole():
    block = made_up("block/b")
    request = OptimizeScheduleRequest.model_validate(week([post("slojd", group="7a", teacher="t", lessons=1, blockId=block), post("hem", group="7b", teacher="u", lessons=1, blockId=block)], rooms=1))
    held = Week(SchedulerSolver(SETTINGS), request, pooled=True)
    c = next(iter(held.lessons[0].rooms))
    assert unplaced.lessons_of(held, unplaced.State(placed={0: (0, c), 1: (0, c)})) == []


@pytest.mark.parametrize(("locked", "pinned", "phases"), [(False, False, 1), (True, False, 2), (True, True, 2), (False, True, 1)])
def test_a_lesson_that_ends_with_the_day_is_laid_and_gone_on_from(locked, pinned, phases):
    closed = [closed_teacher("t", day, "08:00:00", "17:00:00" if day == 1 else "18:00:00") for day in WEEKDAYS]
    taken = [fixed("x", day=2, start="10:00:00", end="11:00:00", roomId=made_up("room/0"))] if locked else []
    pins = {"pinnedLessons": [{"dayOfWeek": 1, "startTime": "17:00:00", "endTime": "18:00:00"}]} if pinned else {}
    request = week([post("maths", group="7a", teacher="t", lessons=1, **pins)], closes="18:00:00", rooms=2, constraints=closed, fixedLessons=taken)
    answer = lay(request)
    assert (answer.phases, days_of(answer)) == (phases, Counter({(1, "17:00"): 1}))
    assert answer.lessons[0].end_time == "18:00:00"
    assert days_of(lay(request, start=answer.lessons)) == Counter({(1, "17:00"): 1})


def test_a_pinned_lesson_the_sweep_of_the_pooled_count_would_leave_without_a_room_keeps_its_place(caplog):
    # Two like rooms, one of them taken 12-13. The three pinned lessons without a room fit only one way, and a sweep in start order does not find it.
    pins = {"one": ("08:00:00", "11:00:00"), "two": ("09:00:00", "12:00:00"), "three": ("11:00:00", "14:00:00")}
    posts = [post(name, group=name, teacher=name, lessons=1, minutes=180, pinnedLessons=[{"dayOfWeek": 1, "startTime": s, "endTime": e}]) for name, (s, e) in pins.items()]
    taken = fixed("x", day=1, start="12:00:00", end="13:00:00", roomId=made_up("room/0"))
    assert placed(week(posts, closes="17:00:00", rooms=2, fixedLessons=[taken]), rounds=0) == 3
    # Kept by the rooms taken from the exact week, not by beginning again at the pins.
    assert "break an exact row" not in caplog.text


def test_the_rooms_held_for_the_pins_are_not_swept_onto_the_others(caplog):
    # Three like rooms, one of them taken 12-13; two lessons pinned at 08-10 and one to lay at the same time.
    pins = [{"dayOfWeek": 1, "startTime": "08:00:00", "endTime": "10:00:00"}]
    posts = [post(name, group=name, teacher=name, lessons=1, minutes=120, pinnedLessons=pins) for name in ("one", "two")]
    posts.append(post("free", group="free", teacher="free", lessons=1, minutes=120))
    taken = fixed("x", day=1, start="12:00:00", end="13:00:00", roomId=made_up("room/1"))
    closed = [closed_teacher("free", day, "08:00:00", "17:00:00") for day in (2, 3, 4, 5)] + [closed_teacher("free", 1, "10:00:00", "17:00:00")]
    assert placed(week(posts, closes="13:00:00", rooms=3, fixedLessons=[taken], constraints=closed), rounds=3) == 3
    assert "break an exact row" not in caplog.text


def test_an_answer_that_lost_a_pinned_lesson_is_not_given(monkeypatch, caplog):
    pins = [{"dayOfWeek": 1, "startTime": "08:00:00", "endTime": "09:00:00"}, None]
    request = week([post("maths", group="7a", teacher="t", lessons=2, pinnedLessons=pins)])
    monkeypatch.setattr(unplaced, "search", lambda week_, state, **more: (unplaced.State(), 0))
    answer = unplaced.lay_what_fits(OptimizeScheduleRequest.model_validate(request), SETTINGS, rounds=2, workers=1)
    assert (answer.approved, answer.lessons, answer.codes, list(answer.unplaced.values())) == (False, [], ["UNPLACED_PIN_MISSING"], [2])
    assert "UNPLACED_PIN_MISSING" in caplog.text


def test_the_rows_of_shared_pupils_do_not_follow_the_ids():
    def rows(salt: str) -> list[list[int]]:
        posts = [post(f"{salt}{name}", group=f"{salt}{name}", teacher=None, lessons=2) for name in "abc"]
        shared = [[made_up(f"group/{salt}a"), made_up(f"group/{salt}b")], [made_up(f"group/{salt}b"), made_up(f"group/{salt}c")]]
        request = OptimizeScheduleRequest.model_validate(week(posts, groupConflicts=shared))
        return Week(SchedulerSolver(SETTINGS), request).pupil_rows

    assert all(rows(salt) == rows("") for salt in "pqrstuvwxyz")


def renamed(value, salt: str):
    """The request with every id a new one, the same id always the same new one."""
    if isinstance(value, dict):
        return {key: renamed(inner, salt) for key, inner in value.items()}
    if isinstance(value, list):
        return [renamed(inner, salt) for inner in value]
    if isinstance(value, str) and len(value) == 36 and value.count("-") == 4:
        return made_up(f"{salt}/{value}")
    return value


def crowded(seed: int) -> dict:
    """Six to eight groups that share pupils this way and that, in short days: a week where the order the rows are built in shows in the answer."""
    chance = random.Random(seed)
    groups = [f"g{k}" for k in range(chance.choice([6, 7, 8]))]
    conflicts = [[made_up(f"group/{a}"), made_up(f"group/{b}")] for i, a in enumerate(groups) for b in groups[i + 1 :] if chance.random() < 0.45]
    posts = [post(f"p{k}", group=g, teacher=f"t{chance.randrange(5)}", lessons=chance.randint(2, 4), minutes=chance.choice([45, 60, 75])) for k, g in enumerate(groups + groups[:3])]
    return week(posts, closes="12:00:00", rooms=4, groupConflicts=conflicts)


@pytest.mark.parametrize(("drawing", "seed"), [("crowded", 19), ("crowded", 29), ("crowded", 34), ("drawn", 3), ("drawn", 11), ("drawn_more", 4), ("drawn_more", 21), ("drawn_more", 59), ("drawn_more", 71)])
def test_the_same_week_with_new_ids_gives_the_same_answer(drawing, seed):
    request = {"crowded": crowded, "drawn": drawn, "drawn_more": drawn_more}[drawing](seed)

    def laid(salt: str) -> tuple:
        asked = renamed(request, salt)
        posts, held = {entry["id"]: n for n, entry in enumerate(asked["requirements"])}, {entry["id"]: n for n, entry in enumerate(asked["rooms"])}
        answer = unplaced.lay_what_fits(OptimizeScheduleRequest.model_validate(asked), SETTINGS, rounds=1, workers=1, seed=2)
        return answer.approved, [(posts[str(entry.requirement_id)], held[str(entry.room_id)], entry.day_of_week, entry.start_time) for entry in answer.lessons]

    first = laid("first")
    assert first == laid("second") == laid("third")


def test_a_closed_time_on_one_date_is_left_to_the_publishing_as_generate_leaves_it():
    rows = [closed_teacher("t", 1, "08:00:00", "18:00:00", date="2030-01-07")]
    rows += [{"id": made_up(f"dated/{kind}"), "resourceKind": kind, "resourceId": None if kind == "GRADE_LEVEL" else made_up(key), "date": "2030-01-07", "startTime": "08:00:00", "endTime": "18:00:00", "kind": "UNAVAILABLE",
              **({"minGradeLevel": 7, "maxGradeLevel": 7} if kind == "GRADE_LEVEL" else {})} for kind, key in (("STUDENT_GROUP", "group/7a"), ("GRADE_LEVEL", ""), ("ROOM", "room/0"))]
    request = week([post("maths", group="7a", teacher="t", lessons=5)], closes="09:00:00", rooms=1, constraints=rows)
    assert unbuilt_rules(OptimizeScheduleRequest.model_validate(request)) == []
    assert placed(request) == 5


def test_a_closed_time_on_one_date_is_not_refused_for_a_day_the_school_does_not_teach():
    rows = [closed_teacher("t", 6, "08:00:00", "09:00:00", date="2030-01-05")]
    assert placed(week([post("maths", group="7a", teacher="t", lessons=1)], constraints=rows)) == 1


@pytest.mark.parametrize("elsewhere", [{"day_of_week": 6}, {"start_time": "07:00:00"}, {"start_time": "08:02:00"}])
def test_a_start_from_another_week_is_refused_by_name(elsewhere):
    request = week([post("maths", group="7a", teacher="t", lessons=1)])
    first = lay(request)
    with pytest.raises(InvalidScheduleInputError, match="no place in this week"):
        lay(request, start=[first.lessons[0].model_copy(update=elsewhere)])


# ---- the same answer, going on from one, stopping -----------------------------------------------------------------------------------------------------------


def test_the_same_request_seed_and_one_worker_give_the_same_answer():
    request = week([post(f"p{k}", group=f"g{k % 3}", teacher=f"t{k % 4}", lessons=3, minutes=45 + 15 * (k % 2)) for k in range(5)], closes="09:45:00", rooms=2)
    first, second = lay(request, seed=5, rounds=3), lay(request, seed=5, rounds=3)
    assert first.lessons == second.lessons and first.rounds == second.rounds


def test_an_earlier_answer_is_gone_on_from_and_one_that_breaks_a_rule_is_refused():
    request = week([post("maths", group="7a", teacher="t", lessons=7)], closes="09:00:00")
    first = lay(request, rounds=1)
    again = lay(request, start=first.lessons)
    assert len(again.lessons) >= len(first.lessons)
    twice = first.lessons[:1] * 2
    with pytest.raises(InvalidScheduleInputError, match="start"):
        lay(request, start=twice)
    wrong_room = [first.lessons[0].model_copy(update={"room_id": uuid.UUID(made_up("room/none"))})]
    with pytest.raises(InvalidScheduleInputError, match="start"):
        lay(request, start=wrong_room)


def test_a_start_with_a_pinned_lesson_is_gone_on_from():
    pins = [{"dayOfWeek": 2, "startTime": "08:00:00", "endTime": "09:00:00"}, None]
    request = week([post("maths", group="7a", teacher="t", lessons=2, pinnedLessons=pins)])
    first = lay(request)
    again = lay(request, start=first.lessons)
    assert len(again.lessons) == 2 and (2, "08:00:00") in {(entry.day_of_week, entry.start_time) for entry in again.lessons}


def test_a_start_that_leaves_a_pinned_lesson_out_is_refused():
    pins = [{"dayOfWeek": 1, "startTime": "08:00:00", "endTime": "09:00:00"}, None]
    request = week([post("maths", group="7a", teacher="t", lessons=2, pinnedLessons=pins)])
    without = [lesson for lesson in lay(request).lessons if lesson.day_of_week != 1]
    with pytest.raises(InvalidScheduleInputError, match="start"):
        lay(request, start=without)


def test_a_stop_stops_the_search_and_the_count_rises_to_the_one_that_is_told():
    request = week([post("maths", group="7a", teacher="t", lessons=5)], closes="09:00:00")
    assert lay(request, stop=lambda: True).rounds == 0
    told: list[int] = []
    assert placed(request, on_better=told.append) == told[-1] == 5


def test_the_search_stops_when_everything_is_placed():
    assert lay(week([post("maths", group="7a", teacher="t", lessons=3)]), rounds=30).rounds == 1


# ---- the engine's word --------------------------------------------------------------------------------------------------------------------------------------


def lesson(name: str, *, day: int, start: str, end: str, room: int = 0) -> ScheduledLesson:
    return ScheduledLesson(requirement_id=uuid.UUID(made_up(f"post/{name}")), room_id=uuid.UUID(made_up(f"room/{room}")), day_of_week=day, start_time=start, end_time=end)


def test_the_engine_refuses_two_lessons_of_one_teacher_at_once():
    request = OptimizeScheduleRequest.model_validate(week([post("maths", group="7a", teacher="t", lessons=1), post("english", group="7b", teacher="t", lessons=1)]))
    at = {"day": 1, "start": "08:00:00", "end": "09:00:00"}
    codes = unplaced.check_answer(SETTINGS, request, [lesson("maths", room=0, **at), lesson("english", room=1, **at)])
    assert codes and codes != ["UNPLACED_BLOCK_HALF"]


def test_half_a_block_is_refused_without_asking_the_engine():
    block = made_up("block/b")
    request = OptimizeScheduleRequest.model_validate(week([post("slojd", group="7a", teacher="t", lessons=1, blockId=block), post("hem", group="7b", teacher="u", lessons=1, blockId=block)]))
    assert unplaced.check_answer(SETTINGS, request, [lesson("slojd", day=1, start="08:00:00", end="09:00:00")]) == ["UNPLACED_BLOCK_HALF"]


def test_nothing_laid_needs_no_word():
    request = OptimizeScheduleRequest.model_validate(week([post("maths", group="7a", teacher="t", lessons=1)]))
    assert unplaced.check_answer(SETTINGS, request, []) == []


def test_an_answer_the_engine_does_not_accept_is_not_given(monkeypatch):
    monkeypatch.setattr(unplaced, "check_answer", lambda *args, **more: ["NO_SUCH_THING"])
    answer = unplaced.lay_what_fits(OptimizeScheduleRequest.model_validate(week([post("maths", group="7a", teacher="t", lessons=2)])), SETTINGS, rounds=2, workers=1)
    assert (answer.approved, answer.lessons, answer.codes, list(answer.unplaced.values())) == (False, [], ["NO_SUCH_THING"], [2])


def test_a_lock_too_small_for_its_lessons_is_laid_as_far_as_it_goes_and_other_refusals_stand():
    lesson = post("music", group="7a", teacher="t", lessons=22, minutes=180)  # more hours than the room has in a week
    lock = {"id": made_up("pref/music"), "subjectId": lesson["subjectId"], "roomIds": [made_up("room/1")], "kind": "LOCK"}
    request = OptimizeScheduleRequest.model_validate(week([lesson], closes="11:00:00", roomPreferences=[lock]))
    with pytest.raises(InvalidScheduleInputError) as engine:  # Generera refuses the week
        SchedulerSolver(SETTINGS).solve(request)
    assert engine.value.code == "ROOM_LOCK_WEEK_TOO_SMALL"
    assert len(lay(week([lesson], closes="11:00:00", roomPreferences=[lock]), rounds=2).lessons) == 5
    long = post("long", group="7a", teacher="t", lessons=1, minutes=180)
    with pytest.raises(InvalidScheduleInputError) as refused:
        lay(week([long], closes="10:00:00"))
    assert refused.value.code != "ROOM_LOCK_WEEK_TOO_SMALL"


def test_the_weeks_of_the_periods_go_with_the_placements_when_the_answer_is_checked():
    maths = post("maths", group="7a", teacher="t", lessons=1)
    placements = {"lessons": [{"fixedLessonId": made_up("fixed/p"), "requirementId": maths["id"]}], "requirements": [{**maths, "periods": [True, False]}]}
    request = week([maths], fixedLessons=[fixed("p", day=2, start="08:00:00", end="09:00:00")], placements=placements, periodWeeks=[3, 4])
    assert placed(request) == 1


@pytest.mark.parametrize(
    ("frames", "standing", "code"),
    [
        (("08:00:00", "13:00:00"), [fixed("lunch", day=1, start="10:00:00", end="11:00:00", group="7a")], "LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK"),
        (("12:00:00", "17:00:00"), [], "LUNCH_NO_SERVING_FOR_GROUP"),
    ],
)
def test_a_lunch_that_cannot_be_held_is_said_with_the_engines_code_beside_a_lock_too_small(frames, standing, code):
    music = post("music", group="7a", teacher="t", lessons=22, minutes=180)  # more hours than the room has in a week
    lock = {"id": made_up("pref/music"), "subjectId": music["subjectId"], "roomIds": [made_up("room/1")], "kind": "LOCK"}
    rules = {"lunchStartTime": "10:00:00", "lunchEndTime": "11:00:00", "lunchMinutes": 30}
    request = week([music], opens=frames[0], closes=frames[1], roomPreferences=[lock], rules=rules, fixedLessons=standing, groups=[{"id": made_up("group/7a"), "minGradeLevel": 7, "maxGradeLevel": 7}])
    with pytest.raises(InvalidScheduleInputError) as refused:
        lay(request)
    assert refused.value.code == code


@pytest.mark.parametrize(
    ("lessons", "more", "asked", "ended"),
    [
        (3, {}, {}, "ALL_LAID"),
        (7, {}, {"rounds": 2}, "ROUNDS"),
        (7, {"deadlineSeconds": 0.001}, {}, "CLOCK"),
        (7, {}, {"stop": lambda: True}, "STOPPED"),
    ],
)
def test_the_answer_says_why_the_search_ended(lessons, more, asked, ended):
    answer = lay(week([post("maths", group="7a", teacher="t", lessons=lessons)], closes="09:00:00", **more), **asked)
    assert answer.ended == ended


def test_a_lesson_that_can_never_go_does_not_keep_a_run_from_being_all_laid():
    closed = [closed_teacher("u", day, "08:00:00", "17:00:00") for day in WEEKDAYS]
    answer = lay(week([post("maths", group="7a", teacher="t", lessons=2), post("english", group="7b", teacher="u", lessons=1)], constraints=closed))
    assert (answer.ended, sum(answer.unplaced.values())) == ("ALL_LAID", 1)


def test_the_parts_of_a_run_in_two_get_their_share_of_the_rounds_and_the_clock(monkeypatch):
    seen: list[tuple] = []

    def spy(week_, state, *, rounds, deadline, **more):
        seen.append((week_.pooled, rounds, deadline))
        return state, 0 if week_.pooled else rounds  # the pooled part cut short by the caller, the exact one spent its rounds

    monkeypatch.setattr(unplaced, "search", spy)
    monkeypatch.setattr(unplaced.time, "monotonic", lambda: 1000.0)
    answer = lay({**parity_request(), "search": {"maxSeconds": 30}}, rounds=12)
    share = 30 - (unplaced.CHECK_RESERVE_SECONDS + unplaced.CHECK_RESERVE_PER_LESSON * 5)
    assert [(pooled, rounds) for pooled, rounds, _ in seen] == [(True, 8), (False, 4)]
    assert [deadline for _, _, deadline in seen] == pytest.approx([1000 + share * unplaced.POOLED_SHARE, 1000 + share])
    assert answer.ended == "STOPPED"  # a part cut short counts for the whole


def test_a_pooled_part_that_breaks_an_exact_row_is_thrown_away_and_the_pins_are_begun_from(monkeypatch, caplog):
    begun: list[tuple[bool, int]] = []
    searched = unplaced.search

    def spy(week_, state, **more):
        begun.append((week_.pooled, len(state.placed)))
        return searched(week_, state, **more)

    monkeypatch.setattr(unplaced, "search", spy)
    monkeypatch.setattr(unplaced, "holds", lambda *args, **more: False)
    assert len(lay(parity_request()).lessons) == 4
    assert begun == [(True, 0), (False, 0)]
    assert "break an exact row" in caplog.text


def test_the_search_takes_no_step_past_its_clock_and_gives_a_step_no_more_than_is_left(monkeypatch):
    exact = Week(SchedulerSolver(SETTINGS), OptimizeScheduleRequest.model_validate(week([post("maths", group="7a", teacher="t", lessons=7)], closes="09:00:00")))
    _, done = unplaced.search(exact, unplaced.pins_only(exact), rounds=3, workers=1, seed=0, deadline=unplaced.time.monotonic() - 1)
    assert done == 0
    limits: list[float] = []
    built = unplaced._solver_of

    def recorded(limit, *args):
        limits.append(limit)
        return built(limit, *args)

    monkeypatch.setattr(unplaced, "_solver_of", recorded)
    unplaced.search(exact, unplaced.pins_only(exact), rounds=2, workers=1, seed=0, deadline=unplaced.time.monotonic() + 3)
    assert limits and all(limit <= 3 for limit in limits)


def test_two_lessons_that_stand_at_once_in_one_room_take_one_room_of_the_pooled_count():
    stands = [fixed("a", day=1, start="08:00:00", end="09:00:00", roomId=made_up("room/0")), fixed("b", day=1, start="08:30:00", end="09:30:00", group="third", roomId=made_up("room/0"))]
    request = OptimizeScheduleRequest.model_validate(week([post("maths", group="7a", teacher="t", lessons=1)], rooms=2, fixedLessons=stands))
    solver = SchedulerSolver(SETTINGS)
    held = Week(solver, request, pooled=True)
    assert [spans for spans in held.demand.values()] == [[(0, solver._grid.minutes_to_slots(90), None)]]


def test_no_row_of_odd_and_even_weeks_is_ever_joined_whatever_its_size(monkeypatch):
    # An engine row may join the parts of a very large one, which is stricter than the rule: here no row may, however small the limits are.
    monkeypatch.setattr(weeks_module, "PART_LIMIT", 1)
    monkeypatch.setattr(weeks_module, "ROW_LIMIT", 0)
    posts = [post(name, group="7a", teacher="t", lessons=5, recurrence=parity) for name, parity in (("odd", "ODD_WEEKS"), ("even", "EVEN_WEEKS"))]
    request = OptimizeScheduleRequest.model_validate(week(posts, closes="09:00:00", rooms=1, rules={"maxLessonsPerDayPerGroup": 1}))
    exact = Week(SchedulerSolver(SETTINGS), request)
    state, _ = unplaced.search(exact, unplaced.pins_only(exact), rounds=6, workers=1, seed=0, deadline=float("inf"))
    assert len(state.placed) == 10


def test_half_a_block_that_can_never_be_placed_is_not_searched_for():
    block = made_up("block/b")
    two = [post("slojd", group="7a", teacher="t", lessons=1, blockId=block), post("hem", group="7b", teacher="u", lessons=1, blockId=block, requiredRoomType="MUSIC")]
    request = OptimizeScheduleRequest.model_validate(week(two))
    assert Week(SchedulerSolver(SETTINGS), request).placeable == []


def test_the_clock_of_a_run_is_the_engines_budget_and_a_request_can_only_shorten_it(monkeypatch):
    seen: list[float] = []

    def spy(week_, state, *, deadline, **more):
        seen.append(deadline)
        return state, 0

    monkeypatch.setattr(unplaced, "search", spy)
    monkeypatch.setattr(unplaced.time, "monotonic", lambda: 1000.0)
    for more in ({}, {"search": {"maxSeconds": 7}}, {"search": {"maxSeconds": 600}}, {"deadlineSeconds": 12}, {"deadlineSeconds": 2}):
        lay(week([post("maths", group="7a", teacher="t", lessons=3)], **more))
    # The search ends early by what the check of its answer is given: a second and a little a lesson, and never more than a quarter of the clock.
    check = unplaced.CHECK_RESERVE_SECONDS + 3 * unplaced.CHECK_RESERVE_PER_LESSON
    assert seen == pytest.approx([1030 - check, 1007 - check, 1030 - check, 1012 - check, 1001.5])


def test_the_check_is_left_more_of_the_clock_for_each_weekly_closed_time_of_a_room(monkeypatch):
    seen: list[float] = []

    def spy(week_, state, *, deadline, **more):
        seen.append(deadline)
        return state, 0

    monkeypatch.setattr(unplaced, "search", spy)
    monkeypatch.setattr(unplaced.time, "monotonic", lambda: 1000.0)
    closed = room_closed(0, "08:00:00", "09:00:00") + room_closed(1, "09:00:00", "10:00:00")  # ten rows that count
    others = [
        {**closed[0], "id": made_up("dated"), "date": "2030-01-07"},  # one date acts at publishing
        {**closed[0], "id": made_up("elsewhere"), "resourceId": made_up("room/7")},  # a room the request does not hold
        closed_teacher("t", 1, "08:00:00", "09:00:00"),
    ]
    for rows in (closed + others, others):
        lay(week([post("maths", group="7a", teacher="t", lessons=20)], rooms=2, constraints=rows))
    a_lesson = unplaced.CHECK_RESERVE_PER_LESSON
    a_row = unplaced.CHECK_RESERVE_PER_LESSON_AND_CLOSED_ROOM_TIME
    assert seen == pytest.approx([
        1030 - unplaced.CHECK_RESERVE_SECONDS - 20 * (a_lesson + 10 * a_row),
        1030 - unplaced.CHECK_RESERVE_SECONDS - 20 * a_lesson,
    ], abs=1e-6, rel=0)


# ---- A2: two teachers, closed times of classes, years and rooms, split lengths, the spread of a post over the week, rasts ----------------------------------


def engine_lays(request: dict) -> bool:
    """Whether the engine's own model lays every lesson of the request (it refuses, or finds no week, otherwise)."""
    try:
        return SchedulerSolver(SETTINGS).solve(OptimizeScheduleRequest.model_validate(request)).status in ("OPTIMAL", "FEASIBLE")
    except InvalidScheduleInputError:
        return False


def all_of(request: dict, *, lessons: int) -> dict:
    """The request with its first post asked for `lessons` lessons."""
    return {**request, "requirements": [{**request["requirements"][0], "lessonsPerWeek": lessons}, *request["requirements"][1:]]}


def laid_as_the_engine(request: dict, laid: int) -> unplaced.UnplacedAnswer:
    """What fits is `laid` of the first post's lessons, and the engine agrees: it lays that many and no more."""
    answer = lay(request)
    assert len(answer.lessons) == laid
    assert engine_lays(all_of(request, lessons=laid)), "the engine does not lay what the model says fits"
    assert not engine_lays(all_of(request, lessons=laid + 1)), "the engine lays one more than the model says fits"
    return answer


def one_start_a_day(*, lessons: int = 5, **more) -> dict:
    """A post of an hour for 7a in a school open one hour a day: one lesson a day fits."""
    return week([post("maths", group="7a", teacher="t", lessons=lessons, **more.pop("post_", {}))], closes="09:00:00", **more)


@pytest.mark.parametrize(
    ("closed", "laid"),
    [
        ([closed_teacher("v", 1, "08:00:00", "09:00:00")], 4),  # the second teacher is away on Monday
        ([closed_teacher("t", 1, "08:00:00", "09:00:00"), closed_teacher("v", 2, "08:00:00", "09:00:00")], 3),  # and the first on Tuesday
        ([closed_teacher("w", 1, "08:00:00", "09:00:00")], 5),  # somebody else's Monday
    ],
)
def test_the_closed_times_of_both_teachers_take_a_lesson_of_two(closed, laid):
    laid_as_the_engine(all_of(one_start_a_day(post_={"coTeacherId": made_up("teacher/v")}, constraints=closed), lessons=5), min(laid, 5))


@pytest.mark.parametrize("standing", [{"teacherId": made_up("teacher/v")}, {"coTeacherId": made_up("teacher/v")}])
def test_a_lesson_that_stands_keeps_the_second_teacher_away(standing):
    request = one_start_a_day(post_={"coTeacherId": made_up("teacher/v")}, fixedLessons=[fixed("monday", day=1, start="08:00:00", end="09:00:00", group="other", **standing)])
    laid_as_the_engine(request, 4)


def test_a_post_that_names_one_teacher_twice_is_left_out_and_the_others_are_laid():
    # The API refuses such a row. The engine counts the person twice, so it accepts no time for the post.
    posts = [post("maths", group="7a", teacher="t", lessons=3, coTeacherId=made_up("teacher/t")), post("english", group="7b", teacher="v", lessons=3)]
    answer = lay(week(posts))
    assert len(answer.lessons) == 3 and sum(answer.unplaced.values()) == 3


def test_one_teacher_is_in_one_place_as_first_or_second():
    shared = [post("maths", group="7a", teacher="t", lessons=3, coTeacherId=made_up("teacher/v")), post("english", group="7b", teacher="v", lessons=3)]
    answer = lay(week(shared, closes="09:00:00"))
    assert len(answer.lessons) == 5 and len(days_of(answer)) == 5  # v teaches in every one of the five slots


@pytest.mark.parametrize(
    ("row", "laid"),
    [
        ({"resourceKind": "STUDENT_GROUP", "resourceId": made_up("group/7a")}, 4),
        ({"resourceKind": "STUDENT_GROUP", "resourceId": made_up("group/7b")}, 5),
        ({"resourceKind": "GRADE_LEVEL", "minGradeLevel": 7, "maxGradeLevel": 9}, 4),
        ({"resourceKind": "GRADE_LEVEL", "maxGradeLevel": 7}, 4),
        ({"resourceKind": "GRADE_LEVEL", "minGradeLevel": 4, "maxGradeLevel": 6}, 5),
        ({"resourceKind": "ROOM", "resourceId": made_up("room/0")}, 4),
        ({"resourceKind": "ROOM", "resourceId": made_up("room/7")}, 5),  # a room the request does not hold
        ({"resourceKind": "ROOM", "resourceId": made_up("room/0"), "date": "2030-01-07"}, 5),  # one date acts at publishing
    ],
)
def test_a_closed_time_of_a_class_a_year_or_a_room_takes_the_starts_that_run_into_it(row, laid):
    closed = {"id": made_up("c"), "dayOfWeek": 1, "startTime": "08:30:00", "endTime": "09:00:00", "kind": "UNAVAILABLE", **row}
    laid_as_the_engine(one_start_a_day(rooms=1, constraints=[closed]), laid)


@pytest.mark.parametrize(
    ("row", "laid"),
    [
        # The class is not there 09:00-09:30, so its meal is after, and the lesson that would follow that closed half hour has no room beside it: one a day.
        ({"resourceKind": "STUDENT_GROUP", "resourceId": made_up("group/7a")}, 5),
        # A year's reservation keeps lessons out and says nothing about the meal, which is eaten in that half hour: two a day.
        ({"resourceKind": "GRADE_LEVEL", "minGradeLevel": 7, "maxGradeLevel": 7}, 6),
    ],
)
def test_the_lunch_reads_a_closed_time_as_the_engine_reads_it(row, laid):
    closed = [{"id": made_up(f"c/{day}"), "dayOfWeek": day, "startTime": "09:00:00", "endTime": "09:30:00", "kind": "UNAVAILABLE", **row} for day in WEEKDAYS]
    request = week([post("maths", group="7a", teacher="t", lessons=6)], closes="10:30:00", constraints=closed,
                   rules={"lunchStartTime": "09:00:00", "lunchEndTime": "10:30:00", "lunchMinutes": 30}, groups=[{"id": made_up("group/7a"), "minGradeLevel": 7, "maxGradeLevel": 7}])
    assert placed(request) == laid
    assert engine_lays(all_of(request, lessons=laid)) and (laid == 6 or not engine_lays(all_of(request, lessons=laid + 1)))


def room_closed(room: int, start: str, end: str, days=WEEKDAYS) -> list[dict]:
    return [{"id": made_up(f"closed/room/{room}/{day}/{start}"), "resourceKind": "ROOM", "resourceId": made_up(f"room/{room}"), "dayOfWeek": day,
             "startTime": start, "endTime": end, "kind": "UNAVAILABLE"} for day in days]


def test_a_closed_time_inside_another_does_not_shorten_it():
    # Closed the first hour and, inside it, a quarter of it: an hour's lesson in a school that shuts at 09:30 has no start.
    rows = room_closed(0, "08:00:00", "09:00:00") + room_closed(0, "08:15:00", "08:30:00")
    assert placed(week([post("maths", group="7a", teacher="t", lessons=1)], closes="09:30:00", rooms=1, constraints=rows)) == 0


def test_the_other_room_is_taken_where_one_is_closed():
    answer = lay(one_start_a_day(rooms=2, constraints=room_closed(0, "08:00:00", "09:00:00")))
    assert len(answer.lessons) == 5 and {str(lesson.room_id) for lesson in answer.lessons} == {made_up("room/1")}


def test_rooms_closed_at_different_hours_are_given_as_they_are_open():
    # Room 0 is closed the first hour and room 1 the second: one lesson a day in each, and none halfway, which neither room has.
    two = [post("maths", group="7a", teacher="t", lessons=10), post("english", group="7b", teacher="u", lessons=10)]
    answer = lay(week(two, rooms=2, constraints=room_closed(0, "08:00:00", "09:00:00") + room_closed(1, "09:00:00", "10:00:00")))
    assert len(answer.lessons) == 10
    assert {(str(lesson.room_id), lesson.start_time) for lesson in answer.lessons} == {(made_up("room/1"), "08:00:00"), (made_up("room/0"), "09:00:00")}


def test_a_closed_room_takes_nothing_beside_a_lesson_that_stands_in_it():
    # One room of two is closed all week and the other has a lesson standing on Monday: four lessons go.
    answer = lay(one_start_a_day(rooms=2, constraints=room_closed(0, "08:00:00", "09:00:00"), fixedLessons=[fixed("monday", day=1, start="08:00:00", end="09:00:00", roomId=made_up("room/1"))]))
    assert len(answer.lessons) == 4


def test_a_pin_in_a_closed_room_is_refused():
    pins = [{"dayOfWeek": 1, "startTime": "08:00:00", "endTime": "09:00:00", "roomId": made_up("room/0")}]
    with pytest.raises((UnplacedRefusal, InvalidScheduleInputError)):
        lay(one_start_a_day(lessons=1, rooms=2, constraints=room_closed(0, "08:00:00", "09:00:00", days=(1,)), post_={"pinnedLessons": pins}))


def monday_open(*, minutes: list[int], **more) -> dict:
    """A post with these lengths whose teacher is in only on Monday, in a school open two hours a day."""
    return week([post("maths", group="7a", teacher="t", lessons=len(minutes), minutes=max(minutes), lessonLengths=minutes, **more)],
                constraints=[closed_teacher("t", day, "08:00:00", "17:00:00") for day in (2, 3, 4, 5)])


def minutes_of(entry: ScheduledLesson) -> int:
    return (int(entry.end_time[:2]) * 60 + int(entry.end_time[3:5])) - (int(entry.start_time[:2]) * 60 + int(entry.start_time[3:5]))


def lengths_of(answer: unplaced.UnplacedAnswer) -> list[int]:
    return sorted(minutes_of(entry) for entry in answer.lessons)


def test_split_lengths_are_laid_as_long_as_each_is():
    assert lengths_of(lay(monday_open(minutes=[80, 40]))) == [40, 80]  # 80 and 40 are the whole of Monday; two of 80 are not


def test_what_does_not_fit_of_split_lengths_is_counted_and_the_answer_names_what_went():
    answer = lay(monday_open(minutes=[80, 40, 80]))
    assert lengths_of(answer) == [40, 80] and list(answer.unplaced.values()) == [1]


def test_one_short_lesson_of_split_lengths_is_checked_as_one_short_lesson():
    # Only the 40 fits: the engine must be asked about a post of one lesson of 40 minutes, and not of 80.
    request = week([post("maths", group="7a", teacher="t", lessons=2, minutes=80, lessonLengths=[80, 40])],
                   constraints=[closed_teacher("t", day, "08:00:00", "17:00:00") for day in (2, 3, 4, 5)] + [closed_teacher("t", 1, "08:40:00", "17:00:00")])
    answer = lay(request)
    assert lengths_of(answer) == [40] and answer.approved


def test_a_pinned_lesson_of_split_lengths_keeps_its_place():
    pins = [None, {"dayOfWeek": 1, "startTime": "09:20:00", "endTime": "10:00:00"}]
    answer = lay(monday_open(minutes=[80, 40], pinnedLessons=pins))
    assert lengths_of(answer) == [40, 80] and ("09:20:00" in {lesson.start_time for lesson in answer.lessons})


def spread_week(*, lessons: int = 10, **more) -> dict:
    """A post in a school open four hours a day, asked for more than a rule over the days lets through."""
    return week([post("maths", group="7a", teacher="t", lessons=lessons, **more)], closes="12:00:00")


@pytest.mark.parametrize(
    ("rule_", "laid"),
    [
        ({"maxLessonsPerDay": 1}, 5),
        ({"maxLessonsPerDay": 1, "lockedDays": [1]}, 4),  # one of the post stands on Monday
        ({"maxLessonsPerDay": 2, "lockedDays": [1, 1]}, 8),  # two on Monday, which takes the day; two each of the other four
        ({"maxLessonsPerDay": 1, "lockedDays": [1, 1]}, 4),
        ({"maxLessonsPerDay": 1, "minDaysBetween": 2}, 3),  # Monday, Wednesday, Friday
        ({"maxLessonsPerDay": 1, "minDaysBetween": 3}, 2),  # Monday and Thursday, or Tuesday and Friday
        ({"maxLessonsPerDay": 1, "minDaysBetween": 2, "lockedDays": [3]}, 2),  # Tuesday and Thursday are shut beside it, Wednesday is taken
        ({"maxLessonsPerDay": 2, "minDaysBetween": 2, "lockedDays": [3]}, 5),  # Wednesday has one more, Monday and Friday two
    ],
)
def test_a_post_is_spread_over_the_week_as_its_rule_says(rule_, laid):
    answer = laid_as_the_engine(spread_week(**rule_), laid)
    per_day = Counter(lesson.day_of_week for lesson in answer.lessons)
    assert max(per_day.values()) <= rule_["maxLessonsPerDay"]


@pytest.mark.parametrize(("rule_", "laid"), [({"minDaysBetween": 2}, 3), ({"minDaysBetween": 2, "lockedDays": [2]}, 2)])
def test_days_apart_without_a_number_keeps_neighbouring_days_free(rule_, laid):
    laid_as_the_engine(all_of(one_start_a_day(post_=rule_), lessons=5), laid)


def test_each_post_has_its_own_number():
    two = [post(name, group="7a", teacher=name, lessons=5, maxLessonsPerDay=1) for name in ("maths", "english")]
    answer = lay(week(two, closes="12:00:00"))
    assert len(answer.lessons) == 10 and {count for count in Counter((e.requirement_id, e.day_of_week) for e in answer.lessons).values()} == {1}


def test_the_lengths_of_a_split_post_share_one_number_a_day():
    request = week([post("maths", group="7a", teacher="t", lessons=7, minutes=80, lessonLengths=[80, 80, 80, 40, 40, 40, 40], maxLessonsPerDay=1)], closes="12:00:00")
    answer = lay(request)
    assert len(answer.lessons) == 5 and lengths_of(answer) == [40, 40, 80, 80, 80]


@pytest.mark.parametrize(
    ("pins", "locked", "apart"),
    [
        ([1, 1], [], None),  # two on Monday with room for one
        ([1], [1], None),  # one beside a lesson of the post that stands there
        ([2], [1], 2),  # one on the day after a locked one, under days apart
        ([1, 2], [], 2),  # two on days that follow one another
    ],
)
def test_pinned_lessons_that_break_the_spread_are_refused_as_the_engine_refuses_them(pins, locked, apart):
    pinned_ = [{"dayOfWeek": day, "startTime": f"{8 + n:02d}:00:00", "endTime": f"{9 + n:02d}:00:00"} for n, day in enumerate(pins)]
    more = {"maxLessonsPerDay": 1, "lockedDays": locked, "pinnedLessons": pinned_}
    if apart is not None:
        more["minDaysBetween"] = apart
    request = spread_week(lessons=len(pins), **more)
    assert not engine_lays(request)
    with pytest.raises((UnplacedRefusal, InvalidScheduleInputError)):
        lay(request)


def test_a_pinned_lesson_within_the_spread_stays_and_the_others_keep_away_from_it():
    pins = [{"dayOfWeek": 2, "startTime": "08:00:00", "endTime": "09:00:00"}] + [None] * 4
    answer = lay(spread_week(lessons=5, maxLessonsPerDay=1, minDaysBetween=2, pinnedLessons=pins))
    days = sorted(lesson.day_of_week for lesson in answer.lessons)
    # Thursday and Friday are equally good beside the pinned Tuesday, and which one is taken is CP-SAT's choice.
    assert len(days) == 2 and days[0] == 2 and days[1] in (4, 5) and ("08:00:00" in {lesson.start_time for lesson in answer.lessons})


def rast(start: str, end: str, **more) -> dict:
    return {"minGradeLevel": 7, "maxGradeLevel": 7, "startTime": start, "endTime": end, **more}


@pytest.mark.parametrize(
    ("rasts", "laid"),
    [
        ([], 10),
        ([rast("09:00:00", "09:15:00")], 5),  # only the first hour is free of it
        ([rast("09:00:00", "09:15:00", dayOfWeek=1)], 9),
        ([{**rast("09:00:00", "09:15:00"), "minGradeLevel": 1, "maxGradeLevel": 6}], 10),  # not their rast
        ([rast("08:45:00", "09:15:00")], 0),
    ],
)
def test_a_rast_keeps_teaching_out(rasts, laid):
    request = week([post("maths", group="7a", teacher="t", lessons=10)], rasts=rasts)
    if laid == 0:
        with pytest.raises(InvalidScheduleInputError) as refused:
            lay(request)
        assert refused.value.code == "RAST_NO_STRETCH_FOR_REQUIREMENT"
        return
    laid_as_the_engine(request, laid)


# ---- what is refused ----------------------------------------------------------------------------------------------------------------------------------------


def reached() -> tuple[set[type], dict[tuple[type, str], frozenset[str]]]:
    """The models a request holds under fields that are not refused, however deep, and the words of each field that takes one of a few."""
    models, words, waiting = set(), {}, [OptimizeScheduleRequest]
    while waiting:
        model = waiting.pop()
        if model in models:
            continue
        models.add(model)
        for name, info in model.model_fields.items():
            if FIELDS.get(model, {}).get(name) is Use.REFUSED:
                continue
            annotations = [info.annotation]
            while annotations:
                annotation = annotations.pop()
                if isinstance(annotation, type) and issubclass(annotation, BaseModel):
                    waiting.append(annotation)
                elif isinstance(annotation, type) and issubclass(annotation, Enum):
                    words[(model, name)] = frozenset(str(member.value) for member in annotation)
                elif typing.get_origin(annotation) is typing.Literal:
                    said = frozenset(value for value in typing.get_args(annotation) if isinstance(value, str))
                    if said:
                        words[(model, name)] = words.get((model, name), frozenset()) | said
                else:
                    annotations.extend(typing.get_args(annotation))
    return models, words


def test_every_field_of_the_request_is_named_and_no_other():
    models, words = reached()
    assert models == set(FIELDS), sorted(model.__name__ for model in models ^ set(FIELDS))
    for model, table in FIELDS.items():
        assert set(table) == set(model.model_fields), f"{model.__name__}: {set(table) ^ set(model.model_fields)}"
    assert words == VALUES


def rule(change, named):
    return pytest.param(change, named, id=named)


@pytest.mark.parametrize(
    ("change", "named"),
    [
        rule(lambda r: r.update(rules={"diningSeats": 30}), "rules.dining_seats"),
        rule(lambda r: r.update(rasts=[{"minGradeLevel": 7, "maxGradeLevel": 7, "dayOfWeek": 1, "startTime": "08:30:00", "endTime": "08:45:00", "requiresLessonBefore": True}]), "rasts.requires_lesson_before"),
        rule(lambda r: r["requirements"][0].update(lessonsPerWeek=2, lessonTeacherIds=[made_up("teacher/t"), made_up("teacher/u")]), "requirements.lesson_teacher_ids"),
        rule(lambda r: r.update(fixedLessons=[fixed("x", day=1, start="08:00:00", end="09:00:00", periods=[True, False])]), "fixed_lessons.periods"),
        rule(lambda r: r.update(teacherWorkRules=[{"id": made_up("w"), "teacherId": made_up("teacher/t"), "maxTeachingMinutesPerDay": 300}]), "teacher_work_rules.max_teaching_minutes_per_day"),
    ],
)
def test_a_rule_the_model_does_not_build_is_refused_by_name(change, named):
    request = week([post("maths", group="7a", teacher="t", lessons=1)])
    change(request)
    parsed = OptimizeScheduleRequest.model_validate(request)
    assert unbuilt_rules(parsed) == [named]
    with pytest.raises(UnplacedRuleNotBuilt) as refused:
        unplaced.lay_what_fits(parsed, SETTINGS)
    assert refused.value.rules == [named]


def test_a_rast_that_asks_for_a_lesson_before_it_is_refused_by_its_code_and_every_refusal_is_logged(caplog):
    asking = week([post("maths", group="7a", teacher="t", lessons=1)], rasts=[rast("09:00:00", "09:15:00", requiresLessonBefore=True)])
    travel = week([post("maths", group="7a", teacher="t", lessons=1)], rules={"diningSeats": 30})
    said = []
    for request, code in ((asking, "UNPLACED_RAST_ASKS_LESSON_BEFORE"), (travel, "")):
        caplog.clear()
        with caplog.at_level(logging.INFO, logger="app.solver.unplaced_fields"), pytest.raises(UnplacedRuleNotBuilt) as refused:
            unplaced.lay_what_fits(OptimizeScheduleRequest.model_validate(request), SETTINGS)
        assert refused.value.code == code
        said.append(caplog.text)
    assert "code=UNPLACED_RAST_ASKS_LESSON_BEFORE, rules=rasts.requires_lesson_before]" in said[0]
    assert "code=none, rules=rules.dining_seats]" in said[1]


# ---- what it all rests on: a week that keeps the rules still keeps them with a lesson taken away --------------------------------------------------------------


def test_a_rast_that_asks_for_a_lesson_before_it_does_not_let_one_be_taken_away():
    # Why that rule is refused: the engine accepts the two lessons round the rast, and not the second without the first.
    # The engine asks the rule of the classes of the list, so the list is there.
    request = OptimizeScheduleRequest.model_validate(week([post("maths", group="7a", teacher="t", lessons=2)], closes="11:00:00",
                                                          rasts=[rast("09:00:00", "09:15:00", requiresLessonBefore=True)], groups=[{"id": made_up("group/7a"), "minGradeLevel": 7, "maxGradeLevel": 7}]))
    both = [lesson("maths", day=1, start="08:00:00", end="09:00:00"), lesson("maths", day=1, start="09:15:00", end="10:15:00")]
    assert unplaced.check_answer(SETTINGS, request, both) == []
    assert unplaced.check_answer(SETTINGS, request, both[1:]) != []


def units_of(request: OptimizeScheduleRequest, lessons: list[ScheduledLesson]) -> list[list[ScheduledLesson]]:
    """What can be taken away at once: one lesson, or a block's lessons at one time."""
    block_of = {requirement.id: requirement.block_id for requirement in request.requirements}
    units: dict[object, list[ScheduledLesson]] = {}
    for n, entry in enumerate(lessons):
        block = block_of[entry.requirement_id]
        units.setdefault((block, entry.day_of_week, entry.start_time) if block else n, []).append(entry)
    return list(units.values())


def accepted_without(request: OptimizeScheduleRequest, units: list[list[ScheduledLesson]], gone: set[int]) -> list[str]:
    return unplaced.check_answer(SETTINGS, request, [entry for n, unit in enumerate(units) if n not in gone for entry in unit])


def test_a_week_the_engine_laid_is_accepted_with_lessons_taken_away(oracle):
    # Every rule the model holds is in these weeks (the test of the fields above), so a rule that does not allow it falls here.
    asked = 0
    for entry in oracle:
        if entry["status"] not in ("OPTIMAL", "FEASIBLE") or over_the_number(entry["request"], entry["lessons"]):
            continue
        request, chance = entry["request"], random.Random(f"away/{entry['seed']}")
        units = units_of(request, entry["lessons"])
        gone_sets = [{n} for n in chance.sample(range(len(units)), min(len(units), 6))]
        gone_sets += [set(chance.sample(range(len(units)), max(1, len(units) // 2))) for _ in range(2)]
        for gone in gone_sets:
            assert accepted_without(request, units, gone) == [], f"seed {entry['seed']}: not accepted without {sorted(gone)}"
            asked += 1
    assert asked > 500


def test_every_part_of_a_week_with_the_new_rules_is_accepted():
    # Two teachers, one of them leading another post, days apart beside a locked day, split lengths, a rast, a closed class and a closed room.
    posts = [
        post("maths", group="7a", teacher="t", lessons=2, coTeacherId=made_up("teacher/v"), maxLessonsPerDay=1, minDaysBetween=2, lockedDays=[3]),
        post("english", group="7a", teacher="v", lessons=4, minutes=60, lessonLengths=[60, 40, 40, 40], maxLessonsPerDay=2, lockedDays=[1]),
        post("art", group="7b", teacher="t", lessons=2, maxLessonsPerDay=1),
    ]
    closed = [{"id": made_up("c/class"), "resourceKind": "STUDENT_GROUP", "resourceId": made_up("group/7a"), "dayOfWeek": 2, "startTime": "08:00:00", "endTime": "09:30:00", "kind": "UNAVAILABLE"}]
    request = OptimizeScheduleRequest.model_validate(
        week(posts, closes="11:00:00", rooms=2, constraints=closed + room_closed(0, "08:00:00", "10:00:00", days=(1, 5)), rasts=[rast("09:30:00", "09:45:00")]))
    response = SchedulerSolver(SETTINGS).solve(request)
    assert response.status in ("OPTIMAL", "FEASIBLE") and len(response.lessons) == 8
    units = units_of(request, response.lessons)
    for taken in range(2 ** len(units)):
        gone = {n for n in range(len(units)) if taken >> n & 1}
        assert accepted_without(request, units, gone) == [], f"not accepted without {sorted(gone)}"


def test_a_week_too_large_for_the_check_is_refused_before_the_search(monkeypatch):
    posts = [post(f"p{n}", group="7a", teacher=f"t{n}", lessons=3, maxLessonsPerDay=1) for n in range(3)]
    request = OptimizeScheduleRequest.model_validate(week(posts, rooms=1))
    solver = SchedulerSolver(SETTINGS)
    with_them, without = solver._estimate_model_size(request), solver._estimate_model_size(unplaced._without_spread(request))
    assert with_them > without
    monkeypatch.setattr(SchedulerSolver, "MAX_MODEL_COMPLEXITY", without)
    with pytest.raises(InvalidScheduleInputError) as refused:
        unplaced.lay_what_fits(request, SETTINGS, rounds=2, workers=1)
    assert refused.value.code == "INPUT_MODEL_TOO_LARGE"


def test_wishes_and_hints_are_not_refused():
    request = week(
        [post("maths", group="7a", teacher="t", lessons=1, lockedDays=[1])],
        constraints=[{**closed_teacher("t", 1, "08:00:00", "09:00:00"), "kind": "PREFERRED_FREE"}],
        teacherWorkRules=[{"id": made_up("w"), "teacherId": made_up("teacher/t"), "preferredFreeDay": 3}],
        previousLessons=[{"requirementId": made_up("post/maths"), "dayOfWeek": 1, "startTime": "08:00:00"}],
    )
    parsed = OptimizeScheduleRequest.model_validate(request)
    assert unbuilt_rules(parsed) == []
    assert placed(request) == 1


# ---- the oracle ---------------------------------------------------------------------------------------------------------------------------------------------


def drawn(seed: int) -> dict:
    """A random small week with every rule the model holds: frames with a corridor, teachers' closed times, groups that share pupils, replacing groups, blocks, odd and even
    weeks, rooms by type and seats with a lock, lessons that stand, the class lunch and a day's maximum."""
    chance = random.Random(seed)
    groups = ["g1", "g2", "g3"]
    teachers = ["t1", "t2", "t3", "t4"]
    room_kinds = ["CLASSROOM", "CLASSROOM", "CLASSROOM", "MUSIC"]
    rooms = [{"id": made_up(f"room/{k}"), "capacity": chance.choice([20, 30]), "type": kind} for k, kind in enumerate(room_kinds[: chance.randint(2, 4)])]
    if chance.random() < 0.15:  # a room of some years only
        rooms[0].update(minGradeLevel=chance.choice([7, 8]), maxGradeLevel=9)
    posts = []
    for k in range(chance.randint(3, 7)):
        more: dict = {}
        if chance.random() < 0.25:
            more["recurrence"] = chance.choice(["ODD_WEEKS", "EVEN_WEEKS"])
        if chance.random() < 0.3:
            more["minutesBefore"] = 10
        if chance.random() < 0.3:
            more["minutesAfter"] = 10
        if chance.random() < 0.2 and any(room["type"] == "MUSIC" for room in rooms):
            more["requiredRoomType"] = "MUSIC"
        teacher = None if chance.random() < 0.1 else chance.choice(teachers)
        posts.append(post(f"p{k}", group=chance.choice(groups), teacher=teacher, lessons=chance.randint(1, 4), minutes=chance.choice([40, 60, 80]), **more))
    for post_ in posts:
        post_["studentGroupSize"] = chance.choice([10, 20])
    # A pair of posts of different teachers and groups held together as a block.
    pairs = [(a, b) for a in posts for b in posts if a["id"] < b["id"] and a["teacherId"] != b["teacherId"] and a["studentGroupId"] != b["studentGroupId"]]
    if pairs and chance.random() < 0.4:
        a, b = chance.choice(pairs)
        count = min(a["lessonsPerWeek"], b["lessonsPerWeek"])
        for member in (a, b):
            member.update(blockId=made_up(f"block/{seed}"), lessonsPerWeek=count, minutesPerLesson=60)
            member.pop("recurrence", None)
            member.pop("requiredRoomType", None)
    conflicts = [[made_up("group/g1"), made_up("group/g2")]] if chance.random() < 0.4 else []
    if chance.random() < 0.4:  # halves of a class: two posts, when it has them, each sat by its own pupils of it
        free_of_blocks = [p for p in posts if "blockId" not in p] or posts
        chosen = chance.choice(free_of_blocks)
        halves = [chosen, *[p for p in free_of_blocks if p is not chosen and p["studentGroupId"] == chosen["studentGroupId"]][:1]]
        for k, half in enumerate(halves):
            half["pupilGroupId"] = made_up(f"group/half{k}")
            conflicts.append([made_up(f"group/half{k}"), half["studentGroupId"]])
    opens, closes = 480, 480 + chance.choice([150, 210, 300])
    request = week(posts, opens=clock(opens), closes=clock(closes), changeover=chance.choice([0, 5]), rooms=0)
    request["rooms"] = rooms
    request["groupConflicts"] = conflicts
    request["groups"] = [{"id": made_up(f"group/{g}"), "minGradeLevel": 7, "maxGradeLevel": 7} for g in groups]
    request["constraints"] = [closed_teacher(chance.choice(teachers), chance.choice(WEEKDAYS), clock(opens + 60 * chance.randint(0, 1)), clock(opens + 150)) for _ in range(chance.randint(0, 3))]
    stands = []
    for k in range(chance.randint(0, 4)):
        begins = opens + 5 * chance.randint(0, 20)
        more = {"roomId": chance.choice(rooms)["id"]} if chance.random() < 0.6 else {}
        if chance.random() < 0.3:
            more["teacherId"] = made_up(f"teacher/{chance.choice(teachers)}")
        if chance.random() < 0.2:
            more["recurrence"] = chance.choice(["ODD_WEEKS", "EVEN_WEEKS"])
        if chance.random() < 0.15:
            more["coTeacherId"] = made_up(f"teacher/{chance.choice(teachers)}")
        if chance.random() < 0.15:
            more["extraGroupIds"] = [made_up(f"group/{chance.choice(groups)}")]
        if chance.random() < 0.15:
            more["pupilGroupIds"] = [made_up(f"group/{chance.choice(groups)}")]
        if chance.random() < 0.15:
            more["exemptFromLunch"] = True
        stands.append(fixed(f"{seed}/{k}", day=chance.choice(WEEKDAYS), start=clock(begins), end=clock(begins + chance.choice([30, 60])), group=chance.choice([*groups, "other"]), **more))
    request["fixedLessons"] = stands
    if chance.random() < 0.5:
        request["rules"] = {"lunchStartTime": clock(opens + 60), "lunchEndTime": clock(opens + 150), "lunchMinutes": 30}
    if chance.random() < 0.25:
        request.setdefault("rules", {})["maxLessonsPerDayPerGroup"] = chance.randint(2, 4)
    if chance.random() < 0.35:
        chosen = chance.choice(posts)
        if "requiredRoomType" not in chosen:
            where = {"roomType": "CLASSROOM"} if chance.random() < 0.3 else {"roomIds": [chance.choice(rooms)["id"]]}
            years = {"minGradeLevel": 7, "maxGradeLevel": 9} if chance.random() < 0.3 else {}
            request["roomPreferences"] = [{"id": made_up(f"pref/{seed}"), "subjectId": chosen["subjectId"], "kind": "LOCK", **where, **years}]
    request["search"] = {"seed": seed}
    request["deadlineSeconds"] = 600
    return request


def drawn_more(seed: int) -> dict:
    """The week of `drawn` with A2's rules drawn over it (by a chance of their own, so that the weeks of `drawn` stay as they are): second teachers, split lengths, the
    spread of a post over the week, closed times of classes, years and rooms, and rasts.
    """
    request = drawn(seed)
    chance = random.Random(f"a2/{seed}")
    teachers = ["t1", "t2", "t3", "t4"]
    opens, closes = (int(t[:2]) * 60 + int(t[3:5]) for t in (request["frameTimes"][0]["startTime"], request["frameTimes"][0]["endTime"]))
    for post_ in request["requirements"]:
        if "blockId" not in post_:
            if chance.random() < 0.25:
                second = made_up(f"teacher/{chance.choice(teachers)}")
                if second != post_["teacherId"]:
                    post_["coTeacherId"] = second
            if post_["lessonsPerWeek"] > 1 and chance.random() < 0.3:
                lengths = [chance.choice([40, 60, 80]) for _ in range(post_["lessonsPerWeek"])]
                post_.update(lessonLengths=lengths, minutesPerLesson=max(lengths))
        if chance.random() < 0.25:
            post_["maxLessonsPerDay"] = chance.choice([1, 1, 2])
        if chance.random() < 0.15:
            post_["minDaysBetween"] = chance.choice([2, 3])
        if ("maxLessonsPerDay" in post_ or "minDaysBetween" in post_) and chance.random() < 0.4:
            post_["lockedDays"] = [chance.choice(WEEKDAYS) for _ in range(chance.randint(1, 2))]

    def window() -> tuple[str, str]:
        begins = opens + 5 * chance.randint(0, max(0, (closes - opens) // 5 - 6))
        return clock(begins), clock(begins + chance.choice([20, 40, 60]))

    def shut(key: str, **what) -> dict:
        start, end = window()
        return {"id": made_up(f"shut/{seed}/{key}"), "dayOfWeek": chance.choice(WEEKDAYS), "startTime": start, "endTime": end, "kind": "UNAVAILABLE", **what}

    more = list(request["constraints"])
    if chance.random() < 0.3:
        more += [shut(f"class/{n}", resourceKind="STUDENT_GROUP", resourceId=made_up(f"group/{chance.choice(['g1', 'g2', 'g3'])}")) for n in range(chance.randint(1, 3))]
    if chance.random() < 0.2:
        more.append(shut("year", resourceKind="GRADE_LEVEL", minGradeLevel=chance.choice([4, 7]), maxGradeLevel=chance.choice([7, 9])))
    if request["rooms"] and chance.random() < 0.5:
        more += [shut(f"room/{n}", resourceKind="ROOM", resourceId=chance.choice(request["rooms"])["id"]) for n in range(chance.randint(1, 6))]
    request["constraints"] = more
    if chance.random() < 0.4:
        rows = []
        for n in range(chance.randint(1, 2)):
            begins = opens + 5 * chance.randint(8, max(8, (closes - opens) // 5 - 4))
            row = {"minGradeLevel": chance.choice([0, 7]), "maxGradeLevel": chance.choice([9, 12]), "startTime": clock(begins), "endTime": clock(begins + chance.choice([10, 15, 20]))}
            if chance.random() < 0.4:
                row["dayOfWeek"] = chance.choice(WEEKDAYS)
            rows.append(row)
        request["rasts"] = rows
    return request


def pinned(request: OptimizeScheduleRequest, lessons: list[ScheduledLesson], seed: int) -> OptimizeScheduleRequest:
    """The request with some of the engine's own lessons pinned where it laid them: a block's by place in every member, a room on some."""
    chance = random.Random(seed)
    at: dict[uuid.UUID, list[ScheduledLesson]] = {r.id: [] for r in request.requirements}
    for entry in lessons:
        at[entry.requirement_id].append(entry)
    held: dict[object, list[bool]] = {}
    rows = []
    for requirement in request.requirements:
        # A pin's place among a post's lessons is read by their lengths, longest first.
        mine = sorted(at[requirement.id], key=lambda entry: (-minutes_of(entry), entry.day_of_week, entry.start_time))
        chosen = held.setdefault(requirement.block_id or requirement.id, [chance.random() < 0.4 for _ in mine])
        rows.append(requirement.model_copy(update={"pinned_lessons": [
            PinnedLesson(day_of_week=entry.day_of_week, start_time=entry.start_time, end_time=entry.end_time, room_id=entry.room_id if chance.random() < 0.5 else None) if keep else None
            for entry, keep in zip(mine, chosen)
        ]} if any(chosen) else {}))
    return request.model_copy(update={"requirements": rows})


#: Weeks drawn (of each drawing), and how long the engine gets on each: the few it cannot settle in that time are no evidence either way.
ORACLE_WEEKS = 80
ENGINE = SETTINGS.model_copy(update={"solver_max_time_seconds": 3.0})


@pytest.fixture(scope="module")
def oracle() -> list[dict]:
    """The random weeks the engine can read, each with the engine's answer. A week the engine refuses before any search is not a week for this."""
    solver = SchedulerSolver(ENGINE)
    out = []
    for seed, drawing in [(seed, drawing) for drawing in (drawn, drawn_more) for seed in range(ORACLE_WEEKS)]:
        document = drawing(seed)
        request = OptimizeScheduleRequest.model_validate(document)
        try:
            response = solver.solve(request)
        except InvalidScheduleInputError as refused:
            # A week the engine says before any search does not all fit is one to lay what fits of.
            if refused.code not in ("SUBJECT_DISTRIBUTION_WEEK_TOO_SHORT", "ROOM_LOCK_WEEK_TOO_SMALL"):
                continue
            out.append({"seed": f"{drawing.__name__} {seed}", "request": request, "status": "INFEASIBLE", "lessons": [], "pinned": None})
            continue
        entry = {"seed": f"{drawing.__name__} {seed}", "request": request, "status": response.status, "lessons": response.lessons}
        entry["pinned"] = pinned(request, response.lessons, seed) if response.status in ("OPTIMAL", "FEASIBLE") else None
        out.append(entry)
    return out


def test_the_oracle_sets_every_field_the_model_is_said_to_hold(oracle):
    seen: dict[type, set[str]] = {model: set() for model in FIELDS}

    def walk(value: object) -> None:
        if isinstance(value, list):
            for item in value:
                walk(item)
        elif type(value) in seen:
            for name in type(value).model_fields:
                held = getattr(value, name)
                if held is not None and held is not False and held != []:
                    seen[type(value)].add(name)
                    walk(held)

    for entry in oracle:
        walk(entry["request"])
        walk(entry["pinned"])
    for model, table in FIELDS.items():
        if model is SearchOptions:  # what steers a run and no rule of a week: the tests of the clock and the workers read it
            continue
        missing = {name for name, use in table.items() if use is Use.HELD} - seen[model]
        assert not missing, f"{model.__name__}: no drawn week sets {sorted(missing)}"


def test_pinned_lessons_are_kept_and_the_rest_are_laid(oracle):
    for entry in oracle:
        request, seed = entry["pinned"], entry["seed"]
        if request is None:
            continue
        answer = unplaced.lay_what_fits(request, SETTINGS, rounds=8, workers=1)
        assert answer.approved, f"seed {seed}: {answer.codes}"
        if not over_the_number(entry["request"], entry["lessons"]):
            assert len(answer.lessons) == sum(r.lessons_per_week for r in request.requirements), f"seed {seed}"
        placed_at = Counter((e.requirement_id, e.day_of_week, e.start_time, e.room_id) for e in answer.lessons)
        anywhere = Counter((e.requirement_id, e.day_of_week, e.start_time) for e in answer.lessons)
        for requirement in request.requirements:
            for pin in filter(None, requirement.pinned_lessons or []):
                assert anywhere[(requirement.id, pin.day_of_week, pin.start_time)], f"seed {seed}: a pin was moved"
                if pin.room_id is not None:
                    assert placed_at[(requirement.id, pin.day_of_week, pin.start_time, pin.room_id)], f"seed {seed}: a pinned room was changed"


def test_the_oracle_has_weeks_of_every_kind(oracle):
    laid = [entry for entry in oracle if entry["status"] in ("OPTIMAL", "FEASIBLE")]
    refused = [entry for entry in oracle if entry["status"] == "INFEASIBLE"]
    assert len(laid) >= 30 and len(refused) >= 10
    requests = [entry["request"] for entry in oracle]
    held = {
        "blocks": any(r.block_id for q in requests for r in q.requirements),
        "parity": any(r.recurrence for q in requests for r in q.requirements),
        "margins": any(r.minutes_before or r.minutes_after for q in requests for r in q.requirements),
        "replacing": any(r.pupil_group_id for q in requests for r in q.requirements),
        "two halves of a class at lunch": any(
            q.rules and q.rules.lunch_minutes and len({r.pupil_group_id for r in q.requirements if r.pupil_group_id}) == 2 for q in requests
        ),
        "types": any(r.required_room_type for q in requests for r in q.requirements),
        "standing": any(q.fixed_lessons for q in requests),
        "standing in a room": any(f.room_id for q in requests for f in q.fixed_lessons),
        "closed": any(q.constraints for q in requests),
        "locks": any(q.room_preferences for q in requests),
        "lunch": any(q.rules and q.rules.lunch_minutes for q in requests),
        "maximum": any(q.rules and q.rules.max_lessons_per_day_per_group for q in requests),
        "sharing": any(q.group_conflicts for q in requests),
        "two teachers": any(r.co_teacher_id for q in requests for r in q.requirements),
        "split lengths": any(r.lesson_lengths and len(set(r.lesson_lengths)) > 1 for q in requests for r in q.requirements),
        "a number a day of a post": any(r.max_lessons_per_day for q in requests for r in q.requirements),
        "days apart": any(r.min_days_between for q in requests for r in q.requirements),
        "locked days of a post": any(r.locked_days for q in requests for r in q.requirements),
        "rooms closed": any(c.resource_kind == "ROOM" for q in requests for c in q.constraints),
        "classes closed": any(c.resource_kind == "STUDENT_GROUP" for q in requests for c in q.constraints),
        "years closed": any(c.resource_kind == "GRADE_LEVEL" for q in requests for c in q.constraints),
        "rasts": any(q.rasts for q in requests),
    }
    assert all(held.values()), held


def over_the_number(request: OptimizeScheduleRequest, lessons: list[ScheduledLesson]) -> bool:
    """Whether a class gets a lesson on a day where its locked lessons and the laid ones are more than the school's number, in an odd or an even week. The engine goes
    over for a class that cannot fit, and lays a week again without the locks in the count; laying what fits leaves out instead, so it is not held to such a week.
    """
    most = request.rules.max_lessons_per_day_per_group if request.rules else None
    if most is None:
        return False
    posts = {r.id: r for r in request.requirements}
    for other in ("ODD_WEEKS", "EVEN_WEEKS"):
        laid = Counter((posts[e.requirement_id].student_group_id, e.day_of_week) for e in lessons if posts[e.requirement_id].recurrence != other)
        locked = Counter(
            (group, held.day_of_week) for held in request.fixed_lessons if held.recurrence != other for group in {held.student_group_id, *held.extra_group_ids}
        )
        if any(count + locked[at] > most for at, count in laid.items()):
            return True
    return False


def test_the_models_rows_accept_what_the_engine_laid(oracle):
    solver = SchedulerSolver(SETTINGS)
    for entry in oracle:
        if entry["status"] not in ("OPTIMAL", "FEASIBLE") or over_the_number(entry["request"], entry["lessons"]):
            continue
        exact = Week(solver, entry["request"])
        state = unplaced.state_from(exact, entry["lessons"])
        assert unplaced.holds(exact, state), f"seed {entry['seed']}"


def test_every_answer_holds_the_engines_word_and_lays_all_where_the_engine_does(oracle):
    for entry in oracle:
        request, seed = entry["request"], entry["seed"]
        try:
            answer = unplaced.lay_what_fits(request, SETTINGS, rounds=8, workers=1)
        except UnplacedRefusal:
            assert entry["status"] in ("INFEASIBLE", "TIMEOUT"), f"seed {seed}: refused what the engine lays"
            continue
        assert answer.approved, f"seed {seed}: {answer.codes}"
        wanted = sum(r.lessons_per_week for r in request.requirements)
        assert len(answer.lessons) + sum(answer.unplaced.values()) == wanted
        if entry["status"] in ("OPTIMAL", "FEASIBLE") and not over_the_number(request, entry["lessons"]):
            assert len(answer.lessons) == wanted, f"seed {seed}: the engine lays {wanted}, this {len(answer.lessons)}"
        assert independent(request, answer.lessons) == [], f"seed {seed}"
        assert not over_the_number(request, answer.lessons), f"seed {seed}: more lessons a day than the number"


def test_a_step_that_frees_a_few_lessons_keeps_every_rule_with_the_ones_that_stand(oracle):
    # A small week is freed whole by every kind of neighbourhood but one, so the rows that hold the lessons left standing are tried here: a few lessons at a time.
    solver = SchedulerSolver(SETTINGS)
    steps = 0
    for entry in oracle:
        if entry["status"] not in ("OPTIMAL", "FEASIBLE") or over_the_number(entry["request"], entry["lessons"]):
            continue
        request, chance = entry["request"], random.Random(entry["seed"])
        exact = Week(solver, request)
        state = unplaced.state_from(exact, entry["lessons"])
        for _ in range(6):
            some = set(chance.sample(range(len(exact.lessons)), min(len(exact.lessons), chance.randint(1, 3))))
            some |= {p for i in some if exact.lessons[i].block for p in exact.peers[exact.lessons[i].block]}
            model, variables = unplaced.build(exact, state, some, hint=False)
            step = cp_model.CpSolver()
            step.parameters.num_workers, step.parameters.random_seed = 1, chance.randrange(1 << 20)
            step.parameters.randomize_search = True
            assert step.solve(model) in (cp_model.OPTIMAL, cp_model.FEASIBLE), f"seed {entry['seed']}: what stood can no longer stand"
            state = unplaced.read_back(exact, state, some, variables, step)
            assert unplaced.holds(exact, state), f"seed {entry['seed']}: a rule was broken against a lesson that stood"
            steps += 1
    assert steps > 100


def independent(request: OptimizeScheduleRequest, lessons: list[ScheduledLesson]) -> list[str]:
    """The independent validator's word on the placed lessons, read as a week of their own."""
    kept = []
    for requirement in request.requirements:
        mine = [entry for entry in lessons if entry.requirement_id == requirement.id]
        if not mine:
            continue
        update: dict = {"lessons_per_week": len(mine)}
        if requirement.lesson_lengths is not None:
            laid = sorted((minutes_of(entry) for entry in mine), reverse=True)
            assert not Counter(laid) - Counter(requirement.lesson_lengths), "a length the post does not have"
            update.update(lesson_lengths=laid, minutes_per_lesson=laid[0])
        kept.append(requirement.model_copy(update=update))
    if not kept:
        return []
    return validate_schedule.validate(SchedulerSolver(SETTINGS)._grid, request.model_copy(update={"requirements": kept}), lessons)
