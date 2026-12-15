"""M13: scripts/bench/first-schedule-free.py, the check's minutes on a week and the widening that asks whether they are enough.

Only the parts that are arithmetic are held here: the row the check is written as, and how a week's frames are moved. The run of Generera on 540 s that `widen` ends in is a
measurement (DEPLOYMENT §35.16), not a test.
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

from tests import test_week_check as tc
from tests import test_week_load as wl

REPO = Path(__file__).resolve().parents[2]


def _module():
    spec = importlib.util.spec_from_file_location("first_schedule_free", REPO / "scripts" / "bench" / "first-schedule-free.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _doc() -> dict:
    """The test week of test_week_check: year 8 at 95 % of its frame, 2,100 of 2,200 minutes."""
    return {"view": "year", "request": json.loads(tc._request(wl._year(class_lessons=27)).model_dump_json(by_alias=True, exclude_none=True))}


def test_a_check_row_says_the_minutes_in_whole_and_as_a_share_of_the_frame() -> None:
    row = _module().check_row("small", _doc())

    assert row["verdict"] == "TIGHT"
    (year,) = row["years"]
    assert (year["demandMinutes"], year["capacityMinutes"], year["percent"]) == (2100, wl.WEEK, 95)
    assert (year["freeMinutes"], year["widenMinutes"], year["shortMinutes"]) == (230, 271, 0)
    # The share that may be said of a week that is not in the repository: minutes as a part of the year's frame.
    assert year["freeShare"] == round(230 / wl.WEEK, 4)
    assert row["teachers"] > 0 and row["fullTeachers"] == 0 and row["fullestTeacherPercent"] is None


def test_the_frames_are_moved_later_for_every_year_and_the_original_is_left_alone() -> None:
    module = _module()
    doc = _doc()
    ends = [frame["endTime"] for frame in doc["request"]["frameTimes"]]

    moved = module.widened(doc, 35)

    assert [frame["endTime"] for frame in doc["request"]["frameTimes"]] == ends
    assert all(after != before for after, before in zip((f["endTime"] for f in moved["request"]["frameTimes"]), ends))
    first = doc["request"]["frameTimes"][0]["endTime"]
    hours, minutes, _ = (int(part) for part in first.split(":"))
    total = hours * 60 + minutes + 35
    assert moved["request"]["frameTimes"][0]["endTime"] == f"{total // 60:02d}:{total % 60:02d}:00"


def test_the_extension_asked_for_a_load_is_rounded_up_to_five_a_day_and_brings_the_week_under_it() -> None:
    module = _module()
    doc = _doc()

    extra, before = module.extension_for(doc, 0.85)
    after = module.check_row("widened", module.widened(doc, extra))

    assert before["verdict"] == "TIGHT"
    # 271 minutes more a week over the five days of the frames, rounded up to a multiple of five a day: 55 minutes a day.
    assert extra % 5 == 0 and extra * 5 >= 271
    assert after["verdict"] == "OK" and after["years"] == []
    # Nothing to widen for a week already under the load asked for.
    assert module.extension_for(doc, 0.99)[0] == 0
