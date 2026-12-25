#!/usr/bin/env python3
"""M15: how many lessons of a week can the engine lay, when it may leave some out and may move everything the board laid?

The engine's own model lays every lesson or answers that it cannot. This one gives each lesson a literal "placed" and asks for as many as possible, over the rules the
measured weeks carry (frames with their corridor, teachers, pupil groups and the pairs that share pupils, rooms by class of room, the teachers' closed times, the class
lunch, lessons per day, parallel blocks, odd and even weeks). It is a measurement and no product code: nothing in app/ reads it. A week with a rule it does not build is
refused by name (`refuse_unbuilt`).

    python benchmarks/unplaced.py lock <week.json> <laid.json>                       # does the model, held to a laid schedule, say what the schedule's maker says?
    python benchmarks/unplaced.py trim <week.json> <laid.json> [--dump valid.json]    # the largest valid part of a laid schedule, every lesson kept at its time
    python benchmarks/unplaced.py check <week.json> <laid.json>                      # is a laid schedule valid? (the independent check, and the engine on it as pins)
    python benchmarks/unplaced.py run <week.json> --road a|b|c|e|g [--hint laid.json] [--budget 540] [--seed 1] [--workers 8] [--pooled-rooms] [--out rows.jsonl] [--dump best.json]

`a`: the whole week at once, with the hint as a complete starting solution. `c`: the same with no hint. `g`: the engine's own answer (Generera today), for comparison. `b`: a large neighbourhood search of its own over the same model:
free a part, keep the rest where it stands, solve for a few seconds, keep the answer when it lays no fewer, and again until the budget is spent.
`e`: the same search with the engine's own model as each step (unplaced_engine.py); it needs `--hint`, and `--rooms` and `--batch` choose how a step is asked.
`--pooled-rooms` (roads a, b and c) counts rooms by class also where every week and odd or even weeks meet: an empty start runs it first and the count above from its `--dump`.

`<week.json>` is a document of first-schedule-export.py (or form_week.py); `<laid.json>` is what first-schedule-fill.ts --dump or first-schedule-chain.ts --dump wrote.
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import random
import subprocess
import sys
import time
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path

ENGINE_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE_ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))
os.environ.setdefault("API_KEY", "benchmark-key-0000000000000000000000")
os.environ.setdefault("ALLOWED_ORIGINS", "http://localhost")

from ortools.sat.python import cp_model  # noqa: E402

import validate_schedule  # noqa: E402
from app.config import Settings  # noqa: E402
from app.exceptions import InvalidScheduleInputError  # noqa: E402
from app.schemas.schedule import OptimizeScheduleRequest, ScheduledLesson  # noqa: E402
from app.solver import cliques  # noqa: E402
from app.solver.frames import changeover_slots, span_of  # noqa: E402
from app.solver.scheduler_solver import (  # noqa: E402
    SchedulerSolver,
    _blocks_of,
    _groups_sharing_students,
    _lunch_group_ids,
    _on_lattice,
    _start_lattice,
    _start_step,
    pupil_key_of,
)
from app.solver.weeks import meet, week_parts, weeks_of  # noqa: E402


def load_line() -> str:
    return subprocess.run(["uptime"], capture_output=True, text=True).stdout.strip().split("load averages: ")[-1]


def minutes_of(text: str) -> int:
    return int(text[:2]) * 60 + int(text[3:5])


def refuse_unbuilt(request: OptimizeScheduleRequest) -> None:
    """A rule this model does not build must stop the run: a measurement that silently dropped one would lay lessons the school may not have there."""
    unbuilt = []
    for name in ("lunch_servings", "lunch_placements", "rasts", "teacher_work_rules", "teacher_day_limits", "room_preferences", "fixed_lessons", "previous_lessons", "site_travel_times"):
        if getattr(request, name, None):
            unbuilt.append(name)
    if request.placement_rules is not None:
        unbuilt.append("placement_rules")
    if request.rules is not None and request.rules.dining_seats is not None:
        unbuilt.append("dining_seats")
    if request.lunch_per_period:
        unbuilt.append("lunch_per_period")
    for constraint in request.constraints:
        if constraint.kind != "UNAVAILABLE" or constraint.resource_kind != "TEACHER" or constraint.date is not None:
            unbuilt.append(f"constraint {constraint.kind}/{constraint.resource_kind}")
    for requirement in request.requirements:
        for name in ("periods", "lesson_teacher_ids", "lesson_lengths", "co_teacher_id", "pupil_group_id", "pinned_lessons", "locked_days", "max_lessons_per_day", "min_days_between"):
            if getattr(requirement, name, None):
                unbuilt.append(f"requirement {name}")
    if unbuilt:
        raise SystemExit(f"the week has rules this model does not build: {sorted(set(unbuilt))}")


@dataclass
class Lesson:
    requirement: object
    index: int
    duration: int
    starts: list[tuple[int, int]]  # the allowed start slots, as inclusive ranges on the week's line
    classes: list[int]  # the classes of room that take it
    block: tuple | None  # (block, k): the k-th lessons of a block stand at one time, all or none


@dataclass
class State:
    placed: dict[int, tuple[int, int]] = field(default_factory=dict)  # lesson -> (start slot on the week's line, class of room)
    lunch: dict[tuple, int] = field(default_factory=dict)  # (class, day index) -> start slot on the week's line
    not_read: dict[str, int] = field(default_factory=dict)  # entries of a laid schedule that state_of could not take, by why


class Week:
    """What a request says, cut into the lessons and the rows a model is built of. Built once; read by every build."""

    def __init__(self, document: dict, *, pooled_rooms: bool = False) -> None:
        self.document = document
        self.request = OptimizeScheduleRequest.model_validate(document["request"])
        refuse_unbuilt(self.request)
        self.solver = SchedulerSolver(Settings(API_KEY="benchmark-key-0000000000000000000000", ALLOWED_ORIGINS="http://localhost"))  # type: ignore[call-arg]
        grid = self.grid = self.solver._grid
        request = self.request
        self.spd = grid.slots_per_day
        self.days = len(grid.schedule_days)
        lattice = self.lattice = _start_lattice(_start_step(request, grid), grid.horizon)

        # Rooms by class: two rooms are one class when every requirement treats them alike. A class counts its rooms week by week, and a lesson of every week needs ONE
        # room free in both, which the count does not see (room_allocator.py has the case). So where one class of rooms may be asked for both by a lesson of every week
        # and by an odd or even one, each of its rooms is a class of its own. `pooled_rooms` counts them by class whatever the weeks: the search starts far faster from an
        # empty week, and a lesson the count cannot give a room is left out of the answer (lessons_of).
        alternates = [weeks_of(requirement) is not None for requirement in request.requirements]
        signatures: dict[tuple, list[int]] = defaultdict(list)
        for index, room in enumerate(request.rooms):
            allowed = tuple(self.solver._room_allowed(room, requirement) for requirement in request.requirements)
            mixed = not pooled_rooms and len({odd_or_even for odd_or_even, takes in zip(alternates, allowed) if takes}) == 2
            signatures[(allowed, index if mixed else None)].append(index)
        self.room_classes = list(signatures.values())
        position = {requirement.id: k for k, requirement in enumerate(request.requirements)}
        class_signature = [allowed for allowed, _ in signatures]

        closed: dict[object, list[tuple[int, int]]] = defaultdict(list)
        for constraint in request.constraints:
            closed[constraint.resource_id].extend(grid.window_to_absolute_range(constraint.day_of_week, constraint.start_time, constraint.end_time))

        blocks = _blocks_of(request.requirements)
        block_of = {member.id: block_id for block_id, members in blocks.items() for member in members}
        self.lessons: list[Lesson] = []
        self.margins: list[tuple[int, int, int]] = []  # (lead, trail, changeover) per lesson
        for requirement in request.requirements:
            domains = self.solver._start_domains(requirement, request.frame_times, request.rasts, lattice)
            eligible = [c for c, signature in enumerate(class_signature) if signature[position[requirement.id]]]
            changeover = changeover_slots(request.frame_times, span_of(requirement), grid)
            lead = -(-requirement.minutes_before // grid.slot_minutes)
            trail = -(-requirement.minutes_after // grid.slot_minutes)
            for k, minutes in enumerate(requirement.lesson_minutes()):
                duration = grid.minutes_to_slots(minutes)
                flat = domains[duration].FlattenedIntervals()
                ranges = [(flat[i], flat[i + 1]) for i in range(0, len(flat), 2)]
                # A teacher's closed time takes the starts whose lesson would run into it (the corridor may run past it, as in the engine).
                for low, high in closed.get(requirement.teacher_id, []):
                    cut: list[tuple[int, int]] = []
                    for a, b in ranges:
                        first, last = low - duration + 1, high - 1
                        if b < first or a > last:
                            cut.append((a, b))
                            continue
                        if a < first:
                            cut.append((a, first - 1))
                        if b > last:
                            cut.append((last + 1, b))
                    ranges = cut
                if ranges and lattice is not None:
                    values = cp_model.Domain.FromIntervals([list(r) for r in ranges]).intersection_with(lattice).FlattenedIntervals()
                    ranges = [(values[i], values[i + 1]) for i in range(0, len(values), 2)]
                block = (block_of[requirement.id], k) if requirement.id in block_of else None
                self.lessons.append(Lesson(requirement, k, duration, ranges, eligible if ranges else [], block))
                self.margins.append((lead, trail, changeover))

        self.peers: dict[tuple, list[int]] = defaultdict(list)
        # The lessons of one post with one length are interchangeable: `alike` holds them in the order the model lays them in.
        self.alike: dict[tuple, list[int]] = defaultdict(list)
        for i, lesson in enumerate(self.lessons):
            if lesson.block:
                self.peers[lesson.block].append(i)
            self.alike[(lesson.requirement.id, lesson.duration)].append(i)

        parity = lambda i: weeks_of(self.lessons[i].requirement)  # noqa: E731
        self.parity = parity
        # capped=False wherever a row is cut by week: week_parts otherwise joins the parts of a large row, which is stricter than the rule, and a schedule that is
        # valid would be refused (and its hint with it).
        by_teacher: dict[object, list[int]] = defaultdict(list)
        by_pupils: dict[object, list[int]] = defaultdict(list)
        by_class: dict[object, list[int]] = defaultdict(list)
        for i, lesson in enumerate(self.lessons):
            if lesson.requirement.teacher_id is not None:
                by_teacher[lesson.requirement.teacher_id].append(i)
            by_pupils[pupil_key_of(lesson.requirement)].append(i)
            by_class[lesson.requirement.student_group_id].append(i)
        self.by_teacher, self.by_pupils, self.by_class = by_teacher, by_pupils, by_class
        # The rows that may not overlap, once per week they are in: a teacher's lessons (lesson and corridor), a group's, and each clique of groups that share pupils.
        self.teacher_rows = [part for members in by_teacher.values() for _, part in week_parts(members, parity, capped=False) if len(part) > 1]
        self.pupil_rows = [part for members in by_pupils.values() for _, part in week_parts(members, parity, capped=False) if len(part) > 1]
        for clique in cliques.cover(list(request.group_conflicts or []), set(by_pupils)):
            members = [i for group in clique for i in by_pupils[group]]
            self.pupil_rows.extend(part for _, part in week_parts(members, parity, capped=False) if len(part) > 1)

        # The class lunch.
        rules = request.rules
        self.eating: list = []
        self.lunch_slots = 0
        self.lunch_domain: dict[tuple, list[int]] = {}
        self.sharing = _groups_sharing_students(request.group_conflicts)
        if rules is not None and rules.lunch_start_time and rules.lunch_end_time and rules.lunch_minutes:
            low, high = grid.parse_hhmmss(rules.lunch_start_time), grid.parse_hhmmss(rules.lunch_end_time)
            need = self.lunch_slots = grid.minutes_to_slots(rules.lunch_minutes)
            self.eating = _lunch_group_ids(request.groups, by_class)
            spans = {g.id: (g.min_grade_level, g.max_grade_level) for g in request.groups if g.min_grade_level is not None and g.max_grade_level is not None}
            for group in self.eating:
                for day, weekday in enumerate(grid.schedule_days):
                    offset = day * self.spd
                    domain = _on_lattice(cp_model.Domain(offset + low, offset + high - need), lattice)
                    declared = self.solver._declared_lunch_domain(request.lunch_servings, request.frame_times, spans.get(group), weekday, offset, low, high, need)
                    if declared is not None:
                        domain = domain.intersection_with(declared)
                    flat = domain.FlattenedIntervals()
                    if not flat:
                        raise SystemExit(f"no lunch start is left for group {group} on weekday {weekday}: the engine refuses the week")
                    self.lunch_domain[(group, day)] = [v for i in range(0, len(flat), 2) for v in range(flat[i], flat[i + 1] + 1)]
        self.max_per_day = rules.max_lessons_per_day_per_group if rules is not None else None

    # ---- a lesson's intervals, as numbers ---------------------------------------------------------------------------------------------------------------------

    def padded(self, i: int, start: int) -> tuple[int, int]:
        return start, start + self.lessons[i].duration + self.margins[i][2]

    def pupils(self, i: int, start: int) -> tuple[int, int]:
        lead, trail, changeover = self.margins[i]
        return start - lead, start + self.lessons[i].duration + trail + changeover

    def allowed(self, i: int, start: int) -> bool:
        return any(a <= start <= b for a, b in self.lessons[i].starts)


def in_order(week: Week, state: State) -> State:
    """Interchangeable lessons renumbered so that the earliest stands first and the ones with no place come last: the order the model asks of them."""
    for indices in week.alike.values():
        here = sorted(state.placed.pop(i) for i in indices if i in state.placed)
        for i, at in zip(indices, here):
            state.placed[i] = at
    return state


def build(week: Week, state: State, free: set[int], *, hint: bool, forget: set[int] | None = None, ordered: bool = True):
    """The model of `free` lessons, with every other placed lesson of `state` standing where it is. Returns (model, variables). With `hint` the free lessons are hinted where
    `state` has them, except those of `forget`. With `ordered` the free ones of interchangeable lessons are laid in order (the next only when the one before is, and later
    in the week), so that one timetable is not searched once per order; `trim`, which may only take lessons out of a schedule, must not ask it."""
    model = cp_model.CpModel()
    lessons = week.lessons
    placed: dict[int, cp_model.IntVar] = {}
    start: dict[int, cp_model.IntVar] = {}
    literals: dict[int, dict[int, cp_model.IntVar]] = {}
    block_literal: dict[tuple, cp_model.IntVar] = {}
    for i in sorted(free):
        lesson = lessons[i]
        if lesson.block and lesson.block in block_literal:
            literal = block_literal[lesson.block]
        else:
            literal = model.NewBoolVar(f"placed_{i}")
            if lesson.block:
                block_literal[lesson.block] = literal
        placed[i] = literal
        if not lesson.starts or not lesson.classes:
            model.Add(literal == 0).WithName("no start or no room")
            start[i] = model.NewConstant(0)
            continue
        start[i] = model.NewIntVarFromDomain(cp_model.Domain.FromIntervals([list(r) for r in lesson.starts]), f"start_{i}")
    for block, members in week.peers.items():
        inside = [i for i in members if i in free]
        for other in inside[1:]:
            model.Add(start[other] == start[inside[0]]).WithName("block at one time").OnlyEnforceIf(placed[inside[0]])
    if ordered:
        for indices in week.alike.values():
            inside = [i for i in indices if i in free]
            for a, b in zip(inside, inside[1:]):
                model.AddImplication(placed[b], placed[a]).WithName("order")
                model.Add(start[b] >= start[a] + lessons[a].duration).WithName("order").OnlyEnforceIf(placed[b])

    cache: dict[tuple, cp_model.IntervalVar] = {}

    def interval(i: int, kind: str) -> cp_model.IntervalVar:
        """`lesson` (the room's), `padded` (the teacher's) or `pupils`: optional for a free lesson, constant for one that stands."""
        key = (i, kind)
        if key not in cache:
            lead, trail, changeover = week.margins[i]
            before, length = {
                "lesson": (0, lessons[i].duration),
                "padded": (0, lessons[i].duration + changeover),
                "pupils": (lead, lead + lessons[i].duration + trail + changeover),
            }[kind]
            if i in free:
                cache[key] = model.NewOptionalIntervalVar(start[i] - before, length, start[i] - before + length, placed[i], f"{kind}_{i}")
            else:
                cache[key] = model.NewFixedSizeIntervalVar(state.placed[i][0] - before, length, f"{kind}_{i}")
        return cache[key]

    def standing(members: list[int]) -> list[int]:
        return [i for i in members if i in free or i in state.placed]

    for rows, kind in ((week.teacher_rows, "padded"), (week.pupil_rows, "pupils")):
        for row in rows:
            if any(i in free for i in row):
                members = standing(row)
                if len(members) > 1:
                    model.AddNoOverlap([interval(i, kind) for i in members]).WithName("teacher at once" if kind == "padded" else "pupils at once")

    # Rooms: a lesson picks a class of room; a class holds as many at once as it has rooms.
    pools: dict[int, list[tuple[int, cp_model.IntervalVar]]] = defaultdict(list)
    for i in sorted(free):
        lesson = lessons[i]
        if not lesson.starts or not lesson.classes:
            continue
        if len(lesson.classes) == 1:
            pools[lesson.classes[0]].append((i, interval(i, "lesson")))
            continue
        literals[i] = {}
        for c in lesson.classes:
            literal = model.NewBoolVar(f"class_{c}_{i}")
            literals[i][c] = literal
            pools[c].append((i, model.NewOptionalIntervalVar(start[i], lesson.duration, start[i] + lesson.duration, literal, f"room_{c}_{i}")))
        model.Add(sum(literals[i].values()) == placed[i]).WithName("one room class")
    for i, (_, c) in state.placed.items():
        if i not in free and c in pools:
            pools[c].append((i, interval(i, "lesson")))
    for c, entries in pools.items():
        capacity = len(week.room_classes[c])
        for _, part in week_parts(entries, lambda entry: week.parity(entry[0]), capped=False):
            if len(part) > capacity:
                if capacity == 1:
                    model.AddNoOverlap([v for _, v in part]).WithName("rooms")
                else:
                    model.AddCumulative([v for _, v in part], [1] * len(part), capacity).WithName("rooms")

    # Lunch: one break a day for each class, clear of its own lessons and of the lessons of every group that shares a pupil with it.
    lunch: dict[tuple, cp_model.IntVar] = {}
    involved = [g for g in week.eating if any(i in free for i in week.by_class.get(g, [])) or any(i in free for o in week.sharing.get(g, ()) for i in week.by_class.get(o, []))]
    for group in involved:
        families = [week.by_class.get(group, [])] + [week.by_class[o] for o in sorted(week.sharing.get(group, ()), key=str) if o in week.by_class]
        for day in range(week.days):
            values = week.lunch_domain[(group, day)]
            var = model.NewIntVarFromDomain(cp_model.Domain.FromValues(values), f"lunch_{day}_{len(lunch)}")
            lunch[(group, day)] = var
            meal = model.NewIntervalVar(var, week.lunch_slots, var + week.lunch_slots, f"meal_{day}_{len(lunch)}")
            for family in families:
                near = [i for i in family if i in free or (i in state.placed and state.placed[i][0] // week.spd == day)]
                for _, part in week_parts(near, week.parity, capped=False):
                    if part:
                        model.AddNoOverlap([interval(i, "pupils") for i in part] + [meal]).WithName("lunch")

    # At most so many lessons of a class a day.
    day_literals: dict[int, list[cp_model.IntVar]] = {}
    if week.max_per_day is not None:
        for group, members in week.by_class.items():
            if len(members) <= week.max_per_day or not any(i in free for i in members):
                continue
            for i in members:
                if i in free and i not in day_literals:
                    day_literals[i] = [model.NewBoolVar(f"day_{i}_{d}") for d in range(week.days)]
                    for d, literal in enumerate(day_literals[i]):
                        model.AddLinearConstraint(start[i], d * week.spd, (d + 1) * week.spd - 1).WithName("day of a lesson").OnlyEnforceIf(literal)
                    model.Add(sum(day_literals[i]) == placed[i]).WithName("one day")
            for _, part in week_parts(members, week.parity, capped=False):
                for d in range(week.days):
                    standing_there = sum(1 for i in part if i not in free and i in state.placed and state.placed[i][0] // week.spd == d)
                    model.Add(sum(day_literals[i][d] for i in part if i in free) <= week.max_per_day - standing_there).WithName("lessons per day")

    # A block's lessons all count, so a placed block counts once per member.
    model.Maximize(sum(placed[i] for i in sorted(free)))

    if hint:
        hinted: set[int] = set()
        for i in sorted(free - (forget or set())):
            here = state.placed.get(i)
            if id(placed[i]) not in hinted:
                model.AddHint(placed[i], here is not None)
                hinted.add(id(placed[i]))
            if lessons[i].starts and lessons[i].classes:
                model.AddHint(start[i], here[0] if here else lessons[i].starts[0][0])
            for c, literal in literals.get(i, {}).items():
                model.AddHint(literal, here is not None and here[1] == c)
            for d, literal in enumerate(day_literals.get(i, [])):
                model.AddHint(literal, here is not None and here[0] // week.spd == d)
        for key, var in lunch.items():
            if key in state.lunch:
                model.AddHint(var, state.lunch[key])
    return model, (placed, start, literals, lunch)


def read_back(week: Week, state: State, free: set[int], variables, solver: cp_model.CpSolver) -> State:
    placed, start, literals, lunch = variables
    out = State(placed={i: at for i, at in state.placed.items() if i not in free}, lunch=dict(state.lunch))
    for i in free:
        if solver.Value(placed[i]):
            chosen = next((c for c, literal in literals.get(i, {}).items() if solver.Value(literal)), week.lessons[i].classes[0])
            out.placed[i] = (solver.Value(start[i]), chosen)
    for key, var in lunch.items():
        out.lunch[key] = solver.Value(var)
    return in_order(week, out)


def lunches_of(week: Week, state: State) -> dict[tuple, int]:
    """A meal for each class and day, clear of what stands: the first that fits (what a schedule with no lunches of its own is hinted with)."""
    out = {}
    for group in week.eating:
        families = [week.by_class.get(group, [])] + [week.by_class[o] for o in week.sharing.get(group, ()) if o in week.by_class]
        busy = [week.pupils(i, state.placed[i][0]) for family in families for i in family if i in state.placed]
        for day in range(week.days):
            values = week.lunch_domain[(group, day)]
            out[(group, day)] = next((v for v in values if all(v + week.lunch_slots <= a or v >= b for a, b in busy)), values[0])
    return out


def assign_rooms(week: Week, state: State) -> dict[int, int]:
    """A room for each placed lesson, swept in start order. A class with odd and even weeks can leave a lesson with no room for the whole of its weeks: it is left out."""
    rooms: dict[int, int] = {}
    taken: dict[int, list[tuple[int, int, int]]] = defaultdict(list)  # room -> (start, end, lesson)
    order = sorted(state.placed, key=lambda i: (state.placed[i][0], week.parity(i) is not None, i))
    for i in order:
        start, c = state.placed[i]
        end = start + week.lessons[i].duration
        for room in week.room_classes[c]:
            clash = [j for a, b, j in taken[room] if a < end and start < b]
            if not any(meet(week.parity(i), week.parity(j)) for j in clash):
                rooms[i] = room
                taken[room].append((start, end, i))
                break
    return rooms


def lessons_of(week: Week, state: State) -> list[dict]:
    rooms = assign_rooms(week, state)
    for peers in week.peers.values():  # a block's k-th lessons stand together or not at all: one left without a room takes the others with it
        if any(i in state.placed and i not in rooms for i in peers):
            for i in peers:
                rooms.pop(i, None)
    out = []
    for i, (start, _) in sorted(state.placed.items()):
        if i not in rooms:
            continue
        lesson = week.lessons[i]
        day, slot = week.grid.decode_absolute(start)
        first, last = week.grid.format_hhmmss(slot, lesson.duration)
        out.append({"requirementId": str(lesson.requirement.id), "roomId": str(week.request.rooms[rooms[i]].id), "dayOfWeek": day, "startTime": first, "endTime": last})
    return out


def state_of(week: Week, laid: list[dict]) -> State:
    """A dump of the board's fill or chain, as a state: each entry takes a lesson of its requirement and length. Returns what fits; a count that does not is said."""
    free_lessons: dict[tuple[str, int], list[int]] = defaultdict(list)
    for i, lesson in enumerate(week.lessons):
        free_lessons[(str(lesson.requirement.id), lesson.duration)].append(i)
    class_of_room = {str(week.request.rooms[r].id): c for c, members in enumerate(week.room_classes) for r in members}
    state = State()
    dropped = Counter()
    for entry in laid:
        duration = week.grid.minutes_to_slots(entry["endMinutes"] - entry["startMinutes"])
        pool = free_lessons[(entry["requirementId"], duration)]
        day = week.grid.day_index(entry["dayOfWeek"])
        start = day * week.spd + (entry["startMinutes"] - week.grid.day_start_minutes) // week.grid.slot_minutes
        if not pool:
            dropped["no such lesson left"] += 1
            continue
        i = pool[0]
        c = class_of_room.get(entry.get("roomId"))
        if c not in week.lessons[i].classes:
            dropped["a room of another kind"] += 1
            continue
        if not week.allowed(i, start):
            dropped["a start the week does not allow"] += 1
            continue
        pool.pop(0)
        state.placed[i] = (start, c)
    read = len(state.placed)
    align_blocks(week, state)
    if read != len(state.placed):
        dropped["half of a block place"] += read - len(state.placed)
    state.not_read = dict(dropped)
    if dropped:
        print(f"# not taken into the start: {state.not_read}", file=sys.stderr)
    in_order(week, state)
    state.lunch = lunches_of(week, state)
    return state


