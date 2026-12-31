"""Lay what fits: POST /api/v1/lay-what-fits.

As many of a request's lessons as go (app/solver/unplaced.py). The request is the one Generera sends,
so the caller builds one payload: what already stands is sent as fixed lessons, and each post asks
for the rest. `search.maxSeconds` is the run's clock (never more than the deployment gives a
Generera), `search.workers` and `search.seed` steer it, and `deadlineSeconds` says how long the
caller waits.

The run is stopped when the caller hangs up, as a Generera is (app/solve_cancel.py), and it is
counted as one (app/solve_load.py): it uses the same cores for minutes.
"""

from __future__ import annotations

import asyncio
import threading
import time

from fastapi import APIRouter, Depends, Request, status

from app.api.v1.optimize import _STOP_AGAIN_SECONDS, _stopped_with_its_caller, say_if_beside_analysis
from app.config import Settings
from app.dependencies import get_app_settings, verify_api_key
from app.exceptions import SolveCancelledError, SolverTimeoutError
from app.logging_config import get_logger
from app.schemas.lay_what_fits import LayWhatFitsLeftOut, LayWhatFitsResponse
from app.schemas.schedule import OptimizeScheduleRequest, SearchOptions
from app.solve_cancel import CURRENT, CancelToken
from app.solve_load import GENERATION, SOLVE_LOAD
from app.solver.unplaced import UnplacedAnswer, lay_what_fits
from app.timing import (
    ANSWER_SLACK_SECONDS,
    BUILD_HEADROOM_SECONDS,
    TRANSFER_MARGIN_SECONDS,
    RouteLimits,
    ceiling_seconds,
)

logger = get_logger(__name__)
router = APIRouter(prefix="/api/v1", tags=["optimization"])

_BUILD_HEADROOM_SECONDS = BUILD_HEADROOM_SECONDS

#: How many times a stop is said at the ceiling before it is given up: a minute, the longest the check's own solve may take.
_STOP_ROUNDS = 600
_STOPPING: set[asyncio.Task[None]] = set()


async def _say_stop_until_ended(cancel: CancelToken, ended: threading.Event) -> None:
    """A stop asked before CP-SAT has made the wrapper that takes it is lost (app/solve_cancel.py): said again until the run's thread has ended."""
    for _ in range(_STOP_ROUNDS):
        if ended.is_set():
            return
        cancel.cancel()
        await asyncio.sleep(_STOP_AGAIN_SECONDS)


def route_limits(settings: Settings, search: SearchOptions | None = None) -> RouteLimits:
    """This route's times for a request: its clock (it can ask for less than the deployment gives a
    Generera) and the headroom for what comes before and after it. No probe.
    """
    budget = settings.solver_max_time_seconds
    if search is not None and search.max_seconds is not None:
        budget = min(budget, float(search.max_seconds))
    return RouteLimits(budget, 0.0, _BUILD_HEADROOM_SECONDS)


async def run_lay_what_fits(
    payload: OptimizeScheduleRequest, settings: Settings, caller: Request | None = None,
) -> UnplacedAnswer:
    """The run off the event loop, stopped with its caller and held to the route's ceiling."""
    ceiling = ceiling_seconds(route_limits(settings, payload.search), payload.deadline_seconds)
    asked = payload
    if payload.deadline_seconds is not None:
        # The run's own clock ends early enough for the answer to be read inside the caller's wait.
        left = payload.deadline_seconds - TRANSFER_MARGIN_SECONDS - ANSWER_SLACK_SECONDS
        asked = payload.model_copy(update={"deadline_seconds": max(0.0, left)})
    cancel = CancelToken()
    ended = threading.Event()

    def counted() -> UnplacedAnswer:
        # The thread's life is what is counted (app.solve_load), as the generator's is.
        try:
            with SOLVE_LOAD.running(GENERATION, str(payload.request_id)):
                say_if_beside_analysis(str(payload.request_id))
                answer = lay_what_fits(asked, settings, stop=lambda: cancel.cancelled)
                # A stop that came before anything was searched leaves no solve to break off: said here, so that the run is not logged as an answer.
                cancel.check()
                return answer
        finally:
            ended.set()

    async def solved() -> UnplacedAnswer:
        # Set in this task's own context, which to_thread copies to the solver's thread.
        CURRENT.set(cancel)
        return await asyncio.to_thread(counted)

    try:
        return await asyncio.wait_for(
            _stopped_with_its_caller(
                asyncio.ensure_future(solved()), caller, cancel, str(payload.request_id),
            ),
            timeout=ceiling,
        )
    except SolveCancelledError:
        logger.info("solve_cancelled", request_id=str(payload.request_id))
        raise
    except asyncio.TimeoutError:
        # Nobody waits for it any longer: stop what is searching, so that the cores are free.
        cancel.cancel()
        stopping = asyncio.ensure_future(_say_stop_until_ended(cancel, ended))
        _STOPPING.add(stopping)
        stopping.add_done_callback(_STOPPING.discard)
        logger.error("lay_what_fits_timed_out", request_id=str(payload.request_id))
        raise SolverTimeoutError(
            "Laying what fits timed out.", route="lay-what-fits", ceiling_seconds=ceiling,
        ) from None


@router.post(
    "/lay-what-fits",
    response_model=LayWhatFitsResponse,
    status_code=status.HTTP_200_OK,
    summary="Lay as many lessons of a week as go",
    dependencies=[Depends(verify_api_key)],
)
async def lay_what_fits_route(
    payload: OptimizeScheduleRequest,
    request: Request,
    settings: Settings = Depends(get_app_settings),
) -> LayWhatFitsResponse:
    """Accept the payload Generera sends and answer the lessons that could be laid."""
    logger.info(
        "lay_what_fits_requested",
        request_id=str(payload.request_id),
        academic_year_id=str(payload.academic_year_id),
        requirement_count=len(payload.requirements),
        lesson_count=sum(requirement.lessons_per_week for requirement in payload.requirements),
        room_count=len(payload.rooms),
        **(
            {"search": payload.search.model_dump(exclude_none=True)}
            if payload.search is not None
            else {}
        ),
        **(
            {"deadline_seconds": payload.deadline_seconds}
            if payload.deadline_seconds is not None
            else {}
        ),
    )
    began = time.monotonic()

    answer = await run_lay_what_fits(payload, settings, request)

    elapsed = time.monotonic() - began
    logger.info(
        "lay_what_fits_completed",
        request_id=str(payload.request_id),
        approved=answer.approved,
        ended=answer.ended,
        steps=answer.rounds,
        phases=answer.phases,
        lesson_count=len(answer.lessons),
        left_out=sum(answer.unplaced.values()),
        codes=answer.codes,
        elapsed_seconds=round(elapsed, 1),
    )
    return LayWhatFitsResponse(
        request_id=payload.request_id,
        approved=answer.approved,
        lessons=answer.lessons,
        left_out=[
            LayWhatFitsLeftOut(requirement_id=requirement_id, lessons=lessons)
            for requirement_id, lessons in answer.unplaced.items()
        ],
        codes=answer.codes,
        rounds=answer.rounds,
        phases=answer.phases,
        ended=answer.ended,
        elapsed_ms=round(elapsed * 1000),
    )
