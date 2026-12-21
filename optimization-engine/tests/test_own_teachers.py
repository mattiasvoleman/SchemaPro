"""Where a teacher of their own is needed (app/solver/own_teachers.py, omgång 20 T1): which entries of a tight year share a teacher and which teaching-group entries would need another one."""

from __future__ import annotations

from uuid import uuid4

from app.schemas.schedule import AnonymousRequirement
from app.solver.own_teachers import shared_posts
from tests import test_week_check as wc
from tests import test_week_load as wl

HOME, GROUP_A, GROUP_B, GROUP_C = (uuid4() for _ in range(4))
HOMES = {HOME}


def _entry(group, teacher, *, co=None, split=None) -> AnonymousRequirement:
    row = {
        "id": str(uuid4()), "subjectId": str(uuid4()), "studentGroupId": str(group), "teacherId": str(teacher),
        "lessonsPerWeek": 2, "minutesPerLesson": 40, "studentGroupSize": 20,
    }
    if co is not None:
        row["coTeacherId"] = str(co)
    if split is not None:
        row["lessonTeacherIds"] = [str(t) for t in split]
    return AnonymousRequirement.model_validate(row)


def test_groups_of_one_teacher_all_but_one_need_another() -> None:
    teacher = uuid4()
    entries = [_entry(GROUP_A, teacher), _entry(GROUP_B, teacher), _entry(GROUP_C, teacher)]

    found = shared_posts(entries, HOMES)

    assert [set(ids) for ids in found.teachers] == [{e.id for e in entries}]
    assert len(found.needing) == 2 and set(found.needing) < {e.id for e in entries}


def test_a_teacher_who_also_teaches_a_class_leaves_every_group_needing_one() -> None:
    teacher = uuid4()
    home, a, b = _entry(HOME, teacher), _entry(GROUP_A, teacher), _entry(GROUP_B, teacher)

    found = shared_posts([home, a, b], HOMES)

    assert [set(ids) for ids in found.teachers] == [{home.id, a.id, b.id}]
    assert set(found.needing) == {a.id, b.id}, "the class keeps its teacher and both groups need one"


def test_classes_alone_and_a_group_with_a_teacher_of_its_own_are_not_listed() -> None:
    home_teacher, own = uuid4(), uuid4()
    entries = [_entry(HOME, home_teacher), _entry(HOME, home_teacher), _entry(GROUP_A, own)]

    found = shared_posts(entries, HOMES)

    assert found.teachers == () and found.needing == ()


def test_a_co_teacher_counts_as_a_teacher_of_the_entry_and_a_split_entry_keeps_its_own() -> None:
    teacher, lead, other = uuid4(), uuid4(), uuid4()
    with_co = _entry(GROUP_A, lead, co=teacher)
    plain = _entry(GROUP_B, teacher)
    split = _entry(GROUP_C, other, split=[other, teacher])

    found = shared_posts([with_co, plain, split], HOMES)

    # The split entry keeps its teachers, so both groups that share `teacher` with it need one of their own.
    assert [set(ids) for ids in found.teachers] == [{with_co.id, plain.id, split.id}]
    assert set(found.needing) == {with_co.id, plain.id}


def test_the_week_check_says_it_for_a_tight_year_and_never_a_teacher() -> None:
    payload = wl._year(class_lessons=26)
    answer = wc._checker().check_week(wc._request(payload)).model_dump(mode="json", by_alias=True)

    tight = [year for year in answer["years"] if year["year"] == 8]
    assert tight, answer["verdict"]
    groups = [r["id"] for r in payload["requirements"] if r["studentGroupId"] in wl.GROUPS]
    shared = tight[0]["sharedTeachers"]
    assert [sorted(ids) for ids in shared] == [sorted(groups[:3])]
    assert len(tight[0]["ownTeacherNeeded"]) == 2 and set(tight[0]["ownTeacherNeeded"]) < set(groups[:3])
    assert wl.SHARED_TEACHER not in str(tight[0])
