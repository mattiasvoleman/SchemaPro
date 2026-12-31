"""Lay as many lessons as go (M15 A1): what a request's week says to the model.

The lessons to lay, the starts and the classes of room each may take, and the rows they share.
Everything that is a constant of the week is taken out of a lesson's starts here, before any model:
the frames, the rasts and the grid's step, the closed times of its teachers, class, year and room,
the lessons that stand (locked and held lessons of the school), the days its post's spread over the
week shuts, and the class lunch's window. What is left to the model is what the lessons to lay say
to one another. Every rule is read by the engine's own helpers where it has one, so that
a week the engine would accept is not narrowed by a second reading of the same sentence. See
docs/DEPLOYMENT.md §35.27.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass, field
from uuid import UUID

from ortools.sat.python import cp_model

from app.exceptions import InvalidScheduleInputError
from app.schemas.schedule import AnonymousConstraint, AnonymousRequirement, OptimizeScheduleRequest
from app.solver import cliques
from app.solver.frames import changeover_slots, span_of
from app.solver.pins import Pin, pinned_room_ids, slot_of
from app.solver.scheduler_solver import (
    SchedulerSolver,
    _blocks_of,
    _class_locks,
    _grade_span_overlaps,
    _groups_sharing_students,
    _start_lattice,
    _start_step,
    _teachers_of,
    pupil_key_of,
    pupil_keys_of,
    resolve_room_locks,
)
from app.solver.weeks import Weeks, meet, week_parts, weeks_of


class UnplacedRefusal(InvalidScheduleInputError):
    """A week that laying what fits cannot start on. No code yet, as UnplacedRuleNotBuilt."""


@dataclass
class Lesson:
    requirement: AnonymousRequirement
    index: int  # its place among its requirement's lessons (what pinnedLessons counts)
    duration: int
    starts: cp_model.Domain  # on the week's line, after every constant rule
    #: Eligible class of room -> the starts it takes there, None for every one of `starts`.
    rooms: dict[int, cp_model.Domain | None]
    #: (block, k): the k-th lessons of a block stand at one time, all or none.
    block: tuple[UUID, int] | None
    pin: int | None  # the start a pinned lesson is held at
    lead: int
    trail: int
    changeover: int


@dataclass
class State:
    """Which lessons are placed where, and a lunch for each class and day (hints for the next step).
    """

    placed: dict[int, tuple[int, int]] = field(default_factory=dict)  # lesson -> (start, room class)
    lunch: dict[tuple[UUID, int], int] = field(default_factory=dict)


@dataclass(frozen=True)
class Standing:
    """A lesson that stands: a locked or held lesson of the school, never moved."""

    start: int
    end: int
    teachers: frozenset[UUID]
    pupils: frozenset[UUID]  # the pupil space (pupil_keys_of)
    room: int | None  # index into request.rooms
    weeks: Weeks | None


@dataclass(frozen=True)
class Closed:
    """The weekly closed times, each kind by what it shuts, as windows on the week's line."""

    teachers: dict[UUID, list[tuple[int, int]]]
    classes: dict[UUID, list[tuple[int, int]]]
    #: A span of years, which reaches every class that overlaps it: the row and its windows.
    years: list[tuple[AnonymousConstraint, list[tuple[int, int]]]]
    rooms: dict[int, list[tuple[int, int]]]  # index into request.rooms


@dataclass(frozen=True)
class Spread:
    """A post's rule over the days of the week (Ämnesfördelning), for the lessons of it to lay."""

    lessons: tuple[int, ...]
    most: tuple[int, ...] | None  # per day index, how many of them may be there; None for no number
    near: tuple[tuple[int, int], ...]  # pairs of day indices not both used


def _spread_of(
    requirement: AnonymousRequirement, weekdays: list[int],
) -> tuple[tuple[int, ...] | None, tuple[tuple[int, int], ...], set[int]]:
    """(the number a day, the pairs of days not both used, the days shut), as
    _add_distribution_constraints reads them: the number less what of the post is locked on the day,
    which is not refused where it is over already, and, where days are to lie apart, no lesson beside
    a locked one.
    """
    locked = Counter(requirement.locked_days)
    per_day, apart = requirement.max_lessons_per_day, requirement.min_days_between
    most = None
    shut: set[int] = set()
    if per_day is not None:
        most = tuple(max(0, per_day - locked[weekday]) for weekday in weekdays)
        shut = {day for day, left in enumerate(most) if left == 0}
    near: tuple[tuple[int, int], ...] = ()
    if apart is not None:
        shut |= {
            day for day, weekday in enumerate(weekdays)
            if any(0 < abs(weekday - other) < apart for other in locked)
        }
        if requirement.lessons_per_week > 1:
            near = tuple(
                (first, second)
                for first in range(len(weekdays))
                for second in range(first + 1, len(weekdays))
                if abs(weekdays[second] - weekdays[first]) < apart
            )
    return most, near, shut


