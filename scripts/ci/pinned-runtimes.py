"""Nightly, and only a warning (Quality Gates): has Node or Python had a security release since the version a Dockerfile pins, or is that line's support ending?
It never fails: main is not red because somebody else released. It is silent only when it has looked and found the pinned version in the publisher's own list."""

import datetime
import json
import re
import urllib.request

# The last day the publisher fixes anything (nodejs/Release schedule.json; PEP 664 and PEP 693: "until approximately October 2027" and 2028). A Dockerfile on a new line gets its row here.
SUPPORT_ENDS = {
    ("node", 22): datetime.date(2027, 4, 30),
    ("node", 24): datetime.date(2028, 4, 30),
    ("python", 3, 11): datetime.date(2027, 10, 1),
    ("python", 3, 12): datetime.date(2028, 10, 1),
}
WARN_DAYS = 90


def node_since(have):
    # This major's rows alone: the list also holds old versions with a suffix that is no number.
    with urllib.request.urlopen("https://nodejs.org/dist/index.json", timeout=30) as response:
        releases = [(tuple(map(int, r["version"][1:].split("."))), r["security"]) for r in json.load(response) if r["version"].startswith(f"v{have[0]}.")]
    if have not in [version for version, _ in releases]:
        raise ValueError("the pinned version is not in the publisher's list")
    return [version for version, security in releases if security and version > have], have[:1]


def python_since(have):  # The minor takes security fixes only, so every later patch is a security release.
    with urllib.request.urlopen("https://www.python.org/ftp/python/", timeout=30) as response:
        found = [int(patch) for patch in re.findall(rf'href="{have[0]}\.{have[1]}\.(\d+)/"', response.read().decode())]
    if have[2] not in found:
        raise ValueError("the pinned version is not in the publisher's list")
    return [(have[0], have[1], patch) for patch in found if patch > have[2]], have[:2]


for dockerfile, runtime, since in (("Dockerfile", "node", node_since), ("optimization-engine/Dockerfile", "python", python_since)):
    try:
        with open(dockerfile, encoding="utf-8") as file:
            have = tuple(map(int, re.search(rf"^# Pinned \S+ → {runtime} (\d+)\.(\d+)\.(\d+)", file.read(), re.M).groups()))
        found, line = since(have)
        later = [".".join(map(str, version)) for version in sorted(found)]
        end = SUPPORT_ENDS.get((runtime, *line))
    except Exception as error:  # no answer, a moved page, a reworded note: a check that did not look says so
        print(f"::warning file={dockerfile}::the pinned {runtime} was not checked ({type(error).__name__}: {error})")
        continue
    pinned = f"{runtime} {'.'.join(map(str, have))}"
    print(f"::warning file={dockerfile}::{pinned} is pinned; security releases since: {', '.join(later)}" if later else f"{dockerfile}: {pinned}, no security release since")
    if end is None:
        print(f"::warning file={dockerfile}::no end of support is written for {pinned} (SUPPORT_ENDS in scripts/ci/pinned-runtimes.py)")
    elif (end - datetime.date.today()).days <= WARN_DAYS:
        print(f"::warning file={dockerfile}::{pinned}: its line gets no more security fixes after {end}; move the Dockerfile to a newer one")
