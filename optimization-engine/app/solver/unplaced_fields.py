"""Lay as many lessons as go (M15 A1): what every field of a request means to it, and the refusal of
what it does not build.

Each field of the request and of the things in it is one of three. HELD: the model keeps the rule,
or reads the value. REFUSED: the school asked for a rule that the model does not build, so the run
is refused with that rule's name; a lesson laid where the school may not have it would be worse than
no lesson. IGNORED: nothing hard hangs on it (a wish, a hint, an id, or a value only a refused rule
reads). The tables below name every field, and a test holds them against the schema: a field added
to the schema, or a name spelled wrong here, falls it. See docs/DEPLOYMENT.md §35.27.

"""

from __future__ import annotations

from enum import Enum

from app.exceptions import InvalidScheduleInputError
from app.schemas.schedule import (
    AnonymousConstraint,
    AnonymousGroup,
    AnonymousRequirement,
    AnonymousRoom,
    AnonymousRoomPreference,
    AnonymousTeacherWorkRule,
    FixedLesson,
    FrameTime,
    OptimizeScheduleRequest,
    PinnedLesson,
    ScheduleRules,
)


class Use(Enum):
    HELD = "held"
    REFUSED = "refused"
    IGNORED = "ignored"


H, R, I = Use.HELD, Use.REFUSED, Use.IGNORED

#: One entry per field of each model, by the field's python name.
FIELDS: dict[type, dict[str, Use]] = {
    OptimizeScheduleRequest: {
        "request_id": I, "academic_year_id": I, "requirements": H, "groups": H, "rooms": H,
        "constraints": H, "frame_times": H, "lunch_servings": R, "lunch_placements": R, "rasts": R,
        "teacher_work_rules": I, "teacher_day_limits": R, "room_preferences": H, "fixed_lessons": H,
        "group_conflicts": H, "previous_lessons": I, "start_lessons": I, "site_travel_times": R,
        "weights": I, "rules": H, "pupil_gaps": I, "placement_rules": R, "search": H,
        "deadline_seconds": H, "relaxation": I, "placements": I, "period_weeks": I,
        "period_odd_weeks": I, "lunch_per_period": R,
    },
    AnonymousRequirement: {
        "id": H, "subject_id": H, "student_group_id": H, "teacher_id": H, "lessons_per_week": H,
        "minutes_per_lesson": H, "minutes_before": H, "minutes_after": H, "student_group_size": H,
        "min_grade_level": H, "max_grade_level": H, "required_room_type": H, "co_teacher_id": R,
        "lesson_lengths": R, "max_lessons_per_day": R, "min_days_between": R, "locked_days": I,
        "block_id": H, "lesson_teacher_ids": R, "pinned_lessons": H, "pupil_group_id": H,
        "recurrence": H, "periods": R,
    },
    AnonymousGroup: {"id": H, "lunch_headcount": I, "min_grade_level": H, "max_grade_level": H},
    AnonymousRoom: {
        "id": H, "capacity": H, "type": H, "min_grade_level": H, "max_grade_level": H, "site_id": I,
        "building": I, "shareable": I,
    },
    FixedLesson: {
        "id": H, "teacher_id": H, "co_teacher_id": H, "student_group_id": H, "extra_group_ids": H,
        "room_id": H, "day_of_week": H, "start_time": H, "end_time": H, "pupil_group_ids": H,
        "recurrence": H, "periods": R, "student_count": I, "exempt_from_lunch": H,
    },
    PinnedLesson: {"day_of_week": H, "start_time": H, "end_time": H, "room_id": H},
    FrameTime: {
        "min_grade_level": H, "max_grade_level": H, "day_of_week": H, "start_time": H, "end_time": H,
        "changeover_minutes": H,
    },
    ScheduleRules: {
        "lunch_start_time": H, "lunch_end_time": H, "lunch_minutes": H, "dining_seats": R,
        "max_lessons_per_day_per_group": H,
    },
    #: Held for the weekly closed times of teachers; every other kind of constraint is refused or
    #: ignored (unbuilt_rules).
    AnonymousConstraint: {
        "id": I, "resource_kind": H, "resource_id": H, "min_grade_level": R, "max_grade_level": R,
        "day_of_week": H, "date": R, "start_time": H, "end_time": H, "kind": H,
    },
    #: A lock of a room is held; a wish about one is a wish.
    AnonymousRoomPreference: {
        "id": I, "subject_id": H, "room_type": H, "room_ids": H, "weight": I, "kind": H,
        "min_grade_level": H, "max_grade_level": H,
    },
    #: The hard limits are refused; a teacher's preferred free day is a wish.
    AnonymousTeacherWorkRule: {
        "id": I, "teacher_id": I, "lunch_minutes": R, "lunch_start_time": R, "lunch_end_time": R,
        "min_daily_rest_minutes": R, "max_teaching_minutes_per_day": R, "preferred_free_day": I,
        "max_consecutive_teaching_minutes": R, "consecutive_break_minutes": R,
    },
}


def _refused(model: type, value: object, prefix: str) -> list[str]:
    """The names of the refused fields that `value` sets."""
    out = []
    for name, use in FIELDS[model].items():
        if use is not Use.REFUSED:
            continue
        held = getattr(value, name)
        if held is None or held is False or (isinstance(held, (list, tuple, dict)) and not held):
            continue
        out.append(f"{prefix}{name}")
    return out


def unbuilt_rules(request: OptimizeScheduleRequest) -> list[str]:
    """Every rule of the request that the model does not build, by name."""
    out = _refused(OptimizeScheduleRequest, request, "")
    if request.rules is not None:
        out += _refused(ScheduleRules, request.rules, "rules.")
    for requirement in request.requirements:
        out += _refused(AnonymousRequirement, requirement, "requirements.")
    for fixed in request.fixed_lessons:
        out += _refused(FixedLesson, fixed, "fixed_lessons.")
    for rule in request.teacher_work_rules:
        out += _refused(AnonymousTeacherWorkRule, rule, "teacher_work_rules.")
    for constraint in request.constraints:
        if constraint.kind == "UNAVAILABLE":
            if constraint.resource_kind != "TEACHER":
                out.append(f"constraints.{constraint.resource_kind.lower()}")
            out += _refused(AnonymousConstraint, constraint, "constraints.")
    return sorted(set(out))


class UnplacedRuleNotBuilt(InvalidScheduleInputError):
    """A week with a rule that laying what fits does not build. No code yet: nothing calls this, and
    the route that will (M15 B) gives the school's sentence its code.
    """

    def __init__(self, rules: list[str]) -> None:
        super().__init__(
            f"Laying what fits does not build these rules yet: {', '.join(rules)}.",
            params={"rules": ", ".join(rules), "count": len(rules)},
        )
        self.rules = rules


def refuse_unbuilt(request: OptimizeScheduleRequest) -> None:
    """Refuse, by name, a week with a rule the model does not build."""
    rules = unbuilt_rules(request)
    if rules:
        raise UnplacedRuleNotBuilt(rules)