def align_blocks(week: Week, state: State) -> None:
    """The lessons of one post are interchangeable, and a block is held k-th to k-th. So the times every member of a block has are given to the same k in each, and
    two posts that stand at the same times in another order are not taken for a broken block."""
    members: dict[object, dict[object, list[int]]] = defaultdict(lambda: defaultdict(list))
    for i, lesson in enumerate(week.lessons):
        if lesson.block:
            members[lesson.block[0]][lesson.requirement.id].append(i)
    for posts in members.values():
        times = [Counter(state.placed[i][0] for i in indices if i in state.placed) for indices in posts.values()]
        common = times[0]
        for other in times[1:]:
            common &= other
        for indices in posts.values():
            here = sorted((state.placed.pop(i) for i in indices if i in state.placed), key=lambda at: at[0])
            left = Counter(common)
            first, rest = [], []
            for at in here:
                if left[at[0]] > 0:
                    left[at[0]] -= 1
                    first.append(at)
                else:
                    rest.append(at)
            for i, at in zip(indices, first + rest):
                state.placed[i] = at
    # A block's k-th lessons stand at one time or not at all.
    half = [
        peers for peers in week.peers.values()
        if any(i in state.placed for i in peers) and len({state.placed[i][0] if i in state.placed else None for i in peers}) > 1
    ]
    taken = [i for peers in half for i in peers if i in state.placed]
    for i in taken:
        del state.placed[i]


