"""Where a teacher of their own is needed (omgång 20, T1): per tight year, the teaching-group entries whose teacher also has another entry, and which of them would need another one for none to share.

WHY. M13 and M14 (DEPLOYMENT §35.16, §35.24) found that the one thing that ever laid the week built on a school's form was a teacher of their own for every teaching-group entry of the tight years.
The school has nothing that says where that is: Kontrollera veckan names only the teachers who stand on groups that could run together (week_load). §35.25 found that sharing inside a year is not
enough to say it: most of the difference is teachers who also stand in another year. This reads the entries and says it; it proves nothing and promises nothing.

WHAT IT COUNTS. An entry's teachers are its lesson teachers and its co-teacher, and two entries share one only if they run in some week together (`weeks`: the entries of each real week). A year's
entries are those whose grades include it. A teaching-group entry is one whose group is no home class (`groups` of the request). Listed are the tight years' teaching-group entries whose teacher has
another entry, in the same year or another. The entries that keep their teachers are every entry outside those (classes, posts split between teachers per lesson, entries of no tight year); every
listed entry is asked, in the order of its id, whether a teacher it has is taken by one that kept it or by an earlier one, and if so it would need one of its own. So a teacher who has only such
group entries keeps one of them, and one who has anything else keeps none.
"""

from __future__ import annotations

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from uuid import UUID

from app.schemas.schedule import AnonymousRequirement
from app.solver.frames import span_of


@dataclass(frozen=True)
class SharedPosts:
    """One year's part of the list, by entry ids and never by a teacher's."""

    #: Per teacher of a listed teaching-group entry: the year's entries that teacher is on (at least one of them listed), the fullest teachers first.
    teachers: tuple[tuple[UUID, ...], ...]
    #: The listed entries of the year that would need a teacher of their own for none of them to share one.
    needing: tuple[UUID, ...]
    #: The entries of `teachers` whose teacher also has an entry outside the year.
    other_year: tuple[UUID, ...]


def _teachers_of(entry: AnonymousRequirement) -> frozenset[UUID]:
    leads = {entry.lesson_teacher(index) for index in range(len(entry.lesson_minutes()))}
    return frozenset(teacher for teacher in (*leads, entry.co_teacher_id) if teacher is not None)


def _in_year(entry: AnonymousRequirement, year: int | None) -> bool:
    span = span_of(entry)
    if year is None:
        return span is None
    return span is not None and span[0] <= year <= span[1]


def shared_posts(
    entries: Sequence[AnonymousRequirement], years: Sequence[int | None], homes: Collection[UUID], weeks: Sequence[Collection[UUID]],
) -> dict[int | None, SharedPosts]:
    """The list for each of the tight `years`, over all `entries`; `homes` are the home classes' ids and `weeks` the entry ids of each real week."""
    ordered = sorted(entries, key=lambda entry: str(entry.id))
    teachers_of = {entry.id: _teachers_of(entry) for entry in ordered}
    by_teacher: dict[UUID, list[UUID]] = {}
    for entry in ordered:
        for teacher in teachers_of[entry.id]:
            by_teacher.setdefault(teacher, []).append(entry.id)
    together: dict[UUID, set[int]] = {entry.id: {n for n, week in enumerate(weeks) if entry.id in week} for entry in ordered}

    def partners(entry_id: UUID) -> set[UUID]:
        """The other entries that share a teacher with it in some week."""
        return {
            other
            for teacher in teachers_of[entry_id]
            for other in by_teacher[teacher]
            if other != entry_id and together[entry_id] & together[other]
        }

    groups = {entry.id for entry in ordered if entry.student_group_id not in homes and teachers_of[entry.id]}
    listed = [
        entry.id
        for entry in ordered
        if entry.id in groups and entry.lesson_teacher_ids is None and any(_in_year(entry, year) for year in years) and partners(entry.id)
    ]
    kept = {entry.id for entry in ordered} - set(listed)
    needing: list[UUID] = []
    for entry_id in listed:
        if partners(entry_id) & kept:
            needing.append(entry_id)
        else:
            kept.add(entry_id)

    by_id = {entry.id: entry for entry in ordered}
    found: dict[int | None, SharedPosts] = {}
    for year in years:
        here = {entry.id for entry in ordered if _in_year(entry, year)}
        chosen = [entry_id for entry_id in listed if entry_id in here]
        shared = {
            tuple(i for i in by_teacher[teacher] if i in here)
            for entry_id in chosen
            for teacher in teachers_of[entry_id]
            if any(other != entry_id and together[entry_id] & together[other] for other in by_teacher[teacher])
        }
        rows = sorted(shared, key=lambda ids: (-len(ids), [str(i) for i in ids]))
        outside = sorted(
            {i for ids in rows for i in ids if any(not _in_year(by_id[other], year) for other in partners(i))}, key=str,
        )
        found[year] = SharedPosts(teachers=tuple(rows), needing=tuple(i for i in needing if i in here), other_year=tuple(outside))
    return found
