"""Nightly, and only a warning (Quality Gates): has Node or Python had a security release since the version a Dockerfile pins? It never fails: main is not red because somebody else released."""

import json
import re
import urllib.request


def node_since(have):
    # This major's rows alone: the list also holds old versions with a suffix that is no number.
    with urllib.request.urlopen("https://nodejs.org/dist/index.json", timeout=30) as response:
        releases = [(tuple(map(int, r["version"][1:].split("."))), r["security"]) for r in json.load(response) if r["version"].startswith(f"v{have[0]}.")]
    return [version for version, security in releases if security and version > have]


def python_since(have):  # The minor takes security fixes only, so every later patch is a security release.
    with urllib.request.urlopen("https://www.python.org/ftp/python/", timeout=30) as response:
        found = re.findall(rf'href="{have[0]}\.{have[1]}\.(\d+)/"', response.read().decode())
    return [(have[0], have[1], int(patch)) for patch in found if int(patch) > have[2]]


for dockerfile, runtime, since in (("Dockerfile", "node", node_since), ("optimization-engine/Dockerfile", "python", python_since)):
    try:
        with open(dockerfile, encoding="utf-8") as file:
            have = tuple(map(int, re.search(rf"^# Pinned \S+ → {runtime} (\d+)\.(\d+)\.(\d+)", file.read(), re.M).groups()))
        later = [".".join(map(str, version)) for version in sorted(since(have))]
    except Exception as error:  # no answer, a moved page, a reworded note: one quiet line
        print(f"{dockerfile}: not checked ({type(error).__name__}: {error})")
        continue
    pinned = f"{runtime} {'.'.join(map(str, have))}"
    print(f"::warning file={dockerfile}::{pinned} is pinned; security releases since: {', '.join(later)}" if later else f"{dockerfile}: {pinned}, no security release since")
