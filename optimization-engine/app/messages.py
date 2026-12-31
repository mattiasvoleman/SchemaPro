"""Every sentence the engine sends a school, written once and named by a code.

WHY A CODE AT ALL. The engine's refusals reach a Swedish school through a
Swedish screen, and they were English: a rektor whose week was refused read
"The dining hall's 115 seats cannot seat the 11 classes named" in a page that
says everything else in Swedish. Translating in the engine is the wrong place
— the engine has no idea who is reading, and the same API serves the web, the
app and the logs. So each sentence gets a stable CODE and a flat dict of
PARAMS, and the reader renders it: web/messages/sv.json holds the Swedish, and
this module holds the English that any client without a translation falls back
to, the logs included.

WHY THE ENGLISH LIVES HERE rather than at the call sites it used to: the
message and the code must not drift. A call site that passes a code and writes
its own sentence would, sooner or later, pass one code and say another thing —
and the school would read the Swedish for the first and the English for the
second. Rendering the message FROM the code makes that impossible.

THE TEMPLATE SYNTAX IS A STRICT SUBSET OF ICU, which is what next-intl renders
on the other side. So the Swedish entry and the English entry below are the
same shape, a reviewer can read them side by side, and a parity test can
compare their arguments. Supported:

    {name}                                     a value, substituted
    {name, plural, one {…} other {…}}          a branch on a count
    #                                          inside a branch: the count
    {name, select, a {…} b {…} other {…}}      a branch on a value

`select` earns its place twice over: a weekday arrives as the ISO number and
Swedish wants "tisdag", and a year span that may be unknown wants "åk 4–6" or
"alla årskurser" from one code. Without it each of those needs two codes and
two call-site branches, which is how a sentence and its translation drift.

Deliberately no more. Selectordinal, dates, numbers with skeletons and nested
plurals are ICU features nothing here needs, and a renderer that pretends to
support them would be a lie the tests could not check. A template that needs
one of them is a template to rewrite.

WHY NOT A LIBRARY. Babel would render full ICU and weigh 30 MB in a runtime
image built for a solver; the hundred lines below cover what all forty-nine
sentences use. If one ever needs real ICU, take the dependency then.
"""
from __future__ import annotations

import re
from collections.abc import Mapping

#: The arguments a template takes, at the TOP level only. A plural's branches
#: are written in braces too, so a naive scan reads `{other {klasser}}` as an
#: argument; only a brace that opens at depth zero introduces one. The web's
#: own parity test scans the Swedish the same way, for the same reason.
_ARGUMENT = re.compile(r"^\w+")


def arguments_of(template: str) -> set[str]:
    """The names a template substitutes, plural and select branches excluded."""
    names: set[str] = set()
    depth = 0
    for index, char in enumerate(template):
        if char == "}":
            depth -= 1
            continue
        if char != "{":
            continue
        depth += 1
        if depth != 1:
            continue
        match = _ARGUMENT.match(template[index + 1 :])
        if match is not None:
            names.add(match.group(0))
    return names


class MessageError(Exception):
    """A template and its params disagree — a bug here, never bad input."""


def render(code: str, params: Mapping[str, str | int | float] | None = None) -> str:
    """The English for `code`, with `params` substituted.

    Raises rather than papering over: an unknown code or a missing param is a
    call site that was edited without its message, and a sentence with a hole
    in it reaching a school is worse than a 500 reaching a log.
    """
    template = MESSAGES.get(code)
    if template is None:
        msg = f"No message for code {code}."
        raise MessageError(msg)
    return render_template(template, params or {})


def render_template(template: str, params: Mapping[str, str | int | float]) -> str:
    """Render one template. Split out so tests can exercise the syntax."""
    out: list[str] = []
    index = 0
    while index < len(template):
        char = template[index]
        if char != "{":
            out.append(char)
            index += 1
            continue
        name, kind, branches, index = _read_argument(template, index)
        if name not in params:
            msg = f"Missing param {name} for template {template!r}."
            raise MessageError(msg)
        value = params[name]
        if not kind:
            out.append(str(value))
        elif kind == "plural":
            out.append(_render_plural(branches, value, params, template))
        else:
            out.append(_render_select(branches, value, params, template))
    return "".join(out)


def _read_argument(template: str, start: int) -> tuple[str, str, str, int]:
    """Read the argument at `start` -> (name, kind, branches, next index).

    `kind` is "" for a plain `{name}`, else "plural" or "select".
    """
    depth = 0
    for index in range(start, len(template)):
        if template[index] == "{":
            depth += 1
        elif template[index] == "}":
            depth -= 1
            if depth == 0:
                inside = template[start + 1 : index]
                head, _, body = inside.partition(",")
                name = head.strip()
                if not body:
                    return name, "", "", index + 1
                kind, _, branches = body.partition(",")
                if kind.strip() not in ("plural", "select"):
                    msg = f"Unsupported argument type {kind.strip()!r} in {template!r}."
                    raise MessageError(msg)
                return name, kind.strip(), branches, index + 1
    msg = f"Unclosed argument in template {template!r}."
    raise MessageError(msg)


_BRANCH = re.compile(r"(\w+)\s*\{")


def _render_select(
    branches: str,
    value: str | int | float,
    params: Mapping[str, str | int | float],
    template: str,
) -> str:
    """Pick the branch whose key equals the value, else `other`."""
    chosen = _branches_of(branches)
    body = chosen.get(str(value), chosen.get("other"))
    if body is None:
        msg = f"No matching branch and no `other` for {value!r} in {template!r}."
        raise MessageError(msg)
    return render_template(body, params)


def _branches_of(branches: str) -> dict[str, str]:
    """`one {a} other {b}` -> {"one": "a", "other": "b"}."""
    chosen: dict[str, str] = {}
    index = 0
    while (match := _BRANCH.search(branches, index)) is not None:
        depth = 1
        cursor = match.end()
        while cursor < len(branches) and depth:
            depth += (branches[cursor] == "{") - (branches[cursor] == "}")
            cursor += 1
        chosen[match.group(1)] = branches[match.end() : cursor - 1]
        index = cursor
    return chosen


def _render_plural(
    branches: str,
    value: str | int | float,
    params: Mapping[str, str | int | float],
    template: str,
) -> str:
    """Pick `one` when the count is exactly 1, else `other`, and expand `#`."""
    if not isinstance(value, int):
        msg = f"Plural argument is not a number in {template!r}."
        raise MessageError(msg)
    chosen = _branches_of(branches)
    body = chosen.get("one" if value == 1 else "other", chosen.get("other"))
    if body is None:
        msg = f"Plural without an `other` branch in {template!r}."
        raise MessageError(msg)
    return render_template(body.replace("#", str(value)), params)


