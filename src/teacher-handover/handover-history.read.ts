import type { PrismaClient } from '@prisma/client';
import { dayOf } from '../calendar/school-weeks';
import { HandoverHistory, type HandoverEntry, type PostNow } from './handover-history';

/*
 * THE ONE READ of "TeacherHandoverPosts" (staff read it, as they read a post's shares). Asked only for posts that have rows: a post query counts them
 * (`_count: { select: { handoverPosts: true } }`, one join in the same statement), so a school without handovers sends the statements it always did.
 */

/** The ids of the posts among `posts` that have history, as their query counted it. */
export function handedOverIds(posts: ReadonlyArray<{ id: string; _count?: { handoverPosts?: number } | null }>): string[] {
  return posts.filter((post) => (post._count?.handoverPosts ?? 0) > 0).map((post) => post.id);
}

/** The history of the posts, each post's in the order of its dates (two on one date in the order they were made). */
export async function readHandoverEntries(tx: PrismaClient, requirementIds: readonly string[]): Promise<HandoverEntry[]> {
  if (requirementIds.length === 0) return [];
  const rows = await tx.teacherHandoverPost.findMany({
    where: { requirementId: { in: [...requirementIds] } },
    select: {
      requirementId: true,
      fromDate: true,
      fromTeacherId: true,
      toTeacherId: true,
      beforeTeacherId: true,
      beforeCoTeacherId: true,
      shares: { select: { teacherId: true, lessons: true, minutes: true }, orderBy: [{ minutes: 'desc' }, { teacherId: 'asc' }] },
    },
    orderBy: [{ fromDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map((row) => ({
    requirementId: row.requirementId,
    fromDate: dayOf(row.fromDate),
    fromTeacherId: row.fromTeacherId,
    toTeacherId: row.toTeacherId,
    beforeTeacherId: row.beforeTeacherId,
    beforeCoTeacherId: row.beforeCoTeacherId,
    beforeShares: row.shares,
  }));
}

/** A post as a lessons' reader reads it: what the history is keyed by, and how many versions of it there were. */
export type CountedPost = PostNow & { _count?: { handoverPosts?: number } | null };

/**
 * The history of the year's posts, for a reader that compares a lesson's teacher with its post's. `HandoverHistory.NONE` without a statement for posts
 * nobody has handed over.
 */
export async function readHandoverHistory(tx: PrismaClient, posts: readonly CountedPost[]): Promise<HandoverHistory> {
  const ids = handedOverIds(posts);
  return ids.length === 0 ? HandoverHistory.NONE : new HandoverHistory(posts, await readHandoverEntries(tx, ids));
}
