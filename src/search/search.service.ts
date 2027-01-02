import { Injectable } from '@nestjs/common';
import type { Prisma, StudentGroupKind, UserRole } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { requireSchoolId } from '../common/utils/request-context';
import { todayInZone } from '../common/utils/time';
import { PrismaService } from '../database/prisma.service';
import { CLASS_WITH_YEAR, classLabel } from '../users/placement';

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
  /** Skyddad identitet, where true: said with the hit, so that whoever reads a name aloud knows first. */
  protectedIdentity?: true;
  /** Of age, where true and the search is for pupils alone: said by the box for an absence report. */
  ofAge?: true;
}

export interface SearchView {
  groups: Array<{ id: string; name: string; kind: StudentGroupKind }>;
  rooms: Array<{ id: string; name: string }>;
  people: SearchedPerson[];
  /** Something of one of the kinds was left out: more words narrow it. */
  more: boolean;
}

const SWEDISH = new Intl.Collator('sv', { numeric: true });

/** The name typed whole first, then the names that begin with it, then the rest, each in Swedish order with 2 before 10: "Sal 1" is shown where six rooms hold "Sal" and "1". */
function ranked<T extends { id: string; name: string }>(rows: T[], asked: string): T[] {
  const key = asked.toLocaleLowerCase('sv');
  const rank = (name: string): number => {
    const found = name.toLocaleLowerCase('sv');
    return found === key ? 0 : found.startsWith(key) ? 1 : 2;
  };
  return [...rows].sort((a, b) => rank(a.name) - rank(b.name) || SWEDISH.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
}

/**
 * Sök: the active year's classes and teaching groups, the rooms and the people whose names match every word typed, as the lists' own search boxes do (each word somewhere, in any
 * field, case aside and å, ä, ö as letters of their own). A search and not a list, so that the läslogg names the hits (PEOPLE) and not the whole school.
 * With `only: 'PUPILS'` it is the active pupils alone, in the same rounds and order, and all the places are theirs.
 */
@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  async search(text: string, user: AuthenticatedUser, only?: 'PUPILS'): Promise<SearchView> {
    const pupils = only === 'PUPILS';
    const schoolId = requireSchoolId(user);
    // Every word, however many: one left out would answer people the reader did not ask for. The text is at most a hundred characters (search.dto.ts).
    // A word typed twice asks for nothing more, and fifty of the same cost the database fifty conditions each.
    const words = [...new Map(text.split(/\s+/).filter((word) => word.length > 0).map((word) => [word.toLowerCase(), word])).values()];
    // Prisma writes `contains` with mode 'insensitive' as ILIKE and hands the text over as it is, so `%`, `_` and `\` are escaped here: "%%" is not a search for everyone.
    const has = (word: string) => ({ contains: word.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' as const });
    const named = words.map((word) => ({ name: has(word) }));
    const asked = text.split(/\s+/).filter((word) => word.length > 0).join(' ');
    const starts = (word: string) => ({ startsWith: has(word).contains, mode: 'insensitive' as const });
    // The three rounds people are asked in: every word the start of a name or the class, then anywhere in them, then in the e-mail address too.
    const rounds = ([[starts, false], [has, false], [has, true]] as const).map(([match, address]) =>
      words.map((word) => ({
        OR: [{ firstName: match(word) }, { lastName: match(word) }, ...(address ? [{ email: match(word) }] : []), { studentGroup: { name: match(word) } }],
      })),
    );
    return this.prisma.withRls(user, async (tx) => {
      const year = await tx.academicYear.findFirst({ where: { schoolId, isActive: true }, select: { id: true } });
      // All that match, then ranked: a school has some hundreds of each, and the database's order cuts the name typed whole off the end.
      const groups = year && !pupils
        ? ranked(await tx.studentGroup.findMany({ where: { schoolId, academicYearId: year.id, AND: named }, select: { id: true, name: true, kind: true } }), asked)
        : [];
      const rooms = pupils ? [] : ranked(await tx.room.findMany({ where: { schoolId, AND: named }, select: { id: true, name: true } }), asked);
      const left = SEARCH_LIMIT - Math.min(groups.length, SEARCH_PLACES) - Math.min(rooms.length, SEARCH_PLACES);
      const found = (where: Prisma.UserWhereInput, take: number) =>
        tx.user.findMany({
          where,
          select: { id: true, role: true, firstName: true, lastName: true, isActive: true, teaches: true, studentGroupId: true, studentGroup: { select: { ...CLASS_WITH_YEAR, academicYearId: true } } },
          orderBy: [{ isActive: 'desc' }, { lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }],
          take,
        });
      // Each round fills the places the ones before left. In one alphabetical list "Ström" stands after every Bergström, and the address holds the school's or the town's name,
      // which is often a surname too (@bergaskolan, @stockholm): a search for Berg would answer the school from A.
      const people: Awaited<ReturnType<typeof found>> = [];
      for (const round of rounds) {
        if (people.length > left) break;
        people.push(
          ...(await found({ schoolId, ...(pupils ? { role: 'STUDENT', isActive: true } : {}), id: { notIn: people.map((person) => person.id) }, AND: round }, left + 1 - people.length)),
        );
      }
      const answered = people.slice(0, left);
      const marks =
        answered.length > 0
          ? await tx.personProtection.findMany({ where: { schoolId, userId: { in: answered.map((person) => person.id) } }, select: { userId: true } })
          : [];
      const marked = new Set(marks.map((mark) => mark.userId));
      // The day is Sweden's, as app.pupil_is_of_age counts it. Asked for pupils alone, where the box for an absence report says it.
      const adults =
        pupils && answered.length > 0
          ? await tx.pupilAdultDate.findMany({
              where: { schoolId, userId: { in: answered.map((person) => person.id) }, adultFrom: { lte: todayInZone('Europe/Stockholm') } },
              select: { userId: true },
            })
          : [];
      const grown = new Set(adults.map((row) => row.userId));
      await recordRead(tx, 'PEOPLE', answered.map((person) => person.id), user.channel);
      return {
        groups: groups.slice(0, SEARCH_PLACES),
        rooms: rooms.slice(0, SEARCH_PLACES),
        // The grundschema shows the active year: a pupil who left keeps last year's class, whose name is said and which no link opens.
        people: answered.map(({ studentGroupId, studentGroup, ...person }) => ({
          ...person,
          classId: studentGroup && studentGroup.academicYearId === year?.id ? studentGroupId : null,
          className: classLabel(studentGroup, new Date()),
          ...(marked.has(person.id) ? { protectedIdentity: true as const } : {}),
          ...(grown.has(person.id) ? { ofAge: true as const } : {}),
        })),
        more: groups.length > SEARCH_PLACES || rooms.length > SEARCH_PLACES || people.length > left,
      };
    });
  }
}
