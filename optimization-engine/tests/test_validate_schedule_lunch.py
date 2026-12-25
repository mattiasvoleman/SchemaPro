"""validate_schedule.py and a class's lunch: a class's break is kept clear of everything its pupils sit.

Hand-built weeks and hand-built answers, no solver: the validator is the judge of other code, so it is judged here. 7A has a teaching group (fr7) cut out of it, as a
pupil group sharing pupils does (groupConflicts); 7B shares nothing with either. The window is 11:00-12:00 and the break 30 minutes.
"""

from __future__ import annotations

import sys
from pathlib import Path
from uuid import uuid4

import pytest

from app.config import Settings
from app.schemas.schedule import OptimizeScheduleRequest, ScheduledLesson, ScheduledLunch
from app.solver.scheduler_solver import SchedulerSolver

BENCHMARKS = Path(__file__).resolve().parents[1] / "benchmarks"
if str(BENCHMARKS) not in sys.path:
    sys.path.insert(0, str(BENCHMARKS))

from validate_schedule import lunch_problems, validate  # noqa: E402

CLASS_7A, CLASS_7B, FRENCH_7, MATHS, FRENCH, MATHS_B, TOVE, SARA = (str(uuid4()) for _ in range(8))


def _settings() -> Settings:
    return Settings(API_KEY="test-api-key-00000000000000000000", ALLOWED_ORIGINS="http://localhost")  # type: ignore[call-arg]


def _post(post: str, group: str, teacher: str, **values: object) -> dict[str, object]:
    return {
        "id": post,
        "subjectId": str(uuid4()),
        "studentGroupId": group,
        "teacherId": teacher,
        "lessonsPerWeek": 1,
        "minutesPerLesson": 60,
        "studentGroupSize": 20,
        **values,
    }


def _payload(posts: list[dict[str, object]], **extra: object) -> dict[str, object]:
    return {
        "requestId": str(uuid4()),
        "academicYearId": str(uuid4()),
        "requirements": posts,
        "rooms": [{"id": str(uuid4()), "capacity": 30}],
        "groups": [{"id": CLASS_7A, "lunchHeadcount": 20}, {"id": CLASS_7B, "lunchHeadcount": 20}],
        "groupConflicts": [[CLASS_7A, FRENCH_7]],
        "rules": {"lunchStartTime": "11:00:00", "lunchEndTime": "12:00:00", "lunchMinutes": 30},
        **extra,
    }


def _lesson(post: str, start: str, end: str, day: int = 1) -> ScheduledLesson:
    return ScheduledLesson(requirementId=post, dayOfWeek=day, startTime=f"{start}:00", endTime=f"{end}:00")


def _lock(group: str, start: str, end: str, **values: object) -> dict[str, object]:
    return {"id": str(uuid4()), "studentGroupId": group, "teacherId": str(uuid4()), "dayOfWeek": 1, "startTime": f"{start}:00", "endTime": f"{end}:00", **values}


def _lunch_lines(payload: dict[str, object], lessons: list[ScheduledLesson]) -> list[str]:
    grid = SchedulerSolver(_settings())._grid
    request = OptimizeScheduleRequest.model_validate(payload)
    return [line for line in validate(grid, request, lessons) if "no free 30-minute window" in line]


def _meal_lines(payload: dict[str, object], lessons: list[ScheduledLesson], start: str, end: str, group: str = CLASS_7A) -> list[str]:
    grid = SchedulerSolver(_settings())._grid
    request = OptimizeScheduleRequest.model_validate(payload)
    meals = [
        ScheduledLunch(studentGroupId=owner, dayOfWeek=day, startTime=f"{start}:00" if owner == group else "11:00:00", endTime=f"{end}:00" if owner == group else "11:30:00")
        for owner in (CLASS_7A, CLASS_7B)
        for day in grid.schedule_days
    ]
    return [line for line in lunch_problems(grid, request, lessons, meals) if "overlaps" in line]


