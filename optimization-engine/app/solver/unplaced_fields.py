"""Lay as many lessons as go (M15 A1): what every field of a request means to it, and the refusal of
what it does not build.

Each field of the request and of the things in it, however deep, is one of three. HELD: the model keeps the rule,
or reads the value. REFUSED: the school asked for a rule that the model does not build, so the run
is refused with that rule's name; a lesson laid where the school may not have it would be worse than
no lesson. IGNORED: nothing hard hangs on it (a wish, a hint, an id, or a value only a refused rule
reads). The tables below name every field, and a test walks the whole request and holds them against the
schema: a field added to the schema, a value added to a field that takes one of a few, or a name
spelled wrong here, falls it. What lies under a refused field has no table, since any value there
refuses the run. See docs/DEPLOYMENT.md §35.27.

A RULE MAY BE HELD ONLY IF A VALID WEEK STAYS VALID WHEN A LESSON IS TAKEN AWAY (a block's lessons
taken together). The search and the sweep that gives rooms leave lessons out of a week that keeps
the rules, and unplaced.py rests on that what is left keeps them too. A rule that asks for a lesson
because another is there breaks it. tests/test_unplaced_model.py takes lessons away from weeks the
engine laid with every rule held here, and falls on a rule that does not allow it.

"""

from __future__ import annotations

import logging
from enum import Enum

from app.exceptions import InvalidScheduleInputError
from app.messages import render
from app.schemas.schedule import (
    AnonymousConstraint,
    AnonymousGroup,
    AnonymousRequirement,
    AnonymousRoom,
    AnonymousRoomPreference,
    AnonymousTeacherWorkRule,
    FixedLesson,
    FixedLessonMargin,
    FrameTime,
    ObjectiveWeights,
    OptimizeScheduleRequest,
    PinnedLesson,
    PlacementLock,
    Placements,
    PreviousLesson,
    PupilGapCohort,
    PupilGaps,
    Rast,
    Relaxation,
    ScheduleRules,
    SearchOptions,
    StartedLesson,
)


logger = logging.getLogger(__name__)

#: The one rule refused by decision and not only until it is built (see Rast below).
RAST_ASKS_LESSON_BEFORE = "rasts.requires_lesson_before"


class Use(Enum):
    HELD = "held"
    REFUSED = "refused"
    IGNORED = "ignored"


H, R, I = Use.HELD, Use.REFUSED, Use.IGNORED