def broken_rules(week: Week, state: State) -> dict[str, int]:
    """The model's rows that a laid schedule breaks as it stands, counted by rule: every variable takes the value the schedule gives it and every row is read off.
    (A lunch is put at the first time of the day that fits; where none does the row is counted.)"""
    model, _ = build(week, state, set(range(len(week.lessons))), hint=True)
    proto = model.Proto()
    value = dict(zip(proto.solution_hint.vars, proto.solution_hint.values))

    def of(ref: int) -> int:
        return value.get(ref, proto.variables[ref].domain[0])

    def true(literal: int) -> bool:
        return of(literal) == 1 if literal >= 0 else of(-literal - 1) == 0

    def amount(expression) -> int:
        return sum(c * of(v) for v, c in zip(expression.vars, expression.coeffs)) + expression.offset

    spans = {
        k: (amount(c.interval.start), amount(c.interval.end))
        for k, c in enumerate(proto.constraints)
        if c.has_interval() and all(true(l) for l in c.enforcement_literal)
    }
    broken: Counter = Counter()
    for c in proto.constraints:
        if c.has_interval() or not all(true(l) for l in c.enforcement_literal):
            continue
        if c.has_linear():
            total = sum(k * of(v) for v, k in zip(c.linear.vars, c.linear.coeffs))
            domain = list(c.linear.domain)
            bad = not any(domain[i] <= total <= domain[i + 1] for i in range(0, len(domain), 2))
        elif c.has_no_overlap():
            here = sorted(spans[i] for i in c.no_overlap.intervals if i in spans)
            bad = any(b[0] < a[1] for a, b in zip(here, here[1:]))
        elif c.has_cumulative():
            here = [spans[i] for i in c.cumulative.intervals if i in spans]
            bad = any(sum(1 for t in here if t[0] <= u[0] < t[1]) > amount(c.cumulative.capacity) for u in here)
        elif c.has_bool_or():
            bad = not any(true(l) for l in c.bool_or.literals)
        elif c.has_bool_and():
            bad = not all(true(l) for l in c.bool_and.literals)
        else:
            raise SystemExit(f"a kind of row the reading does not know: {c}")
        if bad:
            broken[c.name or "a variable's own range"] += 1
    return dict(broken)


