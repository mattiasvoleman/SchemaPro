#!/usr/bin/env python3
"""Independently check that a produced timetable actually obeys the rules.

Nothing else in the repo does this. The solver's own status is not evidence:
CP-SAT reports OPTIMAL for the model it was given, so a constraint that was
never posted — or was posted wrongly — yields a confident OPTIMAL and an
invalid timetable. This module re-derives every rule from the *request* and
checks the *response*, sharing no code with the model builders.

That independence is the point, and it has already paid: it caught the solver
emitting a lesson at slot 38 running four slots past a 40-slot day end
(``_create_lesson_decisions`` gives ``start`` the contiguous domain
``[0, horizon - duration]``, which spans the whole week rather than one day).

Checks, all derived from the request:

    within-day        a lesson may not run past the end of its own day
    teacher overlap   one teacher, one place at a time
    group overlap     one student group, one place at a time, and two groups
                      sharing a pupil (groupConflicts) never at once — the
                      group of a lesson being the pupils who sit it: its
                      pupilGroupId (a lock's pupilGroupIds) when it carries
                      one (Ersättande grupper: 7A's svenska sat by 7A without
                      SvA7, whom SvA may run beside), else its own group;
                      the cap per day counts the lessons filed under a
                      group, and the lunch is the class's (below)
    room overlap      one room, one lesson at a time
    room eligibility  capacity >= group size, and required type matches
    availability      no lesson inside a recurring UNAVAILABLE window — every
                      kind of row, including the year reservations that name no
                      resource, and every window, including the whole-day ones
                      written 00:00-23:59
    lunch             a free contiguous window inside the lunch window, per
                      day, for each group the request says eats — the groups it
                      names, or every group with requirements when it names
                      none — except where a recurring rule holds that whole
                      window free for the class, which is the school saying
                      the class is not in the building. FREE OF EVERYTHING ITS
                      PUPILS CAN SIT: its own lessons, those of every group
                      sharing a pupil with it (groupConflicts: teaching groups,
                      halves, parallel blocks) and the locked lessons that name
                      any of them (the class's question, so a lock's
                      pupilGroupIds is not read). A MEAL THE SCHOOL PLACED BY
                      HAND (lunchPlacements) is that day's meal wherever it
                      stands, in the window or not, and may lie on a lock the
                      school let stand over it (exemptFromLunch). THE PUPILS
                      ARE TAKEN LONGER THAN THE LESSON: the changing before it (minutesBefore),
                      the changing after it (minutesAfter) and then the corridor
                      time (changeoverMinutes) of the ramtider of their years,
                      each rounded up onto the grid — see _pupil_margins. A
                      locked lesson takes its own window and no more. WHERE
                      THIS IS STILL MILDER THAN THE ENGINE, so that a week the
                      engine refuses may pass here: a reservation of the class
                      over part of the window is not held against its meal;
                      neither the sittings (lunchServings) nor the clock times
                      of the ramtider are read for the meal; the dining hall's
                      seats (diningSeats) are not counted where only a free
                      half hour is asked for; and the engine's meal has to do
                      for odd and even weeks alike, where this asks week by
                      week. Where both judge a week, the engine
                      is the stricter of the two
    max per day       lessons per group per day within the configured cap
    distribution      a requirement's own rule (ämnesfördelning): at most its
                      number of lessons on any weekday, and no two weekdays
                      with its lessons closer than its rule allows — the
                      lessons the school locked counted from `lockedDays`,
                      since they come back in no response
    blocks            the requirements of one parallel block (språkval,
                      elevens val) at the same times: each member's lessons
                      placed on the same weekdays, starts and ends as the
                      first member's
    delade lektioner  a requirement split between leads (lessonTeacherIds):
                      every placed lesson names its lead, and the (lead,
                      length) pairs placed are the pairs requested — each
                      lesson's teacher is then read off the lesson, by every
                      check here that reads a teacher, see _lesson_teachers
    teacher's day     Lärarens dag: per teacher, lead and co-teacher alike,
                      the minutes of teaching on each weekday within their
                      work rule's cap — the union of every lesson's own
                      clock span, the locked ones from `fixedLessons`
                      included — and the weekdays they teach on within their
                      post's limit in every week `lockedWeekdays` names; what
                      the school locked judged as the engine is held to it,
                      see _teacher_day_problems
    (stretches)       Sammanhängande undervisning is a WISH the generator tries
                      to keep, so a stretch over a teacher's limit is never a
                      problem here: stretch_breaches counts them, for the
                      benchmark that measures how many the generator leaves
    daily rest        a work rule's minDailyRestMinutes between a teacher's
                      last lesson one school day and the first the next, locked
                      lessons counted, see _teacher_rest_problems
    rast before       a rast that asks for a lesson before it: a class still at
                      school after it had one before it, unless none could lie
                      there, see _rast_before_problems
    travel            Restid i generatorn: between two lessons one party
                      shares on one weekday, at least the school's minutes
                      for the pair of skolområden their rooms stand on — the
                      pupils' margins added — see _travel_problems
    weeks             A/B-veckor: every check above is a check on a real
                      week, so a request with a requirement or a lock on odd
                      or even ISO weeks only is checked once per week — that
                      week's lessons and locks, the every-week ones in both —
                      and a problem says the week it was found in. Slöjd
                      udda veckor and hemkunskap jämna veckor in one hour of
                      one class, teacher or room are no clash. See _weeks
    periods           Terminer: the same for a request whose requirements or
                      locks name the periods of the year they run in
                      (`periods`) — once per period, and per parity within it
                      where the request has one, with what runs there. The
                      autumn's hemkunskap and the spring's in one hour of one
                      teacher and one room are no clash, and each period's
                      lessons are held to every rule on their own
    pinned            Fästa lektioner: every lesson a requirement pins
                      (`pinnedLessons`) is among the lessons placed for it,
                      on the pin's weekday, start and end, in the pin's room
                      when it names one, and led by the teacher of its place
                      on a split requirement — one placed lesson per pin, so
                      two pins are two lessons. See _pin_problems

Use as a library::

    from validate_schedule import validate
    problems = validate(grid, request, response.lessons)

or from the command line against the synthetic benchmark school::

    python benchmarks/validate_schedule.py --students 250 --budget 10
"""

from __future__ import annotations

import argparse
import os
import sys
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent))

os.environ.setdefault("API_KEY", "validate-key-0000000000000000000000")
os.environ.setdefault("ALLOWED_ORIGINS", "http://localhost")


def _pupils_of(requirement):
    """Who sits the requirement's lessons: its pupilGroupId, else its group.

    Ersättande grupper, re-read from the request: the pupils' checks (overlap,
    the pairs, the walk) key a lesson by who sits it, the class's checks
    (lunch, the cap per day, a reservation) by the group it is filed under.
    """
    return getattr(requirement, "pupil_group_id", None) or requirement.student_group_id


def _lock_pupils(fixed) -> set:
    """Who sits a locked lesson: its pupilGroupIds, else the groups it names."""
    pupils = getattr(fixed, "pupil_group_ids", None)
    if pupils is not None:
        return set(pupils)
    return {fixed.student_group_id, *fixed.extra_group_ids}


def _sharing(request) -> dict:
    """Each group's partners: the groups it shares a pupil with (groupConflicts), both ways."""
    partners: dict = defaultdict(set)
    for first_id, second_id in getattr(request, "group_conflicts", []) or []:
        partners[first_id].add(second_id)
        partners[second_id].add(first_id)
    return partners


def _break_takers(requirement, partners: dict) -> set:
    """The groups whose lunch a lesson of `requirement` stands in the way of.

    The group it is filed under, the pupils who sit it, and every group sharing
    a pupil with either: 7A cannot be eating while its språkval, its half or its
    slöjd is taught, though not one of those lessons is filed under 7A.
    """
    filed, sits = requirement.student_group_id, _pupils_of(requirement)
    return {filed, sits, *partners.get(filed, ()), *partners.get(sits, ())}


def _placed_meals(request, period=None) -> dict:
    """(class, weekday) -> the minutes of the day the school put that class's meal at (lunchPlacements).

    A meal placed by hand outranks the window: a Tuesday whose locked lessons
    fill 10:30-13:00 has its meal at 13:00 or nowhere. It may also lie on a lock
    the school let stand over it on purpose (FixedLesson.exempt_from_lunch).
    """
    return {
        (meal.student_group_id, meal.day_of_week): _clock(meal.start_time)
        for meal in getattr(request, "lunch_placements", []) or []
        if period is None or meal.periods is None or meal.periods[period]
    }


