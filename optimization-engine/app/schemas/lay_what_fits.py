"""What POST /api/v1/lay-what-fits answers (app/api/v1/lay_what_fits.py). The request is
OptimizeScheduleRequest, the one Generera sends.
"""

from __future__ import annotations

from typing import Literal

from pydantic import UUID4, Field

from app.schemas.schedule import CamelModel, ScheduledLesson


class LayWhatFitsLeftOut(CamelModel):
    requirement_id: UUID4 = Field(alias="requirementId")
    #: How many of the post's lessons are not laid.
    lessons: int


class LayWhatFitsResponse(CamelModel):
    request_id: UUID4 = Field(alias="requestId")
    #: The engine accepted the laid lessons with every one of them pinned. When it did not, `lessons`
    #: is empty, `codes` says why and every lesson is in `left_out`.
    approved: bool
    lessons: list[ScheduledLesson]
    left_out: list[LayWhatFitsLeftOut] = Field(alias="leftOut")
    codes: list[str]
    #: The steps the search took, and the parts of the run (2 where rooms were counted by class first).
    rounds: int
    phases: int
    #: Why the search ended. Only ALL_LAID and ROUNDS say that what is left out found no place, and
    #: only of an approved answer.
    ended: Literal["ALL_LAID", "ROUNDS", "CLOCK", "STOPPED"]
    elapsed_ms: int = Field(alias="elapsedMs")
