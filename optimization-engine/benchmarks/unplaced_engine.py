"""M15, road `e` of unplaced.py: the same large neighbourhood search as road `b`, with the ENGINE'S OWN model as each step.

A step holds the placed week as the engine's pinned lessons (a weekday, a start and the room it stands in), frees a neighbourhood, adds ONE
more lesson (a parallel block's lessons together), builds it with SchedulerSolver._build_model and searches it directly, with none of solve()'s pre-checks and phases. The
engine's model lays every lesson it is given, so a step either finds the week with one lesson more or changes nothing. Every third step adds nothing and only lays its
neighbourhood again, so that the search can walk.

HELD LESSONS KEEP THEIR ROOM. With the rooms left free (`hold_rooms=False`, as years.step_request holds a year) one step on a week whose rooms are nearly full had
about twenty thousand room literals to decide and took twice the step's time limit, so that no step of a whole run found anything, not even the week as it stood.

It is a measurement and no product code. A week with lesson lengths of its own, pins or locked days on a post is refused: the places would have to be matched to lessons.
"""

from __future__ import annotations

import random
import time
from collections import Counter, defaultdict

from ortools.sat.python import cp_model

from app.config import Settings
from app.schemas.schedule import OptimizeScheduleRequest
from app.solver.scheduler_solver import SchedulerSolver

#: The size a neighbourhood may grow to, and where it starts and stops shrinking.
MOST_FREED, FIRST_FREED, FEWEST_FREED = 200, 30, 10


def _clock(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}:00"


class _Search:
    def __init__(self, document: dict, laid: list[dict], seed: int, workers: int, hold_rooms: bool) -> None:
        self.held_keys = ("dayOfWeek", "startTime", "endTime") + (("roomId",) if hold_rooms else ())
        self.request = document["request"]
        self.requirements = {row["id"]: row for row in self.request["requirements"]}
        for row in self.requirements.values():
            if row.get("lessonLengths") or row.get("pinnedLessons") or row.get("lockedDays"):
                raise SystemExit("road e takes no week with lesson lengths, pins or locked days of its own on a post")
        self.sharing: dict[str, set[str]] = defaultdict(set)
        for a, b in self.request.get("groupConflicts") or []:
            self.sharing[a].add(b)
            self.sharing[b].add(a)
        self.blocks: dict[str, list[str]] = defaultdict(list)
        for row in self.requirements.values():
            if row.get("blockId"):
                self.blocks[row["blockId"]].append(row["id"])
        self.placed: dict[str, list[dict]] = defaultdict(list)
        for lesson in laid:
            self.placed[lesson["requirementId"]].append(
                {"dayOfWeek": lesson["dayOfWeek"], "startTime": _clock(lesson["startMinutes"]), "endTime": _clock(lesson["endMinutes"]), "roomId": lesson["roomId"]}
            )
        self.days = sorted({frame["dayOfWeek"] for frame in self.request.get("frameTimes") or []}) or [1, 2, 3, 4, 5]
        self.chance = random.Random(seed)
        self.workers = workers
        self.settings = Settings(API_KEY="benchmark-key-0000000000000000000000", ALLOWED_ORIGINS="http://localhost", SOLVER_MAX_TIME_SECONDS=600, SOLVER_PROBE_SECONDS=0)  # type: ignore[call-arg]

    def count(self) -> int:
        return sum(len(rows) for rows in self.placed.values())

    def members_of(self, requirement_id: str) -> list[str]:
        block = self.requirements[requirement_id].get("blockId")
        return self.blocks[block] if block else [requirement_id]

    def unplaced(self) -> list[str]:
        return [key for key, row in self.requirements.items() if len(self.placed[key]) < row["lessonsPerWeek"]]

    def neighbourhood(self, add: set[str] | None, size: int) -> tuple[str, set[tuple[str, int]]]:
        """A set of (requirement, index of its placed lesson) to lay again: what competes with the added lesson, or one weekday."""
        everything = [(key, i) for key, rows in self.placed.items() for i in range(len(rows))]
        if add and self.chance.random() < 0.5:
            teachers = {self.requirements[m].get("teacherId") for m in add}
            groups: set[str] = set()
            for member in add:
                groups |= {self.requirements[member]["studentGroupId"], *self.sharing[self.requirements[member]["studentGroupId"]]}
            first = [(key, i) for key, i in everything if self.requirements[key].get("teacherId") in teachers or self.requirements[key]["studentGroupId"] in groups]
            kind = "near"
        else:
            day = self.chance.choice(self.days)
            first = [(key, i) for key, i in everything if self.placed[key][i]["dayOfWeek"] == day]
            kind = "day"
        self.chance.shuffle(first)
        free = set(first[:size])
        rest = [place for place in everything if place not in free]
        self.chance.shuffle(rest)
        free.update(rest[: max(0, size - len(free))])
        # A block's lessons move together: where one is freed, its members' lessons at the same time are.
        for key, i in list(free):
            if self.requirements[key].get("blockId"):
                at = (self.placed[key][i]["dayOfWeek"], self.placed[key][i]["startTime"])
                for other in self.members_of(key):
                    free.update((other, j) for j, lesson in enumerate(self.placed[other]) if (lesson["dayOfWeek"], lesson["startTime"]) == at)
        return kind, free

    def step_request(self, add: set[str] | None, free: set[tuple[str, int]]) -> tuple[dict, dict[str, list[dict]], dict[str, int]]:
        """The step's request, the freed lessons' old places by post (a hint), and how many places each post holds (they come first in its list)."""
        out, hints, held_count = [], {}, {}
        for key, row in self.requirements.items():
            lessons = sorted(enumerate(self.placed[key]), key=lambda pair: (pair[1]["dayOfWeek"], pair[1]["startTime"]))
            total = len(lessons) + (1 if add and key in add else 0)
            if not total:
                continue
            held = [lesson for i, lesson in lessons if (key, i) not in free]
            hints[key] = [lesson for i, lesson in lessons if (key, i) in free]
            held_count[key] = len(held)
            entry = dict(row, lessonsPerWeek=total)
            if held:
                entry["pinnedLessons"] = [{name: lesson[name] for name in self.held_keys} for lesson in held] + [None] * (total - len(held))
            out.append(entry)
        # EVERY pair of groups that share a pupil stays, also for a class none of whose own lessons is placed yet: its lunch and its day are bounded by its teaching
        # groups' lessons (a first run that kept only the pairs of groups with a lesson in the step laid 23 class days with no lunch).
        return dict(self.request, requirements=out), hints, held_count

    def step(self, add: set[str] | None, size: int, seconds: float) -> tuple[str, str, float, float, dict[str, list[dict]] | None]:
        """(kind of neighbourhood, status, seconds to build, seconds to search, the step's week by post or None)."""
        kind, free = self.neighbourhood(add, size)
        payload, hints, held_count = self.step_request(add, free)
        began = time.monotonic()
        parsed = OptimizeScheduleRequest.model_validate(payload)
        solver = SchedulerSolver(self.settings)
        model, _, decisions, plan, _ = solver._build_model(parsed, use_assumptions=False, include_objective=False)
        if add:
            grid = solver._grid
            for decision in decisions:
                key = str(decision.lesson.requirement.id)
                index = decision.lesson.lesson_index - held_count.get(key, 0)
                if 0 <= index < len(hints.get(key, ())):
                    lesson = hints[key][index]
                    model.AddHint(decision.start, grid.absolute_start(lesson["dayOfWeek"], grid.parse_hhmmss(lesson["startTime"])))
        built = time.monotonic() - began
        cp = cp_model.CpSolver()
        cp.parameters.max_time_in_seconds = seconds
        cp.parameters.num_workers = self.workers
        cp.parameters.random_seed = self.chance.randrange(1 << 30)
        status = cp.Solve(model)
        if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            return kind, cp.StatusName(status), built, cp.WallTime(), None
        week: dict[str, list[dict]] = defaultdict(list)
        for lesson in solver._extract_lessons(cp, decisions, parsed.rooms, plan):
            row = lesson.model_dump(by_alias=True, mode="json")
            week[row["requirementId"]].append({name: row[name] for name in ("dayOfWeek", "startTime", "endTime", "roomId")})
        return kind, cp.StatusName(status), built, cp.WallTime(), week