def lock(week: Week, state: State, seconds: float = 120.0, workers: int = 8) -> dict:
    """The model held to a laid schedule: every lesson it has at its time in its class of room, every other left out, only the lunches free. Is that feasible, and how
    many lessons does the model then count?"""
    everything = set(range(len(week.lessons)))
    model, (placed, start, literals, _) = build(week, state, everything, hint=False)
    for i in sorted(everything):
        here = state.placed.get(i)
        model.Add(placed[i] == (here is not None))
        if here is not None:
            model.Add(start[i] == here[0])
            if i in literals:
                model.Add(literals[i][here[1]] == 1)
    solver = solver_of(seconds, workers, 1)
    status = solver.Solve(model)
    held = status in (cp_model.OPTIMAL, cp_model.FEASIBLE)
    return {"locked": solver.StatusName(status), "count": int(solver.ObjectiveValue()) if held else None, "broken": {} if held else broken_rules(week, state)}


def block_problems(document: dict, lessons: list[dict]) -> list[str]:
    """Every entry of a block has its lessons at the same times, an entry with no lesson placed included. The validator and the engine read the reduced request, where
    such an entry is gone and the block with it, so this is read from the whole request."""
    at: dict[str, list[tuple]] = defaultdict(list)
    for lesson in lessons:
        at[lesson["requirementId"]].append((lesson["dayOfWeek"], lesson["startTime"]))
    blocks: dict[str, list[str]] = defaultdict(list)
    for requirement in document["request"]["requirements"]:
        if requirement.get("blockId"):
            blocks[requirement["blockId"]].append(requirement["id"])
    return [f"block {block}: its entries do not stand at the same times" for block, ids in blocks.items() if len(ids) > 1 and len({tuple(sorted(at[i])) for i in ids}) > 1]


