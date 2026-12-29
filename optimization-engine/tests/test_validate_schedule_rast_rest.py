"""validate_schedule.py and two rules it did not judge (L2d): a teacher's daily rest, and a rast that asks for a lesson before it.

Hand-built weeks and hand-built answers, as for the lunch (test_validate_schedule_lunch.py), and then the solver's own weeks, which the validator must pass: it is the
judge of other code and must not raise an alarm over what the engine rightly laid. 7A has a teaching group (fr7) cut out of it: as the gateway sends it, only classes are
in `groups`, and the teaching group is known from groupConflicts.
"""

from __future__ import annotations

import sys
from pathlib import Path
from uuid import uuid4

from app.config import Settings
from app.schemas.schedule import OptimizeScheduleRequest, ScheduledLesson
from app.solver.scheduler_solver import SchedulerSolver

BENCHMARKS = Path(__file__).resolve().parents[1] / "benchmarks"
if str(BENCHMARKS) not in sys.path:
    sys.path.insert(0, str(BENCHMARKS))

from validate_schedule import validate  # noqa: E402

CLASS_7A, FRENCH_7, MATHS, FRENCH, TOVE, SARA = (str(uuid4()) for _ in range(6))


def _settings(**values: object) -> Settings:
    return Settings(API_KEY="test-api-key-00000000000000000000", ALLOWED_ORIGINS="http://localhost", **values)  # type: ignore[call-arg]


def _post(post: str, group: str, teacher: str, **values: object) -> dict[str, object]:
    return {
        "id": post,
        "subjectId": str(uuid4()),
        "studentGroupId": group,
        "teacherId": teacher,
        "lessonsPerWeek": 1,
        "minutesPerLesson": 60,
        "studentGroupSize": 20,
        "minGradeLevel": 7,
        "maxGradeLevel": 7,
        **values,
    }


def _rast(start: str, end: str, asks: bool = True, day: int | None = None) -> dict[str, object]:
    return {"minGradeLevel": 7, "maxGradeLevel": 9, "dayOfWeek": day, "startTime": f"{start}:00", "endTime": f"{end}:00", "requiresLessonBefore": asks}


def _payload(posts: list[dict[str, object]], **extra: object) -> dict[str, object]:
    return {
        "requestId": str(uuid4()),
        "academicYearId": str(uuid4()),
        "requirements": posts,
        "rooms": [{"id": str(uuid4()), "capacity": 30}, {"id": str(uuid4()), "capacity": 30}],
        "groups": [{"id": CLASS_7A, "minGradeLevel": 7, "maxGradeLevel": 7, "lunchHeadcount": 20}],
        "groupConflicts": [[CLASS_7A, FRENCH_7]],
        **extra,
    }


def _lesson(post: str, start: str, end: str, day: int = 1) -> ScheduledLesson:
    return ScheduledLesson(requirementId=post, dayOfWeek=day, startTime=f"{start}:00", endTime=f"{end}:00")


def _lock(start: str, end: str, day: int = 1, teacher: str | None = None, group: str = CLASS_7A) -> dict[str, object]:
    return {"id": str(uuid4()), "studentGroupId": group, "teacherId": teacher or str(uuid4()), "dayOfWeek": day, "startTime": f"{start}:00", "endTime": f"{end}:00"}


def _away(teacher: str, start: str, end: str, day: int = 1) -> dict[str, object]:
    return {"id": str(uuid4()), "resourceKind": "TEACHER", "resourceId": teacher, "kind": "UNAVAILABLE", "dayOfWeek": day, "startTime": f"{start}:00", "endTime": f"{end}:00"}


def _lines(payload: dict[str, object], lessons: list[ScheduledLesson], about: str) -> list[str]:
    grid = SchedulerSolver(_settings())._grid
    request = OptimizeScheduleRequest.model_validate(payload)
    return [line for line in validate(grid, request, lessons) if about in line]


def _rast_lines(payload: dict[str, object], lessons: list[ScheduledLesson]) -> list[str]:
    return _lines(payload, lessons, "and none before it")


def _rest_lines(payload: dict[str, object], lessons: list[ScheduledLesson]) -> list[str]:
    return _lines(payload, lessons, "minutes of rest")


