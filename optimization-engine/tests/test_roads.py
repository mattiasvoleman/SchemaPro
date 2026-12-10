"""The roads to a first timetable as corpus weeks (omgång 16, M10): `benchmarks/roads.py`, the `roads` profile of the nightly gate.

A road week is a cliff week with part of it held, in the two ways the product holds lessons for the engine:

  * `hold<G>-<week>` *Håll resten*: the lessons of the requirements of the years up to G are `fixedLessons` (a locked lesson as the gateway sends it, with its room), and the
    post's count falls by them;
  * `ask<K>-<week>` *Fråga motorn*: K lessons of the witness are open places and every other lesson is a `pinnedLessons` entry with its room.

What is held here: the rows are the ones the profile names, in a fixed order and with names that say the road; each splits the week's lessons exactly (held + free is the week's);
the held part is the witness's, so a held lesson is where the witness had it and in the room the engine handed out for the witness; the engine takes each request (no refusal
before the search) and a week with its whole witness held leaves nothing to lay; and a witness that belongs to another week stops the build.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

_BENCH = Path(__file__).resolve().parents[1] / "benchmarks"
if str(_BENCH) not in sys.path:
    sys.path.insert(0, str(_BENCH))

import cliff_weeks as cliff  # noqa: E402
import corpus_measure  # noqa: E402
import roads  # noqa: E402
import school_corpus as corpus  # noqa: E402

SHAPES = roads.road_shapes()


def _lessons_of(week_name: str) -> int:
    return sum(requirement.lessons_per_week for requirement in cliff.week_of(week_name).request.requirements)


def test_the_roads_profile_is_the_road_shapes_in_a_fixed_order_with_names_that_say_the_road() -> None:
    names = [shape.name() for shape in corpus.profile("roads")]
    assert names == [shape.name() for shape in SHAPES]
    assert len(set(names)) == len(names)
    assert {shape.road for shape in SHAPES} == {"hold", "ask"}, "one row for each road the engine is part of"
    for shape in SHAPES:
        assert shape.name() == f"{shape.road}{shape.amount}-{shape.base}"
        assert shape.base in cliff.load_witnesses(), "a road week is built from a witness: no witness, no week"


@pytest.mark.parametrize("shape", SHAPES, ids=lambda shape: shape.name())
def test_a_road_week_splits_the_weeks_lessons_exactly_into_held_and_free(shape: roads.RoadShape) -> None:
    week = shape.build()
    total = _lessons_of(shape.base)
    assert week.facts["corpusVersion"] == corpus.CORPUS_VERSION
    assert week.facts["base"] == shape.base
    if shape.road == "hold":
        held = week.facts["held"]
        free = sum(requirement.lessons_per_week for requirement in week.request.requirements)
        assert held + free == total
        assert free == week.facts["free"] and len(week.request.fixed_lessons) == held and held > 0 and free > 0
        # The post's count falls by what is held: a requirement that is held is out of the request, whole.
        assert all(requirement.pinned_lessons is None for requirement in week.request.requirements)
    else:
        pinned = sum(1 for requirement in week.request.requirements for pin in (requirement.pinned_lessons or []) if pin is not None)
        open_places = sum(1 for requirement in week.request.requirements for pin in (requirement.pinned_lessons or []) if pin is None)
        # A post with nothing held has no pin list at all, so the open places of such a post are not in `pinned_lessons`.
        assert pinned == week.facts["held"]
        assert week.facts["open"] >= open_places
        assert sum(requirement.lessons_per_week for requirement in week.request.requirements) == total
        assert week.request.fixed_lessons == []


@pytest.mark.parametrize("shape", SHAPES, ids=lambda shape: shape.name())
def test_the_held_lessons_are_where_the_witness_has_them_and_in_the_rooms_the_engine_handed_out(shape: roads.RoadShape) -> None:
    week = shape.build()
    _, laid = roads.laid_witness(shape.base)
    where = {(str(row["requirementId"]), row["dayOfWeek"], row["startTime"]): row["roomId"] for row in laid}
    if shape.road == "hold":
        by_group = {}
        for requirement in cliff.week_of(shape.base).request.requirements:
            by_group.setdefault(requirement.student_group_id, []).append(requirement)
        for fixed in week.request.fixed_lessons:
            candidates = [
                str(requirement.id) for requirement in by_group[fixed.student_group_id] if (str(requirement.id), fixed.day_of_week, fixed.start_time) in where
            ]
            assert candidates, f"a held lesson at {fixed.day_of_week} {fixed.start_time} that the witness does not have"
            assert str(fixed.room_id) in {str(where[(candidate, fixed.day_of_week, fixed.start_time)]) for candidate in candidates}
    else:
        for requirement in week.request.requirements:
            for pin in requirement.pinned_lessons or []:
                if pin is not None:
                    assert where[(str(requirement.id), pin.day_of_week, pin.start_time)] == (None if pin.room_id is None else str(pin.room_id))


@pytest.mark.parametrize("shape", SHAPES, ids=lambda shape: shape.name())
def test_the_engine_takes_the_request_with_no_refusal_before_the_search(shape: roads.RoadShape) -> None:
    result = corpus_measure.measure_request(shape.build().request, mode="count", deterministic_budget=0.5, seed=1)
    assert result["status"] != "REFUSED", result["conflictCodes"]
    assert result["status"] != "ERROR", result["conflictCodes"]


#: What each row holds and leaves, from `benchmarks/roads.py --list`. A row that holds another part of the week is another row: the nightly compares the tree with the floor on the SAME
#: week, so nothing else would notice that the week itself moved.
EXPECTED_FACTS = {
    "hold8-n9-g10-m0-s1-e1630": {"held": 138, "free": 69},
    "hold8-n12-g10-m0-s1-e1700": {"held": 180, "free": 90},
    "hold0-n12-g10-m0-s1-e1700": {"held": 136, "free": 134},
    "ask20-n9-g10-m0-s1-e1630": {"held": 187, "open": 20},
    "ask100-n9-g10-m0-s1-e1630": {"held": 107, "open": 100},
}


def test_the_rows_hold_and_leave_exactly_what_their_names_say() -> None:
    assert [shape.name() for shape in SHAPES] == list(EXPECTED_FACTS), "the three holds, then the two questions, in this order"
    for shape in SHAPES:
        week = shape.build()
        for key, value in EXPECTED_FACTS[shape.name()].items():
            assert week.facts[key] == value, f"{shape.name()}: {key}"
        if shape.road == "hold" and shape.amount > 0:
            assert all((requirement.min_grade_level or 0) > shape.amount for requirement in week.request.requirements), "the years up to G are held, whole, and the engine lays the years above"
        if shape.road == "hold" and shape.amount == 0:
            plain = cliff.week_of(shape.base).request.requirements
            assert [requirement.id for requirement in week.request.requirements] == [requirement.id for index, requirement in enumerate(plain) if index % 2 == 1]


def test_a_road_week_is_measured_through_corpus_measure_like_any_week_of_a_profile() -> None:
    """`measure_shape` builds a SchoolShape with the corpus and a road's week with its own `build()`: the nightly's pool calls it for each row."""
    shape = next(shape for shape in SHAPES if shape.road == "ask" and shape.amount == 20)
    row = corpus_measure.measure_shape(shape, mode="count", budget=0.0, deterministic_budget=0.5, seed=1, seeds=1)
    assert row["name"] == shape.name()
    assert row["status"] != "ERROR", row["conflictCodes"]
    assert row["facts"]["road"] == "ask" and row["facts"]["base"] == shape.base


def test_the_witness_is_solved_on_one_worker_so_that_its_rooms_do_not_depend_on_the_machine() -> None:
    request = cliff.week_of(roads.HOLD_WEEKS[0][0]).request
    assert request.search is None
    assert roads._on_one_worker(request).search.workers == 1


def test_a_witness_that_belongs_to_another_week_stops_the_build(monkeypatch: pytest.MonkeyPatch) -> None:
    name = roads.HOLD_WEEKS[0][0]
    witnesses = cliff.load_witnesses()
    monkeypatch.setitem(witnesses, name, {**witnesses[name], "requestDigest": "0" * 64})
    monkeypatch.setattr(cliff, "load_witnesses", lambda: witnesses)
    monkeypatch.setattr(roads, "_ROOMS_CACHE", {})
    with pytest.raises(ValueError, match="requestDigest"):
        roads.laid_witness(name)
