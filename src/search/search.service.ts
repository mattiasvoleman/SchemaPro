import { Injectable } from '@nestjs/common';
import type { StudentGroupKind, UserRole } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { requireSchoolId } from '../common/utils/request-context';
import { PrismaService } from '../database/prisma.service';

/** The most hits one search answers, of the three kinds together. */
export const SEARCH_LIMIT = 20;
/** The most of them that are classes, and the most that are rooms: the rest are people. */
export const SEARCH_PLACES = 5;

export interface SearchedPerson {
  id: string;
  role: UserRole;
  firstName: string;
  lastName: string;
  isActive: boolean;
  /** An administrator who also teaches has a timetable of their own. */
  teaches: boolean;
  classId: string | null;
  className: string | null;
}

export interface SearchView {
  groups: Array<{ id: string; name: string; kind: StudentGroupKind }>;
  rooms: Array<{ id: string; name: string }>;
  people: SearchedPerson[];
  /** Something of one of the kinds was left out: more words narrow it. */
  more: boolean;
}

/**
 * Sök: the active year's classes and teaching groups, the rooms and the people whose names match every word typed, as the lists' own search boxes do (each word somewhere, in any
 * field, case aside and å, ä, ö as letters of their own). A search and not a list, so that the läslogg names the hits (PEOPLE) and not the whole school.
 */
@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  async search(text: string, user: AuthenticatedUser): Promise<SearchView> {
    const schoolId = requireSchoolId(user);
    // Every word, however many: one left out would answer people the reader did not ask for. The text is at most a hundred characters (search.dto.ts).
    const words = text.split(/\s+/).filter((word) => word.length > 0);
    const has = (word: string) => ({ contains: word, mode: 'insensitive' as const });
    const named = words.map((word) => ({ name: has(word) }));
    return this.prisma.withRls(user, async (tx) => {
      const year = await tx.academicYear.findFirst({ where: { schoolId, isActive: true }, select: { id: true } });
      const groups = year
        ? await tx.studentGroup.findMany({
            where: { schoolId, academicYearId: year.id, AND: named },
            select: { id: true, name: true, kind: true },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            take: SEARCH_PLACES + 1,
          })
        : [];
      const rooms = await tx.room.findMany({ where: { schoolId, AND: named }, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: SEARCH_PLACES + 1 });
      const left = SEARCH_LIMIT - Math.min(groups.length, SEARCH_PLACES) - Math.min(rooms.length, SEARCH_PLACES);
      const people = await tx.user.findMany({
        where: {
          schoolId,
          AND: words.map((word) => ({
            OR: [{ firstName: has(word) }, { lastName: has(word) }, { email: has(word) }, { studentGroup: { name: has(word) } }],
          })),
        },
        select: { id: true, role: true, firstName: true, lastName: true, isActive: true, teaches: true, studentGroupId: true, studentGroup: { select: { name: true } } },
        orderBy: [{ isActive: 'desc' }, { lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
        take: left + 1,
      });
      const answered = people.slice(0, left);
      await recordRead(tx, 'PEOPLE', answered.map((person) => person.id), user.channel);
      return {
        groups: groups.slice(0, SEARCH_PLACES),
        rooms: rooms.slice(0, SEARCH_PLACES),
        people: answered.map(({ studentGroupId, studentGroup, ...person }) => ({ ...person, classId: studentGroupId, className: studentGroup?.name ?? null })),
        more: groups.length > SEARCH_PLACES || rooms.length > SEARCH_PLACES || people.length > left,
      };
    });
  }
}