# ---- the check ------------------------------------------------------------------------------------------------------------------------------------------------


def check(document: dict, lessons: list[dict], *, engine_seconds: float = 180.0) -> dict:
    """The placed lessons as a week of their own: the independent validator, and the engine asked to lay exactly them where they are (pins)."""
    request = copy.deepcopy(document["request"])
    at: dict[str, list[dict]] = defaultdict(list)
    for lesson in lessons:
        at[lesson["requirementId"]].append(lesson)
    kept = []
    for requirement in request["requirements"]:
        mine = at.get(requirement["id"])
        if not mine:
            continue
        requirement["lessonsPerWeek"] = len(mine)
        kept.append(requirement)
    request["requirements"] = kept
    if not kept:  # a week with nothing placed is no request the schema takes, and nothing in it can break a rule
        return {"lessons": 0, "problems": len(block_problems(document, lessons)), "firstProblems": [], "engine": "NOTHING_PLACED", "engineCodes": []}
    plain = OptimizeScheduleRequest.model_validate(request)
    solver = SchedulerSolver(Settings(API_KEY="benchmark-key-0000000000000000000000", ALLOWED_ORIGINS="http://localhost", SOLVER_MAX_TIME_SECONDS=engine_seconds, SOLVER_PROBE_SECONDS=0))  # type: ignore[call-arg]
    problems = block_problems(document, lessons) + validate_schedule.validate(solver._grid, plain, [ScheduledLesson.model_validate(lesson) for lesson in lessons])
    for requirement in request["requirements"]:
        requirement["pinnedLessons"] = [{"dayOfWeek": l["dayOfWeek"], "startTime": l["startTime"], "endTime": l["endTime"], "roomId": l["roomId"]} for l in at[requirement["id"]]]
    try:
        response = solver.solve(OptimizeScheduleRequest.model_validate(request))
        status, codes = response.status, sorted({c.code for c in response.conflicts.conflicts}) if response.conflicts else []
    except InvalidScheduleInputError as refused:
        status, codes = "REFUSED", [str(refused)[:200]]
    return {"lessons": len(lessons), "problems": len(problems), "firstProblems": problems[:3], "engine": status, "engineCodes": codes}


# ---- the roads ------------------------------------------------------------------------------------------------------------------------------------------------


class Trajectory(cp_model.CpSolverSolutionCallback):
    def __init__(self) -> None:
        super().__init__()
        self.rows: list[tuple[float, float, int]] = []

    def on_solution_callback(self) -> None:
        self.rows.append((round(self.WallTime(), 1), round(self.DeterministicTime(), 1), int(self.ObjectiveValue())))


def at_times(rows: list[tuple], began_with: int, budget: float) -> dict[str, int]:
    """What stood placed at fixed times of the run, and at its end: rows are (seconds, deterministic seconds, placed)."""
    marks = {30.0, 60.0, 120.0, 180.0, 240.0, 300.0, 540.0, 720.0, 900.0, budget}
    return {str(int(t)): max([began_with, *(row[2] for row in rows if row[0] <= t)]) for t in sorted(marks) if t <= budget}


