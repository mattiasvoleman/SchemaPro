"""Every package the engine's image installs is pinned in requirements.txt, those the named ones bring with them too.

Railway builds the image anew on every merge: a package without a pin there is the newest PyPI holds that minute, which nobody has tested. The set is read from the packages
installed here, which CI installs from the same file on the same Python (src/engine-image.spec.ts holds the two to each other).
"""

from importlib import metadata
from pathlib import Path

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

REQUIREMENTS = Path(__file__).resolve().parents[1] / "requirements.txt"


def _named() -> list[Requirement]:
    lines = (line.split("#", 1)[0].strip() for line in REQUIREMENTS.read_text(encoding="utf-8").splitlines())
    return [Requirement(line) for line in lines if line]


def _brought_by(requirement: Requirement) -> list[Requirement]:
    extras = requirement.extras or {""}
    brought = (Requirement(text) for text in metadata.requires(requirement.name) or [])
    return [one for one in brought if one.marker is None or any(one.marker.evaluate({"extra": extra}) for extra in extras)]


def test_every_line_is_one_exact_version():
    # No condition either: pip skips a line whose marker does not hold, and the image then takes the newest.
    loose = [str(one) for one in _named() if [clause.operator for clause in one.specifier] != ["=="] or "*" in str(one.specifier) or one.marker is not None]
    assert loose == []


def test_no_package_is_named_twice():
    names = [canonicalize_name(one.name) for one in _named()]
    assert sorted(names) == sorted(set(names))


def test_every_package_brought_along_is_pinned_to_a_version_its_bringer_takes():
    pins = {canonicalize_name(one.name): next(iter(one.specifier)).version for one in _named()}
    missing: set[str] = set()
    refused: set[str] = set()
    seen: set[tuple[str, frozenset[str]]] = set()
    waiting = _named()
    while waiting:
        requirement = waiting.pop()
        name = canonicalize_name(requirement.name)
        if (name, frozenset(requirement.extras)) in seen:
            continue
        seen.add((name, frozenset(requirement.extras)))
        for one in _brought_by(requirement):
            pin = pins.get(canonicalize_name(one.name))
            if pin is None:
                missing.add(f"{one.name} (from {requirement.name})")
            elif not one.specifier.contains(pin, prereleases=True):
                refused.add(f"{one} (from {requirement.name}), pinned to {pin}")
            waiting.append(one)
    assert missing == set()
    assert refused == set()
    # The walk went somewhere: numpy is two steps away from the file's first part.
    assert "numpy" in {name for name, _ in seen}