class TestALessonOfATeachingGroup:
    def test_a_class_has_no_lunch_when_its_teaching_group_fills_what_its_own_lessons_leave(self) -> None:
        posts = [_post(MATHS, CLASS_7A, TOVE), _post(FRENCH, FRENCH_7, SARA)]
        lessons = [_lesson(MATHS, "10:00", "11:00"), _lesson(FRENCH, "11:00", "12:00")]
        lines = _lunch_lines(_payload(posts), lessons)
        assert len(lines) == 1 and f"group {CLASS_7A}, day index 0" in lines[0]

    def test_a_break_clear_of_both_is_a_break(self) -> None:
        posts = [_post(MATHS, CLASS_7A, TOVE), _post(FRENCH, FRENCH_7, SARA, minutesPerLesson=30)]
        lessons = [_lesson(MATHS, "10:00", "11:00"), _lesson(FRENCH, "11:30", "12:00")]
        assert _lunch_lines(_payload(posts), lessons) == []

    def test_a_group_that_shares_no_pupil_with_the_class_takes_nothing_from_it(self) -> None:
        posts = [_post(MATHS_B, CLASS_7B, TOVE), _post(FRENCH, FRENCH_7, SARA)]
        lessons = [_lesson(MATHS_B, "10:00", "11:00"), _lesson(FRENCH, "11:00", "12:00")]
        assert [line for line in _lunch_lines(_payload(posts), lessons) if CLASS_7B in line] == []

    def test_it_is_asked_of_each_real_week(self) -> None:
        posts = [_post(MATHS, CLASS_7A, TOVE, minutesPerLesson=30), _post(FRENCH, FRENCH_7, SARA, recurrence="ODD_WEEKS")]
        lessons = [_lesson(MATHS, "10:30", "11:00"), _lesson(FRENCH, "11:00", "12:00")]
        lines = _lunch_lines(_payload(posts), lessons)
        assert len(lines) == 1 and lines[0].endswith("(udda veckor)")


class TestALockedLesson:
    @pytest.mark.parametrize(
        "lock",
        [
            _lock(CLASS_7A, "11:00", "12:00"),
            _lock(FRENCH_7, "11:00", "12:00"),
            _lock(CLASS_7B, "11:00", "12:00", extraGroupIds=[FRENCH_7]),
        ],
        ids=["the class's own", "a teaching group's", "one that names the teaching group beside another class"],
    )
    def test_a_lock_the_class_sits_takes_its_window(self, lock: dict[str, object]) -> None:
        lines = _lunch_lines(_payload([_post(MATHS, CLASS_7A, TOVE)], fixedLessons=[lock]), [_lesson(MATHS, "09:00", "10:00")])
        assert any(f"group {CLASS_7A}, day index 0" in line for line in lines)

    def test_a_lock_of_another_class_takes_nothing(self) -> None:
        payload = _payload([_post(MATHS, CLASS_7A, TOVE)], fixedLessons=[_lock(CLASS_7B, "11:00", "12:00")])
        assert [line for line in _lunch_lines(payload, [_lesson(MATHS, "09:00", "10:00")]) if CLASS_7A in line] == []


class TestTheMealsOfAnAnswer:
    def test_a_meal_over_a_teaching_groups_lesson_is_refused(self) -> None:
        payload = _payload([_post(FRENCH, FRENCH_7, SARA)])
        lines = _meal_lines(payload, [_lesson(FRENCH, "11:00", "12:00")], "11:00", "11:30")
        assert any(f"group {CLASS_7A}" in line for line in lines)

    def test_a_meal_beside_it_is_not(self) -> None:
        payload = _payload([_post(FRENCH, FRENCH_7, SARA, minutesPerLesson=30)])
        assert _meal_lines(payload, [_lesson(FRENCH, "11:30", "12:00")], "11:00", "11:30") == []

    def test_a_meal_over_a_lock_that_names_the_class_second_is_refused(self) -> None:
        payload = _payload([], fixedLessons=[_lock(CLASS_7B, "11:00", "12:00", extraGroupIds=[CLASS_7A])])
        payload["requirements"] = [_post(MATHS, CLASS_7A, TOVE)]
        lines = _meal_lines(payload, [_lesson(MATHS, "09:00", "10:00")], "11:00", "11:30")
        assert any(f"group {CLASS_7A}" in line for line in lines)


def _frame(changeover: int, low: int = 7, high: int = 9) -> dict[str, object]:
    return {"minGradeLevel": low, "maxGradeLevel": high, "startTime": "08:00:00", "endTime": "17:00:00", "changeoverMinutes": changeover}