def _without(starts: cp_model.Domain, forbidden: list[tuple[int, int]]) -> cp_model.Domain:
    """`starts` without the inclusive ranges."""
    ranges = [list(r) for r in forbidden if r[0] <= r[1]]
    if not ranges:
        return starts
    return starts.intersection_with(cp_model.Domain.from_intervals(ranges).complement())


def _merged(spans: list[tuple[int, int]]) -> list[tuple[int, int]]:
    out: list[tuple[int, int]] = []
    for start, end in sorted(spans):
        if out and start <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], end))
        else:
            out.append((start, end))
    return out


class Week:
    """What a request says, as the lessons and rows a model is built of. Built once; read by every
    build.

    `pooled` counts rooms by class of room wherever no lesson of the school names one: rooms are one
    class when every requirement treats them alike. That count is exact only where no lesson of
    every week meets one of odd or even weeks in a class, and no lesson stands in one of its rooms:
    otherwise the exact week gives each such room a class of its own. The pooled week searches far
    faster from nothing and gives some lessons no room (assign_rooms), which the exact week then
    tries again.
    """

    def __init__(
        self, solver: SchedulerSolver, request: OptimizeScheduleRequest, *, pooled: bool = False,
    ) -> None:
        self.solver, self.request, self.pooled = solver, request, pooled
        grid = self.grid = solver._grid
        self.spd, self.days = grid.slots_per_day, len(grid.schedule_days)
        self.sharing = _groups_sharing_students(request.group_conflicts)
        room_index = {room.id: k for k, room in enumerate(request.rooms)}
        self.standing = self._standing(room_index)
        closed = self._closed_times(room_index)
        signature, alone_room = self._room_classes(room_index, closed.rooms)
        self._lay_out_lessons(signature, alone_room, closed, room_index)
        self._rows()
        self._lunch()

    def _standing(self, room_index: dict[UUID, int]) -> list[Standing]:
        """The school's locked and held lessons as windows on the week's line."""
        out = []
        for fixed in self.request.fixed_lessons:
            window = self.solver._fixed_window(fixed)
            if window is None:  # outside the grid: it takes no slot of the week
                continue
            out.append(Standing(
                *window,
                teachers=frozenset(
                    t for t in (fixed.teacher_id, fixed.co_teacher_id) if t is not None
                ),
                pupils=frozenset(pupil_keys_of(fixed)),
                room=None if fixed.room_id is None else room_index.get(fixed.room_id),
                weeks=weeks_of(fixed),
            ))
        return out

    def _room_classes(
        self, room_index: dict[UUID, int], closed: dict[int, list[tuple[int, int]]],
    ) -> tuple[list[tuple], dict[int, int]]:
        """The classes of room, which of them hold one room of their own, and, of a class of
        several, what stands in its rooms. Rooms of one class are closed at the same times, so that
        what is closed narrows the class and takes no unit of it. Returns (per class, the
        requirements that may use it; class -> its one room).
        """
        request = self.request
        locks = resolve_room_locks(request.requirements, request.room_preferences, request.rooms)

        def takes(k: int, requirement: AnonymousRequirement) -> bool:
            room = request.rooms[k]
            if not self.solver._room_allowed(room, requirement):
                return False
            return requirement.id not in locks or room.id in locks[requirement.id]

        alternates = [weeks_of(requirement) is not None for requirement in request.requirements]
        pinned = {room_index[room_id] for room_id in pinned_room_ids(request.requirements)}
        booked = {s.room for s in self.standing if s.room is not None}
        signatures: dict[tuple, list[int]] = defaultdict(list)
        for k in range(len(request.rooms)):
            allowed = tuple(takes(k, requirement) for requirement in request.requirements)
            # Both lessons of every week and lessons of some weeks may use it.
            mixed = len({a for a, takes_it in zip(alternates, allowed) if takes_it}) == 2
            alone = k in pinned or (not self.pooled and (k in booked or mixed))
            windows = tuple(_merged(closed.get(k, [])))
            signatures[(allowed, windows, k if alone else None)].append(k)
        self.room_classes = list(signatures.values())
        #: Per class of room, the closed windows of its rooms.
        self.room_closed = [windows for _, windows, _ in signatures]
        self.class_of_room = {k: c for c, members in enumerate(self.room_classes) for k in members}
        signature = [allowed for allowed, _, _ in signatures]
        alone_room = {
            c: members[0]
            for (_, _, lone), (c, members) in zip(signatures, enumerate(self.room_classes))
            if lone is not None
        }

        # What stands in the rooms of a class of several: capacity taken, one unit a room at a time
        # (a pooled week only, as an exact one gives each such room its own class).
        self.demand: dict[int, list[tuple[int, int, Weeks | None]]] = defaultdict(list)
        for k in sorted(booked):
            c = self.class_of_room[k]
            if c in alone_room:
                continue
            by_weeks: dict[Weeks | None, list[tuple[int, int]]] = defaultdict(list)
            for s in self.standing:
                if s.room == k:
                    by_weeks[s.weeks].append((s.start, s.end))
            for weeks, spans in by_weeks.items():
                self.demand[c].extend((a, b - a, weeks) for a, b in _merged(spans))
        return signature, alone_room

    def _closed_times(self, room_index: dict[UUID, int]) -> Closed:
        """The closed times, weekly. A time or day the grid does not have is refused as the engine's
        model refuses it, on a wish too (which is otherwise not read). A row on one date is read by
        nothing here, its day and time neither: it acts at publishing, as in Generera's model.
        """
        grid = self.grid
        closed = Closed(defaultdict(list), defaultdict(list), [], defaultdict(list))
        for constraint in self.request.constraints:
            # A row with a date is left to the publishing, unread, as the engine's availability
            # rows leave it: a date on a day the school does not teach is no refusal here either.
            if constraint.date is not None:
                continue
            try:
                windows = grid.window_to_absolute_range(
                    constraint.day_of_week, constraint.start_time, constraint.end_time,
                )
            except ValueError as off_grid:
                raise self.solver._off_grid_refusal(constraint) from off_grid
            if constraint.kind != "UNAVAILABLE":
                continue
            if constraint.resource_kind == "GRADE_LEVEL":
                closed.years.append((constraint, windows))
            elif constraint.resource_id is None:
                continue
            elif constraint.resource_kind == "TEACHER":
                closed.teachers[constraint.resource_id].extend(windows)
            elif constraint.resource_kind == "STUDENT_GROUP":
                closed.classes[constraint.resource_id].extend(windows)
            elif constraint.resource_id in room_index:
                closed.rooms[room_index[constraint.resource_id]].extend(windows)
        return closed

    def _lay_out_lessons(
        self,
        signature: list[tuple],
        alone_room: dict[int, int],
        closed: Closed,
        room_index: dict[UUID, int],
    ) -> None:
        """One Lesson per lesson to lay, its starts and classes of room taken as far down as the
        constants of the week allow.
        """
        request, grid, solver = self.request, self.grid, self.solver
        lattice = _start_lattice(_start_step(request, grid), grid.horizon)
        position = {requirement.id: n for n, requirement in enumerate(request.requirements)}
        blocks = _blocks_of(request.requirements)
        block_of = {
            member.id: block_id for block_id, members in blocks.items() for member in members
        }
        self.lessons: list[Lesson] = []
        self.spreads: list[Spread] = []
        for requirement in request.requirements:
            domains = solver._start_domains(
                requirement, request.frame_times, request.rasts, lattice,
            )
            changeover = changeover_slots(request.frame_times, span_of(requirement), grid)
            lead = -(-requirement.minutes_before // grid.slot_minutes)
            trail = -(-requirement.minutes_after // grid.slot_minutes)
            own = pupil_key_of(requirement)
            partners = set(self.sharing.get(own, ()))
            met = [s for s in self.standing if meet(s.weeks, weeks_of(requirement))]
            eligible = [
                c for c, allowed in enumerate(signature) if allowed[position[requirement.id]]
            ]
            held = requirement.pinned_lessons
            teachers = tuple(dict.fromkeys(_teachers_of(requirement)))
            # Closed to every lesson of the post whatever its length: its teachers', its class's and
            # its years' times.
            away = [window for teacher in teachers for window in closed.teachers.get(teacher, [])]
            away += closed.classes.get(requirement.student_group_id, [])
            for row, windows in closed.years:
                if _grade_span_overlaps(row, requirement):
                    away += windows
            most, near, shut = _spread_of(requirement, grid.schedule_days)
            first = len(self.lessons)
            for k, minutes in enumerate(requirement.lesson_minutes()):
                duration = grid.minutes_to_slots(minutes)
                forbidden: list[tuple[int, int]] = []
                # A closed time takes the starts whose lesson would run into it; the corridor may
                # run past it, as in the engine.
                for low, high in away:
                    forbidden.append((low - duration + 1, high - 1))
                for day in sorted(shut):
                    forbidden.append((day * self.spd, (day + 1) * self.spd - 1))
                # One person as both first and second teacher (the API refuses it, the database does
                # not): the engine counts them twice, so no lesson of the post has a time it accepts.
                if requirement.teacher_id is not None and requirement.co_teacher_id == requirement.teacher_id:
                    forbidden.append((0, grid.horizon))
                for s in met:
                    teaches = any(teacher in s.teachers for teacher in teachers)
                    sits = own in s.pupils or bool(partners & s.pupils)
                    # The corridor on both sides, and the pupils' own minutes where the standing
                    # lesson holds them.
                    if teaches or sits:
                        forbidden.append((
                            s.start - duration - changeover - (trail if sits else 0) + 1,
                            s.end + changeover + (lead if sits else 0) - 1,
                        ))
                starts = _without(domains[duration], forbidden)
                rooms: dict[int, cp_model.Domain | None] = {}
                for c in eligible:
                    narrowed = None
                    # A closed room, and a room of its own with what stands in it: both take its
                    # starts there, with no margin.
                    taken = [(low - duration + 1, high - 1) for low, high in self.room_closed[c]]
                    if c in alone_room:
                        taken += [
                            (s.start - duration + 1, s.end - 1)
                            for s in met if s.room == alone_room[c]
                        ]
                    if taken:
                        narrowed = _without(starts, taken)
                        if narrowed.is_empty():
                            continue
                    rooms[c] = narrowed
                pin = None
                if held is not None and held[k] is not None:
                    pinned = Pin(requirement=requirement, lesson_index=k, lesson=held[k])
                    pin, starts, rooms = self._held(pinned, starts, rooms, room_index)
                if len(rooms) == 1:
                    (c, narrowed), = rooms.items()
                    if narrowed is not None:
                        starts, rooms = narrowed, {c: None}
                if starts.is_empty():
                    rooms = {}
                block = (block_of[requirement.id], k) if requirement.id in block_of else None
                self.lessons.append(Lesson(
                    requirement, k, duration, starts, rooms, block, pin, lead, trail, changeover,
                ))
            if most is not None or near:
                self.spreads.append(Spread(tuple(range(first, len(self.lessons))), most, near))

    def _rows(self) -> None:
        """Who the lessons are, and the rows they may not overlap in."""
        self.peers: dict[tuple, list[int]] = defaultdict(list)
        # The lessons of one post with one length are interchangeable (a pinned one is not): `alike`
        # holds them in the order the model lays them in.
        self.alike: dict[tuple, list[int]] = defaultdict(list)
        for i, lesson in enumerate(self.lessons):
            if lesson.block:
                self.peers[lesson.block].append(i)
            if lesson.pin is None:
                self.alike[(lesson.requirement.id, lesson.duration)].append(i)
        #: The lessons that can be placed at all: a block's only where every one of its halves can.
        self.placeable = [
            i for i, lesson in enumerate(self.lessons)
            if all(
                self.can_be_placed(p) for p in (self.peers[lesson.block] if lesson.block else [i])
            )
        ]

        self.by_teacher: dict[UUID, list[int]] = defaultdict(list)
        self.by_pupils: dict[UUID, list[int]] = defaultdict(list)
        self.by_class: dict[UUID, list[int]] = defaultdict(list)
        for i, lesson in enumerate(self.lessons):
            # Lead first and the second teacher after: the order of the request, never of the ids.
            for teacher in dict.fromkeys(_teachers_of(lesson.requirement)):
                self.by_teacher[teacher].append(i)
            self.by_pupils[pupil_key_of(lesson.requirement)].append(i)
            self.by_class[lesson.requirement.student_group_id].append(i)

        # The rows that may not overlap, once per week they are in. capped=False wherever a row is
        # cut by week: week_parts otherwise joins the parts of a large row, which is stricter than
        # the rule, and a valid week would be refused.
        def by_week(members: list[int]) -> list[list[int]]:
            cut = week_parts(members, self.parity, capped=False)
            return [part for _, part in cut if len(part) > 1]

        self.teacher_rows = [
            row for members in self.by_teacher.values() for row in by_week(members)
        ]
        self.pupil_rows = [row for members in self.by_pupils.values() for row in by_week(members)]
        conflicts = list(self.request.group_conflicts or [])
        # cover() sorts its pairs and breaks ties by the value it is given, and a request's ids are
        # new with every call: give it each group's place in the request instead.
        groups = list(dict.fromkeys([*self.by_pupils, *(g for pair in conflicts for g in pair)]))
        place = {group: n for n, group in enumerate(groups)}
        for clique in cliques.cover(
            [(place[a], place[b]) for a, b in conflicts], {place[g] for g in self.by_pupils},
        ):
            self.pupil_rows.extend(by_week([i for n in clique for i in self.by_pupils[groups[n]]]))

    def _lunch(self) -> None:
        """The class lunch: the engine's own reading of the window, the frames and what stands."""
        request, grid, rules = self.request, self.grid, self.request.rules
        self.lunch_slots = 0
        self.lunch_domain: dict[tuple[UUID, int], list[int]] = {}
        lunches = self.solver._lunch_start_domains(request)
        if lunches is not None:
            assert rules is not None  # the domains exist only for a school with a lunch rule
            self.lunch_slots = self.solver._lunch_window_slots(rules)[2]
            for (group, day), domain in lunches.items():
                if domain.is_empty():
                    raise UnplacedRefusal(
                        "No lunch start is left for a class: its lessons that stand take the whole"
                        " lunch window on one day.",
                        params={"group": str(group), "day": grid.schedule_days[day]},
                    )
                flat = domain.flattened_intervals()
                self.lunch_domain[(group, day)] = [
                    v for n in range(0, len(flat), 2) for v in range(flat[n], flat[n + 1] + 1)
                ]
        self.eating = list(dict.fromkeys(group for group, _ in self.lunch_domain))
        self.max_per_day = rules.max_lessons_per_day_per_group if rules is not None else None
        #: Each class's locked lessons as (day index, weeks), as the engine counts them against a
        #: day's maximum: every class a lock names, by its day and not by its hours.
        self.locked = _class_locks(request.fixed_lessons, grid)

    def lunch_families(self, group: UUID) -> list[list[int]]:
        """The lessons a class's meal keeps clear of: its own, and those of each group that shares a
        pupil with it.
        """
        sharing = self.sharing.get(group, ())
        return [self.by_class.get(group, [])] + [
            self.by_class[other] for other in sharing if other in self.by_class
        ]

    def _held(
        self,
        pin: Pin,
        starts: cp_model.Domain,
        rooms: dict[int, cp_model.Domain | None],
        room_index: dict[UUID, int],
    ) -> tuple[int, cp_model.Domain, dict[int, cp_model.Domain | None]]:
        """A pinned lesson's one start and, where it names one, its one room; refused where the
        week's constant rules leave neither.
        """
        start = slot_of(pin, self.grid)
        starts = starts.intersection_with(cp_model.Domain.from_values([start]))
        if pin.lesson.room_id is not None:
            c = self.class_of_room[room_index[pin.lesson.room_id]]
            rooms = {c: rooms[c]} if c in rooms else {}
        rooms = {
            c: narrowed for c, narrowed in rooms.items()
            if narrowed is None or narrowed.contains(start)
        }
        if starts.is_empty() or not rooms:
            raise UnplacedRefusal(
                "A pinned lesson cannot be held where it is: a locked lesson, a closed time, a room"
                " in use or the post's spread over the week takes its time.",
                params={
                    "requirement": str(pin.requirement.id), "day": pin.lesson.day_of_week,
                    "start": pin.lesson.start_time,
                },
            )
        return start, starts, {c: None for c in rooms}

    def parity(self, i: int) -> Weeks | None:
        return weeks_of(self.lessons[i].requirement)

    def can_be_placed(self, i: int) -> bool:
        return bool(self.lessons[i].rooms) and not self.lessons[i].starts.is_empty()