class TestTheRastThatAsksForALesson:
    posts = [_post(MATHS, CLASS_7A, TOVE), _post(FRENCH, FRENCH_7, SARA)]

    def test_a_lesson_after_it_and_none_before_is_named_with_its_class_day_and_rast(self) -> None:
        lines = _rast_lines(_payload(self.posts, rasts=[_rast("09:40", "10:00")]), [_lesson(MATHS, "10:00", "11:00", 2)])
        assert lines == [f"group {CLASS_7A}: a lesson after the rast at 09:40 on weekday 2 and none before it"]

    def test_a_rast_that_does_not_ask_says_nothing(self) -> None:
        assert _rast_lines(_payload(self.posts, rasts=[_rast("09:40", "10:00", asks=False)]), [_lesson(MATHS, "10:00", "11:00")]) == []

    def test_a_lesson_of_a_group_sharing_its_pupils_is_the_lesson_before(self) -> None:
        payload = _payload(self.posts, rasts=[_rast("09:40", "10:00")])
        assert _rast_lines(payload, [_lesson(MATHS, "10:00", "11:00"), _lesson(FRENCH, "08:00", "09:00")]) == []

    def test_the_stretch_starts_where_the_break_before_it_ends(self) -> None:
        payload = _payload(self.posts, rasts=[_rast("09:40", "10:00", asks=False), _rast("14:00", "14:15")])
        lines = _rast_lines(payload, [_lesson(MATHS, "08:00", "09:00"), _lesson(FRENCH, "14:15", "15:15")])
        assert len(lines) == 1 and "14:00" in lines[0]

    def test_a_row_of_the_day_replaces_the_every_day_row_it_overlaps(self) -> None:
        payload = _payload(self.posts, rasts=[_rast("09:40", "10:00"), _rast("09:30", "09:50", asks=False, day=5)])
        assert _rast_lines(payload, [_lesson(MATHS, "10:00", "11:00", 5)]) == []
        assert len(_rast_lines(payload, [_lesson(MATHS, "10:00", "11:00", 4)])) == 1

    def test_a_lock_before_it_is_a_lesson_before_it(self) -> None:
        payload = _payload(self.posts, rasts=[_rast("09:40", "10:00")], fixedLessons=[_lock("08:00", "09:00")])
        assert _rast_lines(payload, [_lesson(MATHS, "10:00", "11:00")]) == []

    def test_a_lock_after_it_asks_only_where_a_placed_lesson_could_lie_before(self) -> None:
        # Maths is on Tuesday before the rast: it could have lain before Monday's, where the school locked a lesson after it.
        lessons = [_lesson(MATHS, "08:00", "09:00", 2)]
        locks = [_lock("10:00", "11:00")]
        assert len(_rast_lines(_payload(self.posts, rasts=[_rast("09:40", "10:00")], fixedLessons=locks), lessons)) == 1
        # Its teacher away all Monday morning: none could, and the lock is left alone (#814).
        away = _payload(self.posts, rasts=[_rast("09:40", "10:00")], fixedLessons=locks, constraints=[_away(TOVE, "08:00", "09:40")])
        assert _rast_lines(away, lessons) == []

    def test_the_stretch_after_the_meal_starts_where_the_meal_can_end_first(self) -> None:
        # Twenty minutes of lunch somewhere in 10:30-12:30, the rast at 13:00: a lesson could lie from 10:50, not only from where the window ends.
        rules = {"lunchStartTime": "10:30:00", "lunchEndTime": "12:30:00", "lunchMinutes": 20}
        payload = _payload(self.posts, rasts=[_rast("13:00", "13:15")], fixedLessons=[_lock("14:00", "15:00")], rules=rules)
        assert _rast_lines(payload, [_lesson(MATHS, "08:00", "09:00", 2)]) == [f"group {CLASS_7A}: a lesson after the rast at 13:00 on weekday 1 and none before it"]

    def test_a_day_the_frames_close_is_not_asked(self) -> None:
        # Two frames that share no hour: Monday has none left.
        frames = [
            {"minGradeLevel": 7, "maxGradeLevel": 9, "dayOfWeek": None, "startTime": "10:00:00", "endTime": "16:00:00"},
            {"minGradeLevel": 7, "maxGradeLevel": 9, "dayOfWeek": 1, "startTime": "08:00:00", "endTime": "09:00:00"},
        ]
        payload = _payload(self.posts, rasts=[_rast("09:40", "10:00")], frameTimes=frames)
        assert _rast_lines(payload, [_lesson(MATHS, "10:00", "11:00")]) == []