class TestThePupilsAreTakenLongerThanTheLesson:
    """A 30-minute break inside 11:00-12:00: a lesson that ends 11:15 past its own end, or begins 11:40 before its own start, takes part of it."""

    YEARS = {"minGradeLevel": 7, "maxGradeLevel": 7}

    def _week(self, lessons_of: list[tuple[str, str]], posts_values: dict[str, object], **extra: object) -> list[str]:
        posts = [_post(MATHS, CLASS_7A, TOVE, lessonsPerWeek=len(lessons_of), minutesPerLesson=60, **posts_values), _post(FRENCH, FRENCH_7, SARA, minutesPerLesson=20)]
        lessons = [_lesson(MATHS, start, end) for start, end in lessons_of] + [_lesson(FRENCH, "11:40", "12:00")]
        return [line for line in _lunch_lines(_payload(posts, **extra), lessons) if CLASS_7A in line]

    @pytest.mark.parametrize(
        ("values", "frames", "lunchless"),
        [
            ({}, [], False),
            ({"minutesAfter": 15}, [], True),
            ({"minutesAfter": 10}, [], False),
            (YEARS, [_frame(15)], True),
            (YEARS, [_frame(10)], False),
            ({}, [_frame(15)], False),
            (YEARS, [_frame(15, 4, 6)], False),
            (YEARS, [_frame(5), _frame(15)], True),
            ({**YEARS, "minutesAfter": 5}, [_frame(10)], True),
            ({**YEARS, "minutesAfter": 7}, [_frame(3)], True),
        ],
        ids=[
            "no time asked", "a shower that leaves 25 minutes", "a shower that leaves 30", "a walk that leaves 25", "a walk that leaves 30", "years unknown: no walk",
            "another stage's walk", "the widest of the walks", "shower and walk together", "each rounded up on its own",
        ],
    )
    def test_after_a_lesson(self, values: dict, frames: list, lunchless: bool) -> None:
        # 10:00-11:00 and a teaching group's 11:40: free from 11:00 (and what is asked after it) to 11:40.
        lines = self._week([("10:00", "11:00")], values, frameTimes=frames)
        assert bool(lines) is lunchless, lines

    @pytest.mark.parametrize(("before", "lunchless"), [(10, False), (15, True)])
    def test_before_a_lesson(self, before: int, lunchless: bool) -> None:
        # The class's own lesson 11:45 and nothing else near: free from 11:00 to 11:45 less the changing before it.
        posts = [_post(MATHS, CLASS_7A, TOVE, minutesPerLesson=15, minutesBefore=before)]
        payload = _payload(posts, fixedLessons=[_lock(CLASS_7A, "08:00", "11:00")])
        lines = [line for line in _lunch_lines(payload, [_lesson(MATHS, "11:40", "11:55")]) if CLASS_7A in line]
        assert bool(lines) is lunchless, lines

    def test_a_locked_lesson_takes_its_own_window_and_no_more(self) -> None:
        payload = _payload([_post(MATHS, CLASS_7A, TOVE, **self.YEARS)], fixedLessons=[_lock(CLASS_7A, "11:30", "12:00")], frameTimes=[_frame(15)])
        assert [line for line in _lunch_lines(payload, [_lesson(MATHS, "09:00", "10:00")]) if CLASS_7A in line] == []

    def test_a_meal_is_held_to_the_same(self) -> None:
        payload = _payload([_post(FRENCH, FRENCH_7, SARA, minutesAfter=15)])
        assert _meal_lines(payload, [_lesson(FRENCH, "10:00", "11:00")], "11:00", "11:30")
        assert _meal_lines(payload, [_lesson(FRENCH, "10:00", "11:00")], "11:15", "11:45") == []


def _placed(start: str, day: int = 1, group: str = CLASS_7A) -> dict[str, object]:
    return {"studentGroupId": group, "dayOfWeek": day, "startTime": f"{start}:00"}