def search(
    document: dict, laid: list[dict], *, budget: float, workers: int, seed: int, each: float = 4.0, rounds: int | None = None, hold_rooms: bool = True
) -> tuple[list[dict], dict]:
    """Road `e` from the laid schedule: the lessons it ends with, and what it did."""
    state = _Search(document, laid, seed, workers, hold_rooms)
    total = sum(row["lessonsPerWeek"] for row in state.requirements.values())
    began = time.monotonic()
    start = state.count()
    curve = [(0.0, start)]
    size, done = FIRST_FREED, 0
    outcomes: Counter = Counter()
    gains: Counter = Counter()
    builds: list[float] = []
    solves: list[float] = []
    while time.monotonic() - began < budget and (rounds is None or done < rounds) and state.count() < total:
        sideways = done % 3 == 2
        add = None if sideways else set(state.members_of(state.chance.choice(state.unplaced())))
        try:
            kind, status, built, solved, week = state.step(add, size, min(each, max(0.5, budget - (time.monotonic() - began))))
        except Exception as refused:  # a builder's refusal of a step is a "no" like any other
            kind, status, built, solved, week = "refused", "REFUSED " + type(refused).__name__, 0.0, 0.0, None
        done += 1
        outcomes[f"{'sideways' if sideways else 'add'} {status}"] += 1
        builds.append(built)
        solves.append(solved)
        if week is not None:
            before = state.count()
            for key, rows in week.items():
                state.placed[key] = rows
            if state.count() > before:
                gains[kind] += state.count() - before
                curve.append((round(time.monotonic() - began, 1), state.count()))
        # A neighbourhood settled at once (a week found, or proved impossible) was small; one that ran out of time was large.
        if status in ("OPTIMAL", "FEASIBLE", "INFEASIBLE") and solved < each / 2:
            size = min(int(size * 1.08) + 1, MOST_FREED)
        elif status == "UNKNOWN":
            size = max(int(size * 0.85), FEWEST_FREED)
    lessons = [dict(lesson, requirementId=key) for key, rows in state.placed.items() for lesson in rows]
    info = {
        "status": "SEARCHED",
        "start": start,
        "rounds": done,
        "size": size,
        "outcomes": dict(outcomes),
        "gains": dict(gains),
        "meanBuild": round(sum(builds) / max(1, len(builds)), 2),
        "meanSolve": round(sum(solves) / max(1, len(solves)), 2),
        "curve": [list(point) for point in curve],
        "at": {str(mark): max(n for t, n in curve if t <= mark) for mark in (30, 60, 120, 180, 240, 300, 540, 720, 900, 1200) if mark <= budget},
    }
    return lessons, info