#: code -> English template. Codes name the FACT, never the wording, so a
#: reworded sentence keeps its code and its translation keeps its meaning.
#: The Swedish for every one of these lives in web/messages/sv.json under
#: `engineMessages`, and web/i18n/engine-messages.test.ts fails when a code
#: here has no entry there.
MESSAGES: dict[str, str] = {
    # ---- The dining hall, before any solve ------------------------------
    "LUNCH_HALL_CANNOT_FEED_THE_SCHOOL": (
        "The dining hall cannot feed the school on {day, select, 1 {Monday} 2 {Tuesday} "
        "3 {Wednesday} 4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}}: "
        "{students, plural, one {# student} other {# students}} eating {minutes} minutes each "
        "need {needed} student-minutes, and {seats} seats over {windowStart}-{windowEnd} offer "
        "{offered}. Add seats, widen the lunch window, or shorten the meal."
    ),
    "LUNCH_PLACED_BY_HAND": (
        "The lunch placed by hand for student group {group} on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}} at {start} is one "
        "of the rules that cannot all hold at once. Move it, or remove it and let the solver "
        "place the meal."
    ),
    "LUNCH_PLACEMENT_COLLIDES": (
        "The lunch placed by hand for student group {group} on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}} at {start} lands on "
        "{what, select, locked {a locked lesson} closed {time reserved for the class} "
        "day {a day the class is not at school} other {time the class cannot give up}}. "
        "Move the lunch, or change what it lands on."
    ),
    "LUNCH_PLACEMENT_OFF_GRID": (
        "The lunch placed by hand for student group {group} on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}} starts at {start}, "
        "which does not fit the {slotMinutes}-minute scheduling grid or the school day. "
        "Move it to a time the day holds."
    ),
    "LUNCH_SEATS_CANNOT_STAGGER": (
        "Lunch cannot be staggered within the dining hall's {seats} seats."
    ),
    "LUNCH_GROUP_LARGER_THAN_HALL": (
        "Student group {group} brings {students, plural, one {# student} other {# students}} to "
        "lunch, more than the dining hall's {seats} seats."
    ),

    # ---- Hours against hours -------------------------------------------
    # SchedulerSolver._class_hours_count, for both hours verdicts.
    # `sharingGroups` counts the other groups in the count, classes and
    # teaching groups alike, so the sentence calls them groups. `lunch` is
    # "counted" when the count reads a meal and "none" when the frames and
    # the locks are short alone; an older web build ignores it and says the
    # lunch as it always did.
    "DEMAND_CLIQUE_HOURS_SHORT": (
        "Too many lessons for the hours: student group {group} and the {sharingGroups, plural, "
        "one {# other group} other {# other groups}} sharing its pupils may never overlap, "
        "and between them need {demandMinutes} minutes of lessons a week, but the frame "
        "times{lunch, select, none { and the locked lessons} other {, the locked lessons and "
        "the lunch}} leave at most {capacityMinutes}. Widen the frame{lunch, select, none { or "
        "unlock a lesson in the middle of the day} other {, unlock a lesson in the middle of "
        "the day, or move the lunch window}}."
    ),
    "DEMAND_REQUIREMENTS_EXCEED_WEEK": (
        "Lessons of {requirements, plural, one {# requirement} other {# requirements}} need "
        "{demandMinutes} minutes a week and the week offers {capacityMinutes}."
    ),
    # SchedulerSolver._teacher_hours_verdict: a teacher's lessons against the
    # time their own starts reach, which no rule narrows. `teachers` counts
    # the lines below it, one per teacher, and never names one: the gateway
    # has no name for a teacher to give, so each line names the teacher's
    # requirements in resourceIds instead.
    "DEMAND_TEACHER_HOURS_SHORT": (
        "Too many lessons for {teachers, plural, one {one teacher's hours} other {the hours of # "
        "teachers}}: a teacher gives one lesson at a time, and the lessons named here need more "
        "of the week than the school day, the frame times, the rasts, the margins around the "
        "lessons and the teacher's locked lessons leave them. No rule has to give way; the "
        "hours do. Widen the frame times, shorten the margins, unlock a lesson, or give some "
        "of the lessons to another teacher."
    ),
    # One teacher's requirements, in requirementIds and resourceIds. `days` is
    # how many of the week's `weekDays` their lessons can fall on at all. The
    # margins are the pupils' minutes before and after a lesson and the
    # frame's changeover, which the starts keep inside the school day.
    "DEMAND_TEACHER_LESSONS_EXCEED_ROOM": (
        "One teacher gives the lessons of {requirements, plural, one {# requirement} other {# "
        "requirements}}, and they need {demandMinutes} minutes a week. They can fall on {days, "
        "plural, one {# day} other {# days}} of the week's {weekDays}, and there the school day, "
        "the frame times, the rasts, the margins around the lessons and the teacher's locked "
        "lessons leave them at most {capacityMinutes}."
    ),
    # SchedulerSolver._lesson_gaps_verdict: lessons are taught whole, one in a
    # gap at a time, and the gaps a teacher, a student group or a set of rooms
    # is left with do not take them. `resources` counts the lines below it.
    "DEMAND_LESSONS_EXCEED_GAPS": (
        "Too many lessons for the gaps: a lesson is taught whole, in one stretch, and for "
        "{resources, plural, one {one teacher, student group or set of rooms} other {# "
        "teachers, student groups or sets of rooms}} the gaps that the school day, the frame "
        "times, the rasts, the margins around the lessons, the locked lessons and the lunch "
        "with its sittings leave cannot take the lessons named here. Widen the frame times, "
        "shorten the margins, unlock a lesson, widen the lunch window or a stage's sitting, "
        "or shorten, move or share out some of the lessons."
    ),
    # The lines under it, one per student group, teacher or set of rooms. The
    # lessons counted are those of `shortestMinutes` or more that can fall
    # only on `days` of the week's `weekDays`. `shortOf` says what gave out:
    # "nowhere" when they fit no gap at all (`days` is 0), "lessons" when
    # there are more of them than the gaps take (`fitLessons`), else "minutes",
    # when whole lessons fill at most `capacityMinutes` of them.
    "DEMAND_GROUP_LESSONS_EXCEED_GAPS": (
        "Student group {group} has {lessons, plural, one {# lesson} other {# lessons}} of "
        "{shortestMinutes} minutes or more in {requirements, plural, one {# requirement} "
        "other {# requirements}}, {demandMinutes} minutes in all. {shortOf, select, nowhere "
        "{No gap that the school day, the frame times, the rasts, the margins around the "
        "lessons, the locked lessons and the pupils' lunch leave on the week's {weekDays} "
        "days takes {lessons, plural, one {it} other {any of them}} whole.} lessons {On "
        "{days, plural, one {the one day} other {the # days}} of the week's {weekDays} they "
        "can fall on, the school day, the frame times, the rasts, the margins around the "
        "lessons, the locked lessons and the pupils' lunch leave gaps that take at most "
        "{fitLessons} of them.} other {On {days, plural, one {the one day} other {the # "
        "days}} of the week's {weekDays} they can fall on, the school day, the frame times, "
        "the rasts, the margins around the lessons, the locked lessons and the pupils' lunch "
        "leave gaps that take at most {capacityMinutes} of those minutes in whole lessons.}}"
    ),
    # One teacher's requirements, in requirementIds and resourceIds, and never
    # the teacher: see DEMAND_TEACHER_HOURS_SHORT.
    "DEMAND_TEACHER_LESSONS_EXCEED_GAPS": (
        "One teacher gives {lessons, plural, one {# lesson} other {# lessons}} of "
        "{shortestMinutes} minutes or more in {requirements, plural, one {# requirement} "
        "other {# requirements}}, {demandMinutes} minutes in all. {shortOf, select, nowhere "
        "{No gap that the school day, the frame times, the rasts, the margins around the "
        "lessons, the locked lessons and the pupils' lunch leave on the week's {weekDays} "
        "days takes {lessons, plural, one {it} other {any of them}} whole.} lessons {On "
        "{days, plural, one {the one day} other {the # days}} of the week's {weekDays} they "
        "can fall on, the school day, the frame times, the rasts, the margins around the "
        "lessons, the locked lessons and the pupils' lunch leave gaps that take at most "
        "{fitLessons} of them.} other {On {days, plural, one {the one day} other {the # "
        "days}} of the week's {weekDays} they can fall on, the school day, the frame times, "
        "the rasts, the margins around the lessons, the locked lessons and the pupils' lunch "
        "leave gaps that take at most {capacityMinutes} of those minutes in whole lessons.}}"
    ),
    # The rooms in roomIds: every room the lessons counted may use, each taking
    # one lesson at a time. Their requirements are in requirementIds and in
    # resourceIds, which the page names, as the teacher's line does.
    "DEMAND_ROOM_LESSONS_EXCEED_GAPS": (
        "{rooms, plural, one {The one room these lessons may use takes} other {The # rooms "
        "these lessons may use take}} one lesson at a time, and {lessons, plural, one {there "
        "is # lesson} other {there are # lessons}} of {shortestMinutes} minutes or more to "
        "place in {requirements, plural, one {# requirement} other {# requirements}}, "
        "{demandMinutes} minutes in all. {shortOf, select, nowhere {No gap that the school "
        "day, the frame times, the rasts, the margins around the lessons, the locked lessons "
        "and the pupils' lunch leave on the week's {weekDays} days takes {lessons, plural, "
        "one {it} other {any of them}} whole.} lessons {On {days, plural, one {the one day} "
        "other {the # days}} of the week's {weekDays} they can fall on, the school day, the "
        "frame times, the rasts, the margins around the lessons, the locked lessons and the "
        "pupils' lunch leave gaps that take at most {fitLessons} of them.} other {On {days, "
        "plural, one {the one day} other {the # days}} of the week's {weekDays} they can "
        "fall on, the school day, the frame times, the rasts, the margins around the "
        "lessons, the locked lessons and the pupils' lunch leave gaps that take at most "
        "{capacityMinutes} of those minutes in whole lessons.}}"
    ),
    # The school rules' "Max lessons per day", which applies to every class and
    # teaching group on its own. One line for every group the core holds, the
    # groups in resourceIds, which the gateway names and the page lists.
    # `measured` is what SchedulerSolver._daily_maximum_verdict established:
    # 1, solving the week without the maximum found a timetable, and the groups
    # are the ones it gives more than the maximum on some day; 2, the week is
    # impossible without the maximum too, and the groups named fit their own
    # days without the maximum and not with it; 3, the lunch stage's count
    # (_cliques_short_at_the_maximum): with no meal at all, each class named and
    # the groups that may never overlap with it fit the time the frames and the
    # locks leave them without the maximum and not with it — a count, no week
    # solved either way; 0, nothing could be measured.
    # A timetable that came back with a class over the maximum on a day: only a
    # day with a locked lesson can (_naming_days_over).
    "GROUP_DAILY_MAXIMUM_PASSED_SUMMARY": (
        "{gaveWay, select, 1 {With the locked lessons counted no timetable was found within "
        "{maxPerDay} lessons a day, so the week is laid without them in the count. } other {}}"
        "{count, plural, one {# class day is} other {# class days are}} over the maximum of "
        "{maxPerDay} lessons a day. The locked lessons stay where they are."
    ),
    "GROUP_DAILY_MAXIMUM_UNCOUNTED_SUMMARY": (
        "{count, plural, one {# class day is} other {# class days are}} over the maximum of "
        "{maxPerDay} lessons a day. In a week of more than {limit} lessons to place, the locked "
        "lessons are not counted toward the maximum. They stay where they are."
    ),
    "GROUP_DAILY_MAXIMUM_PASSED_NO_ROOM": (
        "{day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {Day {day}}}: "
        "{count, plural, one {# lesson} other {# lessons}}, {locked} of them locked. "
        "At most {maxPerDay} a day is set, and the group's lessons do not fit within that beside its locked ones."
    ),
    "GROUP_DAILY_MAXIMUM_PASSED": (
        "{day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {Day {day}}}: "
        "{count, plural, one {# lesson} other {# lessons}}, {locked} of them locked. "
        "At most {maxPerDay} a day is set."
    ),
    "GROUP_DAILY_MAXIMUM_CANNOT_BE_KEPT": (
        "The school rules allow at most {maxPerDay, plural, one {# lesson} other {# lessons}} a "
        "day for each class and teaching group. {measured, select, 1 {That maximum is what "
        "makes the week impossible: without it, a timetable exists that keeps every other rule, "
        "and in it the groups named here have more lessons than that on some day.} 2 {That "
        "maximum makes the week impossible on its own: even with the other rules set aside, the "
        "groups named here cannot fit their lessons into the days open to them at that maximum. "
        "The week has other causes too: it stays impossible without the maximum.} 3 {That "
        "maximum makes the week impossible on its own: at that maximum the lessons of each "
        "class named here, together with those of groups that may never overlap with it, do "
        "not fit into the time the frame times and the locked lessons leave them, even with "
        "every other rule set aside. Counted without the maximum they fit; that is a count "
        "and not a timetable.} other {That "
        "maximum is one of the rules that cannot all hold at once for the groups named here; "
        "whether it alone is the difference could not be measured.}} Raise Max lessons per day "
        "under School rules, or free more days for those groups' lessons."
    ),
    # Restid i generatorn (app/solver/travel.py): the walk between two
    # skolområden, which the school's Skolregler ask the generator to keep.
    # One line per party, the teachers or the pupils, naming every teacher, or
    # every group and pair of groups, the core holds, in resourceIds, which
    # the gateway names and the page lists. `stepMinutes` is the timetable's
    # start step: the generator rounds each walk up to whole steps, and a
    # school that wrote ten minutes deserves to be told it was asked for
    # thirty. `measured` is what SchedulerSolver._travel_verdict established,
    # the daily maximum's three answers: 1, the week has a timetable without
    # the walk, and in it these leave less time between two sites than the
    # walk — dropping the walk for them is enough, which is all that timetable
    # proves, so the sentence never says they cannot keep it; 2, the week is
    # impossible without the walk too, and these cannot keep it even with
    # every other rule set aside; 0, nothing settled it either way. The lead
    # sentence states the rule, as the maximum's does, and claims nothing of
    # anyone named.
    "TEACHER_TRAVEL_CANNOT_BE_KEPT": (
        "The school rules ask the generator to keep the travel time between the school's sites "
        "for every teacher with lessons on two sites on one day, rounded up to whole start "
        "steps of {stepMinutes} min. {measured, select, 1 {That travel time is what makes the "
        "week impossible: without it, a timetable exists that keeps every other rule, and in it "
        "the teachers named here have less time than the travel time between two lessons on "
        "different sites.} 2 {That travel time makes the week impossible on its own: even with "
        "the other rules set aside, the lessons of the teachers named here cannot be placed so "
        "that it fits. The week has other causes too: it stays impossible without the travel "
        "time.} other {That travel time is one of the rules that cannot all hold at once for the "
        "teachers named here; whether it alone is the difference could not be measured.}} Let "
        "these teachers' lessons use rooms on one site, shorten the travel time under Rooms, "
        "Sites, or turn it off under School rules."
    ),
    "PUPILS_TRAVEL_CANNOT_BE_KEPT": (
        "The school rules ask the generator to keep the travel time between the school's sites "
        "for pupils with lessons on two sites on one day, after their time to change, rounded "
        "up to whole start steps of {stepMinutes} min. {measured, select, 1 {That travel time "
        "is what makes the week impossible: without it, a timetable exists that keeps every "
        "other rule, and in it the pupils of the groups named here have less time than the "
        "travel time between two lessons on different sites.} 2 {That travel time makes the "
        "week impossible on its own: even with the other rules set aside, the lessons of the "
        "groups named here cannot be placed so that it fits. The week has other causes too: it "
        "stays impossible without the travel time.} other {That travel time is one of the rules "
        "that cannot all hold at once for the groups named here; whether it alone is the "
        "difference could not be measured.}} Let these groups' lessons use rooms on one site, "
        "shorten the travel time under Rooms, Sites, or turn it off under School rules."
    ),
    # A year's least week, counted with its teachers in it (app/solver/week_load.py).
    # The class counts above see only pupils; this one also sees that one
    # teacher on three groups of the same classes makes those groups run one
    # after the other. `grades` is the year ("8") or "any" for entries whose
    # years are unknown. `shared` is "some" when teachers are listed under the
    # sentence and "none" when none could be named, so it points at rows only
    # when there are rows.
    "DEMAND_YEAR_WEEK_SHORT": (
        "The week does not hold {grades, select, any {the classes with unknown years} "
        "other {year {grades}}}: the lessons, the margins between them and the lunch breaks "
        "need at least {demandMinutes} minutes, even if lessons could be cut into pieces, and the "
        "frame times leave {capacityMinutes}. Widen the frame times or take lessons out"
        "{shared, select, none {} other {, and see below for teachers who stand on groups that "
        "would otherwise run together}}."
    ),
    "TEACHER_SHARED_BY_PARALLEL_GROUPS": (
        "One teacher stands on {groups, plural, one {# group} other {# groups}} of "
        "{grades, select, any {the classes with unknown years} other {year {grades}}} that take "
        "pupils from {classes, plural, one {the same class} other {the same classes}}, {minutes} minutes a week in all. A teacher cannot be in two "
        "places, so those groups cannot run at the same time"
        "{classOwn, select, "
        "none {. {classes, plural, "
        "one {The class they share has no lesson of its own left to place, so it is the "
        "teacher's queue and not the class that fills the week.} "
        "other {The classes they share have no lessons of their own left to place, so it is the "
        "teacher's queue and not the classes that fill the week.}} "
        "Give each group a teacher of its own and run them as a parallel block.} "
        "some {. No lesson of a class they share can run while one of the groups does; a class "
        "has at most {classMinutes} minutes of lessons of its own left to place a week. Give each group a "
        "teacher of its own and run them as a parallel block, or let each group take pupils "
        "from fewer classes.} "
        "other {, and every class they share has to sit through them one after the other. "
        "Give each group a teacher of its own and run them as a parallel block, or let each "
        "group take pupils from fewer classes.}}"
    ),
    "LUNCH_BREAK_IS_THE_DIFFERENCE": (
        "Counted without the {lunchMinutes}-minute lunch break, the time these lessons can "
        "take has room for {freeMinutes} minutes of them, enough to hold them, so the lunch "
        "is part of what this count finds short. It is a count and not a timetable, and does "
        "not say the week would fit without the lunch."
    ),

    # ---- The lunch stage: the refusal and the causes it needs -----------
    "LUNCH_HALL_CANNOT_SEAT_CLASSES": (
        "The dining hall's {seats} seats cannot seat the {classes, plural, one {# class} "
        "other {# classes}} named in the lunch causes below ({students, plural, one {# student} "
        "other {# students}}) at the lunch starts their days leave them, in "
        "{lunchMinutes}-minute sittings between {windowStart} and {windowEnd}. Add seats, widen "
        "the lunch window or the sittings, or free the starts a frame, a lock or a constraint "
        "takes away."
    ),
    "LUNCH_NO_PLACEMENT_FOR_CLASSES": (
        "No placement of the lunch breaks works for the {classes, plural, one {# class} "
        "other {# classes}} named in the lunch causes below: their lessons, sittings, frame "
        "times, locked lessons and constraints leave no day that holds both the lessons and the "
        "break. Widen the frame or the lunch window, or unlock a lesson in the middle of the day."
    ),
    "LUNCH_NO_PLACEMENT_SEATS_UNDECIDED": (
        "No placement of the lunch breaks satisfies the lunch window, the sittings, the frame "
        "times, the locked lessons and the dining hall's {seats} seats together for the "
        "{classes, plural, one {# class} other {# classes}} named in the lunch causes below. The "
        "solver ran out of time before it could say whether the seats are the difference."
    ),
    "LUNCH_SEATS_CAP": "The dining hall's {seats} seats are all it holds at one time.",
    "LUNCH_CLASSES_EAT_DAILY": (
        "The classes named here take a lunch break every school day."
    ),
    "LUNCH_CLASSES_FILL_THE_HALL_DAILY": (
        "The classes named here bring their students to the hall every school day."
    ),
    "LUNCH_LESSONS_FILL_THE_DAY": (
        "The lessons of the classes named here fill the day so completely around the break that "
        "few lunch starts are left for it."
    ),
    "LUNCH_LESSONS_FILL_THE_FRAMED_DAY": (
        "The lessons of the classes named here fill their frame time {window} so completely "
        "around the break that few lunch starts are left for it."
    ),
    "LUNCH_STARTS_NARROWED_BY_SITTING_OR_FRAME": (
        "A lunch sitting or a frame time narrows when the classes named here may eat."
    ),
    "LUNCH_STARTS_PLACED_BY_HAND": (
        "The classes named here have a lunch the school placed by hand, and the other "
        "lunches have to fit around it."
    ),
    "LUNCH_STARTS_TAKEN_BY_LOCKED_LESSONS": (
        "Locked lessons take lunch starts away from the classes named here."
    ),
    "LUNCH_STARTS_TAKEN_BY_RESERVATION": (
        "An availability constraint takes lunch starts away from the classes named here."
    ),

    # ---- A lunch a rule leaves nowhere to go ----------------------------
    "LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK": (
        "Locked lessons leave student group {group} no {minutes}-minute lunch break inside "
        "{windowStart}-{windowEnd} on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} "
        "4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}}."
    ),
    "LUNCH_AVAILABILITY_LEAVES_NO_BREAK": (
        "An availability constraint leaves student group {group} no {minutes}-minute lunch break inside "
        "{windowStart}-{windowEnd} on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} "
        "4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}}. Shorten the "
        "constraint, widen the lunch window, or shorten the break."
    ),
    "LUNCH_CAUSES_LEAVE_NO_BREAK": (
        "Together, {causes, select, locked {locked lessons} closed {availability constraints} "
        "declared {the declared lunch sittings} locked_closed {locked lessons and availability constraints} "
        "locked_declared {locked lessons and the declared lunch sittings} "
        "closed_declared {availability constraints and the declared lunch sittings} "
        "locked_closed_declared {locked lessons, availability constraints and the declared lunch sittings} "
        "other {these rules}} leave student group {group} no {minutes}-minute lunch break inside "
        "{windowStart}-{windowEnd} on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} "
        "4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}}."
    ),
    "LUNCH_NO_SERVING_FOR_GROUP": (
        "No lunch sitting leaves student group {group} room for a {minutes}-minute meal on "
        "{day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} "
        "6 {Saturday} 7 {Sunday} other {day {day}}}. Widen the sitting, shorten the break, or "
        "check the stage's frame times."
    ),
    "LUNCH_SERVING_CANNOT_FEED_STAGE": (
        "The {servingStart}-{servingEnd} sitting for years {grades} cannot feed "
        "{students, plural, one {# student} other {# students}} {minutes} minutes each with "
        "{seats} seats. Widen the sitting, add seats, or split the stage across two sittings."
    ),
    "LUNCH_WINDOW_SHORTER_THAN_BREAK": (
        "The lunch window {windowStart}-{windowEnd} is shorter than the {minutes}-minute lunch "
        "break it has to hold."
    ),
    "LUNCH_WINDOW_OFF_GRID": (
        "The lunch window {windowStart}-{windowEnd} and its {minutes}-minute break do not fit "
        "the {slotMinutes}-minute scheduling grid. Use whole multiples of {slotMinutes} minutes."
    ),

    # ---- The teachers' own time -----------------------------------------
    #
    # EVERY ONE OF THESE NAMES THE RULE AND NONE OF THEM NAMES THE TEACHER.
    # The gateway keeps a map for the rule's id and turns it back; the teacher
    # map is discarded on purpose, so a sentence naming a teacher would reach
    # the school as a uuid that resolves to nobody — and a person's name may
    # not enter a stored conflict at all. The rule is also the thing to go and
    # change, which is what a refusal is for.
    "TEACHER_LUNCH_WINDOW_TOO_NARROW": (
        "The teacher working-time rule {rule} guarantees a {minutes}-minute lunch inside "
        "{windowStart}-{windowEnd}, and that window holds "
        "{remaining, plural, one {# minute} other {# minutes}} of the school day. Widen the "
        "window, shorten the lunch, or move it inside the hours the school teaches in."
    ),
    "TEACHER_LUNCH_LEAVES_NO_START": (
        "{causes, select, locked {Locked lessons} closed {Reservations on the teacher} "
        "locked_closed {Locked lessons and reservations on the teacher} other {These rules}} "
        "leave the teacher working-time rule {rule} no {minutes}-minute lunch inside "
        "{windowStart}-{windowEnd} on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} "
        "4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}}. Move a locked "
        "lesson, shorten the reservation, or widen the window."
    ),
    "TEACHER_REST_LONGER_THAN_THE_NIGHT": (
        "The teacher working-time rule {rule} asks for {restMinutes} minutes between the last "
        "lesson of one day and the first of the next, and the longest night this week can give "
        "is {nightMinutes} minutes: the teacher's {lessons, plural, one {# lesson} "
        "other {# lessons}} "
        "cannot all be placed on days that are not next to each other. Shorten the rest, "
        "lengthen the school day, or give this teacher fewer lessons."
    ),
    "TEACHER_LUNCH_HAS_NOWHERE_TO_GO": (
        "The {minutes}-minute lunch the teacher working-time rule {rule} guarantees inside "
        "{windowStart}-{windowEnd} on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} "
        "4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}} is one of the rules "
        "that cannot all hold at once: the teacher's lessons, the locked lessons and the "
        "reservations leave nowhere to put it. Widen the window, shorten the lunch, or free "
        "the middle of that day."
    ),
    "TEACHER_REST_CANNOT_BE_KEPT": (
        "The rest of {restMinutes} minutes that the teacher working-time rule {rule} asks for "
        "after {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} "
        "6 {Saturday} 7 {Sunday} other {day {day}}} is one of the rules that cannot all hold at "
        "once. Shorten the rest, or free the end of that day or the start of the next one."
    ),
    # Lärarens dag: the most minutes of teaching on one day, on the same row as
    # the lunch and the rest and named by it. Every lesson the teacher is on
    # counts, lead or co-teacher, generated or locked, in its own minutes.
    "TEACHER_LESSON_LONGER_THAN_DAILY_CAP": (
        "The teacher working-time rule {rule} allows at most {minutes} minutes of teaching a "
        "day, and one of the teacher's lessons still to place is {lessonMinutes} minutes long on "
        "its own. Raise the cap, or shorten or split the lesson."
    ),
    "TEACHER_DAILY_CAP_TOO_SMALL_FOR_WEEK": (
        "The teacher working-time rule {rule} allows at most {minutes} minutes of teaching a "
        "day, and the teacher has {weekMinutes} minutes of lessons still to place: more than "
        "the {days, plural, one {# school day} other {# school days}} of the week hold at that "
        "cap, once the lessons already locked are counted. Raise the cap, or give this teacher "
        "fewer lessons."
    ),
    "TEACHER_DAILY_CAP_CANNOT_BE_KEPT": (
        "The cap of {minutes} minutes of teaching a day that the teacher working-time rule "
        "{rule} sets is one of the rules that cannot all hold at once on {day, select, "
        "1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} "
        "other {day {day}}}. Raise the cap, or free that day for the teacher's lessons."
    ),
    # Deltid in days, on the POST and not on the work rule: HR data. `limit` is
    # the post's anonymous id, which the gateway keeps a map for. Every code
    # here contains WORK_DAYS, and that is load-bearing: the gateway masks
    # every such sentence on read for a reader without HR read access (its
    # DAYS_BEARING list, and a spec that reads this catalogue's fixture), and
    # stores none of them with the figure in.
    "TEACHER_WORK_DAYS_TOO_FEW_FOR_WEEK": (
        "The teacher's post {limit} allows teaching on at most {days, plural, one {# day} "
        "other {# days}} a week, and the teacher has {weekMinutes} minutes of lessons still to "
        "place: more than that many days can hold, with the hours the school teaches in, the "
        "lessons already locked and any cap on the day. Allow more days on the post, or give "
        "this teacher fewer lessons."
    ),
    "TEACHER_WORK_DAYS_CANNOT_BE_KEPT": (
        "The teacher's post {limit} allows teaching on at most {days, plural, one {# day} "
        "other {# days}} a week, and that limit is one of the rules that cannot all hold at "
        "once. Allow more days on the post, or give this teacher fewer lessons."
    ),
    # Never sent by this engine: the GATEWAY's form of any WORK_DAYS sentence
    # for a reader without HR read access, and the English it stores in place
    # of one, so that no stored run carries the figure. Here because this is
    # the one catalogue the web renders from. The precedent is
    # STAFF_TEACHER_OVER_TARGET_HIDDEN below: the verdict and nothing that
    # gives the post back.
    "TEACHER_WORK_DAYS_HIDDEN": (
        "A teacher's limit on how many days a week they teach is one of the reasons the "
        "timetable could not be made. The limit is shown to the principal, a full administrator "
        "and anyone with HR read access."
    ),
    # ---- Bästa möjliga schema: what gave way ------------------------------
    # Sent by THIS engine under `deviations`, never under `conflicts`: a rule
    # that was broken in a timetable that WAS placed, counted on the timetable
    # that came back (app/solver/relaxation.py). Each sentence says the rule,
    # how far it gave way, and the value the rule would need for this very
    # timetable to hold ("needed") — not a promise that no other timetable
    # keeps it. The names are the refusals' (a rule's or a post's id, a
    # requirement the gateway realises), and the post's sentence carries WORK_DAYS
    # in its code so the gateway masks it for a reader without HR read access,
    # as it masks every sentence that carries a post's days.
    "DEVIATION_TEACHER_DAILY_CAP": (
        "The cap of {minutes} minutes of teaching a day that the teacher working-time rule "
        "{rule} sets gave way on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} "
        "4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}}: the teacher "
        "teaches {taught} minutes, {over} over. This timetable holds with the cap at "
        "{needed} minutes, or with that day's lessons moved to another day."
    ),
    "DEVIATION_TEACHER_WORK_DAYS": (
        "The teacher's post {limit} allows teaching on at most {days, plural, one {# day} "
        "other {# days}} a week, and this timetable has the teacher on {taught}: "
        "{over, plural, one {# day} other {# days}} over. It holds with "
        "{needed, plural, one {# day} other {# days}} on the post, or with the lessons of the "
        "lightest days moved."
    ),
    "DEVIATION_SUBJECT_PER_DAY": (
        "{requirement} has {count, plural, one {# lesson} other {# lessons}} on "
        "{day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} "
        "6 {Saturday} 7 {Sunday} other {day {day}}}, against a limit of {maxPerDay} a day: "
        "{over, plural, one {# lesson} other {# lessons}} over. It holds with the limit at "
        "{needed}, or with one of them on another day."
    ),
    "DEVIATION_SUBJECT_DAYS_APART": (
        "{requirement} has lessons {closest, plural, one {# day} other {# days}} apart where "
        "the rule asks for at least {minDaysBetween} ({pairs, plural, one {# pair of days} "
        "other {# pairs of days}} too close). It holds with the rule at {needed}, or with "
        "those lessons moved apart."
    ),
    "DEVIATION_ROOM_LOCK": (
        "{requirement} has {lessons, plural, one {# lesson} other {# lessons}} of "
        "{of} in a room outside the rooms the subject is locked to. It holds if the lock "
        "is opened for the subject, or if a locked room is free at those times."
    ),
    # Sent by the GATEWAY after a run that worked: a wish the timetable did not
    # keep, which is a note beside a result and never a refusal of one.
    #
    # THE DAY AND NOTHING ELSE. Whose wish it was is the teacher's name, which
    # the gateway puts in the note's resourceNames when the run is read — the
    # way the days sentence is named, and for every reader, since the wish is
    # staff-readable and not HR — and the web draws under the line as it does
    # a conflict's. The work rule's id was a param here once, and no screen
    # resolves one to a person: the line said which wish broke and not whose.
    "TEACHER_FREE_DAY_WISH_NOT_KEPT": (
        "A teacher wishes {day, select, 1 {Mondays} 2 {Tuesdays} 3 {Wednesdays} "
        "4 {Thursdays} 5 {Fridays} 6 {Saturdays} 7 {Sundays} other {day {day}}} free, and "
        "the new timetable gives them lessons that day. A wish is weighed against the rest of "
        "the week and gives way where keeping it would cost more."
    ),
    # Sent by the GATEWAY after a run that worked: a night two of the school's
    # own locked lessons already leave short of a teacher's rest. The week is
    # laid and that night made no shorter (_add_teacher_rest), so it is a note
    # beside a result; the teacher is named in resourceNames, as for a wish.
    "TEACHER_REST_SHORT_BY_LOCKS": (
        "Locked lessons leave a teacher less than the {minutes} minutes of rest their work rule "
        "asks between {day, select, 1 {Monday and Tuesday} 2 {Tuesday and Wednesday} 3 {Wednesday "
        "and Thursday} 4 {Thursday and Friday} other {day {day} and the next}}{weeks, select, ODD "
        "{ in odd weeks} EVEN { in even weeks} other {}}. The week is laid, and that night was not "
        "made shorter."
    ),
    # Sent by the GATEWAY after a run that worked: a teacher the generator did
    # not manage to keep within their limit on teaching in a row (Sammanhängande
    # undervisning, 20261218090000). A note beside a result and never a refusal
    # of one: the generator pays for a lesson whose stretch is not ended in time
    # and refuses no week over it, so this is the sentence that says "tries".
    #
    # `day` is the weekday of the longest stretch the new timetable gives the
    # teacher, `minutes` its length, `max` the limit and `breakMinutes` the free
    # time that ends a stretch.
    #
    # THE LIMIT IS HR DATA, the post's beside the days (TeacherEmployments, not
    # the work rule), so the gateway shows this sentence as it is written here
    # only to a reader with HR-läs: it stores the note with `day` and `minutes`
    # alone, reads `max` and `breakMinutes` back from the post when the run is
    # read, and puts the teacher's name in resourceNames then. Everybody else
    # is shown TEACHER_CONSECUTIVE_TEACHING_HIDDEN below. The engine never
    # says either: both are rendered by the gateway.
    "TEACHER_CONSECUTIVE_TEACHING_NOT_KEPT": (
        "A teacher should teach at most {max} minutes in a row before {breakMinutes} minutes "
        "free, and the new timetable gives them {minutes} minutes in a row on "
        "{day, select, 1 {Mondays} 2 {Tuesdays} 3 {Wednesdays} 4 {Thursdays} 5 {Fridays} "
        "6 {Saturdays} 7 {Sundays} other {day {day}}}. The generator tries to keep the limit "
        "but weighs it against the rest of the week, and gives way where keeping it would cost "
        "more."
    ),
    # The note above for a reader without HR-läs (work-days.ts): no teacher, no
    # weekday, no length and no figure, as TEACHER_WORK_DAYS_HIDDEN is to a
    # days refusal. Two of them say nothing the first did not, so they are one.
    "TEACHER_CONSECUTIVE_TEACHING_HIDDEN": (
        "The new timetable does not keep a teacher's limit on teaching in a row. The generator "
        "tries to keep the limit but weighs it against the rest of the week, and gives way where "
        "keeping it would cost more. Which teacher, which day and how long is shown to the "
        "principal, a full administrator and anyone with HR read access."
    ),
    # Sent by the GATEWAY beside a hand edit of the grundschema that breaks the
    # cap, the days or the limit on teaching in a row (master-lessons.service.ts):
    # warnings, never refusals. The cap is the work rule's; the days and the limit
    # are the post's and HR data, so the figures go to a reader with HR-läs only
    # and everybody else is told the verdict in the _HIDDEN twin.
    # `role` is the edited lesson's lead or its co-teacher, never a name, and
    # `requirement` the edited lesson's own name as the distribution warnings
    # carry it ("Idrott för 7A") — on a block card the member the teacher is
    # on, which is what tells two of the card's teachers apart.
    "TEACHER_DAY_TOO_LONG": (
        "{role, select, CO_TEACHER {The co-teacher} other {The teacher}} of {requirement} "
        "now teaches {minutes} minutes on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} "
        "4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}}, more than the "
        "{cap} minutes a day their working-time rule allows."
    ),
    "TEACHER_CONSECUTIVE_TOO_LONG": (
        "{role, select, CO_TEACHER {The co-teacher} other {The teacher}} of {requirement} "
        "now teaches {minutes} minutes in a row on {day, select, 1 {Monday} 2 {Tuesday} "
        "3 {Wednesday} 4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}}, "
        "more than the {max} minutes in a row their post allows before "
        "{breakMinutes} minutes free."
    ),
    "TEACHER_CONSECUTIVE_TOO_LONG_HIDDEN": (
        "{role, select, CO_TEACHER {The co-teacher} other {The teacher}} of {requirement} "
        "now teaches longer in a row than their post allows. The limit is shown to the "
        "principal, a full administrator and anyone with HR read access."
    ),
    "TEACHER_WEEK_TOO_MANY_DAYS": (
        "{role, select, CO_TEACHER {The co-teacher} other {The teacher}} of {requirement} "
        "now teaches on {days} days a week, more than the {max} their post allows."
    ),
    "TEACHER_WEEK_TOO_MANY_DAYS_HIDDEN": (
        "{role, select, CO_TEACHER {The co-teacher} other {The teacher}} of {requirement} "
        "now teaches on more days a week than their post allows. The days are shown to the "
        "principal, a full administrator and anyone with HR read access."
    ),
    "TEACHER_LUNCH_TAKEN": (
        "{role, select, CO_TEACHER {The co-teacher} other {The teacher}} of {requirement} now "
        "has no {minutes}-minute lunch inside the window of their working-time rule on "
        "{day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} "
        "6 {Saturday} 7 {Sunday} other {day {day}}}."
    ),
    "TEACHER_REST_TOO_SHORT": (
        "{role, select, CO_TEACHER {The co-teacher} other {The teacher}} of {requirement} now "
        "rests less than the {minutes} minutes their working-time rule asks between "
        "{day, select, 1 {Monday and Tuesday} 2 {Tuesday and Wednesday} "
        "3 {Wednesday and Thursday} 4 {Thursday and Friday} other {day {day} and the next}}."
    ),

    # ---- Ämnesfördelning: how a requirement's lessons spread ------------
    #
    # `requirement` is the anonymous id the gateway names "Idrott för 7A", as
    # every sentence about a timplanspost is named. The rule is the subject's
    # or the requirement's own, and the sentences say "the rule" because the
    # engine cannot tell which and the school fixes either in the same dialog.
    "SUBJECT_DISTRIBUTION_WEEK_TOO_SHORT": (
        "{requirement}: {lessons, plural, one {# lesson does} other {# lessons do}} not fit on "
        "the {days, plural, one {# day} other {# days}} it can be taught, with at most "
        "{maxPerDay} a day{minDaysBetween, select, 0 {} 2 { and none on consecutive days} "
        "other { and lesson days at least {minDaysBetween} days apart}}{locked, select, 0 {} "
        "other { ({locked} of them locked)}}. Allow more a day or closer days, or reduce the "
        "lessons per week."
    ),
    "SUBJECT_DISTRIBUTION_PER_DAY": (
        "{requirement} may have at most {maxPerDay, plural, one {# lesson} other {# lessons}} "
        "a day, and that rule is one of those that cannot all hold at once. Allow more a day, "
        "or free a day it can be taught on."
    ),
    "SUBJECT_DISTRIBUTION_DAYS_APART": (
        "{requirement} may not have lessons {minDaysBetween, select, 2 {on consecutive days} "
        "other {on days less than {minDaysBetween} days apart}}, and that rule is one of those "
        "that cannot all hold at once. Allow closer days, or free days it can be taught on."
    ),
    # Sent by the GATEWAY when a hand edit breaks the rule — a warning beside
    # the saved lesson, never a refusal (master-lessons.service.ts). Here for
    # the reason the STAFF_* codes below are: this is the one catalogue the web
    # renders a school's sentences from. `requirement` is already a name there.
    "DISTRIBUTION_TOO_MANY_ON_DAY": (
        "{requirement} now has {count} lessons on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}}, and its distribution rule allows "
        "at most {maxPerDay} a day."
    ),
    "DISTRIBUTION_DAYS_TOO_CLOSE": (
        "{requirement} now has lessons on {firstDay, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {firstDay}}} and {secondDay, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {secondDay}}}, and its distribution rule "
        "{minDaysBetween, select, 2 {allows no consecutive days} other {wants lesson days at "
        "least {minDaysBetween} days apart}}."
    ),
    # Sent by the GATEWAY beside a hand edit of a shared post's lesson (delade
    # lektioner, share-warnings.ts): a warning, never a refusal, here for the
    # reason DISTRIBUTION_* is. `role` says which of the edited lesson's two
    # teachers it is about — the one on it now, or the one a teacher change
    # took it from; never a name, as Lärarens dag's role.
    "SHARE_LESSONS_DIFFER": (
        "{requirement} splits its lessons between teachers, and {role, select, PREVIOUS "
        "{the lesson's previous teacher} other {the lesson's teacher}} now has {lessons} of them "
        "in the timetable where the split gives {share}. Change the lesson's teacher, or the "
        "split in the entry's dialog."
    ),

    # ---- Parallella block: requirements run at the same times -----------
    #
    # `block` is the anonymous id the gateway turns into the block's name
    # ("Språkval åk 7"); `requirement` and `other` are two of its members,
    # named as every timplanspost is ("Tyska för Ty7"). Never a person: a
    # teacher two members share is said to be shared, and nobody is named.
    "BLOCK_MEMBERS_DIFFER": (
        "{block}: {requirement} does not have the same lessons as {other}, and the lessons of a "
        "block are placed at the same times. Give every entry in the block the same lessons per "
        "week and the same lengths."
    ),
    "BLOCK_MEMBERS_SHARE_TEACHER": (
        "{block}: {requirement} and {other} have the same teacher, who cannot teach both at the "
        "same time. Give one of them another teacher, or take it out of the block."
    ),
    "BLOCK_MEMBERS_SHARE_PUPILS": (
        "{block}: {requirement} and {other} share pupils, who cannot be in both at the same "
        "time. Take one of them out of the block, or let each pupil be in only one group of it."
    ),
    "BLOCK_NO_COMMON_START": (
        "{block}: its groups have no time in common at which a {minutes}-minute lesson can "
        "start, with the frame times, breaks and margins of their years. Widen the frame times, "
        "or take an entry out of the block."
    ),
    "BLOCK_CANNOT_BE_PLACED": (
        "{block} cannot have all its lessons at the same times, and that rule is one of those "
        "that cannot all hold at once. Check when its groups, teachers and rooms are free, or "
        "take an entry out of the block."
    ),
    # A proved INFEASIBLE the assumption solve could not explain, measured
    # instead: the same week without its blocks, given the probe's budget.
    # Removing every block made the week solve, so the blocks are what make
    # it impossible — together, which is all this establishes about each one.
    # Restid i generatorn: a proved refusal the explanation named nothing in,
    # solved again without the walk (SchedulerSolver._travel_without_core).
    "TRAVEL_PROBE_SUMMARY": (
        "No timetable satisfies every rule, and the solver could not name which of them collide. "
        "With the travel time between the school's sites dropped a timetable was found in "
        "{seconds} s, so it is the travel time below that makes the week impossible."
    ),
    # Förlagda poster (app/solver/placements.py): a refused week solved once
    # more with every förläggning released. `requirement` and `room` are the
    # payload's ids, named back by the gateway; `day` is the ISO weekday.
    "PLACEMENTS_PROBE_SUMMARY": (
        "No timetable holds every rule with the lessons placed on the timplan where they are. "
        "With {count, plural, one {the placed lesson} other {the # placed lessons}} released a "
        "timetable was found in {seconds} s, so it is {count, plural, one {that placement} other "
        "{those placements}}, below, that the week cannot be laid around. A placed lesson never "
        "gives way: move or remove one on its timplanspost and generate again."
    ),
    "PLACED_LESSON_IN_THE_WAY": (
        "{requirement}, placed on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} "
        "5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}} {start}–{end} in {room}."
    ),
    # Fästa lektioner (app/solver/pins.py): a lesson of a requirement the
    # school laid by hand and the engine holds there, the requirement's own
    # lesson and not a lock. With its room it is named by the line above; this
    # is the same lesson where the engine chooses the room.
    "PLACED_LESSON_IN_THE_WAY_ANY_ROOM": (
        "{requirement}, placed on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} "
        "5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}} {start}–{end}, in a room the "
        "timetable chooses."
    ),
    # Refused before any model is built (pins.verify_pins): what the placed
    # lesson's own post rules out, whatever the rest of the week is.
    "PLACED_LESSON_OUTSIDE_THE_WEEK": (
        "{requirement} is placed on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} "
        "4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}} {start}–{end}, which "
        "is not a time of the week the timetable is laid in: the day is not a school day, or the "
        "time is outside the school day or between the steps of its time grid. Move the placed "
        "lesson."
    ),
    "PLACED_LESSON_OUTSIDE_FRAME": (
        "{requirement} is placed on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} "
        "4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}} {start}–{end}, "
        "outside the frame time of its years. Move the placed lesson or change the frame time."
    ),
    # Its own sentence, as the margins have beside the frames' everywhere
    # else: the frame offers these minutes, and what does not fit is the time
    # round the lesson.
    "PLACED_LESSON_MARGINS_PAST_THE_DAY": (
        "{requirement} is placed on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} "
        "4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}} {start}–{end}, and "
        "from there the minutes its pupils need before and after the lesson, or the margin "
        "between lessons its years have, reach past the school day. Move the placed lesson or "
        "shorten the margins."
    ),
    "PLACED_LESSON_IN_A_RAST": (
        "{requirement} is placed on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} "
        "4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}} {start}–{end}, across "
        "a rast of its years. Move the placed lesson or the rast."
    ),
    "PLACED_LESSON_ROOM_NOT_ALLOWED": (
        "{requirement} is placed on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} "
        "4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}} {start}–{end} in "
        "{room}, a room its lessons may not use: of another type, too small, kept for other "
        "years, or outside the rooms its subject is locked to. Choose another room for the "
        "placed lesson, or leave the room to the timetable."
    ),
    "PLACED_LESSONS_OF_BLOCK_DIFFER": (
        "The block {block} has a lesson placed for some of its entries and not for others, or at "
        "different times: {requirement} and {other}. A block's lessons start together, so place "
        "the same lesson of every entry at one time."
    ),
    # Sent by the GATEWAY before the engine is called (the generate pre-flight
    # in optimization-proxy.service.ts), for the reason BLOCK_PARTLY_LOCKED is:
    # a förläggning is judged with the hand edit's rules there
    # (src/requirement-placements/placement-judge.ts), at every Generera,
    # since the week moves under it after it was saved. `reason` is the rule;
    # `other` the class and subject it meets, `schools` the other schools that
    # hold the time, `resource` what a reservation is on. Never a person.
    "PLACEMENTS_REFUSED_SUMMARY": (
        "{count, plural, one {# placed lesson} other {# placed lessons}} on the timplan can no "
        "longer stand where {count, plural, one {it is} other {they are}} placed, so the week was "
        "not sent. A placed lesson never gives way: move or remove the placement on its "
        "timplanspost."
    ),
    "PLACEMENT_CANNOT_STAND": (
        "{requirement}, placed on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} "
        "5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}} {start}–{end} in {room}: "
        "{reason, select, "
        "TEACHER {the teacher already teaches {other} then} "
        "ROOM {the room is taken by {other} then} "
        "GROUP {the class already has {other} then} "
        "PUPILS {pupils of the class already have {other} then} "
        "AVAILABILITY {the {resource, select, TEACHER {teacher} ROOM {room} other {class}} is "
        "reserved then} "
        "FRAME {it is outside the frame time of the class's stage} "
        "LUNCH {it is on the class's lunch} "
        "GRADE_RULE {the time is closed to the class's årskurs} "
        "OTHER_SCHOOL {the time is held by {schools}} "
        "SCHOOL_DAY {it is outside the week the timetable is laid in, Monday to Friday "
        "08:00–18:00} "
        "OVER_DEMAND {the post has no lesson of that length left once its locked lessons are "
        "counted} "
        "OVER_DEMAND_SHARED {the class already gets this lesson through a shared lesson, "
        "{sharedSubject} with {sharedClass} on {sharedDay, select, 1 {Monday} 2 {Tuesday} "
        "3 {Wednesday} 4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {sharedDay}}} "
        "{sharedStart}–{sharedEnd}{sharedMore, plural, =0 {} one { (and # shared lesson more)} "
        "other { (and # shared lessons more)}}, so the placement can be removed} "
        "other {it cannot stand there}}."
    ),
    # Sent by the GATEWAY too, beside the engine's line that names a placed lesson in the
    # way (PLACED_LESSON_IN_THE_WAY): the cause that line does not say, when the lesson stands
    # closer to another than the ramtid's minutes between two lessons
    # (src/optimization/placed-lessons.ts marginCausesOf). `resource` is whose minutes.
    "PLACED_LESSON_TOO_CLOSE": (
        "{requirement}, placed on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} "
        "5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}} {start}–{end}, is closer than the "
        "minutes between two lessons: {resource, select, TEACHER {the teacher} ROOM {the room} "
        "other {the class}} has less than {minutes} min to {subjectName} with {className} on "
        "{otherDay, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} "
        "6 {Saturday} 7 {Sunday} other {day {otherDay}}} {otherStart}–{otherEnd}. That is why it "
        "is in the way: move the placed lesson."
    ),
    "BLOCK_PROBE_SUMMARY": (
        "No timetable satisfies every rule, and the solver could not name which of them collide. "
        "With the blocks dropped a timetable was found in {seconds} s, so it is the blocks listed "
        "below that cannot all have their lessons at the same times."
    ),
    # Sent by the GATEWAY before the engine is called (the generate pre-flight
    # in optimization-proxy.service.ts): only it knows which locked lesson
    # belongs to which entry, since a locked lesson reaches this engine as a
    # fixed lesson with no requirement id. Here because this is the one
    # catalogue the web renders a school's sentences from.
    "BLOCK_PARTLY_LOCKED_SUMMARY": (
        "{count, plural, one {# block has} other {# blocks have}} lessons locked or placed by "
        "hand while the rest of the block is still to be placed, and a block's lessons are "
        "placed together."
    ),
    "BLOCK_PARTLY_LOCKED": (
        "{block} has {locked, plural, one {# lesson} other {# lessons}} locked or placed by hand "
        "while the rest of it is still to be placed. Unlock the block's lessons and move any moved "
        "by hand back with the block, or lock all of them."
    ),
    # Sent by the GATEWAY too, about a block on another block's times
    # (TeachingBlocks.sameTimesAsBlockId, a term split's spring on its
    # autumn): this engine is sent only the block whose times are taken, and
    # the gateway writes the other's lessons at its times. `block` is the
    # block placed by hand, `other` the one still to place; both are names.
    "BLOCK_SAME_TIMES_PARTLY_LOCKED": (
        "{block} has {locked, plural, one {# lesson} other {# lessons}} locked or placed by hand, "
        "while {other}, which takes the same times in other weeks, still has all of its lessons "
        "to place. Lock the two blocks together, or unlock {block}. Blocks of one entry each have "
        "no block card: select the lessons of both with shift-click and lock them together."
    ),
    # Sent by the GATEWAY, about a block that counts a shared lesson one of its classes sits as
    # an extra group (src/optimization/parallel-blocks.ts): the school does not see it under that
    # class. `other` is the block on the same times, or NONE.
    "BLOCK_PARTLY_LOCKED_BY_SHARED": (
        "{block} has {locked, plural, one {# lesson} other {# lessons}} that Generera keeps while the "
        "rest of the block is still to be placed, among them a shared lesson that {forClass} already "
        "gets: {sharedSubject} with {sharedClass} on {sharedDay, select, 1 {Monday} 2 {Tuesday} "
        "3 {Wednesday} 4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {sharedDay}}} "
        "{sharedStart}–{sharedEnd}{sharedMore, plural, =0 {} one { (and # shared lesson more)} "
        "other { (and # shared lessons more)}}. Take {forClass} out of the shared lesson, lock the "
        "block's other lessons, or take {sharedSubject} for {forClass} out of the block."
        "{other, select, NONE {} other { {block} takes the same times as {other}, which still has "
        "all of its lessons to place.}}"
    ),
    # Refused by the gateway before this engine is called, as a 400 like the
    # block sentences above. `block` takes the times of `other`.
    "BLOCK_SAME_TIMES_DIFFER": (
        "{block} takes the times of {other}, and the two no longer fit together: they need the "
        "same subjects for the same groups (or, for a subject a class's halves take in turn, one entry "
        "on each half), with the same lessons, in weeks that never meet. Make them match again, where "
        "Change lessons on either block changes both, or delete {block} to place its lessons at times "
        "of their own."
    ),
    "BLOCK_SAME_TIMES_TEACHERS": (
        "{block} takes the times of {other}, and has more teachers that {other} does not than the "
        "entries of {other} have room for beside their own. Give the entries of {block} the "
        "teachers of {other}, or take a co-teacher off {other}."
    ),
    # Refused by the gateway (optimization-proxy.service.ts, delade lektioner):
    # two members of one block each split between teachers. The k-th lessons
    # of a block start together, which ties one teacher's lesson to one
    # particular other's; `requirement` and `other` are the two entries.
    "BLOCK_MEMBERS_SPLIT": (
        "{block}: {requirement} and {other} both have their lessons split between teachers, and "
        "the lessons of a block are placed together one by one. Give one of them one teacher "
        "again, or take it out of the block."
    ),
    # Refused by the gateway too (same-times.ts, delade lektioner): a pair of posts either
    # of which has its lessons split between teachers, when the follower's lessons cannot be
    # paired with the leader's. A lesson of the follower is written on a lesson of the leader
    # of the same length; its teacher is held there when the leader has the same teacher on
    # that lesson, and ONE more teacher is held on all the leader's lessons, in the empty
    # co-teacher place. More than that, a co-teacher place that is taken, a teacher who leads
    # another lesson of the leader (the engine refuses a co-teacher who is in a lesson list),
    # or lessons that are not the same lengths, is this refusal. `requirement` is the follower
    # entry's name.
    "BLOCK_SAME_TIMES_SPLIT_LESSONS": (
        "{block} takes the times of {other}, but the lessons of {requirement} cannot be placed on "
        "the lessons of {other}. Each lesson is written on a lesson of {other} of the same length, "
        "and its teacher is held there when that teacher has the same lesson in {other}. One more "
        "teacher can be held, at all of the lessons of {other}, if the co-teacher place of the "
        "entry there is empty and the teacher leads none of its lessons. That does not hold here: "
        "{block} has more than one teacher who is not on the same lesson in {other}, or its one "
        "other teacher has no place there (the co-teacher place is taken, or the teacher leads "
        "another lesson of {other}), or the lessons are not the same lengths. Give the lessons of "
        "{requirement} the same teachers as {other} has on lessons of the same length, except for "
        "one teacher, or delete {block} to place its lessons at times of their own."
    ),
    # Sent by the GATEWAY beside a hand edit that moved one member of a block
    # away from the others (master-lessons.service.ts, block-lessons.ts): a
    # warning, never a refusal. The lesson is the school's from then on, which
    # is why the next generation refuses the block above.
    "BLOCK_SPLIT": (
        "{block} is split: this lesson has left the rest of the block and now counts as placed by "
        "hand. Unless every lesson of the block is locked, the next generation refuses the block "
        "as partly locked. Move it back with the block, or lock all of the block's lessons."
    ),
    # Sent by the GATEWAY beside a hand move in Direkt whose published rows now
    # stand on those of a lesson parked by hand (parked-clashes.ts): a warning,
    # never a refusal. In Utkast the publication asks the same (PUB_PARKED_CLASHES).
    "PARKED_ROWS_MET": (
        "{kind, select, TEACHER {The teacher is} ROOM {The room is} other {Pupils are}} double-booked "
        "with the parked lesson {lesson} on {count, plural, one {# day} other {# days}}, from {date}"
        "{explain, select, no {.} other {. A parked lesson stays in the published calendar, and the "
        "board shows its time as free. Put the parked lesson on a free time, or remove it.}}"
    ),
    # Sent by the GATEWAY beside a hand edit that ended an exemption the lesson
    # carried (Undantag med flit, master-lessons.service.ts): the lesson was given
    # "Lägg ändå" for the stage's ramtid or the class's meal at the time it stood
    # at, and the edit moved it, took off its lock or put it on the tray. A
    # warning, never a refusal; `rules` is FRAME, LUNCH or FRAME,LUNCH.
    # ---- Passes a change left with no teacher ----------------------------
    # Said after a change of a lesson's teacher (master-lessons.service.ts): a
    # decision about the new teacher's absence keeps them off those days.
    "TEACHER_AWAY_PASSES_OPEN": (
        "{count, plural, one {# coming lesson is left without a teacher, because a decision about an "
        "absence says the teacher is away that day. The cover board shows it as Needs cover.} other {# "
        "coming lessons are left without a teacher, because decisions about an absence say the teacher "
        "is away those days. The cover board shows them as Needs cover.}}"
    ),
    "EXEMPTION_ENDED": (
        "The lesson no longer stands against {rules, select, FRAME {the stage's time frame} LUNCH "
        "{the class's lunch} other {the stage's time frame and the class's lunch}} on purpose: the "
        "exemption was for the time it had, and ended when the time, the lock or the tray changed. "
        "Answer Add anyway again if it should stand there."
    ),
    # Sent by the GATEWAY beside a hand edit that takes a class's lunch break of the
    # week as it stands and not of the lessons Generera keeps (lunch-break.ts): the
    # engine would lay the unlocked lessons again, so the edit goes through. A
    # warning, never a refusal; the refusal it would be is LUNCH_LOCKED_LESSONS_LEAVE_NO_BREAK.
    "LUNCH_BREAK_TAKEN": (
        "{noBreak, select, 1 {{className} has no lunch break {day, select, 1 {on Monday} 2 {on "
        "Tuesday} 3 {on Wednesday} 4 {on Thursday} 5 {on Friday} other {on day {day}}}{dated, "
        "select, 1 {{periodMany, select, 1 { from {periodFrom} (in several parts of the year)} "
        "other { during {periodFrom}–{periodTo}}}} other {}}: the lessons of the day{also, select, "
        "closed { and the class's closed hours} declared { and the frame time} served { and the "
        "sittings} closed_declared { and the class's closed hours and the frame time} closed_served "
        "{ and the class's closed hours and the sittings} declared_served { and the frame time and "
        "the sittings} closed_declared_served { and the class's closed hours, the frame time and "
        "the sittings} other {}} leave no {minutes} free minutes between {windowStart} and "
        "{windowEnd}} other {{className} has a lesson on its lunch sitting{dated, select, 1 "
        "{{periodMany, select, 1 { from {periodFrom} (in several parts of the year)} other { during "
        "{periodFrom}–{periodTo}}}} other {}}}}. Generera may move the lessons that are not locked, "
        "but in the week as it stands the class has no break."
    ),
    # Sent by the GATEWAY beside a hand edit that lays a lesson on a rast of the
    # class's years, or brings a day past Max lektioner per dag (day-rules-judge.ts):
    # the board's proposals are refused both and a person's own change is told.
    # Warnings, never refusals.
    "LESSON_ON_RAST": (
        "The lesson lies on a break of {className} {day, select, 1 {on Monday} 2 {on Tuesday} 3 "
        "{on Wednesday} 4 {on Thursday} 5 {on Friday} other {on day {day}}}: {rast} {start}–{end}. "
        "Generera lays no lesson on a break, but a locked lesson stays there."
    ),
    # Sent by the GATEWAY beside a hand edit, a move or a swap that lays a lesson on a
    # förläggning (day-rules-judge.ts, placement-locks.ts rowParams): the board's proposals
    # are refused it and a person's own change is told. A warning, never a refusal.
    "LESSON_ON_PLACEMENT": (
        "{resource, select, TEACHER {The teacher has} ROOM {The room has} PUPILS {Pupils of the "
        "class have} other {The class has}} a placed lesson {near, select, 1 {so close that "
        "changing clothes or the time between lessons does not fit} other {then}}: {subjectName} "
        "with {className}, {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 "
        "{Friday} other {day {day}}} {start}–{end}. Generera refuses as long as a lesson Generera "
        "keeps clashes with a placed one: move one of them."
    ),
    # Sent by the GATEWAY beside a hand edit that leaves a class's day with a
    # lesson after a rast that asks for one before it, and none before it
    # (week-rules-of-a-write.ts). A warning, never a refusal.
    "NO_LESSON_BEFORE_RAST": (
        "{className} has a lesson after the break {rast} {day, select, 1 {on Monday} 2 {on Tuesday} "
        "3 {on Wednesday} 4 {on Thursday} 5 {on Friday} other {on day {day}}} but none before it, "
        "though the break requires one. Generera keeps the requirement when it lays the week."
    ),
    "DAY_CAP_PASSED": (
        "{className} has {count, plural, one {# lesson} other {# lessons}} {day, select, 1 {on "
        "Monday} 2 {on Tuesday} 3 {on Wednesday} 4 {on Thursday} 5 {on Friday} other {on day "
        "{day}}}, more than the school's maximum of {cap} a day."
    ),
    # Sent by the GATEWAY beside a hand edit that leaves a teacher, or the pupils
    # of a lesson, less time between two lessons at different skolområden than
    # the walk between them (master-lessons.service.ts, travel-warnings.ts): a
    # warning, never a refusal. Here for the reason DISTRIBUTION_* is. The
    # generator's own refusal is TEACHER_TRAVEL_CANNOT_BE_KEPT and its pupils'
    # twin above, and a timetable it made never draws this warning: it holds
    # every pair, not only neighbours, and the walk rounded up to its step.
    "TRAVEL_TIME_SHORT": (
        "{party, select, TEACHER {{name}} other {The pupils in {name}}} cannot make it from {from} "
        "to {to}: {gap} min between the lessons, and the walk takes {minutes} min ({other} "
        "{time})."
    ),

    # Sent by the GATEWAY beside a hand edit that gives a lesson a room the generator would
    # not put it in (master-lessons.service.ts, room-warning.ts): a warning, never a
    # refusal, since a hand may choose the room on purpose. One code for each reason
    # `roomAllowed` and the school's LOCK rules give: the kind of room the subject
    # demands, the seats the class needs, the years the room is for, and the rooms the
    # school's own rules name. The generator keeps a lesson that is locked or laid by
    # hand where it stands whatever the room is, and gives a lesson that is its own a
    # room that is allowed; a room kept that is the only one another post can use makes
    # the next run impossible, and the refusal names that post. `requirement` and `room`
    # are names, as in the sentences above; no sentence names a person.
    "ROOM_KIND_MISMATCH": (
        "{requirement} stands in {room}, which is not the kind of room the subject needs "
        "({kind}). "
        "It stays as you put it: Generera does not move a lesson you have laid or locked, "
        "and gives a lesson that is the engine's a room that is allowed. A room that is the "
        "only one another post can use can make the next Generera impossible."
    ),
    "ROOM_TOO_SMALL": (
        "{requirement} stands in {room}, which has {seats, plural, one {# seat} other {# seats}} "
        "for {size, plural, one {# pupil} other {# pupils}}. "
        "It stays as you put it: Generera does not move a lesson you have laid or locked, "
        "and gives a lesson that is the engine's a room that is allowed. A room that is the "
        "only one another post can use can make the next Generera impossible."
    ),
    "ROOM_YEARS_NOT_ALLOWED": (
        "{requirement} stands in {room}, which is for years {roomYears}, and the lesson is for "
        "years {lessonYears}. "
        "It stays as you put it: Generera does not move a lesson you have laid or locked, "
        "and gives a lesson that is the engine's a room that is allowed. A room that is the "
        "only one another post can use can make the next Generera impossible."
    ),
    "ROOM_LOCKED_BY_RULE": (
        "{requirement} stands in {room}, but the school's rules for rooms name other rooms for "
        "this subject and these years. "
        "It stays as you put it: Generera does not move a lesson you have laid or locked, "
        "and gives a lesson that is the engine's a room that is allowed. A room that is the "
        "only one another post can use can make the next Generera impossible."
    ),

    # ---- Placeringsregler (G3) -------------------------------------------
    # The school's own placement rules, named when the week cannot keep one.
    # `requirement` and `room` are ids the gateway realises into names, as in
    # every sentence above; no sentence names a person (a teacher's limit is
    # named by the rule, not the teacher).
    "SUBJECT_EDGE_CANNOT_BE_KEPT": (
        "{requirement}: the school rules keep this subject {edge, select, FIRST {from opening} "
        "other {from closing}} a class's day, and the week cannot hold that for every lesson of "
        "it. Give the class lessons of other subjects to {edge, select, FIRST {start} other "
        "{end}} the day with, allow the subject at the {edge, select, FIRST {start} other "
        "{end}} of the day, or turn the rule to Soft under School rules."
    ),
    "PLACES_CANNOT_BE_KEPT": (
        "The school rules allow {party, select, class {a class} other {a teacher}} at most "
        "{limit, plural, one {# {kind, select, room {kind of room} other {building}}} other "
        "{# {kind, select, room {kinds of room} other {buildings}}}} a day, and the week cannot "
        "keep that for everyone. Raise the limit, turn the rule to Soft under School rules, or "
        "let the lessons use {kind, select, room {fewer kinds of room} other {fewer buildings}}."
    ),
    "SHARED_ROOM_CANNOT_BE_KEPT": (
        "{room} is shared by several groups at once, and the week cannot place its lessons so "
        "that their pupils together fit its seats at every moment. Move a lesson out of the room, "
        "raise its capacity, take the shared mark off the room, or turn the rule to Soft under "
        "School rules."
    ),
    "PLACEMENT_EDGE_DAY_TOO_SHORT": (
        "{requirement} cannot be placed: the school rules keep it {edges, select, both {neither "
        "first nor last} first {from being first} other {from being last}} in a class's day, "
        "which takes at least {needed} lessons that day, and the class has at most {maxPerDay} a "
        "day. Allow more lessons a day, or relax the rule for the subject."
    ),
    "PLACEMENT_EDGE_NO_OTHER_LESSON": (
        "{requirement}: the school rules keep this subject {edge, select, FIRST {from opening} "
        "other {from closing}} a class's day, but every lesson the class has is of subjects that "
        "rule applies to, so one of them would have to {edge, select, FIRST {open} other "
        "{close}} it. Give the class a lesson of another subject, or relax the rule."
    ),
    "PLACEMENT_PLACES_FORCED": (
        "{party, select, class {A class} other {A teacher}} has lessons that can only be in "
        "{places, plural, one {# {kind, select, room {kind of room} other {building}}} other "
        "{# {kind, select, room {kinds of room} other {buildings}}}}, but the school rules allow "
        "at most {limit, plural, one {# {kind, select, room {kind of room} other {building}}} "
        "other {# {kind, select, room {kinds of room} other {buildings}}}} in a day, which takes "
        "{days, plural, one {# day} other {# days}} and the week has "
        "{open, plural, one {# day} other {# days}}. Raise the limit or let the lessons use "
        "other rooms."
    ),
    "SHARED_ROOM_LOCK_OVER_CAPACITY": (
        "A locked lesson in {room} has {pupils, plural, one {# pupil} other {# pupils}}, and the "
        "room seats {capacity}. Move the lesson, raise the room's capacity, or turn the rule off "
        "or to Soft under School rules."
    ),
    "SHARED_ROOM_LOCKS_OVER_CAPACITY": (
        "Locked lessons in {room} put {pupils, plural, one {# pupil} other {# pupils}} in it at "
        "once, and the room seats {capacity}. Move one of the lessons, raise the room's capacity, "
        "or turn the rule off or to Soft under School rules."
    ),

    # ---- The timeout probe ----------------------------------------------
    "PROBE_NOTHING_HELPED": (
        "No timetable was found within {budget} s, and none of the {rules, plural, "
        "one {# rule} other {# rules}} probed made one appear inside {slice} s each. The week may "
        "simply be large; try a longer budget."
    ),
    # Restid i generatorn: the same, where the school keeps the walk. No time
    # per rule, because the walk's probe goes first with the whole probe
    # budget and the other rules get what it leaves; its line gives its own.
    "PROBE_NOTHING_HELPED_WITH_TRAVEL": (
        "No timetable was found within {budget} s, and none of the {rules, plural, "
        "one {# rule} other {# rules}} probed made one appear. The travel time was probed first, "
        "and the other rules only had the time it left. The week may simply be large; try a "
        "longer budget."
    ),
    # The probe found nothing, but the arithmetic before the solve did: a year
    # whose least week is most of its frame time (app/solver/week_load.py).
    # Said instead of "the week may simply be large; try a longer budget",
    # which sends a school to the one thing measured not to be enough: 600 and
    # 1,200 seconds found nothing on a week at 94-98 %.
    "TIGHT_WEEK_TIMEOUT": (
        "No timetable was found within {budget} s. The week of {grades, select, "
        "any {the classes with unknown years} other {year {grades}}} is tight: its "
        "lessons, the margins between them and the lunch breaks need at least {demandMinutes} of "
        "the {capacityMinutes} minutes the frame times leave ({percent} %). A week that tight is "
        "hard to place, and a longer budget may not be enough; free some of it as listed below."
    ),
    "TIGHT_WEEK_LOAD": (
        "{grades, select, any {The classes with unknown years need} other {Year {grades} needs}} "
        "at least {demandMinutes} of the {capacityMinutes} minutes the frame times leave "
        "({percent} %)."
    ),
    # One of the fullest teachers (SchedulerSolver._full_teacher_details): their week against the room their
    # lessons can take. Named by the requirements in requirementIds and resourceIds, as the hours verdict
    # names a teacher, because the gateway has no name for a teacher to give. `fullTeachers` is how many
    # teachers are at or above the threshold, and the rows name only the fullest.
    "TIGHT_TEACHER_LOAD": (
        "One teacher gives the lessons of {requirements, plural, one {# requirement} other {# "
        "requirements}}, and they need at least {demandMinutes} of the {capacityMinutes} minutes "
        "their lessons can take ({percent} %). {fullTeachers, plural, one {That is the one teacher} "
        "other {That is one of the # teachers}} at {threshold} % or more of their time. At least "
        "{freeMinutes, plural, one {# minute} other {# minutes}} less a week would bring them under it."
    ),
    # The week load stopped at its own deadline (SchedulerSolver.WEEK_LOAD_SECONDS) before
    # it had counted every year, so a year without a line above is NOT counted:
    # that is not the same as being under the threshold. Beside a TIMEOUT only
    # (TimeoutReport.weekLoadCut says it too, for a page that reads the report).
    "WEEK_LOAD_NOT_COUNTED": (
        "The count of the week load ran out of its {seconds} s before it had counted every "
        "year. A year with no line here was not counted, which is not the same as being under "
        "{percent} %."
    ),
    "PROBE_ONE_RULE_HELPED": (
        "No timetable was found within {budget} s, but relaxing a single rule made the same week "
        "solve. {rules, plural, one {The rule is listed below} other {The # rules are listed "
        "below}} — a measurement, not a proof."
    ),
    "PROBE_SOLVED_WITHOUT_CHANGEOVER": (
        "With the margin between lessons set to 0, a timetable was found in {seconds} s."
    ),
    "PROBE_SOLVED_WITHOUT_PUPIL_BUFFERS": (
        "With the extra time the pupils need before and after their lessons set to 0, a "
        "timetable was found in {seconds} s."
    ),
    "PROBE_SOLVED_WITHOUT_LESSON_BEFORE_RAST": (
        "With the requirement of a lesson before a break dropped, a timetable was found in "
        "{seconds} s. The breaks themselves were left in place."
    ),
    "PROBE_SOLVED_WITHOUT_RASTS": (
        "With the rasts removed, a timetable was found in {seconds} s."
    ),
    "PROBE_SOLVED_WITHOUT_SERVINGS": (
        "With the lunch sittings per stage removed, so that the whole window was open to every "
        "stage, a timetable was found in {seconds} s."
    ),
    "PROBE_SOLVED_WITHOUT_DINING_SEATS": (
        "With the dining hall's seat limit removed, a timetable was found in {seconds} s."
    ),
    "PROBE_SOLVED_WITHOUT_LUNCH": (
        "With the guaranteed lunch break switched off, a timetable was found in {seconds} s."
    ),
    # Restid i generatorn. The walk is one switch in the Skolregler and its
    # figures one card under Rooms, so a single probe: it says the walk is
    # what the budget ran out on, and both places a school can act on it.
    "PROBE_SOLVED_WITHOUT_TRAVEL": (
        "With the travel time between the school's sites dropped, a timetable was found in "
        "{seconds} s."
    ),
    # Restid i generatorn, a timeout with the walk on whose own probe found
    # nothing either. Only what the probe measured: the rule is on, and a
    # search without it found nothing in its time. Not that the walk is the
    # cause — the review's 2,000-pupil week runs out of time with it off too —
    # and the way to measure that (a run with it off).
    "PROBE_TRAVEL_UNMEASURED": (
        "The travel time between the school's sites is turned on. Searching without it for "
        "{seconds} s did not find a timetable either, so whether it is the difference was not "
        "measured. A run with it turned off under School rules shows that."
    ),
    "PROBE_SOLVED_WITH_OWN_TEACHERS_AND_BLOCK": (
        "With a teacher of its own on each group that shared a teacher with another group of its "
        "year, and the groups that could then run together placed in one parallel block, a "
        "timetable was found in {seconds} s."
    ),
    "PROBE_SOLVED_WITHOUT_DISTRIBUTION": (
        "With the subjects' distribution rules dropped — at most a number of lessons a day, "
        "no consecutive days — a timetable was found in {seconds} s."
    ),
    # Placeringsregler: a rule the school made HARD, dropped for the probe.
    "PROBE_SOLVED_WITHOUT_SUBJECT_EDGES": (
        "Without the rule that keeps subjects from opening or closing a class's day, a "
        "timetable was found in {seconds} s."
    ),
    "PROBE_SOLVED_WITHOUT_PLACE_LIMITS": (
        "Without the limits on different rooms and buildings a day, a timetable was found in "
        "{seconds} s."
    ),
    "PROBE_SOLVED_WITHOUT_SHARED_ROOMS": (
        "Without the rule that the pupils in a shared room fit its seats, a timetable was found "
        "in {seconds} s."
    ),
    "PROBE_SOLVED_WITHOUT_BLOCKS": (
        "With the blocks dropped, so that the lessons of a block could take different times, a "
        "timetable was found in {seconds} s."
    ),
    # Förlagda poster: the week with every förläggning released, its lesson
    # back on its post and free to move (app/solver/placements.py).
    "PROBE_SOLVED_WITH_PLACEMENTS_RELEASED": (
        "With the placed lessons released, so that each could go anywhere its timplanspost "
        "allows, a timetable was found in {seconds} s."
    ),
    # TWO PROBES AND NEVER ONE "teachers' working time", for the reason the
    # lunch above is three: a school cannot switch its teachers' working time
    # off, and being told it could is true and useless. A guaranteed lunch is
    # widened or shortened on one screen; a night's rest is a different number
    # on the same row, and which of the two it is decides what a rektor does
    # next.
    "PROBE_SOLVED_WITHOUT_TEACHER_LUNCH": (
        "With the teachers' own guaranteed lunch switched off, a timetable was found in "
        "{seconds} s."
    ),
    "PROBE_SOLVED_WITHOUT_TEACHER_REST": (
        "With the teachers' own minimum rest between two teaching days switched off, a "
        "timetable was found in {seconds} s."
    ),
    # Two more, and two for the reason above: a cap is a number on the work
    # rule and the days are a number on the post, two screens and two people.
    # The days' probe names no teacher and no figure, so it says that SOME
    # post limits its days, which every reader may know; it is not WORK_DAYS.
    "PROBE_SOLVED_WITHOUT_TEACHER_DAILY_CAP": (
        "With the teachers' cap on minutes of teaching a day switched off, a timetable was "
        "found in {seconds} s."
    ),
    "PROBE_SOLVED_WITHOUT_TEACHER_DAY_LIMITS": (
        "With the posts' limits on how many days a week a teacher teaches switched off, a "
        "timetable was found in {seconds} s."
    ),

    # ---- What CP-SAT itself blames --------------------------------------
    "CONFLICT_CORE_SUMMARY": (
        "No timetable satisfies every rule. Start with the causes listed below: together they are "
        "enough to make the week impossible, but the solver reports a sufficient set rather than "
        "the smallest one, so some of them may carry no blame."
    ),
    "CONFLICT_NO_CORE": (
        "No timetable satisfies every rule, and the solver could not name which of them collide."
    ),
    "CONFLICT_NO_CORE_GUESS": (
        "Total teaching demand likely exceeds available room or teacher time. Review lessons per "
        "week, unavailable windows, and room capacity."
    ),
    "ROOM_NO_ROOM_FOR_REQUIREMENT": (
        "Requirement {requirement} needs a room that holds {groupSize, plural, one {# student} "
        "other {# students}}."
    ),
    "ROOM_NO_ROOM_OF_TYPE_FOR_REQUIREMENT": (
        "Requirement {requirement} needs a room of type {roomType} that holds "
        "{groupSize, plural, one {# student} other {# students}}."
    ),
    "AVAIL_CONSTRAINT_BLOCKS_LESSONS": (
        "A constraint on {kind, select, TEACHER {a teacher} ROOM {room {resource}} "
        "STUDENT_GROUP {class {resource}} other {years {grades}}} "
        "{day, select, 0 {on {date}} 1 {on Mondays} 2 {on Tuesdays} 3 {on Wednesdays} "
        "4 {on Thursdays} 5 {on Fridays} 6 {on Saturdays} 7 {on Sundays} other {on day {day}}} "
        "{start}-{end} blocks lessons that have to be placed."
    ),

    # ---- The payload the engine will not take ----------------------------
    "INPUT_NO_REQUIREMENTS": (
        "The timplan is empty: there is nothing to place. Add at least one row."
    ),
    "INPUT_NO_ROOMS": "No rooms are registered, so no lesson can be given one.",
    # SchedulerSolver._validate_request: every reader of the week keys a
    # requirement by its id, so two rows sharing one are refused rather than
    # read two ways. The gateway never sends one.
    "INPUT_DUPLICATE_REQUIREMENT_ID": (
        "Requirement {requirement} appears more than once in the week sent. Every requirement "
        "needs an id of its own."
    ),
    "INPUT_TOO_MANY_LESSONS": (
        "The week holds {lessons} lessons, more than the {limit} this engine will place in one "
        "run. Split the run, or reduce lessons per week."
    ),
    "INPUT_MODEL_TOO_LARGE": (
        "This week is too large to build: about {variables} model variables against a limit of "
        "{limit}. The usual causes are rooms with many different capacities, constraints that "
        "each touch many lessons, and very high per-teacher lesson loads."
    ),
    "ROOM_MODEL_TOO_LARGE": (
        "There are too many rooms to re-deal in one go: about {variables} model variables "
        "against a limit of {limit}. The model grows with how many lessons may move and how "
        "many rooms each may use. Lock the lessons whose room is settled (a locked lesson "
        "keeps both its time and its room), or give subjects room rules that narrow where "
        "they may go, and try again."
    ),
    "INPUT_LESSON_LENGTH_OFF_GRID": (
        "Requirement {requirement} asks for {minutes}-minute lessons, which do not fit the "
        "{slotMinutes}-minute scheduling grid. Use a whole multiple of {slotMinutes} minutes."
    ),
    "INPUT_LESSON_LONGER_THAN_DAY": (
        "Requirement {requirement} asks for {minutes}-minute lessons, which are longer than the "
        "school day."
    ),
    "INPUT_CONSTRAINT_TIME_OFF_GRID": (
        "The constraint on {kind, select, TEACHER {a teacher} ROOM {room {resource}} "
        "STUDENT_GROUP {class {resource}} other {years {grades}}} runs {start}-{end}, which does "
        "not fit the {slotMinutes}-minute scheduling grid or falls outside the school day."
    ),
    "FRAME_NO_WINDOW_FOR_REQUIREMENT": (
        "The frame times leave no room for requirement {requirement} "
        "({grades, select, any {years unknown} other {years {grades}}}): its {minutes}-minute "
        "lessons need a window, and the widest any day still offers is {remaining} minutes."
    ),
    # Its own code, NOT a second reading of the one above. The frame may be
    # perfectly good and the margin the thing that does not fit: a window exactly
    # as wide as the lesson offers every minute the lesson needs, and the sentence
    # above would tell a school its frame times leave no room for minutes they do
    # offer — sending it to the wrong screen to change the wrong number.
    "MARGIN_NO_WINDOW_FOR_REQUIREMENT": (
        "The time around the lessons of requirement {requirement} "
        "({grades, select, any {years unknown} other {years {grades}}}) leaves them no day to "
        "run on: its {minutes}-minute lessons take {before} minutes before and {after} minutes "
        "after for the pupils, {changeover, select, 0 {with no changeover between lessons} "
        "other {plus {changeover} minutes of changeover between lessons}}, and the widest any "
        "day then leaves for the lesson itself is {remaining} minutes. Shorten the lessons, "
        "shorten those margins, or widen the window they all have to fit inside."
    ),
    # The frame time only where a frame narrows the stage's days (`framed`), for
    # the reason the margins' sentence below gives: without one the rasts cut
    # the configured day, and the frame screen has nothing on it to widen.
    # `framed` arrived after the sentence did, so a refusal stored before it is
    # shown in its own English (web/lib/engine-message.ts), not as a hole.
    "RAST_NO_STRETCH_FOR_REQUIREMENT": (
        "The rasts leave no room for requirement {requirement} "
        "({grades, select, any {years unknown} other {years {grades}}}): its {minutes}-minute "
        "lessons need an unbroken stretch, and the longest any day still offers is {remaining} "
        "minutes. {framed, select, 0 {Shorten a rast, or split the lesson.} "
        "other {Shorten a rast, widen the frame time, or split the lesson.}}"
    ),
    # Its own code for the reason the margins' is: neither sentence above is true
    # of the week. Its window holds the lesson and its margins, and its rasts
    # leave a stretch longer than the lesson; it is the stretch at the day's edge,
    # less the margin that may not run past it, that is too short. Told only of
    # its rasts, a school measures 125 minutes where the sentence says 110.
    #
    # The frame time is offered only where a frame narrows the stage's days
    # (`framed`): the edge the margin meets is the configured day's, which no
    # school row moves, and a school with no frame would be sent to a screen
    # with nothing on it to widen.
    "RAST_MARGIN_NO_STRETCH_FOR_REQUIREMENT": (
        "The rasts and the time around the lessons of requirement {requirement} "
        "({grades, select, any {years unknown} other {years {grades}}}) together leave them no "
        "stretch to run in: its {minutes}-minute lessons take {before} minutes before and "
        "{after} minutes after for the pupils, {changeover, select, 0 {with no changeover "
        "between lessons} other {plus {changeover} minutes of changeover between lessons}}, "
        "none of which may run past the start or end of the day, and the longest stretch the "
        "rasts then leave any day for the lesson itself is {remaining} minutes. "
        "{framed, select, 0 {Shorten the lessons, or shorten those margins or a rast.} "
        "other {Shorten the lessons, shorten those margins or a rast, or widen the frame time.}}"
    ),
    # The builder's backstop (_start_domains), for a domain emptied by a
    # composition no refusal above names. Generic because it has to be: it is
    # only ever said when the specific sentence is missing.
    "LESSON_NO_START_FOR_REQUIREMENT": (
        "The {minutes}-minute lessons of requirement {requirement} "
        "({grades, select, any {years unknown} other {years {grades}}}) have no start left on "
        "any day: the frame times, the rasts and the time around the lessons for the pupils "
        "leave them nowhere to begin. Shorten the lessons, or widen what they have to fit inside."
    ),
    "RAST_DEMANDS_A_LESSON_THAT_CANNOT_FIT": (
        "The break at {rast} on {day, select, 1 {Monday} 2 {Tuesday} 3 {Wednesday} "
        "4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} other {day {day}}} asks for a lesson "
        "before it, and none can fit: {grades, select, any {classes with unknown years} "
        "other {years {grades}}} have {remaining, plural, one {# minute} other {# minutes}} "
        "between {opens} — {bound, select, lunch {the earliest their lunch can end} "
        "closed {what a reservation leaves of it} other {where the stretch opens}} — and that "
        "break, and the lesson of theirs that comes closest to fitting is "
        "{minutes} minutes. They can therefore never be at school after that break, and the "
        "days that are left hold {capacityMinutes} minutes against the {demandMinutes} their "
        "lessons need. Move the break, shorten the meal or widen its window, free the minutes "
        "a reservation holds, or turn the requirement off for that break."
    ),
    "RAST_DEMANDS_MORE_LESSONS_THAN_FIT_BEFORE_IT": (
        "On {witnessDays, plural, one {# day} other {# days}} the first break that asks "
        "{grades, select, any {classes with unknown years} other {years {grades}}} for a lesson "
        "before it, with no locked lesson there already — on {day, select, 1 {Monday} "
        "2 {Tuesday} 3 {Wednesday} 4 {Thursday} 5 {Friday} 6 {Saturday} 7 {Sunday} "
        "other {day {day}}}, the earliest of those days, the break at {rast} — can be answered "
        "by only {lessons, plural, one {# lesson} other {# lessons}} of theirs a week, and a "
        "lesson is taught on one day. So on all but {lessons, plural, one {# of those days} "
        "other {# of those days}} they can never be at school after that break, and the week "
        "then holds at most {capacityMinutes} minutes against the {demandMinutes} their lessons "
        "need. Free a teacher or the minutes a reservation holds before the break, move the "
        "break, or turn the requirement off for that break."
    ),
    "RAST_NO_LESSON_FITS_BEFORE_IT": (
        "The classes named here require a lesson before a break, and their week leaves nowhere "
        "to put one: between the start of their day — or their previous break or lunch — and "
        "that break, no lesson of theirs fits. Move the break, shorten a lesson, or turn the "
        "requirement off for that break."
    ),
    "ROOM_NONE_ELIGIBLE_FOR_REQUIREMENT": (
        "No room fits requirement {requirement} "
        "({grades, select, any {years unknown} other {years {grades}}}): it needs room for "
        "{groupSize, plural, one {# student} other {# students}} and a room of type "
        "{roomType, select, any {any type} other {{roomType}}}."
    ),
    "ROOM_LOCK_LEAVES_NO_ROOM": (
        "A room lock leaves requirement {requirement} "
        "({grades, select, any {years unknown} other {years {grades}}}) nowhere to go: the rooms "
        "it names are too small, of the wrong type, or reserved for other years. Widen the lock, "
        "name another room, or change the room."
    ),
    "ROOM_LOCK_WEEK_TOO_SMALL": (
        "Room locks put {requirements, plural, one {# requirement} other {# requirements}} into "
        "{rooms, plural, one {# room} other {# rooms}} that cannot hold them: they need "
        "{neededMinutes} minutes a week and those rooms offer {offeredMinutes}. Name another "
        "room, or narrow which years the lock applies to."
    ),

    # ---- Delade lokaler och lärare: sent by the GATEWAY, not by this engine --
    # The gateway sends another school's hold on a teacher or a room as the
    # recurring UNAVAILABLE rows a school writes by hand (src/optimization/
    # other-school-holds.ts), and reads the AVAIL_CONSTRAINT_BLOCKS_LESSONS
    # line the engine writes about one of them back as one of these, so the
    # school is told it is the other school and not a reservation of its own.
    # `schools` is the other schools' names; `room` the school's own room,
    # named by the gateway; `travel` is yes when a travel time between the
    # schools widened the teacher's block; the teacher is named when the line
    # is read. Each says "may be one of the reasons": a core that is not
    # minimal names rows that are no cause.
    "OTHER_SCHOOL_TEACHER_BUSY": (
        "A teacher named here also teaches at {schools}: {day, select, 1 {on Mondays} 2 {on Tuesdays} "
        "3 {on Wednesdays} 4 {on Thursdays} 5 {on Fridays} other {on day {day}}} "
        "{start}-{end}{travel, select, yes { (the travel between the schools included)} other {}} "
        "they are there, and that may be one of the reasons the lessons that have to be placed here "
        "do not fit. Give the lessons here another teacher or other times, change the travel time "
        "under Rooms, The huvudman's other schools, or ask {schools} whether that lesson can move."
    ),
    "OTHER_SCHOOL_ROOM_LENT": (
        "Room {room} is lent to {schools} {day, select, 1 {on Mondays} 2 {on Tuesdays} 3 {on "
        "Wednesdays} 4 {on Thursdays} 5 {on Fridays} other {on day {day}}} {start}-{end}, and that "
        "may be one of the reasons the lessons that have to be placed here do not fit. Let the "
        "lessons use another room, or end the loan under Rooms, The huvudman's other schools."
    ),
    "OTHER_SCHOOL_ROOM_BORROWED": (
        "Room {room} is borrowed from {schools} and holds lessons only in the times the approved "
        "loans cover every week of the school year; {day, select, 1 {on Mondays} 2 {on Tuesdays} 3 "
        "{on Wednesdays} 4 {on Thursdays} 5 {on Fridays} other {on day {day}}} {start}-{end} is "
        "outside them, and that may be one of the reasons the lessons that have to be placed do not "
        "fit. Let the lessons use another room, or ask {schools} for more times under Rooms, The "
        "huvudman's other schools."
    ),

    # ---- Tjänstefördelning: sent by the GATEWAY, not by this engine ---------
    # The staffing policy's refusals and warnings (src/staffing/staffing-checks.ts
    # and the generate pre-flight in optimization-proxy.service.ts). They live
    # here anyway because this is THE catalogue: the web renders every sentence
    # a school is refused with from web/messages/*.json under engineMessages, and
    # the parity fixture generated from this dict is what keeps that file whole.
    # A second catalogue for three gateway codes would be two sources for one
    # screen. The staffing proposal's own STAFF_* codes follow below.
    # `role` is the row's lead, its co-teacher or a vikarie, never a name;
    # `grades` is "7", "7–9" or "any", as _grade_span_text writes a span.
    "STAFF_TEACHER_NOT_QUALIFIED": (
        "{role, select, CO_TEACHER {The co-teacher} SUBSTITUTE {The substitute} "
        "other {The teacher}} has no qualification in {subject}"
        "{grades, select, any {} other { for years {grades}}}."
    ),
    "STAFF_TEACHER_OVER_TARGET": (
        "{role, select, CO_TEACHER {The co-teacher} SUBSTITUTE {The substitute} "
        "other {The teacher}} would carry {minutes} minutes a week against a target of "
        "{target} (the limit is {limit} with the {tolerance} % tolerance)."
    ),
    # The same, for a post that changes during the year (gateway migration
    # 20261022120000): judged in the stretch of the year the write takes past
    # its limit, `from` and `to` its dates as yyyy-mm-dd.
    "STAFF_TEACHER_OVER_TARGET_IN_PERIOD": (
        "{role, select, CO_TEACHER {The co-teacher} SUBSTITUTE {The substitute} "
        "other {The teacher}} would carry {minutes} minutes a week against a target of "
        "{target} from {from} to {to} (the limit is {limit} with the {tolerance} % tolerance)."
    ),
    # The same verdict for a reader who may not see how the post changes
    # (Roller i skolan, without HR read access): the stretch's minutes, target
    # and dates would give back the post's level in it, so only the verdict
    # and the school's tolerance go out.
    "STAFF_TEACHER_OVER_TARGET_HIDDEN": (
        "{role, select, CO_TEACHER {The co-teacher} SUBSTITUTE {The substitute} "
        "other {The teacher}} would carry more than the limit, the target with the "
        "{tolerance} % tolerance. The minutes are shown to the principal, a full "
        "administrator and anyone with HR read access."
    ),
    # The ordinance's highest level of a teacher's teaching time per school year
    # (SFS 2026:1487 section 3, in force from 2027-07-01; gateway
    # assignment-scope.ts and staffing-checks.ts overScopeFinding). Hours, the
    # lessons' own time, unweighted: not the target of the question above, which
    # is the school's own measure. `hours` and `limit` are printed as the gateway
    # writes them, whole or with one decimal and a comma.
    "STAFF_TEACHER_OVER_SCOPE": (
        "{role, select, CO_TEACHER {The co-teacher} SUBSTITUTE {The substitute} "
        "other {The teacher}} would get {hours} hours of teaching over the school "
        "year against the ordinance's highest level of {limit} hours "
        "(SFS 2026:1487 section 3)."
    ),
    # The same verdict for a reader without HR read access: the highest level is
    # the ordinance's span times the post, which would give the post back.
    "STAFF_TEACHER_OVER_SCOPE_HIDDEN": (
        "{role, select, CO_TEACHER {The co-teacher} SUBSTITUTE {The substitute} "
        "other {The teacher}} would get more teaching than the ordinance's highest "
        "level for the post (SFS 2026:1487 section 3). The hours are shown to the "
        "principal, a full administrator and anyone with HR read access."
    ),
    # Refused by the GATEWAY before the engine is woken
    # (optimization-proxy.service.ts groupConflictsRefusal): a week whose
    # groupConflicts pass the request's max_length. Here because this is the
    # one catalogue the web renders a school's sentences from.
    "GROUP_CONFLICTS_OVER_ENGINE_LIMIT": (
        "The groups that share pupils make {pairs} pairs, more than the {limit} the timetable "
        "engine takes in one run, so the week was not sent. Fewer groups that share pupils, or "
        "fewer replacing groups, bring the number down."
    ),
    # "Curriculum entry", the English the web's nav uses for a timplanspost.
    "STAFF_UNSTAFFED_REQUIREMENTS": (
        "{count, plural, one {# curriculum entry has} other {# curriculum entries have}} no "
        "teacher, and the school's staffing policy refuses to generate a timetable until every "
        "entry has one. Staff the entries named here, or allow generation without a teacher in "
        "the staffing settings."
    ),

    # ---- The staffing proposal (POST /api/v1/staff) -----------------------
    # Sent by THIS engine, from app/solver/staffing_solver.py. None of them
    # names a person: `subject` is an opaque id the gateway realises to the
    # subject's name, and a teacher reaches the page only as an id in the
    # conflict's own teacherIds, which the page names from its staff list.
    # Minutes are whole minutes, converted from the wire's tenths.
    "STAFF_NO_QUALIFIED_TEACHER_FOR_REQUIREMENT": (
        "{count, plural, one {# curriculum entry} other {# curriculum entries}} in {subject}"
        "{grades, select, any {} other { for years {grades}}} cannot be staffed: no active "
        "teacher holds a qualification that covers {count, plural, one {it} other {them}}. "
        "Record a qualification, or propose without respecting qualifications."
    ),
    # The Fach-Engpass, computed before the model: a lower bound on what stays
    # unstaffed, whatever the search finds.
    "STAFF_CAPACITY_EXHAUSTED_FOR_SUBJECT": (
        "{subject} needs {demandedMinutes, plural, one {# minute} other {# minutes}} a week "
        "across {count, plural, one {# curriculum entry} other {# curriculum entries}}, and the "
        "teachers who may take them have at most "
        "{availableMinutes, plural, one {# minute} other {# minutes}} left below their limits, "
        "so at least {shortMinutes, plural, one {# minute} other {# minutes}} will stay "
        "unstaffed. Raise a target or the tolerance, record more qualifications, or reduce the "
        "subject's time."
    ),
    # The page puts the teacher's name in front of this sentence.
    "STAFF_TEACHER_CAPACITY_ZERO": (
        "Already carries {fixedMinutes, plural, one {# minute} other {# minutes}} a week "
        "against a limit of {limitMinutes}, so no further curriculum entry fits."
    ),
    "STAFF_MODEL_TOO_LARGE": (
        "There are too many possible teacher assignments to weigh in one go: about "
        "{variables} model variables against a limit of {limit}. Keep the entries that are "
        "settled as they are, or record qualifications so that fewer teachers are candidates "
        "for each entry, and try again."
    ),

    # ---- The exam planner (POST /api/v1/plan-exams) ------------------------
    # Sent by THIS engine, from app/solver/exam_solver.py. None of them names a
    # person, a subject or a class: the class reasons carry the class as an
    # opaque `classId` in their params (not used by the English), which the
    # gateway maps back so the page can name it. Each is judged on the final
    # plan: the exam was tried at every one of its times against the exams
    # already placed, and this is the rule that stopped the most of them.
    "EXAM_NO_SLOT": (
        "The exam has no time it can be held at. Widen its window or give it a date."
    ),
    "EXAM_NO_ROOM_SEATS": (
        "{writers, plural, one {# pupil writes} other {# pupils write}} the exam, but the "
        "exam rooms that are free for it seat at most {seats}, even with no other exam in "
        "them. Mark more rooms as exam rooms, or split the exam."
    ),
    "EXAM_NO_INVIGILATORS": (
        "{needed, plural, one {# invigilator is} other {# invigilators are}} needed, but at "
        "most {free} {free, plural, one {teacher is} other {teachers are}} free at the "
        "exam's best time, even with no other exam to watch. Add teachers to the pool or "
        "free some of theirs."
    ),
    "EXAM_CLASS_DAY_CAP": (
        "The class already has {limit, plural, one {# exam} other {# exams}} a day, which is "
        "its limit, on every day the exam could be held."
    ),
    "EXAM_CLASS_WEEK_CAP": (
        "The class already has {limit, plural, one {# exam} other {# exams}} a week, which is "
        "its limit, in every week the exam could be held."
    ),
    "EXAM_CLASS_CLASH": (
        "Another exam for the same class takes every time the exam could be held."
    ),
    "EXAM_ROOMS_TAKEN": (
        "Other exams in the plan hold the exam rooms at every time the exam could be held: "
        "{writers, plural, one {# pupil writes} other {# pupils write}} it, and at best "
        "{seats} seats are free."
    ),
    "EXAM_INVIGILATORS_TAKEN": (
        "Other exams in the plan hold the teachers at every time the exam could be held: "
        "{needed, plural, one {# invigilator is} other {# invigilators are}} needed, and at "
        "best {free} {free, plural, one {teacher is} other {teachers are}} free."
    ),
    "EXAM_NOT_REACHED": (
        "The search ended before it found a place for the exam, although there is a time "
        "nothing else in the plan stops. Plan again, with more time if you can."
    ),
    "EXAM_MODEL_TOO_LARGE": (
        "There are too many possible combinations of exam, room and invigilator to weigh in "
        "one go: about {variables} model variables against a limit of {limit}. Fewer exams, "
        "fewer candidate times per exam or a smaller pool of teachers bring it down."
    ),
    # Laying as many lessons as go (unplaced*.py). No route answers with it yet; the code is what
    # the log is counted by.
    "UNPLACED_RAST_ASKS_LESSON_BEFORE": (
        "Laying as many lessons as go does not keep the requirement of a lesson before a rast."
    ),
}
