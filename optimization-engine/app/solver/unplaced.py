"""Lay as many lessons as go (M15 A1): a large neighbourhood search that may leave lessons out, and
the engine's own word on what it answers.

The engine's model lays every lesson or answers that it cannot. This gives each lesson to lay a
literal "placed" and searches for as many as go, most lessons first and most minutes at equal count.
Lessons that stand (locked and held) never move, and pinned lessons keep their start. The search
frees a part of the week, keeps the rest where it stands, and keeps the answer when it lays no less.
Budgets are counted in rounds and CP-SAT's deterministic time, so that the same request, seed and
one worker give the same answer, and the clock only stops a run that overruns. Where a count of
rooms by class is not exact, the search runs first with it (far faster from nothing) and then with
the exact one. No answer is given that the engine does not accept with every placed lesson pinned
(check_answer). POST /api/v1/lay-what-fits runs it (app/api/v1/lay_what_fits.py); its one caller is the
engine step of Lägg ett första schema, which is off unless switched on. See docs/DEPLOYMENT.md §35.27.

All of it rests on one property of the rules held (unplaced_fields.py): A VALID WEEK STAYS VALID
WHEN A LESSON IS TAKEN AWAY, a block's lessons together. The search begins from the pinned lessons
alone and adds to them, and the sweep that gives rooms drops a lesson it has none for; neither asks
what the dropped lesson held up.
"""

from __future__ import annotations

import logging
import random
import time
from collections import Counter, defaultdict
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from ortools.sat.python import cp_model

from app.config import Settings
from app.exceptions import InvalidScheduleInputError
from app.schemas.schedule import (
    AnonymousRequirement,
    OptimizeScheduleRequest,
    PinnedLesson,
    ScheduledLesson,
)
from app.solver.scheduler_solver import (
    SchedulerSolver,
    _lunch_window_is_set,
    _solve_guarded,
    _teachers_of,
    pupil_key_of,
)
from app.solver.unplaced_fields import refuse_unbuilt
from app.solver.unplaced_week import State, UnplacedRefusal, Week
from app.solver.weeks import Weeks, meet, week_parts

logger = logging.getLogger(__name__)

#: Every lesson that has a start and a room is laid, the rounds ran out, the clock did, or the
#: caller said stop.
Ended = Literal["ALL_LAID", "ROUNDS", "CLOCK", "STOPPED"]

#: One step's search, in CP-SAT's deterministic time.
STEP_DETERMINISTIC = 2.0
#: The longest one step may take with several workers, by the clock: the deterministic time does not
#: bound them, and one step could take all that is left. With one worker it is left to the
#: deterministic time alone, so that such a run can be repeated.
STEP_SECONDS = 4.0
#: The workers of a run that names none. Always said: CP-SAT's own choice may count the cores of
#: the machine and not the limit of the container.
DEFAULT_WORKERS = 8
#: The rounds of one run; the pooled part of a two-part run takes this share of them. On a large week
#: the clock is to end the run and not these (a step takes a second or more there); they end a small
#: week's, whose steps are proved at once and would otherwise be taken until the clock is out.
ROUNDS = 200
POOLED_SHARE = 2 / 3
#: The longest the engine may take to check an answer.
CHECK_SECONDS = 60.0
#: Left of the clock for that check, so that it fits inside it when it can: about 4 ms a lesson and
#: a second, and more for each closed time of a room, and never more than a quarter of the clock.
CHECK_RESERVE_SHARE = 0.25
CHECK_RESERVE_SECONDS = 1.0
CHECK_RESERVE_PER_LESSON = 0.004
#: The check's model says for every lesson whether it is in the room, and on which side of the
#: closed time it lies, once for each closed time of a room.
CHECK_RESERVE_PER_LESSON_AND_CLOSED_ROOM_TIME = 0.0001
#: The engine's refusals that say no more than that not everything fits: here that is what is left
#: out.
WEEK_TOO_SMALL = frozenset({"ROOM_LOCK_WEEK_TOO_SMALL"})
#: What the engine's check leaves out of the request: it asks about the placed lessons and no more.
#: The weeks of each period go with `placements`: a run is refused every other mask of periods, and
#: periodWeeks without one is not a request.
NOT_CHECKED = frozenset({
    "requirements", "search", "deadline_seconds", "start_lessons", "relaxation", "placements",
    "previous_lessons", "pupil_gaps", "period_weeks", "period_odd_weeks",
})


@dataclass
class UnplacedAnswer:
    lessons: list[ScheduledLesson]  # empty unless `approved`
    unplaced: dict[UUID, int]  # requirement -> lessons of it left out
    approved: bool  # the engine accepted the placed lessons with every one pinned
    codes: list[str]  # why it did not
    rounds: int
    phases: int
    #: Why the search ended. Only ALL_LAID and ROUNDS say that what is left out found no place:
    #: after CLOCK or STOPPED more may have gone. Read it of an approved answer only: one that is
    #: not approved leaves every lesson in `unplaced`, whatever this says.
    ended: Ended