#: One entry per field of each model, by the field's python name.
FIELDS: dict[type, dict[str, Use]] = {
    OptimizeScheduleRequest: {
        "request_id": I, "academic_year_id": I, "requirements": H, "groups": H, "rooms": H,
        "constraints": H, "frame_times": H, "lunch_servings": R, "lunch_placements": R, "rasts": H,
        "teacher_work_rules": I, "teacher_day_limits": R, "room_preferences": H, "fixed_lessons": H,
        "group_conflicts": H, "previous_lessons": I, "start_lessons": I, "site_travel_times": R,
        "weights": I, "rules": H, "pupil_gaps": I, "placement_rules": R, "search": H,
        "deadline_seconds": H, "relaxation": I, "placements": I, "period_weeks": I,
        "period_odd_weeks": I, "lunch_per_period": R,
    },
    AnonymousRequirement: {
        "id": H, "subject_id": H, "student_group_id": H, "teacher_id": H, "lessons_per_week": H,
        "minutes_per_lesson": H, "minutes_before": H, "minutes_after": H, "student_group_size": H,
        "min_grade_level": H, "max_grade_level": H, "required_room_type": H, "co_teacher_id": H,
        "lesson_lengths": H, "max_lessons_per_day": H, "min_days_between": H, "locked_days": H,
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
    #: A rast that asks for a lesson before it is a rule about what else the class has that day:
    #: taking the one before away leaves those after it breaking it, against the rule above.
    Rast: {
        "min_grade_level": H, "max_grade_level": H, "day_of_week": H, "start_time": H, "end_time": H,
        "requires_lesson_before": R,
    },
    FrameTime: {
        "min_grade_level": H, "max_grade_level": H, "day_of_week": H, "start_time": H, "end_time": H,
        "changeover_minutes": H,
    },
    ScheduleRules: {
        "lunch_start_time": H, "lunch_end_time": H, "lunch_minutes": H, "dining_seats": R,
        "max_lessons_per_day_per_group": H,
    },
    #: The weekly closed times of a teacher, a room, a class or a span of years. A wish (PREFERRED_*)
    #: and a row on one date are read by nothing here.
    AnonymousConstraint: {
        "id": I, "resource_kind": H, "resource_id": H, "min_grade_level": H, "max_grade_level": H,
        # A row with a date is left out whole, as Generera's model leaves it: it acts at
        # publishing, and one old row would otherwise refuse the school's every run.
        "day_of_week": H, "date": I, "start_time": H, "end_time": H, "kind": H,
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
    #: What steers a run; `probes` is Generera's.
    SearchOptions: {"seed": H, "max_seconds": H, "probes": I, "workers": H},
    # Under fields that are ignored whole: hints, wishes and what only a refused week's sentence
    # reads.
    PreviousLesson: {"requirement_id": I, "day_of_week": I, "start_time": I},
    StartedLesson: {"requirement_id": I, "day_of_week": I, "start_time": I, "end_time": I},
    ObjectiveWeights: {
        "preferred_free": I, "preferred_busy": I, "disruption": I, "spread": I, "teacher_gap": I,
        "room_preference": I,
    },
    PupilGaps: {"cohorts": I, "fixed_margins": I},
    PupilGapCohort: {"group_ids": I, "fixed_lesson_ids": I, "home_group_id": I, "pupils": I},
    FixedLessonMargin: {"fixed_lesson_id": I, "minutes_before": I, "minutes_after": I},
    Relaxation: {"mode": I},
    Placements: {"lessons": I, "requirements": I},
    PlacementLock: {"fixed_lesson_id": I, "requirement_id": I},
}

#: The values of each field above that takes one of a few words: a new one could carry a rule.
VALUES: dict[tuple[type, str], frozenset[str]] = {
    (AnonymousConstraint, "kind"): frozenset({"UNAVAILABLE", "PREFERRED_FREE", "PREFERRED_BUSY"}),
    (AnonymousConstraint, "resource_kind"): frozenset(
        {"TEACHER", "ROOM", "STUDENT_GROUP", "GRADE_LEVEL"},
    ),
    (AnonymousRoomPreference, "kind"): frozenset({"WISH", "LOCK"}),
    (AnonymousRequirement, "recurrence"): frozenset({"ODD_WEEKS", "EVEN_WEEKS"}),
    (FixedLesson, "recurrence"): frozenset({"ODD_WEEKS", "EVEN_WEEKS"}),
    (Relaxation, "mode"): frozenset({"BEST_EFFORT"}),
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
    for rast in request.rasts:
        out += _refused(Rast, rast, "rasts.")
    return sorted(set(out))


class UnplacedRuleNotBuilt(InvalidScheduleInputError):
    """A week with a rule that laying what fits does not build. A rast that asks for a lesson before
    it has a code of its own; the others have none yet: nothing calls this, and the route that will
    (M15 B) gives each of them its sentence.
    """

    def __init__(self, rules: list[str]) -> None:
        params: dict[str, str | int] = {"rules": ", ".join(rules), "count": len(rules)}
        if RAST_ASKS_LESSON_BEFORE in rules:
            super().__init__(
                render("UNPLACED_RAST_ASKS_LESSON_BEFORE", params),
                code="UNPLACED_RAST_ASKS_LESSON_BEFORE", params=params,
            )
        else:
            super().__init__(
                f"Laying what fits does not build these rules yet: {', '.join(rules)}.",
                params=params,
            )
        self.rules = rules


def refuse_unbuilt(request: OptimizeScheduleRequest) -> None:
    """Refuse, by name, a week with a rule the model does not build. Every refusal is logged, so that
    how often each rule stands in the way can be counted.
    """
    rules = unbuilt_rules(request)
    if rules:
        refused = UnplacedRuleNotBuilt(rules)
        logger.info(
            "laying what fits: refused [requestId=%s, code=%s, rules=%s]",
            request.request_id, refused.code or "none", ",".join(rules),
        )
        raise refused
