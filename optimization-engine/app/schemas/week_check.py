"""Kontrollera veckan: the wire models of POST /api/v1/check-week.

The REQUEST is OptimizeScheduleRequest, byte for byte what Generera sends, so
the gateway builds the payload once (prepareSchedule) and asks either route
with it. Only the answer is new.

The answer says what the engine's quick checks found out about the week
BEFORE any timetable model is built, which is what Generera's own first
moments do (SchedulerSolver._prechecks) and what a school otherwise waits a
whole budget to be told. It can prove a week impossible and it can say a week
is tight; it can never say a week is possible, so an `OK` is read as "nothing
found", never as "a schedule exists" — `skipped` says which checks did not run.

Every name below is also listed by hand in tests/test_week_check.py and in the
gateway's src/optimization/ai-engine-contract.spec.ts. CamelModel forbids extra
fields, so change both lists in the commit that deploys the engine.
"""

from __future__ import annotations

from typing import Literal

from pydantic import UUID4, Field

from app.schemas.schedule import CamelModel, ConflictAnalysis

#: `IMPOSSIBLE`: a count or the year's week load PROVES no timetable exists,
#: and `conflicts` is the analysis Generera would have answered INFEASIBLE with.
#: `TIGHT`: nothing is proved impossible, but a year needs at least
#: SchedulerSolver.TIGHT_WEEK_LOAD of the time its frames offer.
#: `OK`: neither.
WeekCheckVerdict = Literal["OK", "TIGHT", "IMPOSSIBLE"]

#: What the check did not run, by name, so that a screen can say it:
#: `LUNCH_STAGE` always (it is a model of its own, up to ten seconds);
#: `PLACEMENTS_PROBE` on an impossible week that carries förläggningar or fästa
#: lektioner (Generera would ask whether releasing them lays it, with a solve);
#: `WEEK_LOAD_DEADLINE` when the week load's seconds ran out before every year
#: was counted, so a year without a row is NOT counted.
WeekCheckSkipped = Literal["LUNCH_STAGE", "PLACEMENTS_PROBE", "WEEK_LOAD_DEADLINE"]


class WeekCheckYear(CamelModel):
    """One year's least week against what its frames offer (week_load.StageLoad)."""

    #: The year, or None for the entries whose years are unknown.
    year: int | None = None
    demand_minutes: int = Field(alias="demandMinutes", ge=0)
    capacity_minutes: int = Field(alias="capacityMinutes", ge=0)
    #: Whole percent, rounded down, as TIGHT_WEEK_LOAD says it.
    percent: int = Field(ge=0)
    #: The bound is proved above the supply: no timetable exists.
    over: bool
    #: The least number of minutes to take OUT of the year's week (fewer lessons) for its bound to fall to
    #: SchedulerSolver.TIGHT_WEEK_LOAD of the supply: ceil(demand - threshold x capacity). A lower bound, like the
    #: demand it comes from: it does not say that the week is then placed. 0 for a year at the threshold exactly.
    free_minutes: int = Field(default=0, alias="freeMinutes", ge=0)
    #: The least number of minutes the frame times would have to OFFER MORE for the same: ceil(demand / threshold -
    #: capacity), which is more than `freeMinutes`, because capacity is the divisor of the load.
    widen_minutes: int = Field(default=0, alias="widenMinutes", ge=0)
    #: Only for a year the bound puts above the supply: how many minutes of it have no frame time
    #: to stand in, so that many must go for the week to have a timetable at all. 0 otherwise.
    short_minutes: int = Field(default=0, alias="shortMinutes", ge=0)
    #: Where a teacher of their own is needed (app/solver/own_teachers.py): per teacher of a teaching-group entry of the
    #: year who has another entry in the same week, the year's entries that teacher is on; a teacher is never named.
    #: Empty for a payload without `groups`.
    shared_teachers: list[list[UUID4]] = Field(default_factory=list, alias="sharedTeachers")
    #: The teaching-group entries among them that would need a teacher of their own for none to share one, in any year. A
    #: count of what shares, not a promise that the week is then placed.
    own_teacher_needed: list[UUID4] = Field(default_factory=list, alias="ownTeacherNeeded")
    #: The entries among them whose teacher also has an entry outside the year.
    shared_across_years: list[UUID4] = Field(default_factory=list, alias="sharedAcrossYears")
    #: The entries among them whose teacher also has another entry of the year in a week they both run.
    shared_in_year: list[UUID4] = Field(default_factory=list, alias="sharedInYear")


class WeekCheckResponse(CamelModel):
    request_id: UUID4 = Field(alias="requestId")
    verdict: WeekCheckVerdict
    #: The years at or above the tight threshold, heaviest first. A year under
    #: it has no row, and nothing is said of it.
    years: list[WeekCheckYear]
    conflicts: ConflictAnalysis | None = None
    skipped: list[WeekCheckSkipped]
    #: Wall-clock milliseconds the check took in the engine.
    elapsed_ms: int = Field(alias="elapsedMs", ge=0)
