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
