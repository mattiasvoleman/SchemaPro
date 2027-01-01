/**
 * Which groups a pupil's classmates are divided into, and which of them the pupil is in (Ny elev). PURE: the reader
 * hands it the rows, and both the pupil's page (pupil-onboarding.service.ts) and *Vad kom in* ask here, for the same
 * läsår, so that a row on the one is a pupil listed on the other.
 *
 * HALVES are the class's own (Halvklasser): a pupil of a class that has them belongs in one.
 *
 * PARALLEL GROUPS are read off the school's own rows and are a QUESTION, never an error. A group that replaces a
 * subject (SvA) is no part of them: whoever is not in it reads the subject with the class. Of the rest, the teaching
 * groups that hold a pupil of the class and share a parallel block or a subject, directly or through one another, are
 * ONE division. A block whose groups read DIFFERENT subjects (a language choice) is the exception: its groups share it
 * and no subject, so that a support or level group in one of those subjects does not make one division of the two, and
 * hide the pupil who has chosen no language. A class is DIVIDED when a division has at least two groups and they hold more than half of the class:
 * two support groups that take a pupil each out of a class of thirty divide nothing.
 *
 * The ones outside a divided class's groups are ASKED about only when they are at most ASKED_AT_MOST: that is what a
 * new pupil looks like. Where many are outside it is how the school has set it up (modersmål, a course only some
 * take), and a question about them could never be answered.
 */

/** The most pupils of a class that can be outside a division for them to be asked about. */
export const ASKED_AT_MOST = 3;

export interface TeachingGroupFacts {
  id: string;
  name: string;
  /** The group's posts: the parallel block a post runs in, if it runs in one, and its subject. */
  posts: readonly { blockId: string | null; subjectId: string }[];
  /** Whether the group reads a subject in place of another (StudentGroups.replacesSubjectId). */
  replaces: boolean;
  /** The pupils in the group (StudentGroupMembers). */
  memberIds: ReadonlySet<string>;
}

export interface GroupRef {
  id: string;
  name: string;
}

/** One division of a class: the groups it is divided into. */
export interface Division {
  /** The groups' ids, the same on every read of the same groups. */
  key: string;
  /** The groups that hold a pupil of the class, by name. */
  groups: GroupRef[];
  /** Whoever is in one of these. */
  covered: ReadonlySet<string>;
  /** Whether the pupils of the class outside them are asked about. */
  asked: boolean;
}

const byName = new Intl.Collator('sv', { numeric: true });

const namesOf = (division: Division) => division.groups.map((group) => group.name).join('\n');

/** The divisions of one class, whose pupils are `pupilIds`, in the order of their groups' names. */
export function divisionsOf(pupilIds: readonly string[], groups: readonly TeachingGroupFacts[]): Division[] {
  const pupils = new Set(pupilIds);
  const held = groups.filter((group) => !group.replaces && [...group.memberIds].some((id) => pupils.has(id)));

  // The subjects of each block, as all the school's groups read it, and not only those that hold a pupil of the class.
  const readIn = new Map<string, Set<string>>();
  for (const group of groups) {
    if (group.replaces) continue;
    for (const { blockId, subjectId } of group.posts) {
      if (blockId !== null) readIn.set(blockId, (readIn.get(blockId) ?? new Set<string>()).add(subjectId));
    }
  }

  // Each group joins the sets it shares a block or a subject with, and makes them one.
  let sets: { shared: ReadonlySet<string>; groups: TeachingGroupFacts[] }[] = [];
  for (const group of held) {
    const blocks = group.posts.flatMap((post) => (post.blockId === null ? [] : [post.blockId]));
    // A group of a block with different subjects is joined by its blocks alone, whatever else it has posts in.
    const bySubject = blocks.some((id) => readIn.get(id)!.size > 1) ? [] : group.posts.map((post) => post.subjectId);
    const own = [...blocks.map((id) => `block:${id}`), ...bySubject.map((id) => `subject:${id}`)];
    const touching = sets.filter((set) => own.some((key) => set.shared.has(key)));
    sets = [
      ...sets.filter((set) => !touching.includes(set)),
      { shared: new Set([...own, ...touching.flatMap((set) => [...set.shared])]), groups: [...touching.flatMap((set) => set.groups), group] },
    ];
  }

  return sets
    .flatMap((set): Division[] => {
      if (set.groups.length < 2) return [];
      const covered = new Set(set.groups.flatMap((group) => [...group.memberIds]));
      const inside = [...pupils].filter((id) => covered.has(id)).length;
      if (inside * 2 <= pupils.size) return [];
      const named = set.groups.map(({ id, name }) => ({ id, name })).sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
      return [
        {
          key: named.map((group) => group.id).sort().join(','),
          groups: named,
          covered,
          asked: pupils.size - inside <= ASKED_AT_MOST,
        },
      ];
    })
    .sort((a, b) => byName.compare(namesOf(a), namesOf(b)) || (a.key < b.key ? -1 : 1));
}