def _pupil_margins(grid, request, requirement) -> tuple[int, int]:
    """(slots the pupils of a lesson are taken before it, and after it), for the question of when they can eat.

    Before: the changing (minutesBefore). After: the changing back and the
    shower (minutesAfter), and then the walk. The walk is what the ramtider of
    the pupils' years ask between two lessons (changeoverMinutes): the widest of
    those whose years overlap theirs, whichever weekday they name, and none for
    a group whose years nobody has said. Each is rounded up onto the grid, as
    a minimum that misses it takes the whole slot.
    """
    def slots(minutes: int) -> int:
        return -(-minutes // grid.slot_minutes)

    low, high = requirement.min_grade_level, requirement.max_grade_level
    walk = 0
    if low is not None and high is not None:
        walk = max(
            (
                frame.changeover_minutes
                for frame in getattr(request, "frame_times", []) or []
                if frame.min_grade_level <= high and low <= frame.max_grade_level
            ),
            default=0,
        )
    return slots(requirement.minutes_before), slots(requirement.minutes_after) + slots(walk)


def _lock_takes_break_of(fixed, partners: dict) -> set:
    """The same for a locked lesson: the groups it names and every group sharing a pupil with one of them."""
    named = {fixed.student_group_id, *fixed.extra_group_ids}
    return named | {other for group in named for other in partners.get(group, ())}


def _lesson_slots(grid, requirement, lesson):
    """How long this placed lesson runs, in slots.

    A uniform requirement's lessons all run its one length, as they always
    have. A split one (lessonLengths, 1 × 80 + 1 × 40) is read off the lesson's
    own start and end, and the multiset check below holds the engine to the
    lengths it was sent.
    """
    if requirement.lesson_lengths is None:
        return grid.minutes_to_slots(requirement.minutes_per_lesson)
    # The end by the clock and not by parse_hhmmss, which reads a START and
    # refuses the day's own end: a lesson ending as the day does is a lesson
    # of the day, and the within-day check below holds it there.
    return grid.minutes_to_slots(_clock(lesson.end_time) - _clock(lesson.start_time))


def _lesson_lead(requirement, lesson):
    """The placed lesson's lead: its own for a split requirement, the row's otherwise."""
    if requirement.lesson_teacher_ids is None:
        return requirement.teacher_id
    return lesson.teacher_id


def _lesson_teachers(requirement, lesson) -> set:
    """Everybody on the placed lesson: its lead and the row's co-teacher."""
    return {_lesson_lead(requirement, lesson), requirement.co_teacher_id} - {None}


def _occupied(grid, day_of_week, start_time, duration_slots):
    """Absolute slot indices a lesson occupies, plus its day-relative start."""
    day_idx = grid.day_index(day_of_week)
    start_slot = grid.parse_hhmmss(start_time)
    abs_start = day_idx * grid.slots_per_day + start_slot
    return day_idx, start_slot, list(range(abs_start, abs_start + duration_slots))


def _recurring_windows(grid, constraint) -> list[tuple[int, int, int]]:
    """A recurring rule as (day index, first slot, last slot + 1) windows.

    ONE READING OF A ROW for this whole file. Two would eventually disagree
    about which half hour a school reserved, and the lunch exemption below
    turns on the same times the availability check enforces.

    THE TIMES ARE FOLDED ONTO THE GRID, not parsed strictly, and that is the
    difference between checking a rule and skipping it. `parse_hhmmss` is right
    for the times an administrator types into a lesson: strict, because the
    typist can be told to correct them. These are availability windows, and a
    school writes those in whole days — this product's own full-day closure is
    00:00-23:59, see `isFullDay` in calendar.service.ts, and the seed ships a
    teacher rule of 12:00-23:59. Neither lands inside an 08:00-18:00 grid, so
    strict parsing raised, the loop moved on, and the rule went unchecked. In a
    checker that is the worst possible failure: a skipped rule and an enforced
    one both come out as silence, and silence here is read as a pass.

    Folding is what the times mean anyway — "unavailable until 23:59" says the
    rest of the school day — and it is how the engine reads them, so agreeing
    is not borrowing: a window this file could not read is one the engine
    rejects outright, which means no timetable exists to check.

    A row naming no weekday names EVERY teaching day. A window that misses the
    school day altogether closes nothing and yields nothing. Dated rows are the
    caller's to skip: the timetable is one generic week.
    """
    try:
        low = grid.clamp_to_grid(constraint.start_time)
        high = grid.clamp_to_grid(constraint.end_time)
    except ValueError:
        return []
    if low is None or high is None or high <= low:
        return []

    days = (
        (constraint.day_of_week,)
        if constraint.day_of_week is not None
        else grid.schedule_days
    )
    windows: list[tuple[int, int, int]] = []
    for day in days:
        try:
            windows.append((grid.day_index(day), low, high))
        except ValueError:
            # A weekday outside the configured week reserves nothing in it.
            continue
    return windows


def _grade_span(constraint) -> str:
    """How a year reservation names itself, having no resource id to print.

    A violation that ends in "GRADE_LEVEL None" tells a school nothing about
    which of its reservations it broke.
    """
    low = constraint.min_grade_level
    high = constraint.max_grade_level
    if low is None and high is None:
        return "all years"
    if low is None:
        return f"up to year {high}"
    if high is None:
        return f"from year {low}"
    return f"year {low}" if low == high else f"years {low}-{high}"


def _reached_by(constraint, requirement, lesson) -> bool:
    """Whether a reservation reaches this lesson, by the rule that wrote it.

    GRADE_LEVEL is the one that names no resource, and the one this file used
    to drop on the floor: it fell out of the ownership lookup below with an
    empty tuple and was never checked against anything. One such row holds a
    whole stage free — "åk 4-6 är lediga 11:30" — rather than fanning sixty
    group rows out of a payload capped at five thousand.

    OVERLAP, not containment. A group spanning years 6-7 has year-6 pupils in
    it, so a reservation for years 4-6 reaches it: holding a few year-7 pupils
    free costs the timetable a little room, while letting the lesson stand puts
    year-6 pupils in a classroom during time the school reserved for them. A
    group whose own years are unknown is reached by nothing, because "overlaps"
    has no answer without them, and a missing bound on the row is open at that
    end — "up to year 3" and "from year 7" are both how a school says stage.
    """
    if constraint.resource_kind == "GRADE_LEVEL":
        if requirement.min_grade_level is None or requirement.max_grade_level is None:
            return False
        below = (
            constraint.min_grade_level is not None
            and requirement.max_grade_level < constraint.min_grade_level
        )
        above = (
            constraint.max_grade_level is not None
            and requirement.min_grade_level > constraint.max_grade_level
        )
        return not (below or above)

    owner = {
        "TEACHER": tuple(_lesson_teachers(requirement, lesson)),
        "STUDENT_GROUP": (requirement.student_group_id,),
        "ROOM": (lesson.room_id,),
    }.get(constraint.resource_kind, ())
    return constraint.resource_id is not None and constraint.resource_id in owner


def _lunch_exempt_days(grid, constraints, window_start, window_end) -> set[tuple]:
    """(group, day) pairs the school has excused from lunch, from the request.

    A recurring UNAVAILABLE rule on a STUDENT_GROUP that holds the ENTIRE lunch
    window free is not a school asking for an impossible break. It is a school
    saying the class is not in the building: "7A undervisas inte på tisdagar"
    has no other way to be written, and the same row keeps that day's lessons
    away too. The engine reads it that way — no sitting is built for such a
    (group, day) and no chair is booked in the hall — so demanding a free
    window here would answer a correct timetable with a violation nobody can
    act on.

    A rule that eats only PART of the window is the opposite case: the class is
    in school, busy, and the break must still fit around it. So the test is
    coverage of the whole window and nothing less.

    The times are read by _recurring_windows, folded onto the grid, exactly as
    the availability loop in validate() reads them: one reading, so the window
    this excuses is the window that loop enforces. Strict parsing would fail
    here in the loud direction rather than the silent one — a row this cannot
    read becomes a missing break it reports. Schools write "away all day" as
    00:00-23:59 — this product's own full-day closure, see isFullDay in
    calendar.service.ts — and strict parsing rejects both ends of exactly the
    rule this exists for. A window that misses the school day altogether still
    constrains nothing and is dropped.

    A row with no weekday names every teaching day, and dated rows are skipped:
    the timetable is one generic week with nowhere to put a single date.

    NOT REACHABLE THROUGH THIS ENGINE'S OWN OUTPUT TODAY, and modelled anyway.
    A group's lessons are held out of the group's own reserved window by the
    availability rule, so an exempt day reaches the lunch check with an empty
    window and passes by luck — the luck of a different rule holding. Borrowed
    correctness is what this file exists to refuse: were the engine to drop
    that rule, the lunch check would report the excused class's missing break
    beside the real fault and bury it. And validate() is a library, which may
    be handed a week this engine never produced.
    """
    exempt: set[tuple] = set()

    for constraint in constraints:
        if constraint.kind != "UNAVAILABLE" or constraint.date is not None:
            continue
        if constraint.resource_kind != "STUDENT_GROUP" or constraint.resource_id is None:
            continue
        for day_index, c_lo, c_hi in _recurring_windows(grid, constraint):
            if c_lo <= window_start and c_hi >= window_end:
                exempt.add((constraint.resource_id, day_index))

    return exempt


def _distribution_problems(request, placed_weekdays) -> list[str]:
    """Each requirement's ämnesfördelning, re-read from the request.

    BY WEEKDAY, the way a school reads its week: a cap is a count per weekday,
    and "not on consecutive days" compares the weekdays' own numbers, so
    Friday and Monday are four apart and a week of Monday, Wednesday and
    Friday has no two days in a row.

    THE LOCKED LESSONS ARE IN THE WEEK, and the reason this check exists in
    this form. They come back in no response — the engine plans around them
    and returns only what it placed — and they carry no requirement id on the
    way in either, so a check over the response alone would pass a Monday the
    solver added beside a locked Monday under "one a day". `lockedDays` is
    where the request says they are.

    WHAT THE SCHOOL LOCKED IS NOT JUDGED ON ITS OWN. Two locked lessons on one
    Monday were a hand edit, warned about when it was made; the engine is held
    to every lesson it PLACED. So only a weekday the solver placed a lesson on
    is counted — locked lessons and all, which is the whole point — and a pair
    of days is too close only when the solver placed a lesson on at least one
    of them.
    """
    problems: list[str] = []
    for requirement in request.requirements:
        cap = requirement.max_lessons_per_day
        apart = requirement.min_days_between
        if cap is None and apart is None:
            continue
        placed = Counter(placed_weekdays.get(requirement.id, []))
        locked = Counter(requirement.locked_days)
        if cap is not None:
            for weekday in sorted(placed):
                total = placed[weekday] + locked[weekday]
                if total > cap:
                    problems.append(
                        f"requirement {requirement.id}: {total} lessons on weekday "
                        f"{weekday} ({locked[weekday]} locked), its rule allows {cap} a day")
        if apart is not None:
            weekdays = sorted(set(placed) | set(locked))
            for index, first in enumerate(weekdays):
                for second in weekdays[index + 1:]:
                    if second - first >= apart:
                        continue
                    if first not in placed and second not in placed:
                        continue
                    problems.append(
                        f"requirement {requirement.id}: lessons on weekdays {first} and "
                        f"{second}, its rule wants lesson days at least {apart} apart")
    return problems


def _block_problems(request, lessons) -> list[str]:
    """Parallella block, re-read from the request.

    Requirements that carry the same blockId are one block when there are two
    or more of them; one alone constrains nothing, as the engine reads it. Each
    member's placements are compared as a sorted list of (weekday, start, end),
    so the check asks what a school sees — Tyska and Franska on the same
    Monday 09:00-10:00 — and not which lesson index the engine held to which.
    """
    members: dict = defaultdict(list)
    for requirement in request.requirements:
        if requirement.block_id is not None:
            members[requirement.block_id].append(requirement.id)
    placed: dict = defaultdict(list)
    for lesson in lessons:
        placed[lesson.requirement_id].append(
            (lesson.day_of_week, lesson.start_time, lesson.end_time))
    problems: list[str] = []
    for block_id, ids in members.items():
        if len(ids) < 2:
            continue
        first = sorted(placed.get(ids[0], []))
        for other in ids[1:]:
            times = sorted(placed.get(other, []))
            if times != first:
                problems.append(
                    f"block {block_id}: requirement {other} placed at {times}, "
                    f"requirement {ids[0]} at {first}")
    return problems


def _clock(value: str) -> int:
    """'HH:MM' or 'HH:MM:SS' as minutes since midnight — this file's own reading."""
    parts = value.split(":")
    return int(parts[0]) * 60 + int(parts[1])


def _union_minutes(spans) -> int:
    """Minutes the [start, end) spans cover together, an overlap counted once."""
    total = 0
    reach = None
    for start, end in sorted(span for span in spans if span[1] > span[0]):
        if reach is None or start > reach[1]:
            if reach is not None:
                total += reach[1] - reach[0]
            reach = [start, end]
        else:
            reach[1] = max(reach[1], end)
    if reach is not None:
        total += reach[1] - reach[0]
    return total


def _teacher_day_problems(request, lessons) -> list[str]:
    """Lärarens dag — a teacher's cap a day and their post's days — re-read from the request.

    THE SAME DEFINITION AS THE GATEWAY'S, NOT THE ENGINE'S CODE: every lesson
    the teacher is on, as lead or as co-teacher, counted in its own clock
    minutes from the lesson's start to its end, and a day's minutes the union
    of those spans, so two lessons that overlap count their overlap once.
    src/common/teacher-day.ts is that definition, and its fixture is replayed
    against this function in the engine's tests; nothing here is borrowed
    from the model builder, which is the point of the file.

    THE LOCKED LESSONS ARE IN THE WEEK, at their own clock times from
    `fixedLessons` — they come back in no response — and WHAT THE SCHOOL
    LOCKED IS NOT JUDGED ON ITS OWN, the distribution check's reading. A
    weekday is held to the cap only if the solver placed a lesson on it, and
    then with every locked minute on that weekday counted, an odd week's
    beside an even week's: the strict reading, as the engine's.

    THE DAYS ARE COUNTED IN EACH WEEK THE POST NAMES. The request has no
    weeks, so `lockedWeekdays` is what says which locks are taught together
    — each set the weekdays one real week's locks hold — and every lesson
    the solver placed runs every week. Each week is held to the larger of
    the post's limit and the days its own locks take: a week the school
    locked on four days of a three-day post broke the limit by hand, and the
    solver is held to adding no fifth to it. Every set the request carries
    is read, the ones the engine leaves out as implied included, so a wrong
    proof there is a red line here.
    """
    caps: dict = defaultdict(list)
    for rule in request.teacher_work_rules:
        if rule.max_teaching_minutes_per_day is not None:
            caps[rule.teacher_id].append((rule.id, rule.max_teaching_minutes_per_day))
    limits = {
        limit.teacher_id: (limit.id, limit.max_teaching_days_per_week, limit.locked_weekdays)
        for limit in request.teacher_day_limits
    }
    if not caps and not limits:
        return []

    req_by_id = {r.id: r for r in request.requirements}
    placed: dict = defaultdict(lambda: defaultdict(list))
    for lesson in lessons:
        requirement = req_by_id.get(lesson.requirement_id)
        if requirement is None:
            continue
        span = (_clock(lesson.start_time), _clock(lesson.end_time))
        for teacher in _lesson_teachers(requirement, lesson):
            placed[teacher][lesson.day_of_week].append(span)
    locked: dict = defaultdict(lambda: defaultdict(list))
    for fixed in request.fixed_lessons:
        span = (_clock(fixed.start_time), _clock(fixed.end_time))
        if span[1] <= span[0]:
            continue
        for teacher in {fixed.teacher_id, fixed.co_teacher_id} - {None}:
            locked[teacher][fixed.day_of_week].append(span)

    problems: list[str] = []
    for teacher, rules in caps.items():
        for weekday in sorted(placed.get(teacher, {})):
            minutes = _union_minutes(
                placed[teacher][weekday] + locked.get(teacher, {}).get(weekday, []))
            for rule_id, cap in rules:
                if minutes > cap:
                    problems.append(
                        f"teacher work rule {rule_id}: {minutes} minutes of teaching on "
                        f"weekday {weekday}, its rule allows {cap} a day")
    for teacher, (limit_id, most, weeks) in limits.items():
        taught = set(placed.get(teacher, {}))
        for week in weeks:
            held = set(week)
            days = len(taught | held)
            if days > max(most, len(held)):
                where = f": weekdays {', '.join(map(str, sorted(held)))}" if held else ""
                problems.append(
                    f"teacher post {limit_id}: teaching on {days} days a week "
                    f"({len(held)} of them locked{where}), its post allows {most}")
    return problems


def _teacher_lunch_problems(grid, request, lessons) -> list[str]:
    """A teacher's own lunch (a work rule's lunch trio), re-read from the request's words.

    A teacher a rule names, with a lesson the solver placed in this week, is
    owed on every school day a gap of `lunchMinutes` inside the window
    `lunchStartTime`-`lunchEndTime`, clear of every lesson they are on — a
    placed one, or one locked in this week — and of what the school has
    reserved for them (an UNAVAILABLE reservation of the teacher's). A day
    reserved across the whole window owes none: the teacher is not there.

    BY THE CLOCK AND WITHOUT MARGINS, which is the lenient reading on every
    count: the engine rounds the window inward to its grid and a lock
    outward, and keeps the break clear of the minutes around a lesson. Each
    of those can only take a start away, so a week the engine laid has a gap
    here, and a week with no gap here has none there either.

    THE WEEK IS THIS REQUEST'S: validate() calls with one real week's lessons
    and locks, so a lesson of the autumn is not in the way of the spring's
    lunch — and the odd weeks' are not in the way of the even weeks', which
    the engine is stricter about and this file has no reason to be.
    """
    rules = [
        rule for rule in request.teacher_work_rules
        if rule.lunch_minutes and rule.lunch_start_time and rule.lunch_end_time
    ]
    if not rules:
        return []
    req_by_id = {r.id: r for r in request.requirements}
    busy: dict = defaultdict(lambda: defaultdict(list))
    placed_on: set = set()
    for lesson in lessons:
        requirement = req_by_id.get(lesson.requirement_id)
        if requirement is None:
            continue
        for teacher in _lesson_teachers(requirement, lesson):
            placed_on.add(teacher)
            busy[teacher][lesson.day_of_week].append((_clock(lesson.start_time), _clock(lesson.end_time)))
    for fixed in request.fixed_lessons:
        for teacher in {fixed.teacher_id, fixed.co_teacher_id} - {None}:
            busy[teacher][fixed.day_of_week].append((_clock(fixed.start_time), _clock(fixed.end_time)))
    closed: dict = defaultdict(lambda: defaultdict(list))
    for constraint in request.constraints:
        if constraint.resource_kind != "TEACHER" or constraint.kind != "UNAVAILABLE":
            continue
        days = [constraint.day_of_week] if constraint.day_of_week is not None else grid.schedule_days
        for day in days:
            closed[constraint.resource_id][day].append(
                (_clock(constraint.start_time), _clock(constraint.end_time)))

    problems: list[str] = []
    for rule in rules:
        teacher = rule.teacher_id
        if teacher not in placed_on:
            continue
        low = max(_clock(rule.lunch_start_time), grid.day_start_minutes)
        high = min(_clock(rule.lunch_end_time), grid.day_end_minutes)
        for weekday in grid.schedule_days:
            away = closed.get(teacher, {}).get(weekday, [])
            if _union_minutes([(max(low, a), min(high, b)) for a, b in away]) >= high - low:
                continue
            taken = sorted(
                (max(low, a), min(high, b))
                for a, b in busy.get(teacher, {}).get(weekday, []) + away
                if min(high, b) > max(low, a)
            )
            longest, reach = 0, low
            for start, end in taken:
                longest = max(longest, start - reach)
                reach = max(reach, end)
            longest = max(longest, high - reach)
            if longest < rule.lunch_minutes:
                problems.append(
                    f"teacher work rule {rule.id}: no {rule.lunch_minutes}-minute lunch inside "
                    f"{rule.lunch_start_time[:5]}-{rule.lunch_end_time[:5]} on weekday {weekday} "
                    f"(longest gap {max(0, longest)} minutes)")
    return problems


def _teacher_rest_problems(grid, request, lessons) -> list[str]:
    """A teacher's daily rest (a work rule's minDailyRestMinutes), re-read from the request.

    Between the end of the last lesson a teacher is on one school day and the
    start of the first the next, at least the rule's minutes, the calendar days
    between them counted whole (a Monday and a Wednesday have two nights).
    Judged for a teacher with a lesson the solver placed, as the engine judges
    it, and then on every such pair of days, locked lessons counted like any.
    A night two of the school's own locked lessons already break asks only
    what they leave: the engine lays the week and makes that night no shorter.

    BY THE CLOCK, the lenient reading: the engine counts the rest in whole
    slots, rounded up, and a lock's end outward. THE WEEK IS THIS REQUEST'S, as
    for the lunch above.
    """
    rules = [rule for rule in request.teacher_work_rules if rule.min_daily_rest_minutes is not None]
    if not rules:
        return []
    req_by_id = {r.id: r for r in request.requirements}
    busy: dict = defaultdict(lambda: defaultdict(list))
    placed_on: set = set()
    for lesson in lessons:
        requirement = req_by_id.get(lesson.requirement_id)
        if requirement is None:
            continue
        for teacher in _lesson_teachers(requirement, lesson):
            placed_on.add(teacher)
            busy[teacher][lesson.day_of_week].append((_clock(lesson.start_time), _clock(lesson.end_time)))
    locked: dict = defaultdict(lambda: defaultdict(list))
    for fixed in request.fixed_lessons:
        span = (_clock(fixed.start_time), _clock(fixed.end_time))
        if span[1] <= span[0]:
            continue
        for teacher in {fixed.teacher_id, fixed.co_teacher_id} - {None}:
            busy[teacher][fixed.day_of_week].append(span)
            locked[teacher][fixed.day_of_week].append(span)

    problems: list[str] = []
    days = list(grid.schedule_days)
    for rule in rules:
        if rule.teacher_id not in placed_on:
            continue
        week = busy[rule.teacher_id]
        for day, following in zip(days, days[1:]):
            if not week.get(day) or not week.get(following):
                continue
            apart = (following - day) * 24 * 60
            rest = apart - max(end for _, end in week[day]) + min(start for start, _ in week[following])
            asked, left = rule.min_daily_rest_minutes, ""
            mine = locked[rule.teacher_id]
            if mine.get(day) and mine.get(following):
                held = apart - max(end for _, end in mine[day]) + min(start for start, _ in mine[following])
                if held < asked:
                    asked, left = held, f", the two locked lessons leave {held}"
            if rest < asked:
                problems.append(
                    f"teacher work rule {rule.id}: {rest} minutes of rest between weekday {day} "
                    f"and weekday {following}, its rule asks {rule.min_daily_rest_minutes}{left}")
    return problems


def _asked_breaks(grid, request, low: int, high: int, weekday: int) -> list[tuple[int, int, bool]]:
    """A class's breaks of one weekday as (start, end, asks for a lesson before it), in minutes of the day.

    The request's rasts whose years overlap the class's. A row naming the
    weekday replaces the every-day rows it overlaps. Each is cut to the grid
    outward, rows that then overlap or touch are one break, and a break asks if
    any of its rows does: without the same cutting, two rows a few minutes
    apart would be two breaks here and one in the week the engine laid.
    """
    matching = [r for r in request.rasts if not (high < r.min_grade_level or low > r.max_grade_level)]
    today = [r for r in matching if r.day_of_week == weekday]
    rows = today + [
        rast for rast in matching
        if rast.day_of_week is None and not any(
            _clock(rast.start_time) < _clock(named.end_time) and _clock(named.start_time) < _clock(rast.end_time)
            for named in today
        )
    ]
    slot, origin = grid.slot_minutes, grid.day_start_minutes
    cut = []
    for rast in rows:
        start = max(origin + (_clock(rast.start_time) - origin) // slot * slot, origin)
        end = min(origin - (-(_clock(rast.end_time) - origin) // slot) * slot, grid.day_end_minutes)
        if end > start:
            cut.append((start, end, rast.requires_lesson_before))
    merged: list[tuple[int, int, bool]] = []
    for start, end, asks in sorted(cut):
        if merged and start <= merged[-1][1]:
            first, last, asked = merged[-1]
            merged[-1] = (first, max(last, end), asked or asks)
        else:
            merged.append((start, end, asks))
    return merged


def _frame_hours(grid, request, low: int, high: int, weekday: int) -> tuple[int, int] | None:
    """The hours the ramtider leave a class that weekday, or None on a day they close: every row whose years overlap, one of the weekday or of every day."""
    opens, closes = grid.day_start_minutes, grid.day_end_minutes
    for frame in request.frame_times:
        if high < frame.min_grade_level or low > frame.max_grade_level or frame.day_of_week not in (None, weekday):
            continue
        opens = max(opens, _clock(frame.start_time))
        closes = min(closes, _clock(frame.end_time))
    return (opens, closes) if closes > opens else None


def _one_could_lie(grid, request, placed, weekday: int, opens: int, ends: int) -> bool:
    """Whether some lesson the solver placed for the class is short enough for the stretch of that weekday, clear of what the school reserved for its teachers and its group."""
    day_index = grid.day_index(weekday)
    for requirement, lesson in placed:
        taken = []
        for constraint in request.constraints:
            if constraint.kind != "UNAVAILABLE" or constraint.resource_kind == "ROOM" or not _reached_by(constraint, requirement, lesson):
                continue
            taken.extend(
                (grid.day_start_minutes + first * grid.slot_minutes, grid.day_start_minutes + last * grid.slot_minutes)
                for index, first, last in _recurring_windows(grid, constraint) if index == day_index
            )
        longest, reach = 0, opens
        for start, end in sorted((max(opens, a), min(ends, b)) for a, b in taken if min(ends, b) > max(opens, a)):
            longest = max(longest, start - reach)
            reach = max(reach, end)
        if max(longest, ends - reach) >= _clock(lesson.end_time) - _clock(lesson.start_time):
            return True
    return False


def _rast_before_problems(grid, request, lessons) -> list[str]:
    """Rasten som kräver en lektion före sig, re-read from the request's words.

    A rast with requiresLessonBefore asks, of each class and school day, that
    a class still at school after it had a lesson before it: one that lies
    wholly between the break before it (or the frame's opening) and the rast.
    The class's lessons are those of every group sharing a pupil with it, the
    locked ones beside the placed. Asked only of a class with a lesson the
    solver placed in this week.

    WHERE NO LESSON CAN LIE BEFORE IT IS NO FAULT (#814). A lesson the school
    locked after the rast keeps the class at school whatever the solver does: it
    asks for a lesson before only if one of the class's placed lessons is short
    enough for the stretch, clear of what the school reserved. A placed lesson
    after the rast always asks.

    LENIENT WHERE THE TWO COULD DIFFER: by the clock for the lessons and the
    frame, the stretch not narrowed by the meal for what already lies in it, and,
    when asking whether a lesson could, starting at the earliest the meal can end
    wherever the engine places it. At lunch this is milder than the engine: it
    misses a week the engine refuses rather than naming one the engine takes.
    """
    if not any(rast.requires_lesson_before for rast in request.rasts):
        return []
    partners = _sharing(request)
    req_by_id = {r.id: r for r in request.requirements}
    placed = [(req_by_id[lesson.requirement_id], lesson) for lesson in lessons if lesson.requirement_id in req_by_id]
    rules = request.rules
    lunch = None
    if rules is not None and rules.lunch_start_time and rules.lunch_end_time and rules.lunch_minutes:
        lunch = (_clock(rules.lunch_start_time), _clock(rules.lunch_end_time))

    problems: list[str] = []
    for group in request.groups:
        low, high = group.min_grade_level, group.max_grade_level
        if low is None or high is None:
            continue
        members = {group.id, *partners.get(group.id, ())}
        own = [(requirement, lesson) for requirement, lesson in placed if requirement.student_group_id in members]
        if not own:
            continue
        locks = [fixed for fixed in request.fixed_lessons if {fixed.student_group_id, *fixed.extra_group_ids} & members]
        for weekday in grid.schedule_days:
            hours = _frame_hours(grid, request, low, high, weekday)
            if hours is None:
                continue
            breaks = _asked_breaks(grid, request, low, high, weekday)
            today = [(_clock(one.start_time), _clock(one.end_time)) for _, one in own if one.day_of_week == weekday]
            held = [(_clock(one.start_time), _clock(one.end_time)) for one in locks if one.day_of_week == weekday]
            for start, end, asks in breaks:
                if not asks:
                    continue
                opens = max([hours[0], *(other_end for _, other_end, _ in breaks if other_end <= start)])
                if any(a >= opens and b <= start for a, b in today + held):
                    continue
                if not any(a >= end for a, _ in today):
                    if not any(a >= end for a, _ in held):
                        continue
                    after_meal = lunch is not None and opens <= lunch[0] and lunch[1] <= start
                    if not _one_could_lie(grid, request, own, weekday, lunch[0] + rules.lunch_minutes if after_meal else opens, start):
                        continue
                problems.append(
                    f"group {group.id}: a lesson after the rast at {start // 60:02d}:{start % 60:02d} on weekday "
                    f"{weekday} and none before it")
    return problems


def stretch_breaches(request, lessons) -> list[dict]:
    """Sammanhängande undervisning — every stretch of teaching longer than its teacher's limit.

    NOT A PROBLEM, A COUNT. The generator treats the limit as a wish
    (app/solver/consecutive.py) and refuses no week over it, so a stretch over
    the limit is a result and not a defect: the benchmark that measures the
    wish (benchmarks/consecutive_teaching.py) and the tests count them, and
    `validate` does not report them.

    THE GATEWAY'S DEFINITION, NOT THE ENGINE'S CODE (src/common/stretch.ts):
    per teacher and weekday, every lesson the teacher is on — lead or
    co-teacher, placed or locked — in clock minutes, sorted by start. A lesson
    joins the stretch before it when it starts less than Y after that
    stretch's latest end; a stretch is first start to last end, the short gaps
    inside it counted, and it is over when it is longer than X. Replayed
    against src/common/__fixtures__/stretch-cases.json by the tests.

    Each breach is a dict: the teacher, the work rule's id, the weekday, the
    stretch's length in minutes, the limit and the break, and whether a lesson
    the solver placed is in it (a stretch of the school's locked lessons alone
    was its own doing, and the generator could do nothing about it).
    """
    rules = {
        rule.teacher_id: rule
        for rule in request.teacher_work_rules
        if rule.max_consecutive_teaching_minutes is not None
    }
    if not rules:
        return []
    req_by_id = {r.id: r for r in request.requirements}
    days: dict = defaultdict(lambda: defaultdict(list))
    for lesson in lessons:
        requirement = req_by_id.get(lesson.requirement_id)
        if requirement is None or lesson.requirement_id is None:
            continue
        span = (_clock(lesson.start_time), _clock(lesson.end_time), True)
        if span[1] <= span[0]:
            continue
        for teacher in _lesson_teachers(requirement, lesson):
            if teacher in rules:
                days[teacher][lesson.day_of_week].append(span)
    for fixed in request.fixed_lessons:
        span = (_clock(fixed.start_time), _clock(fixed.end_time), False)
        if span[1] <= span[0]:
            continue
        for teacher in {fixed.teacher_id, fixed.co_teacher_id} - {None}:
            if teacher in rules:
                days[teacher][fixed.day_of_week].append(span)

    breaches: list[dict] = []
    for teacher, rule in rules.items():
        limit = rule.max_consecutive_teaching_minutes
        pause = rule.consecutive_break_minutes
        for weekday in sorted(days.get(teacher, {})):
            stretch = None  # [first start, latest end, holds a placed lesson]
            found = []
            for start, end, placed in sorted(
                days[teacher][weekday], key=lambda span: (span[0], span[1]),
            ):
                if stretch is not None and start - stretch[1] < pause:
                    stretch[1] = max(stretch[1], end)
                    stretch[2] = stretch[2] or placed
                else:
                    if stretch is not None:
                        found.append(stretch)
                    stretch = [start, end, placed]
            if stretch is not None:
                found.append(stretch)
            for first, last, placed in found:
                if last - first > limit:
                    breaches.append({
                        "teacher": teacher, "rule": rule.id, "weekday": weekday,
                        "minutes": last - first, "limit": limit, "break": pause,
                        "placed": placed,
                    })
    return breaches


def _travel_problems(request, lessons) -> list[str]:
    """Restid i generatorn: the walk between two skolområden, re-read from the request.

    THE GATEWAY'S DEFINITION, NOT THE ENGINE'S CODE (src/common/site-travel.ts):
    a walk is counted between two lessons on one weekday whose rooms stand on
    two different sites the school gave a figure above zero. A room on no
    site, an unknown room and a pair with no figure count nothing. Every pair
    of lessons one party shares is read, not only neighbours: wherever the
    figures keep the triangle inequality the two are the same rule, and the
    engine promises the stricter one.

    WHO WALKS: a teacher between their lessons (lead or co-teacher); the
    pupils between two lessons of one group, and between a lesson of a group
    and one of a group sharing a pupil with it (groupConflicts), a lesson's
    group being the pupils who sit it (_pupils_of, _lock_pupils). For pupils
    the walk comes after the earlier lesson's minutesAfter and before the
    later one's minutesBefore — a class showers, changes, then walks. A
    locked lesson is in the day at its own clock times and room, and two
    locked lessons are never read against each other: what the school locked
    is not judged on its own.

    THE RAW FIGURE, NOT THE STEP. The engine rounds a walk up to its start
    step; a timetable that keeps the rounded walk keeps the school's minutes,
    which is what this checks — the promise the hand-edit warning reads.
    """
    if not getattr(request, "site_travel_times", None):
        return []
    site_of = {room.id: room.site_id for room in request.rooms if room.site_id is not None}
    minutes = {
        frozenset((row.site_a_id, row.site_b_id)): row.minutes
        for row in request.site_travel_times
        if row.minutes > 0
    }
    if not minutes:
        return []
    req_by_id = {r.id: r for r in request.requirements}
    conflicts = defaultdict(set)
    for first, second in getattr(request, "group_conflicts", []) or []:
        conflicts[first].add(second)
        conflicts[second].add(first)

    # (weekday, start, end, site, teachers, groups, lead, trail, locked, label)
    entries = []
    for lesson in lessons:
        requirement = req_by_id.get(lesson.requirement_id)
        if requirement is None:
            continue
        entries.append((
            lesson.day_of_week, _clock(lesson.start_time), _clock(lesson.end_time),
            site_of.get(lesson.room_id), _lesson_teachers(requirement, lesson),
            {_pupils_of(requirement)}, requirement.minutes_before,
            requirement.minutes_after, False, f"lesson {lesson.requirement_id}",
        ))
    for fixed in request.fixed_lessons:
        entries.append((
            fixed.day_of_week, _clock(fixed.start_time), _clock(fixed.end_time),
            site_of.get(fixed.room_id), {fixed.teacher_id, fixed.co_teacher_id} - {None},
            _lock_pupils(fixed), 0, 0, True,
            f"locked lesson {fixed.id}",
        ))

    problems: list[str] = []
    for i, first in enumerate(entries):
        for second in entries[i + 1:]:
            if first[8] and second[8]:
                continue
            if first[0] != second[0] or first[3] is None or second[3] is None:
                continue
            walk = minutes.get(frozenset((first[3], second[3])))
            if walk is None or first[3] == second[3]:
                continue
            early, late = (first, second) if first[1] <= second[1] else (second, first)
            gap = late[1] - early[2]
            if early[4] & late[4] and gap < walk:
                problems.append(
                    f"teacher walk {early[9]} -> {late[9]} on weekday {early[0]}: "
                    f"{gap} min between, the walk takes {walk}")
            shares_pupils = bool(early[5] & late[5]) or any(
                other in conflicts[group] for group in early[5] for other in late[5]
            )
            if shares_pupils and gap - early[7] - late[6] < walk:
                problems.append(
                    f"pupils' walk {early[9]} -> {late[9]} on weekday {early[0]}: "
                    f"{gap - early[7] - late[6]} min between their margins, the walk "
                    f"takes {walk}")
    return problems


def _weeks(request):
    """The request once per real week, or None when nothing alternates.

    Read off the request here and not taken from the engine, which this file
    shares no code with: a requirement or a lock with `recurrence` ODD_WEEKS
    runs in the odd week, EVEN_WEEKS in the even one, and one without it in
    both. Each week's request holds what runs in it, made every-week.

    Terminer: an entry with `periods` runs in the periods its mask marks and
    one without in every one, so a request with masks is one week per period
    — and per parity inside it, where the request has a parity. A period
    holding exactly the entries of an earlier one is the same week and is
    checked once.

    A week is named as the engine's own answers name it: "period 0" is the
    first, the index a refusal's `period` carries (weeks.named), so a line
    here and a line of a response are about the same weeks.
    """
    entries = [*request.requirements, *request.fixed_lessons]
    placements = getattr(request, "lunch_placements", []) or []
    alternating = any(entry.recurrence for entry in entries)
    masks = [entry.periods for entry in [*entries, *placements] if entry.periods is not None]
    if not alternating and not masks:
        return None
    parities = (
        (("ODD_WEEKS", "udda veckor"), ("EVEN_WEEKS", "jämna veckor"))
        if alternating
        else ((None, ""),)
    )
    periods = range(len(masks[0])) if masks else (None,)
    weeks = []
    seen = set()
    for period in periods:
        for week, parity_label in parities:
            def runs(entry, period=period, week=week) -> bool:
                if week is not None and entry.recurrence not in (None, week):
                    return False
                return period is None or entry.periods is None or entry.periods[period]

            every_week = {"recurrence": None, "periods": None}
            requirements = [r.model_copy(update=every_week) for r in request.requirements if runs(r)]
            fixed_lessons = [f.model_copy(update=every_week) for f in request.fixed_lessons if runs(f)]
            meals = [
                m.model_copy(update={"periods": None}) for m in placements
                if period is None or m.periods is None or m.periods[period]
            ]
            key = (
                tuple(r.id for r in requirements), tuple(f.id for f in fixed_lessons),
                tuple((m.student_group_id, m.day_of_week, m.start_time) for m in meals),
            )
            if period is not None and key in seen:
                continue
            seen.add(key)
            label = ", ".join(
                part for part in (
                    f"period {period}" if period is not None else "", parity_label,
                ) if part
            )
            weeks.append((label, request.model_copy(update={
                "requirements": requirements, "fixed_lessons": fixed_lessons, "lunch_placements": meals,
                "teacher_day_limits": _limits_of_period(request, period, week),
                "period_weeks": None,
            })))
    return weeks


def _limits_of_period(request, period, parity=None):
    """The posts' days as one period's weeks hold them: the sets that period is named for.

    `lockedWeekdayPeriods`, where a limit carries it, says for each set of
    locked weekdays which periods have a week with exactly that set, and in
    which parity (`recurrence`; none is both). A week of period p in a parity
    is then held to the sets marked for p and for its parity, and to no other
    term's or parity's; a limit without it holds every set in every week, as
    it did.
    """
    if period is None:
        return request.teacher_day_limits
    return [
        limit if limit.locked_weekday_periods is None else limit.model_copy(update={
            "locked_weekdays": [
                list(entry.weekdays) for entry in limit.locked_weekday_periods
                if entry.periods[period] and (parity is None or entry.recurrence in (None, parity))
            ],
            "locked_weekday_periods": None,
        })
        for limit in request.teacher_day_limits
    ]


def validate(grid, request, lessons) -> list[str]:
    """Return a list of rule violations; empty means the timetable is valid."""
    weeks = _weeks(request)
    if weeks is None:
        return [*_validate_week(grid, request, lessons), *_pin_problems(request, lessons)]
    problems: list[str] = []
    seen: set[str] = set()
    known = {r.id for r in request.requirements}
    for lesson in lessons:
        if lesson.requirement_id not in known:
            problems.append(f"lesson names unknown requirement {lesson.requirement_id}")
    # Whose day a lesson is part of is the year's question, not a week's: a
    # class with no lesson of its own in one term is a class all the same.
    classes = _classes_with_lessons(request)
    for label, week in weeks:
        ids = {r.id for r in week.requirements}
        for problem in _validate_week(
            grid, week, [lesson for lesson in lessons if lesson.requirement_id in ids],
            classes=classes,
        ):
            if problem not in seen:
                seen.add(problem)
                problems.append(f"{problem} ({label})")
    # The year's question as well: a pinned lesson stands in every week its
    # requirement runs, on the one weekday and hour it was pinned to.
    problems.extend(_pin_problems(request, lessons))
    return problems


def _pin_problems(request, lessons) -> list[str]:
    """Each pinned lesson found among its requirement's placed lessons, one for one.

    Read off the request and the answer alone, as every check here is: a pin
    says a weekday, a start, an end and perhaps a room, and on a requirement
    split between leads its place says a teacher. A placed lesson answers at
    most one pin, so a requirement that pins two lessons onto one hour is not
    answered by one lesson standing there.
    """
    problems: list[str] = []
    placed: dict = defaultdict(list)
    for lesson in lessons:
        placed[lesson.requirement_id].append(lesson)
    for requirement in request.requirements:
        left = list(placed[requirement.id])
        for place, pin in enumerate(requirement.pinned_lessons or ()):
            if pin is None:
                continue
            lead = (
                requirement.lesson_teacher_ids[place]
                if requirement.lesson_teacher_ids is not None
                else None
            )
            found = next(
                (
                    lesson for lesson in left
                    if lesson.day_of_week == pin.day_of_week
                    and lesson.start_time == pin.start_time
                    and lesson.end_time == pin.end_time
                    and (pin.room_id is None or lesson.room_id == pin.room_id)
                    and (requirement.lesson_teacher_ids is None or lesson.teacher_id == lead)
                ),
                None,
            )
            if found is None:
                where = f"day {pin.day_of_week} {pin.start_time[:5]}-{pin.end_time[:5]}"
                room = f" in room {pin.room_id}" if pin.room_id is not None else ""
                problems.append(
                    f"pinned lesson {place} of requirement {requirement.id} is not placed on {where}{room}",
                )
            else:
                left.remove(found)
    return problems


def _shared_rooms_of(request) -> dict:
    """The shareable rooms of a school that turned regel 3 on, by id, with their capacity."""
    rules = request.placement_rules
    if rules is None or rules.shared_rooms is None:
        return {}
    return {
        room.id: room.capacity
        for room in request.rooms
        if room.shareable and room.capacity is not None
    }


def _classes_with_lessons(request) -> list:
    """The classes that have a day: the request's groups some requirement is filed under."""
    filed = {requirement.student_group_id for requirement in request.requirements}
    return [group.id for group in getattr(request, "groups", None) or [] if group.id in filed]


def _lock_window(grid, fixed):
    """A locked lesson as (weekday index, first slot of the day, slot after its last).

    By the clock: every slot the lock's minutes touch, whether or not it
    starts and ends on the grid, and only the part of it inside the school
    day. None for a lock on a weekday the school does not teach, or wholly
    outside the day: it holds nothing a lesson could stand on.
    """
    try:
        day_idx = grid.day_index(fixed.day_of_week)
    except ValueError:
        return None
    start_minutes = _clock(fixed.start_time) - grid.day_start_minutes
    end_minutes = _clock(fixed.end_time) - grid.day_start_minutes
    start = max(0, start_minutes // grid.slot_minutes)
    end = min(grid.slots_per_day, -(-end_minutes // grid.slot_minutes))
    if end <= start:
        return None
    return day_idx, start, end


def _lock_problems(grid, request, lessons) -> list[str]:
    """A placed lesson against the locked lessons of the same week.

    A lock is a lesson somebody placed by hand, and it holds its teacher, its
    co-teacher, its pupils and its room as any lesson does. The engine was
    told so (fixedLessons); this re-reads it. Only a GENERATED lesson against
    a lock: two locks on one hour are the school's own doing and no answer of
    the engine's. A room the school marked shareable is counted by its seats
    below and not here.
    """
    problems: list[str] = []
    spd = grid.slots_per_day
    req_by_id = {r.id: r for r in request.requirements}
    shared_rooms = _shared_rooms_of(request)
    partners: dict = defaultdict(set)
    for first_id, second_id in getattr(request, "group_conflicts", []) or []:
        partners[first_id].add(second_id)
        partners[second_id].add(first_id)
    held = []
    for fixed in request.fixed_lessons:
        window = _lock_window(grid, fixed)
        if window is None:
            continue
        day_idx, start, end = window
        pupils = _lock_pupils(fixed)
        held.append((
            day_idx * spd + start,
            day_idx * spd + end,
            {fixed.teacher_id, getattr(fixed, "co_teacher_id", None)} - {None},
            pupils | {partner for pupil in pupils for partner in partners.get(pupil, ())},
            fixed.room_id if fixed.room_id not in shared_rooms else None,
            fixed.id,
        ))
    if not held:
        return problems
    for lesson in lessons:
        requirement = req_by_id.get(lesson.requirement_id)
        if requirement is None:
            continue
        try:
            duration = _lesson_slots(grid, requirement, lesson)
            _, _, slots = _occupied(grid, lesson.day_of_week, lesson.start_time, duration)
        except ValueError:
            continue
        if not slots:
            continue
        first, last = slots[0], slots[-1] + 1
        for lock_start, lock_end, teachers, pupils, room_id, lock_id in held:
            if not (first < lock_end and lock_start < last):
                continue
            for teacher in sorted(_lesson_teachers(requirement, lesson) & teachers, key=str):
                problems.append(
                    f"teacher {teacher} has lesson {lesson.requirement_id} on locked lesson "
                    f"{lock_id} at absolute slots {max(first, lock_start)}-{min(last, lock_end)}")
            if _pupils_of(requirement) in pupils:
                problems.append(
                    f"pupils of {_pupils_of(requirement)} have lesson {lesson.requirement_id} on "
                    f"locked lesson {lock_id} at absolute slots "
                    f"{max(first, lock_start)}-{min(last, lock_end)}")
            if room_id is not None and lesson.room_id == room_id:
                problems.append(
                    f"room {room_id} has lesson {lesson.requirement_id} on locked lesson "
                    f"{lock_id} at absolute slots {max(first, lock_start)}-{min(last, lock_end)}")
    return problems


def _edge_problems(grid, request, lessons, classes=None) -> list[str]:
    """Placeringsregel 1 when it is HARD: a marked subject neither opens nor closes a class's day.

    In this file's own reading of the rule's words. A CLASS'S DAY is every
    lesson and every locked lesson its pupils sit that weekday: the class's
    own, and those of any group that shares pupils with it (groupConflicts).
    A group that is no class's and shares pupils with none is its own class.
    NOT FIRST: something else of that day starts earlier. NOT LAST: something
    else of it ends later. Asked of every class the lesson's pupils belong to,
    in the week this request is.
    """
    rules = getattr(request, "placement_rules", None)
    edges = getattr(rules, "subject_edges", None) if rules is not None else None
    if edges is None or edges.mode != "HARD":
        return []
    marked = {row.subject_id: (row.not_first, row.not_last) for row in edges.subjects}
    if classes is None:
        classes = _classes_with_lessons(request)
    partners: dict = defaultdict(set)
    for first_id, second_id in getattr(request, "group_conflicts", []) or []:
        partners[first_id].add(second_id)
        partners[second_id].add(first_id)

    def days_of(pupils) -> list:
        owners = [c for c in classes if c == pupils or c in partners.get(pupils, ())]
        return owners or [pupils]

    spd = grid.slots_per_day
    req_by_id = {r.id: r for r in request.requirements}
    day: dict[tuple, list[tuple[int, int, object]]] = defaultdict(list)
    placed = []
    for index, lesson in enumerate(lessons):
        requirement = req_by_id.get(lesson.requirement_id)
        if requirement is None:
            continue
        try:
            duration = _lesson_slots(grid, requirement, lesson)
            day_idx, start, _ = _occupied(grid, lesson.day_of_week, lesson.start_time, duration)
        except ValueError:
            continue
        owners = days_of(_pupils_of(requirement))
        for class_id in owners:
            day[(class_id, day_idx)].append((start, start + duration, ("lesson", index)))
        placed.append((index, lesson, requirement, owners, day_idx, start, start + duration))
    for fixed in request.fixed_lessons:
        window = _lock_window(grid, fixed)
        if window is None:
            continue
        day_idx, start, end = window
        owners = {class_id for pupils in _lock_pupils(fixed) for class_id in days_of(pupils)}
        for class_id in owners:
            day[(class_id, day_idx)].append((start, end, ("lock", fixed.id)))

    problems: list[str] = []
    for index, lesson, requirement, owners, day_idx, start, end in placed:
        wanted = marked.get(requirement.subject_id)
        if wanted is None:
            continue
        for class_id in owners:
            others = [(s, e) for s, e, tag in day[(class_id, day_idx)] if tag != ("lesson", index)]
            if wanted[0] and not any(s < start for s, _ in others):
                problems.append(
                    f"lesson {lesson.requirement_id} of a subject that must not be first opens "
                    f"the day of {class_id} (weekday index {day_idx}, slot {start} of {spd})")
            if wanted[1] and not any(e > end for _, e in others):
                problems.append(
                    f"lesson {lesson.requirement_id} of a subject that must not be last closes "
                    f"the day of {class_id} (weekday index {day_idx}, slot {end} of {spd})")
    return problems


def _validate_week(grid, request, lessons, classes=None) -> list[str]:
    """validate() on one week: every lesson of `request` runs in it."""
    problems: list[str] = []
    spd = grid.slots_per_day

    req_by_id = {r.id: r for r in request.requirements}
    rooms_by_id = {r.id: r for r in request.rooms}

    busy: dict[str, dict] = {
        "teacher": defaultdict(dict),
        "student group": defaultdict(dict),
        "room": defaultdict(dict),
    }
    # Placeringsregler, regel 3: a room the school marked shareable holds
    # several lessons at once, and what it may not do is seat more pupils than
    # it has (checked below, for the HARD rule). Every other room is exclusive.
    shared_rooms = _shared_rooms_of(request)
    seated: dict[tuple, int] = defaultdict(int)
    per_group_day: dict[tuple, list[tuple[int, int]]] = defaultdict(list)
    partners = _sharing(request)
    busy_at_lunch: dict[tuple, list[tuple[int, int]]] = defaultdict(list)
    placed_by_requirement: dict = defaultdict(int)
    placed_lengths: dict = defaultdict(list)
    placed_leads: dict = defaultdict(list)
    placed_weekdays: dict = defaultdict(list)

    for lesson in lessons:
        requirement = req_by_id.get(lesson.requirement_id)
        if requirement is None:
            problems.append(f"lesson names unknown requirement {lesson.requirement_id}")
            continue
        placed_by_requirement[requirement.id] += 1
        placed_weekdays[requirement.id].append(lesson.day_of_week)

        try:
            duration = _lesson_slots(grid, requirement, lesson)
            placed_lengths[requirement.id].append(duration * grid.slot_minutes)
            placed_leads[requirement.id].append(
                (str(_lesson_lead(requirement, lesson)), duration * grid.slot_minutes))
            day_idx, start_slot, slots = _occupied(
                grid, lesson.day_of_week, lesson.start_time, duration)
        except ValueError as exc:
            problems.append(f"lesson {lesson.requirement_id}: unreadable placement — {exc}")
            continue

        # A lesson must finish inside the day it started.
        if start_slot + duration > spd:
            problems.append(
                f"lesson {lesson.requirement_id} starts at slot {start_slot} and runs "
                f"{duration} slots, past the {spd}-slot day end — it also occupies the "
                f"next day's opening slots")

        for kind, resource in (
            ("teacher", _lesson_lead(requirement, lesson)),
            ("student group", _pupils_of(requirement)),
            ("room", lesson.room_id),
        ):
            if resource is None:
                continue
            if kind == "room" and resource in shared_rooms:
                for slot in slots:
                    seated[(resource, slot)] += requirement.student_group_size
                continue
            table = busy[kind][resource]
            for slot in slots:
                if slot in table:
                    problems.append(
                        f"{kind} {resource} double-booked at absolute slot {slot}")
                    break
                table[slot] = lesson.requirement_id

        if lesson.room_id is not None:
            room = rooms_by_id.get(lesson.room_id)
            if room is None:
                problems.append(f"lesson {lesson.requirement_id} names unknown room "
                                f"{lesson.room_id}")
            else:
                if room.capacity is not None and room.capacity < requirement.student_group_size:
                    problems.append(
                        f"lesson {lesson.requirement_id} in room {lesson.room_id}: "
                        f"capacity {room.capacity} < group size "
                        f"{requirement.student_group_size}")
                if (requirement.required_room_type is not None
                        and room.type != requirement.required_room_type):
                    problems.append(
                        f"lesson {lesson.requirement_id} requires "
                        f"{requirement.required_room_type} but got {room.type}")

        per_group_day[(requirement.student_group_id, day_idx)].append(
            (start_slot, start_slot + duration))
        before, after = _pupil_margins(grid, request, requirement)
        for group_id in _break_takers(requirement, partners):
            busy_at_lunch[(group_id, day_idx)].append(
                (start_slot - before, start_slot + duration + after))

    if request.placement_rules and request.placement_rules.shared_rooms:
        hard = request.placement_rules.shared_rooms.mode == "HARD"
        for fixed in request.fixed_lessons:
            if fixed.room_id in shared_rooms and fixed.student_count is not None:
                try:
                    first = grid.absolute_start(fixed.day_of_week, grid.parse_hhmmss(fixed.start_time))
                    last = grid.absolute_start(fixed.day_of_week, grid.parse_hhmmss(fixed.end_time))
                except ValueError:
                    continue
                for slot in range(first, last):
                    seated[(fixed.room_id, slot)] += fixed.student_count
        if hard:
            for (room_id, slot), pupils in seated.items():
                if pupils > shared_rooms[room_id]:
                    problems.append(
                        f"shared room {room_id} seats {pupils} pupils at absolute slot {slot}, "
                        f"capacity {shared_rooms[room_id]}")
                    break

    # Every requested lesson must be placed exactly as many times as requested.
    for requirement in request.requirements:
        want = requirement.lessons_per_week
        got = placed_by_requirement.get(requirement.id, 0)
        if got != want:
            problems.append(
                f"requirement {requirement.id}: {got} lessons placed, {want} requested")
        elif requirement.lesson_lengths is not None:
            placed = sorted(placed_lengths.get(requirement.id, []), reverse=True)
            if placed != list(requirement.lesson_minutes()):
                problems.append(
                    f"requirement {requirement.id}: lessons of {placed} minutes placed, "
                    f"{list(requirement.lesson_minutes())} requested")
        if got == want and requirement.lesson_teacher_ids is not None:
            requested = sorted(
                (str(lead), minutes)
                for lead, minutes in zip(requirement.lesson_teacher_ids,
                                         requirement.lesson_minutes())
            )
            if sorted(placed_leads.get(requirement.id, [])) != requested:
                problems.append(
                    f"requirement {requirement.id}: (lead, minutes) "
                    f"{sorted(placed_leads.get(requirement.id, []))} placed, {requested} requested")

    # A generated lesson never stands on a locked lesson of its teacher, its
    # pupils or its room, in the week both run in.
    problems.extend(_lock_problems(grid, request, lessons))

    # Placeringsregel 1, when the school made it hard.
    problems.extend(_edge_problems(grid, request, lessons, classes))

    # Group-conflict pairs (groups sharing students) must never overlap.
    lessons_by_group: dict = defaultdict(list)
    for lesson in lessons:
        requirement = req_by_id.get(lesson.requirement_id)
        if requirement is None:
            continue
        try:
            duration = _lesson_slots(grid, requirement, lesson)
            day_idx, start_slot, _ = _occupied(
                grid, lesson.day_of_week, lesson.start_time, duration)
        except ValueError:
            continue
        lessons_by_group[_pupils_of(requirement)].append(
            (day_idx * grid.slots_per_day + start_slot,
             day_idx * grid.slots_per_day + start_slot + duration))
    for first_id, second_id in getattr(request, "group_conflicts", []) or []:
        for a_start, a_end in lessons_by_group.get(first_id, []):
            for b_start, b_end in lessons_by_group.get(second_id, []):
                if a_start < b_end and b_start < a_end:
                    problems.append(
                        f"groups {first_id} and {second_id} share students but "
                        f"overlap at absolute slots {max(a_start, b_start)}-"
                        f"{min(a_end, b_end)}")

    # Recurring UNAVAILABLE windows are hard constraints.
    for constraint in request.constraints:
        if constraint.kind != "UNAVAILABLE" or constraint.date is not None:
            continue
        windows = _recurring_windows(grid, constraint)
        if not windows:
            continue
        for lesson in lessons:
            requirement = req_by_id.get(lesson.requirement_id)
            if requirement is None:
                continue
            if not _reached_by(constraint, requirement, lesson):
                continue
            try:
                duration = _lesson_slots(grid, requirement, lesson)
                day_idx, start_slot, _ = _occupied(
                    grid, lesson.day_of_week, lesson.start_time, duration)
            except ValueError:
                continue
            for c_day, c_lo, c_hi in windows:
                if day_idx != c_day:
                    continue
                if start_slot < c_hi and c_lo < start_slot + duration:
                    # The row's own times, not the folded slots: a school
                    # looking for "00:00-23:59" will not find "08:00-18:00".
                    problems.append(
                        f"lesson {lesson.requirement_id} overlaps UNAVAILABLE window "
                        f"{constraint.start_time}-{constraint.end_time} for "
                        f"{constraint.resource_kind} "
                        f"{constraint.resource_id or _grade_span(constraint)}")

    problems.extend(_distribution_problems(request, placed_weekdays))
    problems.extend(_block_problems(request, lessons))
    problems.extend(_teacher_day_problems(request, lessons))
    problems.extend(_teacher_lunch_problems(grid, request, lessons))
    problems.extend(_teacher_rest_problems(grid, request, lessons))
    problems.extend(_rast_before_problems(grid, request, lessons))
    problems.extend(_travel_problems(request, lessons))

    rules = request.rules
    if rules is not None:
        # WHO IS OWED A MEAL, re-derived from the request as every other check
        # here is, and by the rule the schema writes beside `groups`. A named
        # list is the gateway naming the home classes that eat: a teaching
        # group is not among them because its pupils already eat with their
        # class, so demanding a window for one would fail a timetable that is
        # correct. An ABSENT list is the other case, and it is not an empty
        # dining room. The field is optional so the engine can ship before the
        # gateway that fills it, and until then the guarantee reaches every
        # group with requirements while the hall hears about nobody. Silence
        # there would pass exactly the week that turned this gate red: a model
        # that carried no lunch at all, taught edge to edge through the window.
        eating_group_ids = (
            {group.id for group in request.groups}
            if request.groups
            else {r.student_group_id for r in request.requirements}
        )

        if rules.lunch_start_time and rules.lunch_end_time and rules.lunch_minutes:
            lo = grid.parse_hhmmss(rules.lunch_start_time)
            hi = grid.parse_hhmmss(rules.lunch_end_time)
            need = grid.minutes_to_slots(rules.lunch_minutes)
            exempt_days = _lunch_exempt_days(grid, request.constraints, lo, hi)
            let_stand: dict[tuple, list[tuple[int, int]]] = defaultdict(list)
            for fixed in request.fixed_lessons:
                window = _lock_window(grid, fixed)
                if window is None:
                    continue
                day_idx, start, end = window
                for group_id in _lock_takes_break_of(fixed, partners):
                    into = let_stand if getattr(fixed, "exempt_from_lunch", False) else busy_at_lunch
                    into[(group_id, day_idx)].append((start, end))
            placed = _placed_meals(request)
            for group_id in eating_group_ids:
                for day_idx in range(len(grid.schedule_days)):
                    # The school held this whole window free for this class,
                    # which is how it says the class is not here. Nothing is
                    # owed on a day nobody eats — see _lunch_exempt_days.
                    if (group_id, day_idx) in exempt_days:
                        continue
                    spans = busy_at_lunch.get((group_id, day_idx), [])
                    by_hand = placed.get((group_id, grid.schedule_days[day_idx]))
                    if by_hand is not None:
                        start = (by_hand - grid.day_start_minutes) // grid.slot_minutes
                        if not all(start + need <= s or start >= e for s, e in spans):
                            problems.append(
                                f"group {group_id}, day index {day_idx}: the lunch placed by hand is taken"
                            )
                        continue
                    spans = [*spans, *let_stand.get((group_id, day_idx), [])]
                    if not any(
                        all(cand + need <= s or cand >= e for s, e in spans)
                        for cand in range(lo, hi - need + 1)
                    ):
                        problems.append(
                            f"group {group_id}, day index {day_idx}: no free "
                            f"{rules.lunch_minutes}-minute window inside "
                            f"{rules.lunch_start_time}-{rules.lunch_end_time}")

        if rules.max_lessons_per_day_per_group is not None:
            cap = rules.max_lessons_per_day_per_group
            for (group_id, day_idx), spans in per_group_day.items():
                if len(spans) > cap:
                    problems.append(
                        f"group {group_id}, day index {day_idx}: {len(spans)} lessons "
                        f"exceeds the cap of {cap}")

    return problems


def lunch_problems(grid, request, lessons, lunches) -> list[str]:
    """The meals of a response, read in each real week of the request (klassens måltid per del).

    Shares no code with the engine and trusts nothing of how the solver read
    the year: for every period of the request and every class that eats, the
    meals whose `periods` mask holds the period are exactly one a day, lie
    inside the lunch window (or stand where the school placed them), keep clear of every lesson and lock of the class
    that runs in the period (either parity, as the meal is one for both), and
    never seat more pupils at once than the hall has. `validate` asks the
    year's existence question (a free half hour somewhere); this asks of the
    MEALS THE ANSWER CHOSE, which is what a school reads off the calendar.
    """
    rules = request.rules
    if rules is None or not (rules.lunch_start_time and rules.lunch_end_time and rules.lunch_minutes):
        return []
    problems: list[str] = []
    lo, hi = _clock(rules.lunch_start_time), _clock(rules.lunch_end_time)
    need = rules.lunch_minutes
    requirement_of = {r.id: r for r in request.requirements}
    eating = (
        {group.id: group.lunch_headcount for group in request.groups}
        if request.groups
        else {r.student_group_id: 0 for r in request.requirements}
    )
    periods = len(request.period_weeks) if request.period_weeks else 1
    partners = _sharing(request)
    # No sitting is built for a class on a day the school holds the whole window free for it.
    exempt = _lunch_exempt_days(
        grid, request.constraints, grid.parse_hhmmss(rules.lunch_start_time), grid.parse_hhmmss(rules.lunch_end_time))
    for period in range(periods):
        def runs(entry, period=period) -> bool:
            return entry.periods is None or entry.periods[period]

        spans: dict[tuple, list[tuple[int, int]]] = defaultdict(list)
        for lesson in lessons:
            requirement = requirement_of.get(lesson.requirement_id)
            if requirement is None or not runs(requirement):
                continue
            start = _clock(lesson.start_time)
            end = _clock(lesson.end_time) if lesson.end_time else start + requirement.minutes_per_lesson
            before, after = _pupil_margins(grid, request, requirement)
            for group_id in _break_takers(requirement, partners):
                spans[(group_id, lesson.day_of_week)].append(
                    (start - before * grid.slot_minutes, end + after * grid.slot_minutes))
        let_stand: dict[tuple, list[tuple[int, int]]] = defaultdict(list)
        for fixed in request.fixed_lessons:
            if runs(fixed):
                for group_id in _lock_takes_break_of(fixed, partners):
                    into = let_stand if getattr(fixed, "exempt_from_lunch", False) else spans
                    into[(group_id, fixed.day_of_week)].append(
                        (_clock(fixed.start_time), _clock(fixed.end_time)))
        placed = _placed_meals(request, period if request.period_weeks else None)
        seated: dict[tuple, list[tuple[int, int, int]]] = defaultdict(list)
        for group_id, headcount in eating.items():
            for day in grid.schedule_days:
                meals = [
                    lunch for lunch in lunches
                    if lunch.student_group_id == group_id and lunch.day_of_week == day
                    and (lunch.periods is None or lunch.periods[period])
                ]
                where = f"group {group_id}, {day}, period {period}"
                if not meals and (group_id, grid.day_index(day)) in exempt:
                    continue
                if len(meals) != 1:
                    problems.append(f"{where}: {len(meals)} meals")
                    continue
                start, end = _clock(meals[0].start_time), _clock(meals[0].end_time)
                by_hand = placed.get((group_id, day)) == start
                if end - start != need or (not by_hand and (start < lo or end > hi)):
                    problems.append(f"{where}: meal {meals[0].start_time}-{meals[0].end_time} is not {need} minutes inside {lo}-{hi}")
                for lesson_start, lesson_end in [*spans[(group_id, day)], *([] if by_hand else let_stand[(group_id, day)])]:
                    if start < lesson_end and lesson_start < end:
                        problems.append(f"{where}: meal {meals[0].start_time}-{meals[0].end_time} overlaps a lesson or lock {lesson_start}-{lesson_end}")
                seated[day].append((start, end, headcount))
        if rules.dining_seats is not None:
            for day, rows in seated.items():
                for minute in range(lo, hi):
                    held = sum(count for start, end, count in rows if start <= minute < end)
                    if held > rules.dining_seats:
                        problems.append(f"{day}, period {period}: {held} pupils eat at minute {minute}, the hall has {rules.dining_seats}")
                        break
    # The masks of one class and day are disjoint and together every period.
    by_day: dict[tuple, list] = defaultdict(list)
    for lunch in lunches:
        by_day[(lunch.student_group_id, lunch.day_of_week)].append(lunch)
    for (group_id, day), rows in by_day.items():
        if len(rows) > 1 and any(row.periods is None for row in rows):
            problems.append(f"group {group_id}, {day}: several meals and one of them has no mask")
    return problems


def main() -> int:
    from app.config import Settings
    from app.solver.scheduler_solver import SchedulerSolver

    from solve_2000_students import SchoolShape, build_request

    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--students", type=int, default=250)
    parser.add_argument("--budget", type=float, default=10.0)
    parser.add_argument("--lift-guard", action="store_true",
                        help="bypass MAX_MODEL_COMPLEXITY so large schools can be tried")
    args = parser.parse_args()

    if args.lift_guard:
        SchedulerSolver.MAX_MODEL_COMPLEXITY = 10**12
        SchedulerSolver.MAX_LESSON_INSTANCES = 10**9

    settings = Settings(
        API_KEY="validate-key-0000000000000000000000",
        ALLOWED_ORIGINS="http://localhost",
        SOLVER_MAX_TIME_SECONDS=args.budget,
    )
    request = build_request(SchoolShape(students=args.students, constraint_density=1.0))
    solver = SchedulerSolver(settings)
    response = solver.solve(request)

    print(f"{args.students} students — solver reported {response.status}, "
          f"{len(response.lessons)} lessons")
    if not response.lessons:
        print("no timetable to validate")
        return 1

    problems = validate(solver._grid, request, response.lessons)
    if not problems:
        print("VALID — every checked rule holds")
        return 0
    print(f"INVALID — {len(problems)} violation(s):")
    for problem in problems[:25]:
        print(f"  - {problem}")
    if len(problems) > 25:
        print(f"  … and {len(problems) - 25} more")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