class TestAMealTheSchoolPlacedByHand:
    """lunchPlacements: the engine keeps the meal where the school put it, in the window or not, and on a lock the school let stand over it."""

    def _lines(self, lock: dict[str, object], pin: str, **extra: object) -> list[str]:
        payload = _payload([_post(MATHS, CLASS_7A, TOVE)], fixedLessons=[lock], lunchPlacements=[_placed(pin)], **extra)
        grid = SchedulerSolver(_settings())._grid
        request = OptimizeScheduleRequest.model_validate(payload)
        lines = validate(grid, request, [_lesson(MATHS, "08:00", "09:00")])
        return [line for line in lines if CLASS_7A in line and "day index 0" in line]

    def test_outside_the_window_it_is_the_meal(self) -> None:
        assert self._lines(_lock(CLASS_7A, "10:30", "13:00"), "13:00") == []

    def test_on_a_lock_let_stand_over_it(self) -> None:
        assert self._lines(_lock(CLASS_7A, "10:30", "13:00", exemptFromLunch=True), "11:15") == []

    def test_on_any_other_lock_it_is_taken(self) -> None:
        assert self._lines(_lock(CLASS_7A, "10:30", "13:00"), "11:15") == [f"group {CLASS_7A}, day index 0: the lunch placed by hand is taken"]

    def test_a_lock_let_stand_still_takes_the_window_from_a_meal_nobody_placed(self) -> None:
        payload = _payload([_post(MATHS, CLASS_7A, TOVE)], fixedLessons=[_lock(CLASS_7A, "11:00", "12:00", exemptFromLunch=True)])
        assert any(CLASS_7A in line for line in _lunch_lines(payload, [_lesson(MATHS, "08:00", "09:00")]))

    def test_the_meals_of_the_answer_say_the_same(self) -> None:
        payload = _payload([_post(MATHS, CLASS_7A, TOVE)], fixedLessons=[_lock(FRENCH_7, "10:30", "13:00", exemptFromLunch=True)], lunchPlacements=[_placed("12:45")])
        grid = SchedulerSolver(_settings())._grid
        request = OptimizeScheduleRequest.model_validate(payload)
        meals = [
            ScheduledLunch(studentGroupId=CLASS_7A, dayOfWeek=day, startTime="12:45:00" if day == 1 else "11:00:00", endTime="13:15:00" if day == 1 else "11:30:00")
            for day in grid.schedule_days
        ] + [ScheduledLunch(studentGroupId=CLASS_7B, dayOfWeek=day, startTime="11:00:00", endTime="11:30:00") for day in grid.schedule_days]
        assert lunch_problems(grid, request, [_lesson(MATHS, "08:00", "09:00")], meals) == []


class TestWhatTheTestsAboveLetThrough:
    """Mutants that survived them: the pair read one way, the walk asked of one weekday or of a stage that holds the whole group, the cap widened to the takers."""

    def test_the_pair_is_read_both_ways(self) -> None:
        posts = [_post(MATHS, CLASS_7A, TOVE), _post(FRENCH, FRENCH_7, SARA)]
        lessons = [_lesson(MATHS, "10:00", "11:00"), _lesson(FRENCH, "11:00", "12:00")]
        lines = _lunch_lines(_payload(posts, groupConflicts=[[FRENCH_7, CLASS_7A]]), lessons)
        assert any(f"group {CLASS_7A}, day index 0" in line for line in lines)

    @pytest.mark.parametrize(
        ("years", "weekday"),
        [((6, 7), None), ((7, 7), 3)],
        ids=["a frame that holds only some of the group's years", "a frame of another weekday"],
    )
    def test_the_walk_of_any_frame_their_years_touch(self, years: tuple[int, int], weekday: int | None) -> None:
        frame = _frame(15) if weekday is None else {**_frame(15), "dayOfWeek": weekday}
        posts = [_post(MATHS, CLASS_7A, TOVE, minGradeLevel=years[0], maxGradeLevel=years[1]), _post(FRENCH, FRENCH_7, SARA, minutesPerLesson=20)]
        lessons = [_lesson(MATHS, "10:00", "11:00"), _lesson(FRENCH, "11:40", "12:00")]
        assert [line for line in _lunch_lines(_payload(posts, frameTimes=[frame]), lessons) if CLASS_7A in line]

    def test_the_cap_still_counts_the_class_s_own(self) -> None:
        posts = [_post(MATHS, CLASS_7A, TOVE), _post(FRENCH, FRENCH_7, SARA)]
        payload = _payload(posts, rules={"maxLessonsPerDayPerGroup": 1})
        grid = SchedulerSolver(_settings())._grid
        request = OptimizeScheduleRequest.model_validate(payload)
        assert validate(grid, request, [_lesson(MATHS, "09:00", "10:00"), _lesson(FRENCH, "13:00", "14:00")]) == []


def test_a_day_the_class_is_away_owes_it_no_meal() -> None:
    away = {"id": str(uuid4()), "resourceKind": "STUDENT_GROUP", "resourceId": CLASS_7A, "dayOfWeek": 1, "startTime": "00:00:00", "endTime": "23:59:00", "kind": "UNAVAILABLE"}
    grid = SchedulerSolver(_settings())._grid
    request = OptimizeScheduleRequest.model_validate(_payload([_post(MATHS, CLASS_7A, TOVE)], constraints=[away]))
    meals = [
        ScheduledLunch(studentGroupId=owner, dayOfWeek=day, startTime="11:00:00", endTime="11:30:00")
        for owner in (CLASS_7A, CLASS_7B)
        for day in grid.schedule_days
        if (owner, day) != (CLASS_7A, 1)
    ]
    assert lunch_problems(grid, request, [_lesson(MATHS, "09:00", "10:00", day=2)], meals) == []