def solver_of(seconds: float, workers: int, seed: int) -> cp_model.CpSolver:
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = seconds
    solver.parameters.num_workers = workers
    solver.parameters.random_seed = seed
    return solver


def todays(document: dict, budget: float) -> tuple[list[dict], dict]:
    """Road g: the engine's own answer to the week as it is, at the same budget (Generera today: every lesson or none)."""
    solver = SchedulerSolver(Settings(API_KEY="benchmark-key-0000000000000000000000", ALLOWED_ORIGINS="http://localhost", SOLVER_MAX_TIME_SECONDS=budget))  # type: ignore[call-arg]
    response = solver.solve(OptimizeScheduleRequest.model_validate(document["request"]))
    lessons = [lesson.model_dump(mode="json", by_alias=True) for lesson in response.lessons] if response.status in ("OPTIMAL", "FEASIBLE") else []
    return lessons, {"status": response.status}


def whole(week: Week, start_state: State | None, budget: float, workers: int, seed: int) -> tuple[State, dict]:
    free = set(range(len(week.lessons)))
    state = start_state or State()
    began = time.monotonic()
    model, variables = build(week, state, free, hint=start_state is not None)
    built = time.monotonic() - began
    solver = solver_of(max(1.0, budget - built), workers, seed)
    seen = Trajectory()
    status = solver.Solve(model, seen)
    info = {
        "status": solver.StatusName(status),
        "buildSeconds": round(built, 1),
        "deterministic": round(solver.ResponseProto().deterministic_time, 1),
        "bound": int(solver.BestObjectiveBound()),
        "first": seen.rows[0] if seen.rows else None,
        "best": next((row for row in seen.rows if row[2] == seen.rows[-1][2]), None) if seen.rows else None,
        "variables": len(model.Proto().variables),
        "at": at_times(seen.rows, len(state.placed), budget),
    }
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return state, info
    return read_back(week, state, free, variables, solver), info


def trim(week: Week, state: State, seconds: float = 120.0, workers: int = 8) -> tuple[State, str]:
    """The most of a laid schedule that is valid: every lesson stays where it was laid or is taken out. For a lay that a judge has not seen (the chain in memory)."""
    free = set(state.placed)
    model, variables = build(week, state, free, hint=True, ordered=False)
    for i in sorted(free):
        model.Add(variables[1][i] == state.placed[i][0]).OnlyEnforceIf(variables[0][i])
    solver = solver_of(seconds, workers, 1)
    status = solver.Solve(model)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        raise SystemExit("no valid part of the laid schedule was found")
    return read_back(week, state, free, variables, solver), solver.StatusName(status)


def neighbours_of(week: Week, i: int) -> set[int]:
    """The lessons that compete with lesson `i`: its teacher's, its group's, and the groups' that share a pupil with it."""
    requirement = week.lessons[i].requirement
    out = set(week.by_teacher.get(requirement.teacher_id, []))
    for group in {requirement.student_group_id, *week.sharing.get(requirement.student_group_id, ())}:
        out.update(week.by_class.get(group, []))
    return out


