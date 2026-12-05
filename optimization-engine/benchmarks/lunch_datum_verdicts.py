"""What the engine says of the class's lunch break in a request the gateway built from a school, for scripts/test/probe-lunch-datum.ts.

The probe plants a school of dated lessons in Postgres, asks the gateway for the request Generera would send (prepareSchedule), and asks this script what the engine says of it. The
engine says it by refusing: `_validate_request` raises the first class and day whose locked lessons leave no break (LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK), and the period it holds in when the
request asks for a meal per part of the läsår. Here the refusal is taken, the class's day set aside and the request asked again, until the engine has no more to say: every class, day and
period it refuses, which is what the gateway's rule is held to, week by week.

    cd optimization-engine && .venv/bin/python benchmarks/lunch_datum_verdicts.py        (lines of JSON on stdin, one answer per line on stdout)

A line in is {"id": ..., "request": <the payload, with its rules>}; a line out is {"id": ..., "periods": <how many, or null for a year read as one>, "refusals": [[group, day, period|null, code], ...]}
or {"id": ..., "error": "..."}. The refusals are what `_verify_lunch` raises, per period as `_validate_request` asks it (_period_view, part_weeks) when the request carries `lunchPerPeriod`,
and over the whole request otherwise.
"""
from __future__ import annotations

import json
import sys
from typing import Any

from app.config import Settings
from app.exceptions import InvalidScheduleInputError
from app.schemas.schedule import OptimizeScheduleRequest
from app.solver.scheduler_solver import SchedulerSolver, _period_view
from app.solver.weeks import part_weeks

# The refusals of the rule itself (a window the grid has no cells for, or one shorter than the break) name no class and are the same in every period.
RULE_REFUSALS = {"LUNCH_WINDOW_OFF_GRID", "LUNCH_WINDOW_SHORTER_THAN_BREAK"}


def _without(request: OptimizeScheduleRequest, group: str, day: int) -> OptimizeScheduleRequest:
    """The request with the locks of one class on one day taken out: that class's day is answered for, and the engine can be asked what it says of the rest."""
    kept = [row for row in request.fixed_lessons if not (str(row.student_group_id) == group and row.day_of_week == day)]
    return request.model_copy(update={"fixed_lessons": kept})


def refusals(solver: SchedulerSolver, request: OptimizeScheduleRequest) -> tuple[int | None, list[list[Any]]]:
    per_period = bool(request.lunch_per_period and request.period_weeks)
    count = len(request.period_weeks) if per_period and request.period_weeks else None
    found: list[list[Any]] = []
    for period in range(count) if count is not None else [None]:
        view = _period_view(request, period) if period is not None else request
        while True:
            try:
                if period is None:
                    solver._verify_lunch(view, view.rules)
                else:
                    solver._verify_lunch(view, view.rules, part_weeks([period], count))
                break
            except InvalidScheduleInputError as refused:
                if refused.code in RULE_REFUSALS or "group" not in refused.params or "day" not in refused.params:
                    found.append([None, None, period, refused.code])
                    break
                group, day = str(refused.params["group"]), int(refused.params["day"])
                found.append([group, day, period, refused.code])
                view = _without(view, group, day)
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
            answer: dict[str, Any] = {"id": asked["id"], "periods": periods, "refusals": found}
        except Exception as error:  # noqa: BLE001 - the probe reads the message
            answer = {"id": asked["id"], "error": f"{type(error).__name__}: {error}"[:500]}
        sys.stdout.write(json.dumps(answer) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
