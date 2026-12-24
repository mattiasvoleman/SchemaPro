"""Where a teacher of their own is needed (app/solver/own_teachers.py, omgång 20 T1): per tight year, the teaching-group entries whose teacher has another entry, and which would need another one."""

from __future__ import annotations

from uuid import uuid4

from app.schemas.schedule import AnonymousRequirement
from app.solver.own_teachers import shared_posts
from tests import test_week_check as wc
from tests import test_week_load as wl

HOME, GROUP_A, GROUP_B, GROUP_C, HOME_7, GROUP_7 = (uuid4() for _ in range(6))
HOMES = {HOME, HOME_7}


def _entry(group, teacher, *, grade=8, co=None, split=None) -> AnonymousRequirement:
    row = {
        "id": str(uuid4()), "subjectId": str(uuid4()), "studentGroupId": str(group), "teacherId": str(teacher),
        "lessonsPerWeek": 2, "minutesPerLesson": 40, "studentGroupSize": 20, "minGradeLevel": grade, "maxGradeLevel": grade,
    }
    if co is not None:
        row["coTeacherId"] = str(co)
    if split is not None:
        row["lessonTeacherIds"] = [str(t) for t in split]
    return AnonymousRequirement.model_validate(row)


def _found(entries, years=(8,), weeks=None):
    return shared_posts(entries, list(years), HOMES, weeks if weeks is not None else [{e.id for e in entries}])


def test_groups_of_one_teacher_alone_all_but_one_need_another() -> None:
    teacher = uuid4()
    entries = [_entry(GROUP_A, teacher), _entry(GROUP_B, teacher), _entry(GROUP_C, teacher)]

    found = _found(entries)[8]

    assert [set(ids) for ids in found.teachers] == [{e.id for e in entries}]
    assert len(found.needing) == 2 and set(found.needing) < {e.id for e in entries}
    assert found.other_year == ()


def test_a_teacher_who_also_teaches_a_class_leaves_every_group_needing_one() -> None:
    teacher = uuid4()
    home, a, b = _entry(HOME, teacher), _entry(GROUP_A, teacher), _entry(GROUP_B, teacher)

    found = _found([home, a, b])[8]

    assert [set(ids) for ids in found.teachers] == [{home.id, a.id, b.id}]
    assert set(found.needing) == {a.id, b.id}, "the class keeps its teacher and both groups need one"


def test_a_group_whose_teacher_also_has_an_entry_in_another_year_is_listed_with_that_reason() -> None:
    teacher = uuid4()
    group, lower = _entry(GROUP_A, teacher), _entry(HOME_7, teacher, grade=7)

    found = _found([group, lower])[8]

    assert found.teachers == ((group.id,),), "the year's entries only"
    assert found.needing == (group.id,) and found.other_year == (group.id,)


def test_a_teacher_of_group_entries_in_two_tight_years_keeps_one_of_them() -> None:
    teacher = uuid4()
    eight, seven = _entry(GROUP_A, teacher), _entry(GROUP_7, teacher, grade=7)

    found = _found([eight, seven], years=(8, 7))

    assert len(found[8].needing) + len(found[7].needing) == 1
    assert found[8].other_year == (eight.id,) and found[7].other_year == (seven.id,)


def test_entries_that_never_run_in_one_week_share_nobody() -> None:
    teacher = uuid4()
    autumn, spring = _entry(GROUP_A, teacher), _entry(GROUP_B, teacher)

    found = _found([autumn, spring], weeks=[{autumn.id}, {spring.id}])[8]

    assert found.teachers == () and found.needing == ()


def test_classes_alone_and_a_group_with_a_teacher_of_its_own_are_not_listed() -> None:
    home_teacher, own = uuid4(), uuid4()
    entries = [_entry(HOME, home_teacher), _entry(HOME, home_teacher), _entry(GROUP_A, own)]

    found = _found(entries)[8]

    assert found.teachers == () and found.needing == ()


def test_a_co_teacher_counts_as_a_teacher_of_the_entry_and_a_split_entry_keeps_its_own() -> None:
    teacher, lead, other = uuid4(), uuid4(), uuid4()
    with_co = _entry(GROUP_A, lead, co=teacher)
    plain = _entry(GROUP_B, teacher)
    split = _entry(GROUP_C, other, split=[other, teacher])

    found = _found([with_co, plain, split])[8]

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
    assert tight[0]["sharedAcrossYears"] == []
    assert wl.SHARED_TEACHER not in str(tight[0])


def test_the_fewest_need_another_whatever_order_the_entries_come_in() -> None:
    teacher = uuid4()
    every, odd, even = _entry(GROUP_A, teacher), _entry(GROUP_B, teacher), _entry(GROUP_C, teacher)
    weeks = [{every.id, odd.id}, {every.id, even.id}]

    for entries in ([every, odd, even], [odd, even, every], [even, every, odd]):
        found = _found(entries, weeks=weeks)[8]
        assert found.needing == (every.id,), "the odd and the even one never meet, so both keep the teacher"


def test_a_post_that_runs_in_no_week_with_another_of_the_year_is_not_said_to_share_in_it() -> None:
    teacher = uuid4()
    odd, even = _entry(GROUP_A, teacher), _entry(GROUP_B, teacher)
    lower = _entry(HOME_7, teacher, grade=7)

    found = _found([odd, even, lower], weeks=[{odd.id, lower.id}, {even.id}])[8]

    assert found.teachers == ((odd.id,),) and found.same_year == () and found.other_year == (odd.id,)


def test_an_entry_for_several_years_counts_in_every_year_of_its_span() -> None:
    teacher = uuid4()
    spanning = _entry(GROUP_A, teacher).model_copy(update={"min_grade_level": 7, "max_grade_level": 9})
    eight = _entry(GROUP_B, teacher)

    found = _found([spanning, eight], years=(8, 9))

    assert [set(ids) for ids in found[8].teachers] == [{spanning.id, eight.id}]
    assert found[9].teachers == ((spanning.id,),), "the span's last year too, where it is the only one of that year"


def test_the_other_year_is_said_when_any_partner_is_outside_the_year_and_not_only_when_all_are() -> None:
    teacher = uuid4()
    a, b, lower = _entry(GROUP_A, teacher), _entry(GROUP_B, teacher), _entry(HOME_7, teacher, grade=7)

    found = _found([a, b, lower])[8]

    assert set(found.other_year) == {a.id, b.id} and set(found.same_year) == {a.id, b.id}


def test_the_week_check_reads_every_real_week_and_not_only_the_first() -> None:
    # The shared teacher's three groups run in odd weeks, in even weeks and in every week: the first two meet only the third, each in weeks of its own.
    payload = wl._year(class_lessons=27, parity={0: "ODD_WEEKS", 1: "EVEN_WEEKS"})
    answer = wc._checker().check_week(wc._request(payload)).model_dump(mode="json", by_alias=True)

    tight = [year for year in answer["years"] if year["year"] == 8]
    assert tight, answer["verdict"]
    groups = [r["id"] for r in payload["requirements"] if r["studentGroupId"] in wl.GROUPS]
    assert [sorted(ids) for ids in tight[0]["sharedTeachers"]] == [sorted(groups[:3])]
    assert tight[0]["ownTeacherNeeded"] == [groups[2]], "the odd and the even group never meet, so both keep the teacher"
