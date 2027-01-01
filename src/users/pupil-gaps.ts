/**
 * Which groups a pupil's classmates are divided into, and which of them the pupil is in (Ny elev). PURE: the reader
 * hands it the rows, and both the pupil's page (pupil-onboarding.service.ts) and *Vad kom in* ask here, so that a row on
 * the one is a pupil listed on the other.
 *
 * HALVES are the class's own (Halvklasser): a pupil of a class that has them belongs in one.
 *
 * PARALLEL GROUPS are read off the school's own rows and are a QUESTION, never an error: the teaching groups of one
 * parallel block, or of one subject, that the class is divided into. DIVIDED means two things at once: at least two of
 * the groups hold a pupil of the class, and together they hold more than half of the class. Two support groups that
 * take a pupil each out of a class of thirty divide nothing, and a class whose pupils all go in one group is not
 * divided.
 */

export interface TeachingGroupFacts {
  id: string;
  name: string;
  /** The parallel blocks a post of the group runs in. */
  blockIds: readonly string[];
  /** The subjects the group has posts in. */
  subjectIds: readonly string[];
  /** The pupils in the group (StudentGroupMembers). */
  memberIds: ReadonlySet<string>;
}

export interface GroupRef {
  id: string;
  name: string;
}

/** One division of a class: the groups it is divided into, and the classmates and others it is asked about. */
export interface Division {
  /** `block:<id>` or `subject:<id>`, the same on every read of the same rows. */
  key: string;
  /** The groups that hold a classmate, by name. */
  groups: GroupRef[];
  /** Whoever is in one of these, or in any other group of the block or subject, is not asked about. */
  covered: ReadonlySet<string>;
}

const byName = new Intl.Collator('sv', { numeric: true });

/**
 * The divisions of one class, whose pupils are `pupilIds`. A subject's groups that a block already names are the block's
 * division and are not asked about twice.
 */
export function divisionsOf(pupilIds: readonly string[], groups: readonly TeachingGroupFacts[]): Division[] {
  const pupils = new Set(pupilIds);
  const sets = new Map<string, TeachingGroupFacts[]>();
  const add = (key: string, group: TeachingGroupFacts) => sets.set(key, [...(sets.get(key) ?? []), group]);
  for (const group of groups) {
    for (const blockId of new Set(group.blockIds)) add(`block:${blockId}`, group);
    for (const subjectId of new Set(group.subjectIds)) add(`subject:${subjectId}`, group);
  }

  const divisions: Division[] = [];
  // Blocks first, so that the subject of a block's groups is dropped and not the block; by key within each.
  for (const key of [...sets.keys()].sort()) {
    const all = sets.get(key)!;
    const held = all.filter((group) => [...group.memberIds].some((id) => pupils.has(id)));
    if (held.length < 2) continue;
    const covered = new Set(all.flatMap((group) => [...group.memberIds]));
    const classmatesIn = pupilIds.filter((id) => covered.has(id)).length;
    if (classmatesIn * 2 <= pupils.size) continue;
    const ids = new Set(held.map((group) => group.id));
    if (divisions.some((division) => [...ids].every((id) => division.groups.some((group) => group.id === id)))) continue;
    divisions.push({
      key,
      groups: held.map(({ id, name }) => ({ id, name })).sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : 1)),
      covered,
    });
  }
  return divisions;
}
