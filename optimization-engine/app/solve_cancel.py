"""A solve whose caller has gone is stopped (g711 M1).

The gateway closes its connection when the school presses Avbryt under Fråga motorn. The solve runs in a thread that nothing
can kill, but CP-SAT can be told to stop (CpSolver.stop_search), so the route that waits keeps a CancelToken, the solver's
thread finds it in CURRENT (asyncio.to_thread copies the context), and every Solve of the schedule solver registers itself
with it (scheduler_solver._solve_guarded). Cancelling stops what is searching and lets nothing new start: the SolveCancelledError
the next boundary raises ends the thread, whatever stage it was in.

What is not stopped at once: the model BUILD between two solves, which is Python, and the week-load bounds
(week_load.py), whose own solvers do not pass _solve_guarded and are held to their own few seconds. Both end at the
next Solve. Measured from a closed connection to the thread's end: 4 to 58 ms in a search, up to 0.7 s in the build
and the week load of a large week (g747).
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
from threading import Event, Lock
from typing import Any, TypeVar

from ortools.sat.python import cp_model

from app.exceptions import SolveCancelledError


class CancelToken:
    """One request's cancellation, shared by the route that waits and the thread that solves."""

    def __init__(self) -> None:
        self._cancelled = Event()
        self._lock = Lock()
        self._running: list[cp_model.CpSolver] = []

    @property
    def cancelled(self) -> bool:
        return self._cancelled.is_set()

    def cancel(self) -> None:
        """Stop what is searching now, and let nothing new start.

        SAID AGAIN UNTIL THE THREAD HAS ENDED (the route does): a stop asked before CP-SAT has made the wrapper that
        takes it is lost, so one call is not enough.
        """
        self._cancelled.set()
        with self._lock:
            running = list(self._running)
        for solver in running:
            solver.stop_search()

    def check(self) -> None:
        if self.cancelled:
            raise SolveCancelledError("The caller of this solve has gone.")

    @contextmanager
    def running(self, solver: cp_model.CpSolver) -> Iterator[None]:
        with self._lock:
            self.check()
            self._running.append(solver)
        try:
            yield
        finally:
            with self._lock:
                self._running.remove(solver)


CURRENT: ContextVar[CancelToken | None] = ContextVar("solve_cancel", default=None)

_Status = TypeVar("_Status")


def stops_with_its_caller(solve: Callable[..., _Status]) -> Callable[..., _Status]:
    """A `solve(solver, model, ...)` that the CURRENT token can stop. Without one (a direct call, a test) it is `solve`."""

    @wraps(solve)
    def guarded(solver: cp_model.CpSolver, *args: Any, **kwargs: Any) -> _Status:
        token = CURRENT.get()
        if token is None:
            return solve(solver, *args, **kwargs)
        with token.running(solver):
            status = solve(solver, *args, **kwargs)
        # A search that was stopped decided nothing, and nothing is to be made of it.
        token.check()
        return status

    return guarded
