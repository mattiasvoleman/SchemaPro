#!/usr/bin/env python3
"""A week built on the form of one real school, read from a file that stays outside the repository (omgång 17, M11).

    ENGINE_ROOT=<tree>/optimization-engine <venv>/bin/python benchmarks/form_week.py <form file> <out directory> [--name NAME] [--seed N]

THE RULE (omgång 17, decision 1). The school's form is read as aggregates by the coordinator, never as names or ids, and it is kept in a private folder. It
never enters this repository: not its figures, not a week built exactly on them, not a commit text or a pull request text. This file therefore carries no figure
of any school. It reads the form from a path it refuses to read if the path is inside the repository, and it writes the week to a directory it refuses to write to
if that is inside the repository. What it prints (counts and distances) is for the private note beside the form, and is not to be copied out of it.

WHAT THE FORM IS. The rows of the coordinator's query q3 (`school | part | a | b | c | count | sum | min | max`): classes per year with their pupils, the posts of a
class and of a group per year and subject (minutes a week, subjects numbered and given as a general code), how many classes a group draws its pupils from, half
groups, blocks, how many posts a teacher has and how many parallel groups, posts that run one term or every other week, rooms per type, frames and the lengths of
lessons. `school_corpus.py` builds a week from a few numbers (the same classes in every year, groups by a rule); this builds one from a distribution for each year,
so a school whose years differ (few classes in the lower years, many in the upper, half groups in some, a block of two halves in others) is the school it is.

WHAT IT BUILDS, AND WHAT IT GUESSES. The form says how many and how long, never which; the rest is chosen here, by a seeded generator, so the same form and seed give the
same week byte for byte (but for the engine's first check, which is asked with a second to spare: on a machine so loaded that it answers differently, the swaps differ):

  * pupils: the classes' sizes are the form's; a group's pupils are drawn from the year's classes with a `mixing` tuned per year until the mean number of classes a
    group draws from is the form's (`_order_pupils` of the corpus). Language groups ("M2") are always drawn from the whole year; a subject with twice as many groups as
    the year has classes is the halves of the classes, and shares the halves with every other such subject (a half is a group of its own, as in the register).
  * lessons: a post's minutes a week are the form's; they are cut into lessons of one length the school uses (the form's length table), exactly when it can be, and
    otherwise to the nearest multiple of five (the drift is written in the assumptions).
  * terms: the half-group posts run one term each, a half in the autumn when another subject's half is in the spring (the rotation of a class's two halves), and the
    posts of the other term subjects take the rest of the form's count; posts every other week are posts of the length the form says.
  * blocks: two subjects that rotate a class's halves are two blocks of two posts a class (one a term); a third subject is a block of one.
  * teachers: how many posts each has is the form's table, and which posts is searched (a few hundred seeded tries) for the number of teachers who stand on parallel
    groups that the form says; two posts of one block never have one teacher.
  * a week the engine proves impossible at once is not a week of the form: the engine's own first check (the minutes a year's lessons, margins and lunch need against the
    minutes its frame has, and the teachers who stand on groups that would otherwise run together) is asked of each arrangement of the teachers, and the posts are swapped
    between teachers until it no longer says so, or `--steps` swaps (400) are used. A week that the check still refuses then is NOT written (the exit is 1) unless
    `--allow-gap` says it may be; the gap it leaves is in the document (`engineGap`) and its assumptions.
  * rooms: the form's, by type; the types the form gives no name get the specialist types by size. A subject keeps its specialist room type only where the rooms of that
    type can hold its minutes (a type with one room cannot hold a subject of forty hours).
  * not copied: lunch (the corpus's production lunch), teachers' unavailability (none), a post that belongs to no year, the language blocks and the blocks' "same
    times as" links.

Everything it does not know is written in the document's `assumptions`, which stays in the private folder.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import re
import sys
import uuid
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from itertools import combinations
from pathlib import Path

ENGINE_ROOT = Path(os.environ.get("ENGINE_ROOT") or Path(__file__).resolve().parent.parent).resolve()
sys.path.insert(0, str(ENGINE_ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))
os.environ.setdefault("API_KEY", "benchmark-key-0000000000000000000000")
os.environ.setdefault("ALLOWED_ORIGINS", "http://localhost")

import school_corpus as corpus  # noqa: E402
from app.config import Settings  # noqa: E402
from app.schemas.schedule import OptimizeScheduleRequest  # noqa: E402
from app.solver.scheduler_solver import SchedulerSolver  # noqa: E402

REPOSITORY = Path(__file__).resolve().parents[2]

#: The corpus's namespace is the corpus's: a week built here has its own, so that its ids can never be a corpus week's.
_NS = uuid.UUID("0b7f3c2e-6a51-4d7a-9c0e-3f1d8a2b5e44")

#: The specialist room type each subject code asks for, as the corpus does (`school_corpus.SUBJECTS`).
ROOM_OF = {code: room for code, _lessons, _minutes, room in corpus.SUBJECTS if room is not None}
#: The form's subject codes that are not the corpus's.
CODE_ALIAS = {"SV_SVA": "SV"}
TERM_CODES = ("SL", "HKK", "BL", "MU", "TK")
#: A week's minutes a specialist room can be used for: a day's frame less lunch and changeovers, a conservative 400 minutes a day.
ROOM_MINUTES_A_WEEK = 5 * 400
#: A teacher's week of lessons: more than this (23 hours) is no timetable anybody has.
TEACHER_MINUTES_CEILING = 1400


def _uid(label: str) -> str:
    return str(uuid.UUID(int=uuid.uuid5(_NS, label).int, version=4))


# ---- reading the form ----------------------------------------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Row:
    part: str
    a: str
    b: str
    c: str
    count: int | None
    total: int | None
    low: int | None
    high: int | None


def _number(text: str) -> int | None:
    text = text.strip().strip('"')
    return None if text in ("", "∅", "NULL", "null") else int(text)


def parse_rows(text: str) -> list[Row]:
    """The rows of the form (one school's: a file that names two is refused)."""
    rows: list[Row] = []
    schools: set[str] = set()
    for line in text.splitlines():
        cells = [cell.strip() for cell in line.split("|")]
        if len(cells) != 9 or not re.fullmatch(r"S\d+", cells[0]):
            continue
        schools.add(cells[0])
        rows.append(Row(cells[1], cells[2], cells[3], cells[4], _number(cells[5]), _number(cells[6]), _number(cells[7]), _number(cells[8])))
    if len(schools) != 1:
        msg = f"the form is for one school; the file names {sorted(schools) or 'none'}"
        raise ValueError(msg)
    return rows


@dataclass
class PostRow:
    year: int
    label: str
    code: str
    count: int
    minutes: int


@dataclass
class Form:
    classes: dict[int, tuple[int, int]] = field(default_factory=dict)
    class_posts: list[PostRow] = field(default_factory=list)
    group_posts: list[PostRow] = field(default_factory=list)
    group_k: dict[int, dict[int, int]] = field(default_factory=dict)
    teacher_posts: dict[str, int] = field(default_factory=dict)
    parallel: list[int] = field(default_factory=list)
    blocks: dict[tuple[int, int], int] = field(default_factory=dict)
    block_subjects: dict[int, list[str]] = field(default_factory=dict)
    term_posts: dict[int, int] = field(default_factory=dict)
    alternate_posts: dict[int, tuple[int, int]] = field(default_factory=dict)
    rooms: list[tuple[str, bool, int, int, int, int]] = field(default_factory=list)
    frames: list[tuple[int, int, str, str, int]] = field(default_factory=list)
    lengths: dict[int, int] = field(default_factory=dict)
    totals: dict[str, int] = field(default_factory=dict)


def read_form(rows: list[Row]) -> Form:
    form = Form()
    for row in rows:
        part = row.part
        if part == "klasser":
            form.classes[int(row.a)] = (row.count or 0, round((row.total or 0) / max(1, row.count or 1)))
        elif part in ("poster_klass", "poster_grupp"):
            year = int(row.a)
            if year < 0 or not row.count:
                continue
            code = CODE_ALIAS.get(row.c, row.c)
            post = PostRow(year, row.b, code, row.count, round((row.total or 0) / row.count))
            (form.class_posts if part == "poster_klass" else form.group_posts).append(post)
        elif part == "grupp_klasser":
            year = int(row.a)
            if year >= 0:
                form.group_k.setdefault(year, {})[int(row.b)] = row.count or 0
        elif part == "larare_per_post":
            form.teacher_posts[row.a] = row.count or 0
        elif part == "delade_larare":
            form.parallel.extend([int(row.a)] * (row.count or 0))
        elif part == "block":
            form.blocks[(int(row.a), int(row.b))] = row.count or 0
        elif part == "sprakval":
            year = int(row.a)
            if year >= 0:
                form.block_subjects.setdefault(year, []).append(row.b)
        elif part == "terminsposter":
            year = int(row.a)
            if year < 0:
                continue
            if row.b == "termin":
                form.term_posts[year] = form.term_posts.get(year, 0) + (row.count or 0)
            elif row.b == "varannan vecka":
                form.alternate_posts[year] = (row.count or 0, row.total or 0)
        elif part == "rum":
            form.rooms.append((row.a, row.b == "ja", row.count or 0, row.total or 0, row.low or 0, row.high or 0))
        elif part == "ramtid":
            low, high = (int(x) for x in row.a.split("–"))
            start, end = row.c.split("–")
            form.frames.append((low, high, start + ":00", end + ":00", row.total or 0))
        elif part == "lektionslangd":
            form.lengths[int(row.a)] = form.lengths.get(int(row.a), 0) + (row.count or 0)
        elif part == "totalt":
            form.totals[row.a] = row.count or 0
    if not form.classes:
        msg = "the form has no classes"
        raise ValueError(msg)
    return form


# ---- the week ------------------------------------------------------------------------------------------------------------------------------------------------


@dataclass
class Post:
    key: str
    year: int
    label: str
    code: str
    group: str
    minutes: int
    kind: str  # "class", "group", "half", "language"
    classes_of_group: frozenset[int]
    size: int
    teacher: str | None = None
    block: str | None = None
    periods: tuple[bool, ...] | None = None
    recurrence: str | None = None
    half: tuple[int, int] | None = None


def split_minutes(total: int, weights: dict[int, int]) -> tuple[int, int]:
    """(lessons a week, minutes of a lesson) for a post of `total` minutes a week.

    An exact split into lessons of one length the school uses comes first, the length it uses most among those that give no more than eight lessons. With none, the
    number of lessons is the minutes over the length the school uses most (among those that fit), and the lesson is the minutes over that, to a multiple of five: a post
    whose minutes do not divide gets up to a couple of minutes a lesson more or less than the form says. The post has one length: M10's measuring scripts (the fill, the
    held lessons of *Håll resten* and *Fråga motorn*) know one length a post, and a list of lengths would be measured as the longest of them."""
    best: tuple[float, int, int] | None = None
    for lessons in range(1, 13):
        if total % lessons:
            continue
        length = total // lessons
        # Only a length the school uses: a post of 165 minutes is not one lesson of 165 because that divides it.
        if length % 5 or not 15 <= length <= 240 or not weights.get(length):
            continue
        score = weights[length] / (1 + max(0, lessons - 8))
        if best is None or score > best[0]:
            best = (score, lessons, length)
    if best is not None:
        return best[1], best[2]
    lessons = max(1, min(12, round(total / max(15, _typical(weights, total)))))
    return lessons, min(240, max(15, 5 * round(total / lessons / 5)))


def _typical(weights: dict[int, int], total: int) -> int:
    """The length the school uses most among those that fit in a post of `total` minutes."""
    fitting = {length: count for length, count in weights.items() if length <= total}
    return max(fitting, key=lambda length: (fitting[length], -length)) if fitting else total


class Builder:
    def __init__(self, form: Form, seed: int) -> None:
        self.form = form
        self.seed = seed
        self.years = sorted(form.classes)
        self.assumptions: list[str] = []
        self.pupils: dict[int, int] = {y: form.classes[y][0] * form.classes[y][1] for y in self.years}
        self.class_ids = {(y, c): _uid(f"class-{y}-{c}") for y in self.years for c in range(form.classes[y][0])}
        #: pupil -> groups, per year
        self.memberships: dict[int, list[set[str]]] = {
            y: [{self.class_ids[(y, p // form.classes[y][1])]} for p in range(self.pupils[y])] for y in self.years
        }
        self.posts: list[Post] = []
        self._target: list[int] = []
        self.keeps_room: dict[str, bool] = {}

    # -- groups --------------------------------------------------------------------------------------------------------------------------------------------

    def _partition(self, year: int, label: str, count: int, mixing: float) -> list[list[int]]:
        """The year's pupils cut into `count` groups, in the order the mixing draws them."""
        per_class = self.form.classes[year][1]
        order = corpus._order_pupils(self.pupils[year], per_class, mixing, random.Random(f"{self.seed}:{year}:{label}"))
        groups: list[list[int]] = [[] for _ in range(count)]
        for position, pupil in enumerate(order):
            groups[corpus._chunk_of(position, self.pupils[year], count)].append(pupil)
        return groups

    def _mean_classes(self, year: int, partitions: list[tuple[str, int, float]]) -> float:
        per_class = self.form.classes[year][1]
        spread: list[int] = []
        for label, count, mixing in partitions:
            for members in self._partition(year, label, count, mixing):
                spread.append(len({p // per_class for p in members}))
        return sum(spread) / len(spread) if spread else 0.0

    def _tuned_mixing(self, year: int, level: list[tuple[str, int]], languages: list[tuple[str, int]]) -> float:
        """The mixing at which the mean number of classes a group draws from is the form's (bisection; the language groups are drawn from the whole year)."""
        table = self.form.group_k.get(year)
        if not table or not level:
            return 0.5
        # A group that draws from one class is a class split, not a level group: it is the halves' work, and is not what the mixing is tuned to.
        mixed = {k: n for k, n in table.items() if k >= 2}
        if not mixed:
            return 0.5
        target = sum(k * n for k, n in mixed.items()) / max(1, sum(mixed.values()))

        def mean(mixing: float) -> float:
            return self._mean_classes(year, [(label, count, mixing) for label, count in level] + [(label, count, 1.0) for label, count in languages])

        low, high = 0.0, 1.0
        if mean(high) <= target:
            return high
        if mean(low) >= target:
            return low
        for _ in range(14):
            middle = (low + high) / 2
            if mean(middle) < target:
                low = middle
            else:
                high = middle
        return (low + high) / 2

    def build_groups_and_posts(self) -> None:
        form = self.form
        for year in self.years:
            classes, per_class = form.classes[year]
            rows = [row for row in form.group_posts if row.year == year]
            halves = [row for row in rows if row.count == 2 * classes and classes >= 1]
            languages = [row for row in rows if row.code == "M2" and row not in halves]
            level = [row for row in rows if row not in halves and row not in languages]
            language_total = sum(row.count for row in languages)
            mixing = self._tuned_mixing(year, [(row.label, row.count) for row in level], [("språkval", language_total)] if language_total else [])
            self.assumptions.append(f"year {year}: mixing {mixing:.2f}")

            # The halves of the classes: a group of its own, shared by every half-group subject of the year.
            half_ids: dict[tuple[int, int], str] = {}
            half_pupils: dict[tuple[int, int], list[int]] = {}
            if halves:
                for c in range(classes):
                    pupils = list(range(c * per_class, (c + 1) * per_class))
                    for h in (0, 1):
                        members = pupils[h::2]
                        gid = _uid(f"half-{year}-{c}-{h}")
                        half_ids[(c, h)] = gid
                        half_pupils[(c, h)] = members
                        for p in members:
                            self.memberships[year][p].add(gid)
            for subject_index, row in enumerate(halves):
                for j in range(row.count):
                    c, h = divmod(j, 2)
                    members = half_pupils[(c, h)]
                    self._add_post(f"{year}-{row.label}-{j}", year, row, half_ids[(c, h)], "half", {c}, len(members),
                                   periods=(True, False) if (subject_index + h) % 2 == 0 else (False, True), half=(c, h))

            # Language groups: one partition of the year's pupils, the labels' groups in order.
            if languages:
                groups = self._partition(year, "språkval", language_total, 1.0)
                at = 0
                for row in languages:
                    for j in range(row.count):
                        gid = _uid(f"group-{year}-{row.label}-{j}")
                        members = groups[at]
                        at += 1
                        for p in members:
                            self.memberships[year][p].add(gid)
                        self._add_post(f"{year}-{row.label}-{j}", year, row, gid, "language", {p // per_class for p in members}, len(members))

            # The other groups: each subject its own partition.
            for row in level:
                for j, members in enumerate(self._partition(year, row.label, row.count, mixing)):
                    gid = _uid(f"group-{year}-{row.label}-{j}")
                    for p in members:
                        self.memberships[year][p].add(gid)
                    self._add_post(f"{year}-{row.label}-{j}", year, row, gid, "group", {p // per_class for p in members}, len(members))

            # The posts of the classes themselves.
            for row in (r for r in form.class_posts if r.year == year):
                for c in range(classes):
                    self._add_post(f"{year}-{row.label}-c{c}", year, row, self.class_ids[(year, c)], "class", {c}, per_class)

    def _add_post(self, key: str, year: int, row: PostRow, group: str, kind: str, classes_of_group: set[int], size: int,
                  periods: tuple[bool, ...] | None = None, half: tuple[int, int] | None = None) -> None:
        self.posts.append(Post(key, year, row.label, row.code, group, row.minutes, kind, frozenset(classes_of_group), size, periods=periods, half=half))

    # -- terms, every other week, blocks -------------------------------------------------------------------------------------------------------------------

    def mark_terms_and_blocks(self) -> None:
        form = self.form
        for year in self.years:
            posts = [post for post in self.posts if post.year == year]
            # The half-group posts are the rotation (set above); the rest of the form's count is the other term subjects'.
            term_total = form.term_posts.get(year, 0)
            have = sum(1 for post in posts if post.periods is not None)
            rest = max(0, term_total - have)
            candidates = [post for post in posts if post.periods is None and post.code in TERM_CODES]
            candidates.sort(key=lambda post: (TERM_CODES.index(post.code), post.label, post.key))
            for index, post in enumerate(candidates[:rest]):
                post.periods = (True, False) if index % 2 == 0 else (False, True)
            if rest > len(candidates):
                self.assumptions.append(f"year {year}: {rest - len(candidates)} term posts the form counts had no term-subject post to take")
            # Every other week: posts of the minutes the form's total per post says.
            count, total = form.alternate_posts.get(year, (0, 0))
            if count:
                minutes = round(total / count)
                every = [post for post in posts if post.minutes == minutes and post.periods is None and post.recurrence is None]
                for index, post in enumerate(every[:count]):
                    post.recurrence = "ODD_WEEKS" if index % 2 == 0 else "EVEN_WEEKS"
                if len(every) < count:
                    self.assumptions.append(f"year {year}: {count - len(every)} every-other-week posts had no post of {minutes} minutes to take")

        # Blocks: the rotation of a class's two halves between two subjects is two blocks of two posts a class, one each term; a third subject is blocks of one.
        # Which subjects are in a block is the form's (the years that have a block, and the subjects of them), in the order of their labels.
        made: Counter[int] = Counter()
        for year in self.years:
            labels = sorted(self.form.block_subjects.get(year, []))
            halves = {(post.label, post.half): post for post in self.posts if post.year == year and post.kind == "half"}
            labels = [label for label in labels if any(key[0] == label for key in halves)]
            if len(labels) < 2:
                continue
            a, b = labels[0], labels[1]
            for c in range(self.form.classes[year][0]):
                for term in (0, 1):
                    first, second = halves[(a, (c, term))], halves[(b, (c, 1 - term))]
                    first.block = second.block = _uid(f"block-{year}-{c}-{term}")
                    made[2] += 1
            for label in labels[2:]:
                for key, post in halves.items():
                    if key[0] == label:
                        post.block = _uid(f"block-{year}-{post.key}")
                        made[1] += 1
        self.assumptions.append(f"blocks made {dict(sorted(made.items()))}; blocks the form counts {dict(sorted(self.form.blocks.items()))} (language blocks not made)")

    # -- teachers --------------------------------------------------------------------------------------------------------------------------------------------

    def _quotas(self) -> list[int]:
        form = self.form
        fixed = [int(bucket) for bucket, teachers in form.teacher_posts.items() if bucket != "9+" for _ in range(teachers)]
        heavy = form.teacher_posts.get("9+", 0)
        remaining = len(self.posts) - sum(fixed)
        if heavy:
            floor = 10
            spare = max(0, remaining - floor * heavy)
            weights = list(range(heavy, 0, -1))
            shares = [spare * w // sum(weights) for w in weights]
            shares[0] += spare - sum(shares)
            fixed.extend(floor + share for share in shares)
        return fixed

    @staticmethod
    def _load(posts: list[Post]) -> int:
        """A teacher's minutes in the heavier of the two terms: a post of one term is in the other's week no more."""
        autumn = sum(post.minutes for post in posts if post.periods is None or post.periods[0])
        spring = sum(post.minutes for post in posts if post.periods is None or (len(post.periods) > 1 and post.periods[1]))
        return max(autumn, spring)

    @staticmethod
    def _parallel_of(posts_of: dict[int, list[Post]]) -> list[int]:
        """For each teacher: how many of their groups share a class with another of their groups (the form's `delade_larare`)."""
        out = []
        for teacher_posts in posts_of.values():
            groups = {post.group: post.classes_of_group for post in teacher_posts}
            counted = {g for a, b in combinations(list(groups), 2) if groups[a] & groups[b] for g in (a, b)}
            out.append(len(counted))
        return out

    def assign_teachers(self, tries: int = 400) -> None:
        quotas = self._quotas()
        if sum(quotas) != len(self.posts):
            self.assumptions.append(f"teacher quotas {sum(quotas)} posts against the week's {len(self.posts)}: the last teacher takes the difference")
            quotas[-1] += len(self.posts) - sum(quotas)
        target = sorted(self.form.parallel + [0] * max(0, len(quotas) - len(self.form.parallel)), reverse=True)[: len(quotas)]
        codes = sorted({post.code for post in self.posts})
        best: tuple[float, dict[int, list[Post]]] | None = None
        for attempt in range(tries):
            rng = random.Random(f"{self.seed}:teachers:{attempt}")
            rank = {code: rng.random() for code in codes}
            ordered = sorted(self.posts, key=lambda post: (rank[post.code], post.year, post.key))
            order = list(range(len(quotas)))
            rng.shuffle(order)
            posts_of: dict[int, list[Post]] = {t: [] for t in range(len(quotas))}
            at = 0
            for t in order:
                posts_of[t] = ordered[at : at + quotas[t]]
                at += quotas[t]
            self._separate_blocks(posts_of, rng)
            score = self._score(posts_of, target)
            if best is None or score < best[0]:
                best = (score, posts_of)
        assert best is not None
        posts_of = best[1]
        posts_of = self._improve(posts_of, target, random.Random(f"{self.seed}:improve"))
        for t, teacher_posts in posts_of.items():
            for post in teacher_posts:
                post.teacher = _uid(f"teacher-{t}")
        actual = sorted(self._parallel_of(posts_of), reverse=True)
        loads = sorted((self._load(ps) for ps in posts_of.values()), reverse=True)
        self._target = target
        self.assumptions.append(
            f"teachers {len(quotas)}: parallel-groups distance {sum(abs(a - b) for a, b in zip(actual, target, strict=True))} (target {target[:12]}, actual {actual[:12]}); "
            f"heaviest weekly minutes {loads[:5]}"
        )

    def _score(self, posts_of: dict[int, list[Post]], target: list[int]) -> float:
        actual = sorted(self._parallel_of(posts_of), reverse=True)
        distance = sum(abs(a - b) for a, b in zip(actual, target, strict=True))
        heavy = sum(max(0, self._load(ps) - TEACHER_MINUTES_CEILING) for ps in posts_of.values())
        # A teacher over the ceiling is no week anybody has: a minute over costs as much as a group off the form's table.
        return distance + heavy / 5

    def _improve(self, posts_of: dict[int, list[Post]], target: list[int], rng: random.Random, steps: int = 40000) -> dict[int, list[Post]]:
        """Swaps of two teachers' posts that bring the number of parallel groups and the weekly minutes nearer the form's, while no block has one teacher twice."""
        score = self._score(posts_of, target)
        teachers = list(posts_of)
        for _ in range(steps):
            t, u = rng.sample(teachers, 2)
            if not posts_of[t] or not posts_of[u]:
                continue
            a, b = rng.choice(posts_of[t]), rng.choice(posts_of[u])
            if a.block or b.block:
                continue
            posts_of[t].remove(a)
            posts_of[u].remove(b)
            posts_of[t].append(b)
            posts_of[u].append(a)
            candidate = self._score(posts_of, target)
            if candidate <= score:
                score = candidate
            else:
                posts_of[t].remove(b)
                posts_of[u].remove(a)
                posts_of[t].append(a)
                posts_of[u].append(b)
        return posts_of

    def _engine_gap(self, name: str) -> tuple[int, str]:
        """The minutes by which the engine's first check finds a year's lessons to need more than its frame has, summed over the years (1 for any other proof of impossibility), and the
        years. 0 when the engine does not prove the week impossible within a second. The same check Generera starts with: it takes a fraction of a second and no search."""
        saved = list(self.assumptions)
        try:
            plain, _cohorts = self.request(name)
        finally:
            self.assumptions = saved
        autumn, _view = autumn_view(plain)
        response = SchedulerSolver(Settings(SOLVER_MAX_TIME_SECONDS=1, SOLVER_PROBE_SECONDS=0)).solve(OptimizeScheduleRequest.model_validate(autumn))  # type: ignore[call-arg]
        if response.status != "INFEASIBLE":
            return 0, ""
        conflicts = response.conflicts.model_dump() if getattr(response, "conflicts", None) else {}
        # Every demand the engine finds above its capacity counts, whatever it is the demand of (a year's week, a teacher's, a room's, a group's).
        excess = sum(
            max(0, int(item["params"].get("demandMinutes", 0)) - int(item["params"].get("capacityMinutes", 0)))
            for item in conflicts.get("conflicts", [])
            if item.get("category") == "REQUIREMENT_DEMAND"
        )
        return (excess or 1), str(conflicts.get("summaryParams", {}).get("grades", ""))

    def refine_with_engine(self, name: str, steps: int = 400) -> int:
        """Swaps of two teachers' posts until the engine's first check does not prove the week impossible, or the steps are used. Returns the gap that is left (0: the engine does not
        prove the week impossible in a second; more: it still does, and the week is not one to measure on, which `main` refuses to write unless it is told it may)."""
        posts_of: dict[str, list[Post]] = defaultdict(list)
        for post in self.posts:
            posts_of[post.teacher or ""].append(post)
        teachers = list(posts_of)
        rng = random.Random(f"{self.seed}:engine")
        gap, grades = self._engine_gap(name)
        start = gap
        used = 0

        def proxy() -> float:
            by_teacher: dict[str, list[Post]] = defaultdict(list)
            for post in self.posts:
                by_teacher[post.teacher or ""].append(post)
            return self._score(by_teacher, self._target)  # type: ignore[arg-type]

        shape = proxy()
        while gap > 0 and used < steps:
            used += 1
            over = [post for post in self.posts if str(post.year) in grades.replace(" ", "").split(",")] if grades and rng.random() < 0.8 else self.posts
            a = rng.choice(over or self.posts)
            if a.block:
                continue
            t = a.teacher or ""
            u = rng.choice([x for x in teachers if x != t])
            candidates = [post for post in posts_of[u] if not post.block]
            if not candidates:
                continue
            b = rng.choice(candidates)
            a.teacher, b.teacher = b.teacher, a.teacher
            candidate, candidate_grades = self._engine_gap(name)
            candidate_shape = proxy()
            # The engine's first check first; among arrangements it judges alike, the form's table of teachers (and the ceiling) must not get worse.
            if candidate < gap or (candidate == gap and candidate_shape <= shape):
                posts_of[t].remove(a)
                posts_of[u].remove(b)
                posts_of[t].append(b)
                posts_of[u].append(a)
                gap, grades, shape = candidate, candidate_grades, candidate_shape
            else:
                a.teacher, b.teacher = b.teacher, a.teacher
        self.assumptions.append(f"engine's first check: gap {start} -> {gap} minutes after {used} swaps (0 is not proven impossible); teachers' table distance and ceiling excess now {shape:.0f}")
        return gap

    @staticmethod
    def _separate_blocks(posts_of: dict[int, list[Post]], rng: random.Random) -> None:
        owner = {post.key: t for t, ps in posts_of.items() for post in ps}
        by_block: dict[str, list[Post]] = defaultdict(list)
        for ps in posts_of.values():
            for post in ps:
                if post.block:
                    by_block[post.block].append(post)
        for members in by_block.values():
            seen: set[int] = set()
            for post in members:
                t = owner[post.key]
                if t in seen:
                    others = [(u, other) for u, ps in posts_of.items() if u != t and u not in seen for other in ps if not other.block]
                    if not others:
                        continue
                    u, other = rng.choice(others)
                    posts_of[t].remove(post)
                    posts_of[u].remove(other)
                    posts_of[t].append(other)
                    posts_of[u].append(post)
                    owner[post.key], owner[other.key] = u, t
                    t = u
                seen.add(t)

    # -- the request -----------------------------------------------------------------------------------------------------------------------------------------

    def rooms(self) -> list[dict[str, object]]:
        form = self.form
        needed: dict[str, int] = defaultdict(int)
        for post in self.posts:
            room = ROOM_OF.get(post.code)
            if room:
                needed[room] += post.minutes
        named = {"CLASSROOM", "GYMNASIUM", "LABORATORY", "OTHER"}
        unnamed = sorted((r for r in form.rooms if r[0] not in named), key=lambda r: (-r[2], r[0]))
        specialist = [room for room, _minutes in sorted(needed.items(), key=lambda item: -item[1]) if room not in ("GYMNASIUM", "LABORATORY")]
        type_of: dict[str, str] = {}
        for index, row in enumerate(unnamed):
            type_of[row[0]] = specialist[index] if index < len(specialist) else "OTHER"
        rooms: list[dict[str, object]] = []
        for kind, shared, count, total, low, high in form.rooms:
            room_type = type_of.get(kind, kind)
            # The places of the rooms of one row: some at the largest, the rest at the smallest, as many of the largest as make the row's total (the average alone would
            # make every room too small for the largest group).
            large = round((total - count * low) / (high - low)) if high > low else 0
            large = max(0, min(count, large))
            for index in range(count):
                capacity = high if index < large else low
                rooms.append({"id": _uid(f"room-{kind}-{shared}-{len(rooms)}-{index}"), "capacity": capacity or corpus.ROOM_CAPACITY, "type": room_type, **({"shareable": True} if shared else {})})
        held = Counter(str(room["type"]) for room in rooms)
        for room_type, minutes in needed.items():
            self.keeps_room[room_type] = held[room_type] * ROOM_MINUTES_A_WEEK >= 1.3 * minutes
            if not self.keeps_room[room_type]:
                self.assumptions.append(f"room type {room_type}: {held[room_type]} room(s) cannot hold its minutes, so its subjects are asked for no room type")
        self.assumptions.append(f"unnamed room types mapped: {type_of}")
        return rooms

    def request(self, name: str) -> tuple[dict, list[list[str]]]:
        form = self.form
        rooms = self.rooms()
        requirements: list[dict[str, object]] = []
        drift = 0
        for post in self.posts:
            lessons, length = split_minutes(post.minutes, form.lengths)
            drift += lessons * length - post.minutes
            row: dict[str, object] = {
                "id": _uid(f"req-{post.key}"),
                "subjectId": _uid(f"subject-{post.label}"),
                "studentGroupId": post.group,
                "teacherId": post.teacher,
                "lessonsPerWeek": lessons,
                "minutesPerLesson": length,
                "studentGroupSize": max(1, post.size),
                "minGradeLevel": post.year,
                "maxGradeLevel": post.year,
            }
            room = ROOM_OF.get(post.code)
            if room is not None and self.keeps_room.get(room, False):
                row["requiredRoomType"] = room
            if post.block:
                row["blockId"] = post.block
            if post.periods is not None:
                row["periods"] = list(post.periods)
            if post.recurrence is not None:
                row["recurrence"] = post.recurrence
            requirements.append(row)
        self.assumptions.append(f"lesson lengths: posts are cut into one length each; {drift:+d} minutes a week over all posts against the form (rounding to a multiple of five)")
        pairs = sorted({
            tuple(sorted(pair)) for year in self.years for groups in self.memberships[year] for pair in combinations(sorted(groups), 2)
        })
        frames = [
            {"minGradeLevel": low, "maxGradeLevel": high, "dayOfWeek": day, "startTime": start, "endTime": end, "changeoverMinutes": changeover}
            for low, high, start, end, changeover in form.frames
            for day in range(1, 6)
        ]
        if not frames:
            frames = [
                {"minGradeLevel": min(self.years), "maxGradeLevel": max(self.years), "dayOfWeek": day, "startTime": "08:15:00", "endTime": "16:00:00", "changeoverMinutes": 5}
                for day in range(1, 6)
            ]
        lunch = corpus.PRODUCTION.lunch
        payload: dict[str, object] = {
            "requestId": _uid(f"request-{name}"),
            "academicYearId": _uid("year"),
            "requirements": requirements,
            "groups": [
                {"id": self.class_ids[(y, c)], "lunchHeadcount": form.classes[y][1], "minGradeLevel": y, "maxGradeLevel": y}
                for y in self.years for c in range(form.classes[y][0])
            ],
            "rooms": rooms,
            "constraints": [],
            "frameTimes": frames,
            "groupConflicts": [list(pair) for pair in pairs],
            "rules": {"lunchStartTime": lunch[0], "lunchEndTime": lunch[1], "lunchMinutes": lunch[2], "maxLessonsPerDayPerGroup": 7},
        }
        self.assumptions.append(f"group pairs {len(pairs)} (the engine takes {corpus.ENGINE_GROUP_CONFLICTS_LIMIT}), requirements {len(requirements)}")
        request = OptimizeScheduleRequest.model_validate(payload)
        plain = request.model_dump(mode="json", by_alias=True, exclude_none=True)
        for requirement in plain["requirements"]:
            requirement.pop("pinnedLessons", None)
        cohorts = sorted({tuple(sorted(groups)) for year in self.years for groups in self.memberships[year]})
        return plain, [list(cohort) for cohort in cohorts]


def autumn_view(request: dict) -> tuple[dict, str]:
    """The autumn's week: posts that run period 0 (or all), masks removed (as `scripts/bench/first-schedule-export.py` writes it)."""
    if not any(requirement.get("periods") for requirement in request["requirements"]):
        return request, "year"
    kept = []
    for requirement in request["requirements"]:
        mask = requirement.get("periods")
        if mask is not None and not mask[0]:
            continue
        kept.append({key: value for key, value in requirement.items() if key != "periods"})
    return {**request, "requirements": kept}, "autumn"


def build(form: Form, name: str, seed: int, engine_steps: int = 400) -> dict[str, object]:
    builder = Builder(form, seed)
    builder.build_groups_and_posts()
    builder.mark_terms_and_blocks()
    builder.assign_teachers()
    gap = builder.refine_with_engine(name, engine_steps)
    request, cohorts = builder.request(name)
    autumn, view = autumn_view(request)
    lessons = sum(requirement["lessonsPerWeek"] for requirement in autumn["requirements"])
    return {
        "name": name,
        "view": view,
        "corpusVersion": None,
        "lessonCount": lessons,
        "request": autumn,
        "lessons": [],
        "lunches": [],
        "cohorts": cohorts,
        "witness": None,
        "assumptions": builder.assumptions,
        "engineGap": gap,
        "yearRequest": request,
    }


def _checkout_of(path: Path) -> Path | None:
    """The git checkout `path` stands in: the first of its existing ancestors (itself included) that has a `.git`, a directory in a clone and a file in a worktree, or that is the
    repository this file lives in (`samefile`, so that a path spelled in other letters on a case-insensitive disk is the same directory)."""
    ancestor = path
    while not ancestor.exists() and ancestor != ancestor.parent:
        ancestor = ancestor.parent
    for candidate in (ancestor, *ancestor.parents):
        if (candidate / ".git").exists() or os.path.samefile(candidate, REPOSITORY):
            return candidate
    return None


def _outside_repository(path: Path, what: str) -> Path:
    """`path` resolved, or a refusal when it stands in any git checkout (this repository, the main checkout, a sibling worktree or another clone): the school's form stays out of all of them."""
    resolved = path.resolve()
    checkout = _checkout_of(resolved)
    if checkout is not None:
        msg = f"{what} {path} is inside a git checkout ({checkout}): the school's form stays outside every one"
        raise SystemExit(msg)
    return resolved


def _file_name(text: str) -> str:
    """`--name` is a file name and nothing else: no directory, no `..`."""
    if not text or text in {".", ".."} or Path(text).name != text or "\\" in text or "\0" in text:
        msg = f"--name {text!r} is not a plain file name"
        raise argparse.ArgumentTypeError(msg)
    return text


def _gap_words(gap: int) -> str:
    """What a gap says: minutes a year needs over its frame, or (1) a proof of another kind."""
    return "a proof of another kind than a demand over a frame" if gap == 1 else f"{gap} minutes over"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("form", help="the answer to the coordinator's query q3 (outside the repository)")
    parser.add_argument("out", help="a directory outside the repository")
    parser.add_argument("--name", default="form-week", type=_file_name)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--steps", type=int, default=400, help="the most swaps of teachers' posts the engine's first check is given to bring the week under its proof")
    parser.add_argument("--allow-gap", action="store_true", help="write the week although the engine still proves it impossible at once (a measurement on it measures the builder, not the form)")
    args = parser.parse_args()
    form_path = _outside_repository(Path(args.form), "the form file")
    out_dir = _outside_repository(Path(args.out), "the output directory")
    form = read_form(parse_rows(form_path.read_text(encoding="utf-8")))
    document = build(form, args.name, args.seed, args.steps)
    gap = document["engineGap"]
    assert isinstance(gap, int)
    if gap > 0 and not args.allow_gap:
        print(f"{args.name}: the engine's first check still proves the week impossible ({_gap_words(gap)}) after {args.steps} swaps: nothing is written (--allow-gap writes it)", file=sys.stderr)
        for line in document["assumptions"]:  # type: ignore[union-attr]
            print("  ", line, file=sys.stderr)
        return 1
    if gap > 0:
        print(f"WARNING {args.name}: written with --allow-gap although the engine's first check still proves the week impossible ({_gap_words(gap)}): a measurement on it measures the builder, not the form", file=sys.stderr)
    out_dir.mkdir(parents=True, exist_ok=True)
    target = out_dir / f"{args.name}.json"
    if target.is_symlink():
        msg = f"{target} is a symbolic link: it is not followed"
        raise SystemExit(msg)
    # Written to a file of its own and put in place: a hard link where the week goes is replaced and not written through (its other end may be in a checkout).
    scratch = out_dir / f".{args.name}.json.{os.getpid()}.part"
    try:
        scratch.write_text(json.dumps(document, separators=(",", ":")))
        os.replace(scratch, target)
    finally:
        scratch.unlink(missing_ok=True)
    request = document["request"]
    assert isinstance(request, dict)
    print(f"{args.name}: {document['view']}, {len(request['requirements'])} posts, {document['lessonCount']} lessons, {len(request['groupConflicts'])} group pairs")
    for line in document["assumptions"]:  # type: ignore[union-attr]
        print("  ", line)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
