"""What the engine says of the class's lunch break in a request the gateway built from a school, for scripts/test/probe-lunch-datum.ts.

The probe plants a school of dated lessons in Postgres, asks the gateway for the request Generera would send (prepareSchedule), and asks this script what the engine says of it. The
engine says it by refusing: `_validate_request` raises the first class and day whose locked lessons leave no break (LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK), and the period it holds in when the
request asks for a meal per part of the läsår. Here the refusal is taken, the class's day set aside and the request asked again, until the engine has no more to say: every class, day and
period it refuses, which is what the gateway's rule is held to, week by week.

    cd optimization-engine && .venv/bin/python benchmarks/lunch_datum_verdicts.py        (lines of JSON on stdin, one answer per line on stdout)

A line in is {"id": ..., "request": <the payload, with its rules>}; a line out is {"id": ..., "periods": <how many, or null for a year read as one>, "refusals": [[group, day, period|null, code, detail], ...],
"alone": [[group, day, code], ...], "mealsAlone": [[group, day, period], ...]} or {"id": ..., "error": "..."}. `detail` is what the refusal says beside its code: `what` of a meal that cannot stand (locked, closed, day) and `causes` of the lunch
that the locks and the school's own hours together leave no break (E7a stängda timmar och ramtid). `alone` is what the engine says of the same request with no locked lesson and no placed meal in it: the
classes and days the school's own hours (a class's reservations, the frames) leave nowhere to eat, which the engine refuses whatever lands. The refusals are what `_verify_lunch` raises, per period as `_validate_request` asks it (_period_view, part_weeks) when the request carries `lunchPerPeriod`,
and over the whole request otherwise.
"""
from __future__ import annotations

import json
import sys
from uuid import uuid4
from typing import Any

from app.config import Settings
from app.exceptions import InvalidScheduleInputError
from app.schemas.schedule import AnonymousConstraint, OptimizeScheduleRequest
from app.solver.scheduler_solver import SchedulerSolver, _period_view
from app.solver.weeks import part_weeks

# The refusals of the rule itself (a window the grid has no cells for, or one shorter than the break) name no class and are the same in every period.
RULE_REFUSALS = {"LUNCH_WINDOW_OFF_GRID", "LUNCH_WINDOW_SHORTER_THAN_BREAK"}


def _without(request: OptimizeScheduleRequest, group: str, day: int) -> OptimizeScheduleRequest:
    """The class's day is answered for by closing the whole lunch window for it (an UNAVAILABLE row of the class: the engine's EXEMPT day), and NO lock is taken out.

    Taking out the locks whose own group is the class (as this did) takes a lock of two classes (a lesson with a second class) out of the OTHER class's day too, in the order the engine
    happens to name the classes in (the anonymous ids are random), so the enumeration was not the same twice; and a refusal that a lock of a teaching group causes (the group shares pupils
    with the class) was never cleared, so the loop did not end. Exempting the day leaves every lock where it is, and the engine can be asked what it says of the rest."""
    rules = request.rules
    start, end = str(rules.lunch_start_time), str(rules.lunch_end_time)
    start, end = (start + ":00") if len(start) == 5 else start, (end + ":00") if len(end) == 5 else end
    closed = AnonymousConstraint.model_validate(
        {"id": str(uuid4()), "resourceKind": "STUDENT_GROUP", "resourceId": group, "dayOfWeek": day, "startTime": start, "endTime": end, "kind": "UNAVAILABLE"}
    )
    return request.model_copy(update={"constraints": [*request.constraints, closed]})


def _without_meal(request: OptimizeScheduleRequest, group: str, day: int) -> OptimizeScheduleRequest:
    """A meal the school placed that lies on a lock is answered for by taking the MEAL out (the engine does not read a closed day there), and again no lock is taken out."""
    kept = [row for row in request.lunch_placements if not (str(row.student_group_id) == group and row.day_of_week == day)]
    return request.model_copy(update={"lunch_placements": kept})


def refusals(solver: SchedulerSolver, request: OptimizeScheduleRequest) -> tuple[int | None, list[list[Any]]]:
    per_period = bool(request.lunch_per_period and request.period_weeks)
    count = len(request.period_weeks) if per_period and request.period_weeks else None
    found: list[list[Any]] = []
    for period in range(count) if count is not None else [None]:
        view = _period_view(request, period) if period is not None else request
        tried: set[tuple[str, int, str]] = set()
        while True:
            try:
                if period is None:
                    solver._verify_lunch(view, view.rules)
                else:
                    solver._verify_lunch(view, view.rules, part_weeks([period], count))
                break
            except InvalidScheduleInputError as refused:
                if refused.code in RULE_REFUSALS or "group" not in refused.params or "day" not in refused.params:
                    found.append([None, None, period, refused.code, ""])
                    break
                group, day = str(refused.params["group"]), int(refused.params["day"])
                if (group, day, refused.code) in tried:
                    # The answer for the class's day did not clear the refusal: say so rather than ask for ever (the probe skips the school).
                    found.append([None, None, period, "STUCK_" + refused.code, ""])
                    break
                tried.add((group, day, refused.code))
                # A class's day is one fact: a meal that lies on a lock comes first, and the break it then lacks once the meal is out is the same day's, not another.
                if not any(row[0] == group and row[1] == day and row[2] == period for row in found):
                    detail = refused.params.get("what", "") if refused.code == "LUNCH_PLACEMENT_COLLIDES" else refused.params.get("causes", "")
                    found.append([group, day, period, refused.code, str(detail)])
                view = _without_meal(view, group, day) if refused.code == "LUNCH_PLACEMENT_COLLIDES" else _without(view, group, day)
    return count, found


def main() -> None:
    solver = SchedulerSolver(Settings(SOLVER_PROBE_SECONDS=0))
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        asked = json.loads(line)
        try:
            request = OptimizeScheduleRequest.model_validate(asked["request"])
            periods, found = refusals(solver, request)
            bare = request.model_copy(update={"fixed_lessons": [], "lunch_placements": [], "period_weeks": None, "period_odd_weeks": None, "lunch_per_period": False})
            _, alone = refusals(solver, bare)
            # What the placed meals say of the cell with no locked lesson: a meal on the class's own reservation is refused whatever the locks are, so a meal on a lock is no landing's there (g662 L-3).
            _, meals_alone = refusals(solver, request.model_copy(update={"fixed_lessons": []}))
            answer: dict[str, Any] = {
                "id": asked["id"],
                "periods": periods,
                "refusals": found,
                "alone": [[row[0], row[1], row[3]] for row in alone if row[0] is not None],
                "mealsAlone": [[row[0], row[1], row[2]] for row in meals_alone if row[0] is not None and row[3] == "LUNCH_PLACEMENT_COLLIDES"],
            }
        except Exception as error:  # noqa: BLE001 - the probe reads the message
            answer = {"id": asked["id"], "error": f"{type(error).__name__}: {error}"[:500]}
        sys.stdout.write(json.dumps(answer) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