def neighbourhood(week: Week, state: State, size: int, chance: random.Random) -> tuple[str, set[int]]:
    everything = range(len(week.lessons))
    unplaced = [i for i in everything if i not in state.placed and week.lessons[i].starts and week.lessons[i].classes]
    kind = chance.choices(["unplaced", "teachers", "day", "year", "random"], weights=[4, 2, 2, 1, 1])[0]
    if kind == "unplaced" and unplaced:
        free: set[int] = set()
        for i in chance.sample(unplaced, min(len(unplaced), 6)):
            free.add(i)
            near = sorted(neighbours_of(week, i) - free)
            free.update(chance.sample(near, min(len(near), max(0, size - len(free)))))
            if len(free) >= size:
                break
    elif kind == "teachers":
        teachers = sorted(week.by_teacher, key=str)
        chance.shuffle(teachers)
        free = set()
        for teacher in teachers:
            free.update(week.by_teacher[teacher])
            if len(free) >= size:
                break
    elif kind == "day":
        day = chance.randrange(week.days)
        on_day = [i for i, (at, _) in state.placed.items() if at // week.spd == day]
        free = set(chance.sample(on_day, min(len(on_day), size)))
    elif kind == "year":
        years = sorted({l.requirement.min_grade_level for l in week.lessons if l.requirement.min_grade_level is not None})
        year = chance.choice(years) if years else None
        of_year = [i for i in everything if week.lessons[i].requirement.min_grade_level == year]
        free = set(chance.sample(of_year, min(len(of_year), size)))
    else:
        kind = "random"
        free = set(chance.sample(list(everything), min(len(week.lessons), size)))
    # The lessons that have no place are free in every neighbourhood: they are what is asked for.
    free.update(chance.sample(unplaced, min(len(unplaced), 40)))
    for i in list(free):
        if week.lessons[i].block:
            free.update(week.peers[week.lessons[i].block])
    return kind, free


def search(week: Week, start_state: State | None, budget: float, workers: int, seed: int, *, each: float = 4.0, note=None) -> tuple[State, dict]:
    chance = random.Random(seed)
    state = start_state or State(lunch=lunches_of(week, State()))
    began = time.monotonic()
    size = 90
    rounds = 0
    deterministic = 0.0
    kinds: Counter = Counter()
    gains: Counter = Counter()
    trajectory = [(0.0, 0.0, len(state.placed))]
    while time.monotonic() - began < budget and len(state.placed) < len(week.lessons):
        kind, free = neighbourhood(week, state, size, chance)
        # CP-SAT leaves a complete hint only for a strictly better answer, so a search that is always given one never walks a plateau. Every other round forgets the
        # hint of two lessons in five and asks for no fewer than now: the answer may then stand somewhere else.
        sideways = rounds % 2 == 1
        forget = set(chance.sample(sorted(free), int(len(free) * 0.4))) if sideways else set()
        model, variables = build(week, state, free, hint=True, forget=forget)
        if sideways:
            model.Add(sum(variables[0][i] for i in sorted(free)) >= sum(1 for i in free if i in state.placed))
        solver = solver_of(min(each, max(0.5, budget - (time.monotonic() - began))), workers, chance.randrange(1 << 30))
        status = solver.Solve(model)
        rounds += 1
        kinds[kind] += 1
        deterministic += solver.ResponseProto().deterministic_time
        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            candidate = read_back(week, state, free, variables, solver)
            if len(candidate.placed) >= len(state.placed):
                if len(candidate.placed) > len(state.placed):
                    gains[kind] += len(candidate.placed) - len(state.placed)
                    trajectory.append((round(time.monotonic() - began, 1), round(deterministic, 1), len(candidate.placed)))
                    if note:
                        note(candidate, time.monotonic() - began)
                state = candidate
        # A neighbourhood proved at once was small; one that ran out of time was large.
        if status == cp_model.OPTIMAL and solver.WallTime() < each / 2:
            size = min(int(size * 1.08) + 1, 400)
        elif status != cp_model.OPTIMAL:
            size = max(int(size * 0.92), 40)
    info = {
        "status": "SEARCHED",
        "rounds": rounds,
        "size": size,
        "deterministic": round(deterministic, 1),
        "first": trajectory[0],
        "best": trajectory[-1],
        "kinds": dict(kinds),
        "gains": dict(gains),
        "at": at_times(trajectory, 0, budget),
        # Every time the number rose, as (seconds, placed): the curve.
        "curve": [[row[0], row[2]] for row in trajectory],
    }
    return state, info


# ---- what is left ---------------------------------------------------------------------------------------------------------------------------------------------


def laid_of(path: str) -> list[dict]:
    """The entries of a laid schedule: a dump of the board's scripts ({"laid": …, minutes}) or of a run here ({"lessons": …, clock times})."""
    document = json.loads(Path(path).read_text())
    if "laid" in document:
        return document["laid"]
    return [{**lesson, "startMinutes": minutes_of(lesson["startTime"]), "endMinutes": minutes_of(lesson["endTime"])} for lesson in document["lessons"]]


def kept(before: list[dict], after: list[dict]) -> dict:
    """How much of the schedule `before` still stands in `after`: a lesson stays when its post has one at the same day and start, and, in the second number, in the same
    room as well. Lessons of one post are interchangeable."""
    out = {}
    for name, fields in (("sameTime", ("requirementId", "dayOfWeek", "startMinutes")), ("sameTimeAndRoom", ("requirementId", "dayOfWeek", "startMinutes", "roomId"))):
        was = Counter(tuple(str(lesson[f]) for f in fields) for lesson in before)
        now = Counter(tuple(str(lesson[f]) for f in fields) for lesson in after)
        stays = sum((was & now).values())
        out[name] = {"lessons": stays, "of": len(before), "share": round(100 * stays / len(before), 1) if before else None}
    return out


def overlap(a: tuple[int, int], b: tuple[int, int]) -> bool:
    return a[0] < b[1] and b[0] < a[1]


def what_stops(week: Week, state: State) -> list[dict]:
    """For each lesson with no place (a block's place as one), and each start it may have: what in the schedule as it stands is in the way. Nothing is moved. A start
    where nothing is in the way would be a lesson the search failed to lay."""
    lessons = week.lessons
    teacher_of = lambda i: lessons[i].requirement.teacher_id  # noqa: E731
    group_of = lambda i: lessons[i].requirement.student_group_id  # noqa: E731
    pupils_of: dict[int, set[int]] = defaultdict(set)
    for row in week.pupil_rows:
        for i in row:
            pupils_of[i].update(j for j in row if j != i)
    day_of = lambda j: state.placed[j][0] // week.spd  # noqa: E731

    def stops(i: int, s: int) -> set[str]:
        out: set[str] = set()
        day = s // week.spd
        teacher = teacher_of(i)
        if teacher is not None and any(
            meet(week.parity(i), week.parity(j)) and overlap(week.padded(i, s), week.padded(j, state.placed[j][0])) for j in week.by_teacher[teacher] if j in state.placed
        ):
            out.add("teacher")
        if any(overlap(week.pupils(i, s), week.pupils(j, state.placed[j][0])) for j in pupils_of[i] if j in state.placed):
            out.add("pupils")
        here = (s, s + lessons[i].duration)
        full = True
        for c in lessons[i].classes:
            there = [
                (at, at + lessons[j].duration)
                for j, (at, k) in state.placed.items()
                if k == c and meet(week.parity(i), week.parity(j)) and overlap(here, (at, at + lessons[j].duration))
            ]
            most = max((sum(1 for a, b in there if a <= t < b) for t in [here[0], *(a for a, _ in there if a > here[0])]), default=0)
            if most < len(week.room_classes[c]):
                full = False
                break
        if full:
            out.add("rooms")
        for group in week.eating:
            if group_of(i) != group and group_of(i) not in week.sharing.get(group, ()):
                continue
            families = [group, *week.sharing.get(group, ())]
            busy = [week.pupils(j, state.placed[j][0]) for g in families for j in week.by_class.get(g, []) if j in state.placed and day_of(j) == day and meet(week.parity(i), week.parity(j))]
            busy.append(week.pupils(i, s))
            if not any(all(v + week.lunch_slots <= a or v >= b for a, b in busy) for v in week.lunch_domain[(group, day)]):
                out.add("lunch")
                break
        if week.max_per_day is not None:
            there = sum(1 for j in week.by_class[group_of(i)] if j in state.placed and day_of(j) == day and meet(week.parity(i), week.parity(j)))
            if there >= week.max_per_day:
                out.add("lessonsPerDay")
        return out

    most: dict[object, tuple[int, bool]] = {}
    sharing_of = lambda g: [other for other in week.eating if other in week.sharing.get(g, ())]  # noqa: E731
    out = []
    done: set[tuple] = set()
    for i, lesson in enumerate(lessons):
        if i in state.placed or (lesson.block and lesson.block in done):
            continue
        members = week.peers[lesson.block] if lesson.block else [i]
        if lesson.block:
            done.add(lesson.block)
        common = set.intersection(*({s for a, b in lessons[m].starts for s in range(a, b + 1)} for m in members)) if all(lessons[m].starts and lessons[m].classes for m in members) else set()
        tally = Counter()
        for s in common:
            found = set().union(*(stops(m, s) for m in members))
            if "teacher" not in found:
                tally["teacherFree"] += 1
            if "pupils" not in found:
                tally["pupilsFree"] += 1
            if not found & {"teacher", "pupils"}:
                tally["bothFree"] += 1
                rest = found - {"teacher", "pupils"}
                tally["open" if not rest else "only " + next(iter(rest)) if len(rest) == 1 else "several"] += 1
        group = group_of(i)
        classes = sharing_of(group)
        teacher = teacher_of(i)
        requirement = lesson.requirement
        if teacher is not None and teacher not in most:
            most[teacher] = teacher_most(week, week.by_teacher[teacher])
        short = teacher is not None and most[teacher][0] < len(week.by_teacher[teacher])
        out.append(
            {
                "lessons": len(members),
                "block": lesson.block is not None,
                "years": [requirement.min_grade_level, requirement.max_grade_level],
                "group": "class" if group in week.eating else f"teaching group of pupils from {len(classes)} classes",
                "minutes": lesson.duration * week.grid.slot_minutes,
                "starts": len(common),
                **{key: tally[key] for key in ("teacherFree", "pupilsFree", "bothFree", "open", "only rooms", "only lunch", "only lessonsPerDay", "several") if tally[key]},
                # The teacher alone cannot hold all their lessons: this one, or another of theirs, has no place in any schedule.
                **({"teacherHolds": f"{most[teacher][0]} of {len(week.by_teacher[teacher])}"} if short else {}),
            }
        )
    return out


def teacher_most(week: Week, members: list[int], seconds: float = 30.0, workers: int = 8) -> tuple[int, bool]:
    """The most of one teacher's lessons that can stand at once in a week, with nothing else asked: (the bound, whether it is proved to be reached)."""
    lessons = week.lessons
    model = cp_model.CpModel()
    placed = {i: model.NewBoolVar(f"placed_{i}") for i in members}
    intervals, starts = {}, {}
    # To the teacher alone, two lessons of one length on the same times in the same weeks are one and the same: they are laid in order, or the proof that one must be
    # left out would have to be made once for every order of them.
    same: dict[tuple, list[int]] = defaultdict(list)
    for i in members:
        lesson = lessons[i]
        if not lesson.starts or not lesson.classes:
            model.Add(placed[i] == 0)
            continue
        starts[i] = model.NewIntVarFromDomain(cp_model.Domain.FromIntervals([list(r) for r in lesson.starts]), f"start_{i}")
        length = lesson.duration + week.margins[i][2]
        intervals[i] = model.NewOptionalIntervalVar(starts[i], length, starts[i] + length, placed[i], f"padded_{i}")
        same[(length, tuple(lesson.starts), str(week.parity(i)))].append(i)
    for _, part in week_parts(list(intervals), week.parity, capped=False):
        if len(part) > 1:
            model.AddNoOverlap([intervals[i] for i in part])
    for (length, _, _), alike in same.items():
        for a, b in zip(alike, alike[1:]):
            model.AddImplication(placed[b], placed[a])
            model.Add(starts[b] >= starts[a] + length).OnlyEnforceIf(placed[b])
    model.Maximize(sum(placed.values()))
    solver = solver_of(seconds, workers, 1)
    status = solver.Solve(model)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        return len(members), False
    return int(solver.BestObjectiveBound()), status == cp_model.OPTIMAL


def teacher_ceiling(week: Week, seconds: float = 30.0, workers: int = 8) -> dict:
    """The most lessons any schedule of the week can hold, as far as the teachers alone decide it. A schedule of the whole week keeps these rules too, so no road lays
    more than the sum."""
    lessons = week.lessons
    total = sum(1 for lesson in lessons if lesson.requirement.teacher_id is None and lesson.starts and lesson.classes)
    short = []
    for members in week.by_teacher.values():
        most, proved = teacher_most(week, members, seconds, workers)
        total += most
        if most < len(members):
            short.append({"lessons": len(members), "most": most, "proved": proved, "minutes": sorted({lessons[i].duration * week.grid.slot_minutes for i in members})})
    return {"ceiling": total, "of": len(lessons), "teachers": len(week.by_teacher), "teachersShort": short}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("check", "lock", "trim", "run", "explain", "ceiling"))
    parser.add_argument("week")
    parser.add_argument("laid", nargs="?")
    parser.add_argument("--road", choices=("a", "b", "c", "e", "g"), default="a")
    parser.add_argument("--hint")
    parser.add_argument("--rooms", choices=("held", "free", "adaptive"), default="held", help="road e: what a held lesson's room is")
    parser.add_argument("--batch", action="store_true", help="road e: add several lessons a step")
    parser.add_argument("--pooled-rooms", action="store_true", help="count rooms by class also where odd or even weeks and every week meet: the first part of an empty start")
    parser.add_argument("--budget", type=float, default=540.0)
    parser.add_argument("--each", type=float, default=4.0)
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--out")
    parser.add_argument("--dump")
    args = parser.parse_args()
    document = json.loads(Path(args.week).read_text())
    week = Week(document, pooled_rooms=args.pooled_rooms)
    total = len(week.lessons)

    def laid_state(path: str) -> State:
        return state_of(week, laid_of(path))

    if args.command == "ceiling":
        print(json.dumps({"week": document.get("name"), **teacher_ceiling(week, workers=args.workers)}))
        return 0

    if args.command == "explain":
        state = laid_state(args.laid)
        print(json.dumps({"week": document.get("name"), "of": total, "placed": len(state.placed), "notRead": state.not_read, "unplaced": what_stops(week, state), **({"kept": kept(laid_of(args.hint), laid_of(args.laid))} if args.hint else {})}))
        return 0

    if args.command == "check":
        state = laid_state(args.laid)
        lessons = lessons_of(week, state)
        print(json.dumps({"week": document.get("name"), "of": total, **check(document, lessons)}))
        return 0

    if args.command == "lock":
        state = laid_state(args.laid)
        entries = len(json.loads(Path(args.laid).read_text())["laid"])
        print(json.dumps({"week": document.get("name"), "of": total, "laid": entries, "readIn": len(state.placed), "notRead": state.not_read, **lock(week, state, workers=args.workers)}))
        return 0

    if args.command == "trim":
        state, status = trim(week, laid_state(args.laid), workers=args.workers)
        lessons = lessons_of(week, state)
        print(json.dumps({"week": document.get("name"), "of": total, "largest": status, "share": round(100 * len(lessons) / total, 2), **check(document, lessons)}))
        if args.dump:
            rows = [{"requirementId": l["requirementId"], "roomId": l["roomId"], "dayOfWeek": l["dayOfWeek"], "startMinutes": minutes_of(l["startTime"]), "endMinutes": minutes_of(l["endTime"])} for l in lessons]
            Path(args.dump).write_text(json.dumps({"week": document.get("name"), "laid": rows}))
        return 0

    start_state = laid_state(args.hint) if args.hint and args.road in ("a", "b") else None
    load_before = load_line()
    began = time.monotonic()
    if args.road == "g":
        lessons, info = todays(document, args.budget)
    elif args.road == "e":
        if not args.hint:
            raise SystemExit("road e starts from a laid schedule: give --hint")
        import unplaced_engine

        lessons, info = unplaced_engine.search(document, laid_of(args.hint), budget=args.budget, workers=args.workers, seed=args.seed, each=args.each, rooms=args.rooms, batch=args.batch)
    elif args.road == "b":
        state, info = search(week, start_state, args.budget, args.workers, args.seed, each=args.each)
        lessons = lessons_of(week, state)
    else:
        state, info = whole(week, start_state, args.budget, args.workers, args.seed)
        lessons = lessons_of(week, state)
    seconds = time.monotonic() - began
    load_after = load_line()
    verdict = check(document, lessons)
    row = {
        "week": document.get("name"),
        "road": args.road.upper(),
        "seed": args.seed,
        "budget": args.budget,
        "workers": args.workers,
        "of": total,
        "start": len(start_state.placed) if start_state else 0,
        "placed": len(lessons),
        "valid": verdict["problems"] == 0 and verdict["engine"] in ("OPTIMAL", "FEASIBLE", "NOTHING_PLACED"),
        "share": round(100 * len(lessons) / total, 2),
        "seconds": round(seconds, 1),
        "load": [load_before, load_after],
        "check": verdict,
        **info,
    }
    print(json.dumps(row), flush=True)
    if args.out:
        with open(args.out, "a") as out:
            out.write(json.dumps(row) + "\n")
    if args.dump:
        Path(args.dump).write_text(json.dumps({"week": document.get("name"), "lessons": lessons}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