# ---- the model of one step ----------------------------------------------------------------------


def _weights(week: Week) -> list[int]:
    """A placed lesson's worth: one more than all the minutes of the week, plus its own, so that any
    more lessons beat any more minutes.
    """
    unit = 1 + sum(lesson.duration for lesson in week.lessons)
    return [unit + lesson.duration for lesson in week.lessons]


def build(
    week: Week, state: State, free: set[int], *, hint: bool, forget: set[int] | None = None,
):
    """The model of the `free` lessons, with every other placed lesson of `state` standing where it
    is. Returns (model, variables).
    """
    model = cp_model.CpModel()
    lessons = week.lessons
    placed: dict[int, cp_model.IntVar] = {}
    start: dict[int, cp_model.IntVar] = {}
    literals: dict[int, dict[int, cp_model.IntVar]] = {}
    block_literal: dict[tuple, cp_model.IntVar] = {}
    for i in sorted(free):
        lesson = lessons[i]
        literal = block_literal.get(lesson.block) if lesson.block else None
        if literal is None:
            literal = model.new_bool_var(f"placed_{i}")
            if lesson.block:
                block_literal[lesson.block] = literal
        placed[i] = literal
        if not week.can_be_placed(i):
            model.add(literal == 0).with_name("no start or no room")
            start[i] = model.new_constant(0)
            continue
        start[i] = model.new_int_var_from_domain(lesson.starts, f"start_{i}")
        if lesson.pin is not None:
            model.add(literal == 1).with_name("pinned")
    for members in week.peers.values():
        inside = [i for i in members if i in free]
        for other in inside[1:]:
            together = model.add(start[other] == start[inside[0]])
            together.with_name("block at one time").only_enforce_if(placed[inside[0]])
    # Interchangeable lessons are laid in order, so that one timetable is not searched once per order.
    for indices in week.alike.values():
        inside = [i for i in indices if i in free]
        for a, b in zip(inside, inside[1:]):
            model.add_implication(placed[b], placed[a]).with_name("order")
            after = model.add(start[b] >= start[a] + lessons[a].duration)
            after.with_name("order").only_enforce_if(placed[b])

    cache: dict[tuple[int, str], cp_model.IntervalVar] = {}

    def interval(i: int, kind: str) -> cp_model.IntervalVar:
        """`lesson` (the room's), `padded` (the teacher's) or `pupils`: optional for a free lesson,
        constant for one that stands in the state.
        """
        key = (i, kind)
        if key not in cache:
            lesson = lessons[i]
            occupied = lesson.lead + lesson.duration + lesson.trail + lesson.changeover
            before, length = {
                "lesson": (0, lesson.duration),
                "padded": (0, lesson.duration + lesson.changeover),
                "pupils": (lesson.lead, occupied),
            }[kind]
            if i in free:
                begins = start[i] - before
                cache[key] = model.new_optional_interval_var(
                    begins, length, begins + length, placed[i], f"{kind}_{i}",
                )
            else:
                cache[key] = model.new_fixed_size_interval_var(
                    state.placed[i][0] - before, length, f"{kind}_{i}",
                )
        return cache[key]

    def present(members: list[int]) -> list[int]:
        return [i for i in members if i in free or i in state.placed]

    for rows, kind in ((week.teacher_rows, "padded"), (week.pupil_rows, "pupils")):
        name = "teacher at once" if kind == "padded" else "pupils at once"
        for row in rows:
            if any(i in free for i in row):
                members = present(row)
                if len(members) > 1:
                    model.add_no_overlap([interval(i, kind) for i in members]).with_name(name)

    # Rooms: a lesson picks a class of room; a class holds as many at once as it has rooms.
    pools: dict[int, list[tuple[Weeks | None, cp_model.IntervalVar]]] = defaultdict(list)
    for i in sorted(free):
        lesson = lessons[i]
        if not week.can_be_placed(i):
            continue
        if len(lesson.rooms) == 1:
            only = next(iter(lesson.rooms))
            pools[only].append((week.parity(i), interval(i, "lesson")))
            continue
        literals[i] = {}
        for c, narrowed in lesson.rooms.items():
            literal = model.new_bool_var(f"class_{c}_{i}")
            literals[i][c] = literal
            if narrowed is not None:
                held = model.add_linear_expression_in_domain(start[i], narrowed)
                held.with_name("room taken").only_enforce_if(literal)
            there = model.new_optional_interval_var(
                start[i], lesson.duration, start[i] + lesson.duration, literal, f"room_{c}_{i}",
            )
            pools[c].append((week.parity(i), there))
        model.add(sum(literals[i].values()) == placed[i]).with_name("one room class")
    for i, (_, c) in state.placed.items():
        if i not in free and c in pools:
            pools[c].append((week.parity(i), interval(i, "lesson")))
    for c, entries in pools.items():
        entries = entries + [
            (weeks, model.new_fixed_size_interval_var(at, length, f"stands_{c}_{n}"))
            for n, (at, length, weeks) in enumerate(week.demand.get(c, []))
        ]
        capacity = len(week.room_classes[c])
        for _, part in week_parts(entries, lambda entry: entry[0], capped=False):
            if len(part) <= capacity:
                continue
            if capacity == 1:
                model.add_no_overlap([v for _, v in part]).with_name("rooms")
            else:
                rooms = [v for _, v in part]
                model.add_cumulative(rooms, [1] * len(part), capacity).with_name("rooms")

    # Lunch: a break each day for each class, clear of its own lessons and of the lessons of every
    # group that shares a pupil with it.
    lunch: dict[tuple, cp_model.IntVar] = {}
    for group in week.eating:
        families = week.lunch_families(group)
        if not any(i in free for family in families for i in family):
            continue
        for day in range(week.days):
            values = week.lunch_domain.get((group, day))
            if values is None:
                continue
            var = model.new_int_var_from_domain(
                cp_model.Domain.from_values(values), f"lunch_{day}_{len(lunch)}",
            )
            lunch[(group, day)] = var
            meal = model.new_interval_var(
                var, week.lunch_slots, var + week.lunch_slots, f"meal_{day}_{len(lunch)}",
            )
            for family in families:
                # By who sits them: two halves of a class may be taught at once, each clear of the
                # meal.
                near: dict[UUID, list[int]] = defaultdict(list)
                for i in family:
                    here = i in state.placed and state.placed[i][0] // week.spd == day
                    if i in free or here:
                        near[pupil_key_of(week.lessons[i].requirement)].append(i)
                for sat in near.values():
                    for _, part in week_parts(sat, week.parity, capped=False):
                        row = [interval(i, "pupils") for i in part] + [meal]
                        model.add_no_overlap(row).with_name("lunch")

    # Which day each free lesson stands on, built once and only where a rule counts by the day.
    day_literals: dict[int, list[cp_model.IntVar]] = {}

    def days_of_lesson(i: int) -> list[cp_model.IntVar]:
        if i not in day_literals:
            day_literals[i] = [model.new_bool_var(f"day_{i}_{d}") for d in range(week.days)]
            for d, literal in enumerate(day_literals[i]):
                on_day = model.add_linear_constraint(start[i], d * week.spd, (d + 1) * week.spd - 1)
                on_day.with_name("day of a lesson").only_enforce_if(literal)
            model.add(sum(day_literals[i]) == placed[i]).with_name("one day")
        return day_literals[i]

    # At most so many lessons of a class a day, the school's locked lessons among them, as the
    # engine counts them. A class that cannot fit is not let over, as Generera lets it: what does
    # not fit is left out. Pinned lessons stand beside the locks up to the number itself (§35.27).
    if week.max_per_day is not None:
        for group, members in week.by_class.items():
            locks = week.locked.get(group, [])
            most = week.max_per_day
            if len(members) + len(locks) <= most or not any(i in free for i in members):
                continue
            for i in members:
                if i in free:
                    days_of_lesson(i)
            cut = week_parts(
                members, week.parity, others=[weeks for _, weeks in locks], capped=False,
            )
            for weeks, part in cut:
                for d in range(week.days):
                    locked = sum(1 for day, held in locks if day == d and meet(held, weeks))
                    pins = sum(
                        1 for i in part
                        if lessons[i].pin is not None and lessons[i].pin // week.spd == d
                    )
                    there = sum(
                        1 for i in part
                        if i not in free and i in state.placed
                        and state.placed[i][0] // week.spd == d
                    )
                    free_there = sum(day_literals[i][d] for i in part if i in free)
                    room = max(most - locked, min(pins, most))
                    model.add(free_there <= room - there).with_name("lessons per day")

    # A post's own number a day, and days apart, the school's locked lessons of it counted in both
    # (the days they shut are out of the starts already).
    for n, spread in enumerate(week.spreads):
        loose = [i for i in spread.lessons if i in free]
        if not loose:
            continue
        stands = Counter(
            state.placed[i][0] // week.spd
            for i in spread.lessons if i not in free and i in state.placed
        )
        if spread.most is not None:
            for d, most in enumerate(spread.most):
                if most - stands[d] < len(loose):
                    there = sum(days_of_lesson(i)[d] for i in loose)
                    model.add(there <= max(0, most - stands[d])).with_name("number of the post a day")
        if spread.near:
            used = {
                d: model.new_bool_var(f"used_{n}_{d}")
                for d in sorted({day for pair in spread.near for day in pair})
            }
            for d, literal in used.items():
                if stands[d]:
                    model.add(literal == 1).with_name("day used")
                for i in loose:
                    model.add_implication(days_of_lesson(i)[d], literal).with_name("day used")
            for first, second in spread.near:
                model.add_bool_or([used[first].negated(), used[second].negated()]).with_name("days apart")

    weights = _weights(week)
    model.maximize(sum(weights[i] * placed[i] for i in sorted(free)))

    if hint:
        hinted: set[int] = set()
        for i in sorted(free - (forget or set())):
            here = state.placed.get(i)
            if placed[i].index not in hinted:
                model.add_hint(placed[i], here is not None)
                hinted.add(placed[i].index)
            if week.can_be_placed(i):
                model.add_hint(start[i], here[0] if here else lessons[i].starts.min())
            for c, literal in literals.get(i, {}).items():
                model.add_hint(literal, here is not None and here[1] == c)
            for d, literal in enumerate(day_literals.get(i, [])):
                model.add_hint(literal, here is not None and here[0] // week.spd == d)
        for key, var in lunch.items():
            if key in state.lunch:
                model.add_hint(var, state.lunch[key])
    return model, (placed, start, literals, lunch)


def in_order(week: Week, state: State) -> State:
    """Interchangeable lessons renumbered so that the earliest stands first and the ones with no
    place come last: the order the model asks of them.
    """
    for indices in week.alike.values():
        here = sorted(state.placed.pop(i) for i in indices if i in state.placed)
        for i, at in zip(indices, here):
            state.placed[i] = at
    return state


def read_back(
    week: Week, state: State, free: set[int], variables, solver: cp_model.CpSolver,
) -> State:
    placed, start, literals, lunch = variables
    out = State(
        placed={i: at for i, at in state.placed.items() if i not in free}, lunch=dict(state.lunch),
    )
    for i in sorted(free):
        if solver.value(placed[i]):
            chosen = (c for c, literal in literals.get(i, {}).items() if solver.value(literal))
            c = next(chosen, None)
            if c is None:
                c = next(iter(week.lessons[i].rooms))
            out.placed[i] = (solver.value(start[i]), c)
    for key, var in lunch.items():
        out.lunch[key] = solver.value(var)
    return in_order(week, out)


def lunches_of(week: Week, state: State) -> dict[tuple, int]:
    """A meal for each class and day, clear of what is placed: the first that fits (hints for a
    state with no lunches of its own).
    """
    out = {}
    for group in week.eating:
        busy = []
        for family in week.lunch_families(group):
            for i in family:
                if i in state.placed:
                    lesson, at = week.lessons[i], state.placed[i][0]
                    after = lesson.duration + lesson.trail + lesson.changeover
                    busy.append((at - lesson.lead, at + after))
        for day in range(week.days):
            values = week.lunch_domain.get((group, day))
            if values is None:
                continue
            clear = (
                v for v in values
                if all(v + week.lunch_slots <= a or v >= b for a, b in busy)
            )
            out[(group, day)] = next(clear, values[0])
    return out


# ---- rooms --------------------------------------------------------------------------------------


def assign_rooms(week: Week, state: State, held: dict[int, int] | None = None) -> dict[int, int]:
    """A room for each placed lesson, swept in start order, clear of the lessons already given it
    and of what stands in it. A pooled week can leave a lesson with none.
    """
    rooms: dict[int, int] = dict(held or {})
    taken: dict[int, list[tuple[int, int, Weeks | None]]] = defaultdict(list)
    for s in week.standing:
        if s.room is not None:
            taken[s.room].append((s.start, s.end, s.weeks))
    for i, room in rooms.items():
        start = state.placed[i][0]
        taken[room].append((start, start + week.lessons[i].duration, week.parity(i)))
    order = sorted(
        (i for i in state.placed if i not in rooms),
        key=lambda i: (state.placed[i][0], week.parity(i) is not None, i),
    )
    for i in order:
        start, c = state.placed[i]
        end = start + week.lessons[i].duration
        for room in week.room_classes[c]:
            clash = any(
                a < end and start < b and meet(week.parity(i), weeks) for a, b, weeks in taken[room]
            )
            if not clash:
                rooms[i] = room
                taken[room].append((start, end, week.parity(i)))
                break
    return rooms


def roomed(week: Week, state: State, held: dict[int, int] | None = None) -> dict[int, int]:
    """The placed lessons that have a room, a block's only with all of its halves. What is left of a
    week that kept the rules keeps them (the module docstring).
    """
    rooms = assign_rooms(week, state, held)
    # A block's k-th lessons stand together or not at all: one with no room takes the others with it.
    for peers in week.peers.values():
        if any(i in state.placed and i not in rooms for i in peers):
            for i in peers:
                rooms.pop(i, None)
    return rooms


def lessons_of(
    week: Week, state: State, held: dict[int, int] | None = None,
) -> list[ScheduledLesson]:
    rooms = roomed(week, state, held)
    out = []
    for i, (start, _) in sorted(state.placed.items()):
        if i not in rooms:
            continue
        lesson = week.lessons[i]
        day, slot = week.grid.decode_absolute(start)
        first, last = week.grid.format_hhmmss(slot, lesson.duration)
        out.append(ScheduledLesson(
            requirement_id=lesson.requirement.id, room_id=week.request.rooms[rooms[i]].id,
            day_of_week=day, start_time=first, end_time=last,
        ))
    return out


def state_from(week: Week, lessons: list[ScheduledLesson]) -> State:
    """An answer's lessons as a state: each takes a lesson of its requirement and length, the pinned
    ones their pins first. What fits no lesson or room is a fault of ours.
    """
    waiting: dict[tuple[UUID, int], list[int]] = defaultdict(list)
    pins: dict[tuple[UUID, int, int], int] = {}
    for i, lesson in enumerate(week.lessons):
        if lesson.pin is None:
            waiting[(lesson.requirement.id, lesson.duration)].append(i)
        else:
            pins[(lesson.requirement.id, lesson.duration, lesson.pin)] = i
    room_index = {room.id: k for k, room in enumerate(week.request.rooms)}
    state = State()
    for entry in lessons:
        try:
            begins = week.grid.parse_hhmmss(entry.start_time)
            start = week.grid.absolute_start(entry.day_of_week, begins)
            # An end may be the grid's last instant, which parse_hhmmss reads as outside the day.
            duration = week.grid.clamp_to_grid(entry.end_time) - begins
        except ValueError as off_grid:
            raise InvalidScheduleInputError("A lesson of the start has no place in this week.") from off_grid
        i = pins.pop((entry.requirement_id, duration, start), None)
        if i is None:
            pool = waiting.get((entry.requirement_id, duration), [])
            i = pool.pop(0) if pool else None
        c = None
        if entry.room_id is not None:
            c = week.class_of_room.get(room_index.get(entry.room_id, -1))
        if i is None or c is None or c not in week.lessons[i].rooms:
            raise InvalidScheduleInputError("A lesson of the start has no place in this week.")
        state.placed[i] = (start, c)
    in_order(week, state)
    state.lunch = lunches_of(week, state)
    return state


def _solver_of(seconds: float, workers: int, seed: int, deterministic: float) -> cp_model.CpSolver:
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = seconds
    solver.parameters.max_deterministic_time = deterministic
    solver.parameters.num_workers = workers
    solver.parameters.random_seed = seed
    # Probing takes seconds where rooms closed at different times make many classes of room, and a
    # step is held to STEP_SECONDS: it then ends in presolve and lays nothing.
    solver.parameters.cp_model_probing_level = 0
    return solver


def _pin_all(week: Week, state: State, only: set[int] | None = None):
    """The model of `only` (default: the placed lessons) each held where the state has it."""
    free = set(state.placed) if only is None else only
    model, variables = build(week, state, free, hint=False)
    placed, start, literals, _ = variables
    for i in free:
        model.add(placed[i] == 1)
        model.add(start[i] == state.placed[i][0])
        if i in literals:
            model.add(literals[i][state.placed[i][1]] == 1)
    return model, variables


def holds(week: Week, state: State, seconds: float = 30.0) -> bool:
    """Whether the week's rows accept the state as it stands: the start of a search is tried before
    the search begins.
    """
    if not state.placed:
        return True
    model, _ = _pin_all(week, state)
    status = _solve_guarded(
        _solver_of(seconds, 1, 0, 30.0), model, what="the start of laying what fits",
        request_id=week.request.request_id,
    )
    return status in (cp_model.OPTIMAL, cp_model.FEASIBLE)


def pins_only(week: Week) -> State:
    """The state a search from nothing begins with: the pinned lessons, placed where they are held
    and given rooms; refused where they cannot all stand.
    """
    pinned = {i for i, lesson in enumerate(week.lessons) if lesson.pin is not None}
    if not pinned:
        return State(lunch=lunches_of(week, State()))
    model, variables = build(week, State(), pinned, hint=False)
    solver = _solver_of(30.0, 1, 0, 30.0)
    status = _solve_guarded(
        solver, model, what="the pinned lessons", request_id=week.request.request_id,
    )
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        raise UnplacedRefusal(
            "The pinned lessons cannot all be held where they are.", params={"count": len(pinned)},
        )
    state = read_back(week, State(), pinned, variables, solver)
    state.lunch = {**lunches_of(week, state), **state.lunch}
    return state


# ---- the search ---------------------------------------------------------------------------------


def _near(week: Week, i: int) -> set[int]:
    """The lessons that compete with lesson `i`: its teacher's, its group's, and those of the groups
    that share a pupil with it.
    """
    requirement = week.lessons[i].requirement
    out: set[int] = set()
    for teacher in _teachers_of(requirement):
        out.update(week.by_teacher.get(teacher, []))
    mine = requirement.student_group_id
    for group in {mine, *week.sharing.get(mine, ())}:
        out.update(week.by_class.get(group, []))
    return out


def neighbourhood(week: Week, state: State, size: int, chance: random.Random) -> set[int]:
    """The lessons one step frees: around lessons with no place, a few teachers' lessons, one day's,
    one year's, or any; the ones with no place are always among them.
    """
    everything = range(len(week.lessons))
    missing = [i for i in week.placeable if i not in state.placed]
    kinds = ["unplaced", "teachers", "day", "year", "random"]
    kind = chance.choices(kinds, weights=[4, 2, 2, 1, 1])[0]
    free: set[int] = set()
    if kind == "unplaced" and missing:
        for i in chance.sample(missing, min(len(missing), 6)):
            free.add(i)
            near = sorted(_near(week, i) - free)
            free.update(chance.sample(near, min(len(near), max(0, size - len(free)))))
            if len(free) >= size:
                break
    elif kind == "teachers":
        teachers = list(week.by_teacher)  # the request's order: ids change with every request
        chance.shuffle(teachers)
        for teacher in teachers:
            free.update(week.by_teacher[teacher])
            if len(free) >= size:
                break
    elif kind == "day":
        day = chance.randrange(week.days)
        on_day = sorted(i for i, (at, _) in state.placed.items() if at // week.spd == day)
        free = set(chance.sample(on_day, min(len(on_day), size)))
    elif kind == "year":
        years = sorted({
            lesson.requirement.min_grade_level for lesson in week.lessons
            if lesson.requirement.min_grade_level is not None
        })
        year = chance.choice(years) if years else None
        of_year = [i for i in everything if week.lessons[i].requirement.min_grade_level == year]
        free = set(chance.sample(of_year, min(len(of_year), size)))
    else:
        free = set(chance.sample(list(everything), min(len(week.lessons), size)))
    free.update(chance.sample(missing, min(len(missing), 40)))
    for i in sorted(free):
        if week.lessons[i].block:
            free.update(week.peers[week.lessons[i].block])
    return free


def search(
    week: Week,
    state: State,
    *,
    rounds: int,
    workers: int,
    seed: int,
    deadline: float,
    stop: Callable[[], bool] | None = None,
    on_better: Callable[[int], None] | None = None,
) -> tuple[State, int]:
    """Large neighbourhood search from `state`: at most `rounds` steps, stopping when every lesson
    is placed, `stop` says so or the clock passes `deadline` (time.monotonic). Returns the best
    state, never worse than the one it began with, and the steps it took. `on_better` is told how
    many lessons have a room, each time that grows.
    """
    chance = random.Random(seed)
    weights = _weights(week)
    size, done = 90, 0
    told = len(roomed(week, state)) if on_better else 0
    while (
        done < rounds
        and len(state.placed) < len(week.placeable)
        and time.monotonic() < deadline
        and not (stop and stop())
    ):
        free = neighbourhood(week, state, size, chance)
        # CP-SAT leaves a complete hint only for a strictly better answer, so a search always given
        # one never walks a plateau: every other step forgets the hint of two lessons in five and
        # asks for no less than now, and the answer may then stand somewhere else.
        sideways = done % 2 == 1
        forget = set(chance.sample(sorted(free), int(len(free) * 0.4))) if sideways else set()
        model, variables = build(week, state, free, hint=True, forget=forget)
        if sideways:
            now = sum(weights[i] for i in free if i in state.placed)
            model.add(sum(weights[i] * variables[0][i] for i in sorted(free)) >= now)
        left = max(1.0, deadline - time.monotonic())
        if workers != 1:
            left = min(left, STEP_SECONDS)
        solver = _solver_of(left, workers, chance.randrange(1 << 30), STEP_DETERMINISTIC)
        status = _solve_guarded(
            solver, model, what="laying what fits", request_id=week.request.request_id,
        )
        done += 1
        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            candidate = read_back(week, state, free, variables, solver)
            worth = sum(weights[i] for i in candidate.placed)
            if worth >= sum(weights[i] for i in state.placed):
                if on_better and len(candidate.placed) > len(state.placed):
                    count = len(roomed(week, candidate))
                    if count > told:
                        told = count
                        on_better(told)
                state = candidate
        # A neighbourhood proved at once was small; one that ran out of its time was large.
        quick = solver.response_proto.deterministic_time < STEP_DETERMINISTIC / 2
        if status == cp_model.OPTIMAL and quick:
            size = min(int(size * 1.08) + 1, 400)
        elif status != cp_model.OPTIMAL:
            size = max(int(size * 0.92), 40)
    return state, done


def _ended(week: Week, state: State, done: int, rounds: int, deadline: float) -> Ended:
    """Why a search ended: it leaves its loop for one of the four reasons and no other."""
    if len(state.placed) >= len(week.placeable):
        return "ALL_LAID"
    if done >= rounds:
        return "ROUNDS"
    if time.monotonic() >= deadline:
        return "CLOCK"
    return "STOPPED"


# ---- the engine's word --------------------------------------------------------------------------


def _blocks_half(request: OptimizeScheduleRequest, lessons: list[ScheduledLesson]) -> bool:
    """A block whose members are not at the same times as one another: the engine with pins reads a
    member with no lesson as a block of one fewer.
    """
    at: dict[UUID, Counter] = defaultdict(Counter)
    for lesson in lessons:
        at[lesson.requirement_id][(lesson.day_of_week, lesson.start_time)] += 1
    blocks: dict[UUID, list[UUID]] = defaultdict(list)
    for requirement in request.requirements:
        if requirement.block_id is not None:
            blocks[requirement.block_id].append(requirement.id)
    return any(
        any(at[member] != at[members[0]] for member in members) for members in blocks.values()
    )


def _minutes_of(lesson: ScheduledLesson) -> int:
    first, last = (int(t[:2]) * 60 + int(t[3:5]) for t in (lesson.start_time, lesson.end_time))
    return last - first


def _as_laid(
    requirement: AnonymousRequirement, laid: list[ScheduledLesson],
) -> AnonymousRequirement:
    """The requirement as the engine is asked about it: the laid lessons alone, every one pinned
    where it is. Lengths that differ are listed in the order the pins are read by (longest first),
    and only those of the lessons that were laid.
    """
    update: dict[str, object] = {"lessons_per_week": len(laid)}
    if requirement.lesson_lengths is not None:
        laid = sorted(laid, key=_minutes_of, reverse=True)
        minutes = [_minutes_of(lesson) for lesson in laid]
        update.update(lesson_lengths=minutes, minutes_per_lesson=minutes[0])
    update["pinned_lessons"] = [
        PinnedLesson(
            day_of_week=lesson.day_of_week, start_time=lesson.start_time,
            end_time=lesson.end_time, room_id=lesson.room_id,
        )
        for lesson in laid
    ]
    return requirement.model_copy(update=update)


def check_answer(
    settings: Settings, request: OptimizeScheduleRequest, lessons: list[ScheduledLesson],
    *, workers: int = DEFAULT_WORKERS,
) -> list[str]:
    """The engine's answer to exactly these lessons, every one pinned where it is: no codes when it
    accepts them. The number of workers is said, as to the search (DEFAULT_WORKERS).
    """
    if _blocks_half(request, lessons):
        return ["UNPLACED_BLOCK_HALF"]
    if not lessons:
        return []
    at: dict[UUID, list[ScheduledLesson]] = defaultdict(list)
    for lesson in lessons:
        at[lesson.requirement_id].append(lesson)
    kept = [
        _as_laid(requirement, at[requirement.id])
        for requirement in request.requirements
        if at.get(requirement.id)
    ]
    pinned = OptimizeScheduleRequest.model_validate({
        **request.model_dump(by_alias=True, exclude=set(NOT_CHECKED)),
        "requirements": [requirement.model_dump(by_alias=True) for requirement in kept],
        "search": {"workers": workers},
    })
    checking = settings.model_copy(update={
        "solver_probe_seconds": 0.0,
        "solver_max_time_seconds": min(settings.solver_max_time_seconds, CHECK_SECONDS),
    })
    try:
        response = SchedulerSolver(checking).solve(pinned)
    except InvalidScheduleInputError as refused:
        return [refused.code or "REFUSED"]
    if response.status in ("OPTIMAL", "FEASIBLE"):
        return []
    if response.conflicts is None:
        return [response.status]
    return sorted({c.code for c in response.conflicts.conflicts})


# ---- the whole ----------------------------------------------------------------------------------


def _closed_room_times(request: OptimizeScheduleRequest, days: int) -> int:
    """How many weekly closed times the request's rooms have, as the engine's check reads them: a row
    on no weekday is one on each of the `days` teaching days (time_grid.window_to_absolute_range), and
    a row on one date acts at publishing and is not among them.
    """
    rooms = {room.id for room in request.rooms}
    return sum(
        days if constraint.day_of_week is None else 1 for constraint in request.constraints
        if constraint.kind == "UNAVAILABLE" and constraint.date is None
        and constraint.resource_kind == "ROOM" and constraint.resource_id in rooms
    )


def _without_spread(request: OptimizeScheduleRequest) -> OptimizeScheduleRequest:
    """The request as the engine's pre-flights are asked about it here. The spread of a post over the
    week refuses there a week whose lessons cannot all be spread
    (SUBJECT_DISTRIBUTION_WEEK_TOO_SHORT); here what does not go is left out. The only other
    pre-flight that reads the two fields is the size of the model, which lay_what_fits asks about the
    request as sent.
    """
    return request.model_copy(update={
        "requirements": [
            requirement.model_copy(update={"max_lessons_per_day": None, "min_days_between": None})
            for requirement in request.requirements
        ],
    })


def lay_what_fits(
    request: OptimizeScheduleRequest,
    settings: Settings,
    *,
    rounds: int = ROUNDS,
    seed: int | None = None,
    workers: int | None = None,
    start: list[ScheduledLesson] | None = None,
    stop: Callable[[], bool] | None = None,
    on_better: Callable[[int], None] | None = None,
) -> UnplacedAnswer:
    """As many of the request's lessons as go. `start` is an earlier answer to go on from. Refuses a
    week with a rule the model does not build (UnplacedRuleNotBuilt), and one the engine refuses as
    it stands.
    """
    refuse_unbuilt(request)
    began = time.monotonic()
    options = request.search
    if seed is None:
        seed = options.seed if options and options.seed is not None else 0
    if workers is None:
        workers = options.workers if options and options.workers is not None else DEFAULT_WORKERS
    # The clock that stops a run whatever its rounds say; a request's own can only shorten it.
    seconds = settings.solver_max_time_seconds
    if options and options.max_seconds is not None:
        seconds = min(seconds, options.max_seconds)
    if request.deadline_seconds is not None:
        seconds = min(seconds, request.deadline_seconds)
    # The search ends early enough for the engine's check of its answer to fit inside the clock.
    lessons_asked = sum(requirement.lessons_per_week for requirement in request.requirements)
    per_lesson = CHECK_RESERVE_PER_LESSON
    closed = _closed_room_times(request, len(settings.schedule_days))
    per_lesson += CHECK_RESERVE_PER_LESSON_AND_CLOSED_ROOM_TIME * closed
    reserve = CHECK_RESERVE_SECONDS + per_lesson * lessons_asked
    seconds -= min(seconds * CHECK_RESERVE_SHARE, reserve)
    deadline = began + seconds

    solver = SchedulerSolver(settings)
    try:
        # The engine's own refusals first, the blocks' and the pins' among them.
        solver._validate_request(_without_spread(request))
    except InvalidScheduleInputError as refused:
        if refused.code not in WEEK_TOO_SMALL:
            raise
        # The count of the week refused before the lunch was asked about: ask it here, so that a
        # school whose lunch cannot be held is told so with the engine's own code.
        if request.rules is not None and _lunch_window_is_set(request.rules):
            solver._verify_lunch(request, request.rules)
    # The check at the end is asked with the spread, which adds to the size: refuse before the search
    # and not after it.
    size = solver._estimate_model_size(request)
    if size > solver.MAX_MODEL_COMPLEXITY:
        raise InvalidScheduleInputError.of("INPUT_MODEL_TOO_LARGE", {
            "variables": size, "limit": solver.MAX_MODEL_COMPLEXITY,
        })
    exact = Week(solver, request)
    pooled = Week(solver, request, pooled=True)
    two_parts = len(pooled.room_classes) != len(exact.room_classes) and start is None
    if start is None:
        state = pins_only(pooled if two_parts else exact)
    else:
        state = state_from(exact, start)
        left_out = any(
            lesson.pin is not None and i not in state.placed
            for i, lesson in enumerate(exact.lessons)
        )
        if left_out or not holds(exact, state):
            raise InvalidScheduleInputError("The start breaks a rule of this week.")

    done = 0
    parts: list[Ended] = []
    if two_parts:
        pooled_rounds = round(rounds * POOLED_SHARE)
        pooled_deadline = began + seconds * POOLED_SHARE
        state, done = search(
            pooled, state, rounds=pooled_rounds, workers=workers, seed=seed,
            deadline=pooled_deadline, stop=stop, on_better=on_better,
        )
        parts.append(_ended(pooled, state, done, pooled_rounds, pooled_deadline))
        # A pinned lesson without a room of its own must not be left to the sweep: take the pins'
        # rooms from the exact week, which fits them all together, and give the others theirs
        # around them.
        anchored = pins_only(exact)
        held = {i: room for i, room in roomed(exact, anchored).items() if i in state.placed}
        state = state_from(exact, lessons_of(pooled, state, held))
        left_out = any(i not in state.placed for i in anchored.placed)
        if left_out or not holds(exact, state):
            logger.error(
                "laying what fits: the pooled part's lessons break an exact row [requestId=%s]",
                request.request_id,
            )
            state = anchored
        rounds -= pooled_rounds
    state, more = search(
        exact, state, rounds=rounds, workers=workers, seed=seed + 1, deadline=deadline, stop=stop,
        on_better=on_better,
    )
    last = _ended(exact, state, more, rounds, deadline)
    # A part the clock or the caller cut short left the other less to go on from: it counts too.
    parts.append(last)
    ended: Ended = last if last == "ALL_LAID" else next(
        (why for why in ("STOPPED", "CLOCK") if why in parts), "ROUNDS",
    )

    lessons = lessons_of(exact, state)
    # A pinned lesson is never left out: whatever lost one, no answer is given.
    given_rooms = roomed(exact, state)
    lost = any(
        lesson.pin is not None and i not in given_rooms for i, lesson in enumerate(exact.lessons)
    )
    codes = ["UNPLACED_PIN_MISSING"] if lost else check_answer(
        settings, request, lessons, workers=workers,
    )
    if codes:
        logger.error(
            "laying what fits: the engine does not accept the answer [requestId=%s, codes=%s]",
            request.request_id, codes,
        )
    given = [] if codes else lessons
    placed = Counter(lesson.requirement_id for lesson in given)
    unplaced = {
        requirement.id: requirement.lessons_per_week - placed[requirement.id]
        for requirement in request.requirements
        if requirement.lessons_per_week > placed[requirement.id]
    }
    return UnplacedAnswer(
        lessons=given, unplaced=unplaced, approved=not codes, codes=codes, rounds=done + more,
        phases=2 if two_parts else 1, ended=ended,
    )
