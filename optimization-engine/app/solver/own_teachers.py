"""Where a teacher of their own is needed (omgång 20, T1): for one year's timetable entries, who shares a teacher, and which teaching-group entries would need another one for none of them to.

WHY. M13 and M14 (DEPLOYMENT §35.16, §35.24) found that the one thing that ever laid the week built on a school's form was a teacher of their own for every teaching-group entry of the tight years. The
school has nothing that says where that is: Kontrollera veckan names only the teachers who stand on groups that could run together (week_load), and a teacher who stands on two entries of a year for any
other reason is as much one person. This reads the year's entries and says it; it proves nothing and promises nothing.

WHAT IT COUNTS. An entry's teachers are its lesson teachers and its co-teacher. A teaching-group entry is one whose group is no home class (`groups` of the request). The entries that keep their teachers
are the classes' and the ones split between teachers per lesson (their lessons are dealt to named people); every other teaching-group entry is asked, in the order of its id, whether a teacher it has is
taken by one that kept it or by an earlier one, and if so it would need one of its own. For single-teacher entries that is, per teacher: all of their group entries if they also teach a class's or a split
entry of the year, else all but one.
"""

from __future__ import annotations

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from uuid import UUID

from app.schemas.schedule import AnonymousRequirement


@dataclass(frozen=True)
class SharedPosts:
    """One year's shared teachers, by entry ids and never by a teacher's."""

    #: Per teacher who stands on two or more of the year's entries, at least one of them a teaching group's: those entries, the fullest teachers first.
    teachers: tuple[tuple[UUID, ...], ...]
    #: The teaching-group entries that would need a teacher of their own for none of them to share one.
    needing: tuple[UUID, ...]


def _teachers_of(entry: AnonymousRequirement) -> frozenset[UUID]:
    leads = {entry.lesson_teacher(index) for index in range(len(entry.lesson_minutes()))}
    return frozenset(teacher for teacher in (*leads, entry.co_teacher_id) if teacher is not None)


def shared_posts(entries: Sequence[AnonymousRequirement], homes: Collection[UUID]) -> SharedPosts:
    """The shared teachers among one year's `entries`; `homes` are the home classes' ids."""
    ordered = sorted(entries, key=lambda entry: str(entry.id))
    teachers_of = {entry.id: _teachers_of(entry) for entry in ordered}
    by_teacher: dict[UUID, list[UUID]] = {}
    for entry in ordered:
        for teacher in teachers_of[entry.id]:
            by_teacher.setdefault(teacher, []).append(entry.id)
    groups = {entry.id for entry in ordered if entry.student_group_id not in homes}
    shared = [tuple(ids) for ids in by_teacher.values() if len(ids) >= 2 and any(i in groups for i in ids)]
    shared.sort(key=lambda ids: (-len(ids), [str(i) for i in ids]))

    movable = [entry for entry in ordered if entry.id in groups and entry.lesson_teacher_ids is None and teachers_of[entry.id]]
    moving = {entry.id for entry in movable}
    taken: set[UUID] = set()
    for entry in ordered:
        if entry.id not in moving:
            taken |= teachers_of[entry.id]
    needing: list[UUID] = []
    for entry in movable:
        if teachers_of[entry.id] & taken:
            needing.append(entry.id)
        else:
            taken |= teachers_of[entry.id]
    return SharedPosts(teachers=tuple(shared), needing=tuple(needing))