class TestATeachersDailyRest:
    posts = [_post(MATHS, CLASS_7A, TOVE)]
    rule = str(uuid4())

    def _payload(self, minutes: int, **extra: object) -> dict[str, object]:
        return _payload(self.posts, teacherWorkRules=[{"id": self.rule, "teacherId": TOVE, "minDailyRestMinutes": minutes}], **extra)

    def test_a_night_shorter_than_the_rule_is_named_and_one_of_its_length_is_not(self) -> None:
        lessons = [_lesson(MATHS, "16:00", "17:00", 1), _lesson(MATHS, "08:00", "09:00", 2)]
        assert _rest_lines(self._payload(900), lessons) == []
        assert _rest_lines(self._payload(905), lessons) == [
            f"teacher work rule {self.rule}: 900 minutes of rest between weekday 1 and weekday 2, its rule asks 905"
        ]

    def test_a_locked_lesson_counts_like_any(self) -> None:
        payload = self._payload(960, fixedLessons=[_lock("08:00", "09:00", day=2, teacher=TOVE)])
        assert len(_rest_lines(payload, [_lesson(MATHS, "16:00", "17:00", 1)])) == 1

    def test_a_night_the_locked_lessons_already_break_asks_what_they_leave(self) -> None:
        # Locked until 18:00 and from 09:00: 900 minutes where 1020 are asked. A lesson may not make the night shorter than that.
        locks = [_lock("17:00", "18:00", day=1, teacher=TOVE), _lock("09:00", "10:00", day=2, teacher=TOVE)]
        payload = self._payload(1020, fixedLessons=locks)
        assert _rest_lines(payload, [_lesson(MATHS, "08:00", "09:00", 1)]) == []
        assert _rest_lines(payload, [_lesson(MATHS, "08:00", "09:00", 2)]) == [
            f"teacher work rule {self.rule}: 840 minutes of rest between weekday 1 and weekday 2, its rule asks 1020, the two locked lessons leave 900"
        ]

    def test_days_that_are_not_next_to_each_other_ask_nothing(self) -> None:
        assert _rest_lines(self._payload(960), [_lesson(MATHS, "16:00", "17:00", 1), _lesson(MATHS, "08:00", "09:00", 3)]) == []

    def test_a_teacher_with_nothing_placed_is_not_judged(self) -> None:
        payload = self._payload(960, fixedLessons=[_lock("16:00", "17:00", day=1, teacher=TOVE), _lock("08:00", "09:00", day=2, teacher=TOVE)])
        assert _rest_lines(payload, []) == []


class TestTheSolversOwnWeeks:
    def test_a_week_laid_under_both_rules_passes_them(self) -> None:
        posts = [
            _post(MATHS, CLASS_7A, TOVE, lessonsPerWeek=5),
            _post(FRENCH, FRENCH_7, SARA, lessonsPerWeek=4),
        ]
        payload = _payload(
            posts,
            rasts=[_rast("09:40", "10:00"), _rast("14:00", "14:15")],
            teacherWorkRules=[{"id": str(uuid4()), "teacherId": TOVE, "minDailyRestMinutes": 960}],
            fixedLessons=[_lock("15:00", "16:00", day=3)],
        )
        solver = SchedulerSolver(_settings(SOLVER_MAX_TIME_SECONDS=20.0))
        request = OptimizeScheduleRequest.model_validate(payload)
        response = solver.solve(request)
        assert response.status in ("OPTIMAL", "FEASIBLE"), response.status
        assert len(response.lessons) == 9
        assert [line for line in validate(solver._grid, request, response.lessons) if "and none before it" in line or "minutes of rest" in line] == []
