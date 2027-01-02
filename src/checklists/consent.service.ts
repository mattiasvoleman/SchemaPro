import { ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import { AckService } from '../ack/ack.service';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { requireSchoolId, requireUserId } from '../common/utils/request-context';
import { WRITE_CONFLICT } from '../common/utils/prisma-errors';
import { todayInZone } from '../common/utils/time';
import { PrismaService } from '../database/prisma.service';
import {
  CHECKLIST_DATE_IN_THE_FUTURE,
  CHECKLIST_DATE_INVALID,
  CHECKLIST_NOT_FOUND,
  CHECKLIST_NOT_YOUR_PUPIL,
  CHECKLIST_UNKNOWN_PUPIL,
  CONSENT_ALL_OF_AGE,
  CONSENT_PUPIL_NOT_ON_LIST,
  CONSENT_FOOTER,
  CONSENT_KVITTENS_OFF,
  CONSENT_LIST_CLOSED,
  CONSENT_LIST_EXISTS,
  CONSENT_NOBODY_TO_ASK,
  CONSENT_NOT_A_CLASS,
  CONSENT_NOT_YOUR_CLASS,
  CONSENT_TITLE_PREFIX,
  TITLE_MAX,
  adminWrites,
  canVoidProof,
  messageOf,
  protectedAmong,
  refusalName,
  translateRefusal,
} from './checklists';
import type {
  ChecklistSettings,
  ConsentAsked,
  ConsentClosed,
  ConsentDetail,
  ConsentEntryView,
  ConsentListItem,
  ConsentRow,
  ConsentWritten,
  PupilCard,
} from './checklists-views';
import { consentStateOf, countStates, inOrder, type ConsentKind, type StateAsk } from './consent-state';
import type { AskConsentDto, ConsentListsQueryDto, CreateConsentListDto, RecordConsentDto } from './dto/checklists.dto';

/** The name the database refuses a consent question about a pupil of age with (consent_asks_of_age_guard, CL422). */
const CONSENT_PUPIL_OF_AGE = 'CONSENT_PUPIL_OF_AGE';
const fullName = (person: { firstName: string; lastName: string }) => `${person.firstName} ${person.lastName}`;
const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const asDay = (day: string) => new Date(`${day}T00:00:00.000Z`);
/** The guardian's title of a consent request: the list's, after the prefix, at most the request's 120 characters. */
const requestTitle = (listTitle: string) => {
  const whole = `${CONSENT_TITLE_PREFIX}${listTitle}`;
  return whole.length <= TITLE_MAX ? whole : `${whole.slice(0, TITLE_MAX - 1)}…`;
};

/** The database's rows of app.ack_status. */
interface StatusRow {
  request_id: string;
  student_id: string;
  asked: number;
  acked: number;
  waiting: number;
  met: boolean;
}

interface ListRow {
  id: string;
  schoolId: string;
  studentGroupId: string | null;
  groupName: string;
  title: string;
  body: string;
  createdById: string | null;
  createdAt: Date;
  closedAt: Date | null;
}

interface Person {
  id: string;
  firstName: string;
  lastName: string;
  isActive: boolean;
  studentGroupId: string | null;
  studentGroup: { name: string } | null;
}

const PERSON = {
  id: true,
  firstName: true,
  lastName: true,
  isActive: true,
  studentGroupId: true,
  studentGroup: { select: { name: true } },
} as const;

/**
 * Samtyckeslistor per klass (F5): a list for a class (fotografering, publicering, utflykter), and an answer for each
 * pupil on it, which comes from the guardian.
 *
 * HOW A CONSENT IS GIVEN. Staff write it down from a paper, a call or a meeting (who and when are the database's),
 * or ask the guardians in the app and on the web through Kvittens (F4) with the rule ALL, which is the only
 * confirmation there is: when the last guardian a request asked has confirmed, a trigger writes the pupil's answer
 * (source KVITTENS), unless staff have written a WITHDRAWN or a DECLINED since the request was made: the last confirmation
 * of an older request does not undo it, and only a request made after it (asking again) grants it again. A consent is taken
 * back with another answer, WITHDRAWN, and the list shows it at once.
 *
 * WHAT A CONSENT IS NOW is consent-state.ts's one definition: the latest answer, or ASKED while a request made after
 * it waits for a guardian. Nothing stores "who has consented".
 *
 * WHO. A teacher writes for their mentees (the mentor definition of Kvittens and the frånvarobevakning) and reads the
 * pupils they teach or mentor; an administrator under Drift writes for any pupil. The database says the same.
 *
 * WHAT IS READ AND RECORDED. Opening a list or a pupil reads pupils' names and their answers: PEOPLE. The list of
 * lists names nobody and is not recorded. The class's pupils are as they are placed now (a list is about the class as
 * it is; after the rollover the class is empty and the list shows the pupils who have an answer on it).
 */
@Injectable()
export class ConsentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ack: AckService,
  ) {}

  async settings(user: AuthenticatedUser): Promise<ChecklistSettings> {
    return this.prisma.withRls(user, async (tx) => ({ kvittens: await this.kvittensOn(tx) }));
  }

  // -------------------------------------------------------------------
  // Lists

  async lists(user: AuthenticatedUser, query: ConsentListsQueryDto = {}): Promise<ConsentListItem[]> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      const lists = await tx.consentList.findMany({
        where: {
          schoolId,
          ...(query.classId ? { studentGroupId: query.classId } : {}),
          ...(query.includeClosed ? {} : { closedAt: null }),
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      });
      return this.items(tx, user, lists);
    });
  }

  async createList(dto: CreateConsentListDto, user: AuthenticatedUser): Promise<ConsentListItem> {
    const schoolId = requireSchoolId(user);
    return this.refusing(() =>
      this.prisma.withRls(user, async (tx) => {
        const klass = await tx.studentGroup.findFirst({ where: { id: dto.classId, schoolId, kind: 'CLASS' }, select: { id: true } });
        if (!klass) throw new UnprocessableEntityException({ code: CONSENT_NOT_A_CLASS, message: messageOf(CONSENT_NOT_A_CLASS) });
        // A teacher makes lists for the classes they have a mentee in (the policy says the same; this answers first with a code).
        if (user.role === Role.TEACHER && !(await this.idsOf(tx, 'checklist_mentee_class_ids')).includes(klass.id)) {
          throw new ForbiddenException({ code: CONSENT_NOT_YOUR_CLASS, message: messageOf(CONSENT_NOT_YOUR_CLASS) });
        }
        const list = await tx.consentList.create({ data: { schoolId, studentGroupId: klass.id, title: dto.title, body: dto.body } });
        return (await this.items(tx, user, [list]))[0]!;
      }),
    );
  }

  /**
   * A list and where each pupil stands. `forPaper` builds the sheet that is printed: a pupil with a protected identity is left out
   * (the database says who, app.checklist_protected_ids) and counted in `heldOut`, and the counts are of the pupils kept.
   */
  async detail(id: string, user: AuthenticatedUser, forPaper = false): Promise<ConsentDetail> {
    return this.prisma.withRls(user, async (tx) => {
      const list = await this.listOf(tx, user, id);
      const ofAge = await this.pupilsOfAge(tx, list.id);
      const noes = await this.noesStanding(tx, list.id);
      const all = ((await this.build(tx, user, [list])).get(list.id) ?? []).map((row) => ({
        ...row,
        ofAge: row.canWrite && ofAge.has(row.studentId),
        guardianNoOn: row.canWrite ? (noes.get(row.studentId) ?? null) : null,
      }));
      const marked = forPaper ? await protectedAmong(tx, all.map((row) => row.studentId)) : new Set<string>();
      const rows = all.filter((row) => !marked.has(row.studentId));
      const item = (await this.items(tx, user, [list], new Map([[list.id, rows]])))[0]!;
      await recordRead(tx, 'PEOPLE', rows.map((row) => row.studentId), user.channel);
      return {
        list: { ...item, body: list.body },
        kvittens: await this.kvittensOn(tx),
        canClose: user.role === Role.SCHOOL_ADMIN ? adminWrites(user) : list.createdById === requireUserId(user),
        rows,
        heldOut: all.length - rows.length,
      };
    });
  }

  async close(id: string, user: AuthenticatedUser): Promise<ConsentClosed> {
    return this.refusing(() =>
      this.prisma.withRls(user, async (tx) => {
        const [row] = await tx.$queryRaw<Array<{ at: Date }>>`SELECT app.checklist_close_list(${id}::uuid) AS "at"`;
        return { closedAt: row!.at.toISOString() };
      }),
    );
  }

  // -------------------------------------------------------------------
  // Answers

  /**
   * Writes an answer for each pupil: a consent given on paper, a no, or a consent taken back. A teacher writes for
   * their mentees only. A consent that stands (the latest answer that counts) can be taken back whatever has become of
   * the list and the pupil; every other answer needs an open list and an active pupil. The database says the same.
   */
  async record(id: string, dto: RecordConsentDto, user: AuthenticatedUser): Promise<ConsentWritten> {
    const schoolId = requireSchoolId(user);
    const studentIds = [...new Set(dto.studentIds)];
    return this.refusing(() =>
      this.prisma.withRls(user, async (tx) => {
        const list = await this.listOf(tx, user, id);
        const standing = dto.kind === 'WITHDRAWN' ? await this.standingConsents(tx, schoolId, list.id, studentIds) : new Set<string>();
        if (list.closedAt && !studentIds.every((studentId) => standing.has(studentId))) {
          throw new ConflictException({ code: CONSENT_LIST_CLOSED, message: messageOf(CONSENT_LIST_CLOSED) });
        }
        await this.requireWritable(tx, user, schoolId, studentIds, standing);
        const day = await this.dayOf(tx, schoolId, dto.givenOn);
        await tx.consentEntry.createMany({
          data: studentIds.map((studentId) => ({
            schoolId,
            listId: list.id,
            studentId,
            kind: dto.kind,
            givenOn: day,
            givenBy: dto.givenBy ?? null,
            note: dto.note ?? null,
          })),
        });
        return { written: studentIds.length };
      }),
    );
  }

  /**
   * Asks the guardians of the pupils through Kvittens, with the rule ALL, and links the request to the list in the same
   * transaction. Left without pupils it asks every pupil of the list who has no answer; the title and the text are the
   * list's, with the sentence that says a confirmation is the consent.
   */
  async ask(id: string, dto: AskConsentDto, user: AuthenticatedUser): Promise<ConsentAsked> {
    const schoolId = requireSchoolId(user);
    const chosen = await this.prisma.withRls(user, async (tx) => {
      const list = await this.listOf(tx, user, id);
      if (list.closedAt) throw new ConflictException({ code: CONSENT_LIST_CLOSED, message: messageOf(CONSENT_LIST_CLOSED) });
      if (!(await this.kvittensOn(tx))) throw new ConflictException({ code: CONSENT_KVITTENS_OFF, message: 'Skolan har inte slagit på kvittens.' });
      let studentIds: string[];
      if (dto.studentIds) {
        studentIds = [...new Set(dto.studentIds)];
        await this.requireWritable(tx, user, schoolId, studentIds);
        await this.requireOnList(tx, schoolId, list, studentIds);
      } else {
        const rows = (await this.build(tx, user, [list])).get(list.id) ?? [];
        studentIds = rows.filter((row) => row.inClass && row.canWrite && row.state === 'MISSING').map((row) => row.studentId);
      }
      // A pupil of age answers for themself: no guardian is asked about them.
      const ofAge = await this.pupilsOfAge(tx, list.id);
      const asked = studentIds.filter((studentId) => !ofAge.has(studentId));
      if (asked.length === 0) {
        const code = studentIds.length > 0 ? CONSENT_ALL_OF_AGE : CONSENT_NOBODY_TO_ASK;
        throw new UnprocessableEntityException({ code, message: messageOf(code) });
      }
      return { list, studentIds: asked, ofAge: studentIds.length - asked.length };
    });
    try {
      const { created } = await this.ack.createThen(
        {
          // A title the prefix pushes past the request's 120 characters is cut with an ellipsis, not silently.
          title: requestTitle(chosen.list.title),
          body: `${chosen.list.body}\n\n${CONSENT_FOOTER}`,
          rule: 'ALL',
          studentIds: chosen.studentIds,
        },
        user,
        async (tx, request) => {
          await tx.consentAsk.createMany({ data: [{ ackRequestId: request.id, schoolId, listId: chosen.list.id }] });
        },
        { consent: true },
      );
      return { requestId: created.id, pupils: created.pupils, guardians: created.guardians, withoutGuardian: created.withoutGuardian, ofAge: chosen.ofAge };
    } catch (error) {
      // A pupil who came of age between the reading above and the writing: nothing was written, and the next try leaves them out.
      if (refusalName(error) === CONSENT_PUPIL_OF_AGE) {
        throw new ConflictException({ code: WRITE_CONFLICT, message: 'Något ändrades medan frågan skrevs, så inget skickades. Försök igen.' });
      }
      const refusal = translateRefusal(error);
      if (refusal) throw refusal;
      throw error;
    }
  }

  // -------------------------------------------------------------------
  // A pupil's card

  /** What a pupil has had instruction in (every tick, voided ones with why) and where they stand on each list. */
  async student(studentId: string, user: AuthenticatedUser): Promise<PupilCard> {
    const schoolId = requireSchoolId(user);
    return this.prisma.withRls(user, async (tx) => {
      if (user.role === Role.TEACHER) {
        const visible = await this.idsOf(tx, 'checklist_visible_ids');
        if (!visible.includes(studentId)) throw new NotFoundException({ code: CHECKLIST_NOT_FOUND, message: messageOf(CHECKLIST_NOT_FOUND) });
      }
      const pupil = await tx.user.findFirst({ where: { id: studentId, schoolId, role: 'STUDENT' }, select: PERSON });
      if (!pupil) throw new NotFoundException({ code: CHECKLIST_NOT_FOUND, message: messageOf(CHECKLIST_NOT_FOUND) });

      const proofs = await tx.instructionProof.findMany({
        where: { schoolId, studentId },
        orderBy: [{ instructedOn: 'desc' }, { recordedAt: 'desc' }, { id: 'asc' }],
      });
      const templates = await tx.instructionTemplate.findMany({ where: { schoolId, id: { in: [...new Set(proofs.map((proof) => proof.templateId))] } } });
      const subjects = await tx.subject.findMany({
        where: { id: { in: templates.map((template) => template.subjectId).filter((s): s is string => s !== null) } },
        select: { id: true, name: true },
      });
      const subjectName = new Map(subjects.map((subject) => [subject.id, subject.name]));
      const templateOf = new Map(templates.map((template) => [template.id, template]));
      const names = await this.namesOf(tx, schoolId, proofs.flatMap((proof) => [proof.instructorId, proof.recordedById, proof.voidedById]));

      const lists = await tx.consentList.findMany({
        where: {
          schoolId,
          OR: [{ entries: { some: { studentId } } }, ...(pupil.studentGroupId ? [{ studentGroupId: pupil.studentGroupId, closedAt: null }] : [])],
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      });
      const built = await this.build(tx, user, lists);
      await recordRead(tx, 'PEOPLE', [studentId], user.channel);
      return {
        student: { id: pupil.id, name: fullName(pupil), className: pupil.studentGroup?.name ?? null },
        proofs: proofs.map((proof) => {
          const template = templateOf.get(proof.templateId);
          return {
            id: proof.id,
            instructedOn: dayOf(proof.instructedOn),
            instructorId: proof.instructorId,
            instructorName: proof.instructorId ? (names.get(proof.instructorId) ?? null) : null,
            recordedByName: proof.recordedById ? (names.get(proof.recordedById) ?? null) : null,
            recordedAt: proof.recordedAt.toISOString(),
            note: proof.note,
            canVoid: canVoidProof(user, proof.recordedById),
            templateId: proof.templateId,
            templateTitle: template?.title ?? '',
            subjectName: template?.subjectId ? (subjectName.get(template.subjectId) ?? null) : null,
            voidedAt: proof.voidedAt ? proof.voidedAt.toISOString() : null,
            voidedByName: proof.voidedById ? (names.get(proof.voidedById) ?? null) : null,
            voidReason: proof.voidReason,
          };
        }),
        consents: lists.flatMap((list) => {
          const row = built.get(list.id)?.find((candidate) => candidate.studentId === studentId);
          return row ? [{ listId: list.id, title: list.title, className: list.groupName, closed: list.closedAt !== null, state: row.state, entry: row.entry, canWithdraw: row.canWithdraw }] : [];
        }),
      };
    });
  }

  // -------------------------------------------------------------------
  // Helpers

  /** Runs the work and answers a refusal of the database (a trigger's or a function's) as the HTTP error it is. */
  private async refusing<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2002') {
        throw new ConflictException({ code: CONSENT_LIST_EXISTS, message: messageOf(CONSENT_LIST_EXISTS) });
      }
      const refusal = translateRefusal(error);
      if (refusal) throw refusal;
      throw error;
    }
  }

  /** The list's pupils of age among those the caller may write for; the database says who, and never the day. */
  private async pupilsOfAge(tx: PrismaClient, listId: string): Promise<Set<string>> {
    const [row] = await tx.$queryRaw<Array<{ ids: string[] | null }>>`SELECT app.consent_pupils_of_age(${listId}::uuid)::text[] AS "ids"`;
    return new Set(row?.ids ?? []);
  }

  /** The list's pupils a guardian has a standing no about, with its day, among those the caller may write for. */
  private async noesStanding(tx: PrismaClient, listId: string): Promise<Map<string, string>> {
    const rows = await tx.$queryRaw<Array<{ id: string; on: string }>>`SELECT student_id::text AS "id", said_on::text AS "on" FROM app.consent_noes_standing(${listId}::uuid)`;
    return new Map(rows.map((row) => [row.id, row.on]));
  }

  private async kvittensOn(tx: PrismaClient): Promise<boolean> {
    const [row] = await tx.$queryRaw<Array<{ on: boolean | null }>>`SELECT app.ack_enabled() AS "on"`;
    return row?.on === true;
  }

  private async idsOf(tx: PrismaClient, fn: 'checklist_visible_ids' | 'ack_mentee_ids' | 'checklist_mentee_class_ids'): Promise<string[]> {
    const [row] = await tx.$queryRaw<Array<{ ids: string[] | null }>>(Prisma.sql`SELECT app.${Prisma.raw(fn)}() AS "ids"`);
    return row?.ids ?? [];
  }

  private async listOf(tx: PrismaClient, user: AuthenticatedUser, id: string): Promise<ListRow> {
    const list = await tx.consentList.findFirst({ where: { id, schoolId: requireSchoolId(user) } });
    if (!list) throw new NotFoundException({ code: CHECKLIST_NOT_FOUND, message: messageOf(CHECKLIST_NOT_FOUND) });
    return list;
  }

  /** Those of the pupils whose latest answer on the list that counts is a consent. */
  private async standingConsents(tx: PrismaClient, schoolId: string, listId: string, studentIds: string[]): Promise<Set<string>> {
    const entries = await tx.consentEntry.findMany({
      where: { schoolId, listId, studentId: { in: studentIds }, retractedAt: null },
      orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
      select: { studentId: true, kind: true },
    });
    // In the database's order, so the last of each pupil's answers is the one the map keeps.
    const latest = new Map(entries.map((entry) => [entry.studentId, entry.kind]));
    return new Set([...latest].filter(([, kind]) => kind === 'GRANTED').map(([studentId]) => studentId));
  }

  /** The pupils are active pupils of the school (or have a consent in `standing`), and for a teacher their mentees. */
  private async requireWritable(
    tx: PrismaClient,
    user: AuthenticatedUser,
    schoolId: string,
    studentIds: string[],
    standing: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    const pupils = await tx.user.findMany({ where: { id: { in: studentIds }, schoolId, role: 'STUDENT', isActive: true }, select: { id: true } });
    const active = new Set(pupils.map((pupil) => pupil.id));
    if (studentIds.some((studentId) => !active.has(studentId) && !standing.has(studentId))) {
      throw new UnprocessableEntityException({ code: CHECKLIST_UNKNOWN_PUPIL, message: messageOf(CHECKLIST_UNKNOWN_PUPIL) });
    }
    if (user.role === Role.TEACHER) {
      const mentees = new Set(await this.idsOf(tx, 'ack_mentee_ids'));
      if (studentIds.some((id) => !mentees.has(id))) {
        throw new ForbiddenException({ code: CHECKLIST_NOT_YOUR_PUPIL, message: messageOf(CHECKLIST_NOT_YOUR_PUPIL) });
      }
    }
  }

  /** The pupils are on the list: in its class, or with an answer on it. Only such a pupil can be asked about. */
  private async requireOnList(tx: PrismaClient, schoolId: string, list: ListRow, studentIds: string[]): Promise<void> {
    const members = list.studentGroupId
      ? await tx.user.findMany({ where: { id: { in: studentIds }, schoolId, studentGroupId: list.studentGroupId }, select: { id: true } })
      : [];
    const answered = await tx.consentEntry.findMany({ where: { schoolId, listId: list.id, studentId: { in: studentIds } }, select: { studentId: true } });
    const on = new Set([...members.map((member) => member.id), ...answered.map((entry) => entry.studentId)]);
    if (studentIds.some((studentId) => !on.has(studentId))) {
      throw new UnprocessableEntityException({ code: CONSENT_PUPIL_NOT_ON_LIST, message: messageOf(CONSENT_PUPIL_NOT_ON_LIST) });
    }
  }

  /** The given day, or today in the school's zone; not a day that has not come. */
  private async dayOf(tx: PrismaClient, schoolId: string, given: string | undefined): Promise<Date> {
    const school = await tx.school.findUnique({ where: { id: schoolId }, select: { timezone: true } });
    const today = todayInZone(school?.timezone ?? 'Europe/Stockholm');
    if (!given) return today;
    const day = asDay(given);
    if (Number.isNaN(day.getTime()) || dayOf(day) !== given) {
      throw new UnprocessableEntityException({ code: CHECKLIST_DATE_INVALID, message: messageOf(CHECKLIST_DATE_INVALID) });
    }
    if (day.getTime() > today.getTime()) {
      throw new UnprocessableEntityException({ code: CHECKLIST_DATE_IN_THE_FUTURE, message: messageOf(CHECKLIST_DATE_IN_THE_FUTURE) });
    }
    return day;
  }

  private async namesOf(tx: PrismaClient, schoolId: string, ids: Array<string | null>): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((id): id is string => typeof id === 'string'))];
    if (wanted.length === 0) return new Map();
    const people = await tx.user.findMany({ where: { schoolId, id: { in: wanted } }, select: { id: true, firstName: true, lastName: true } });
    return new Map(people.map((person) => [person.id, fullName(person)]));
  }

  /** The lists as items, with counts from the rows (given, or built here). */
  private async items(tx: PrismaClient, user: AuthenticatedUser, lists: ListRow[], given?: Map<string, ConsentRow[]>): Promise<ConsentListItem[]> {
    const rows = given ?? (await this.build(tx, user, lists));
    const names = await this.namesOf(tx, requireSchoolId(user), lists.map((list) => list.createdById));
    return lists.map((list) => ({
      id: list.id,
      title: list.title,
      classId: list.studentGroupId,
      className: list.groupName,
      createdAt: list.createdAt.toISOString(),
      createdByName: list.createdById ? (names.get(list.createdById) ?? null) : null,
      closedAt: list.closedAt ? list.closedAt.toISOString() : null,
      counts: countStates((rows.get(list.id) ?? []).map((row) => row.state)),
    }));
  }

  /**
   * The answers' and the requests' times to the microsecond, as text (UTC, fixed width): by answer id and by request id. A read of the
   * rows the caller can already read (the same school and lists as the two `findMany`s of `build`), under the caller's own row-level
   * security, so a row the caller cannot see has no time here either.
   */
  private async microsOf(
    tx: PrismaClient,
    schoolId: string,
    listIds: string[],
  ): Promise<{ entries: Map<string, string>; asks: Map<string, string> }> {
    const entries = await tx.$queryRaw<Array<{ id: string; us: string }>>`
      SELECT "id"::text AS id, to_char("recordedAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS us
        FROM "ConsentEntries" WHERE "schoolId" = ${schoolId}::uuid AND "listId" = ANY(${listIds}::uuid[])`;
    const asks = await tx.$queryRaw<Array<{ id: string; us: string }>>`
      SELECT "ackRequestId"::text AS id, to_char("createdAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS us
        FROM "ConsentAsks" WHERE "schoolId" = ${schoolId}::uuid AND "listId" = ANY(${listIds}::uuid[])`;
    return {
      entries: new Map((entries ?? []).map((row) => [row.id, row.us])),
      asks: new Map((asks ?? []).map((row) => [row.id, row.us])),
    };
  }

  /**
   * The rows of each list: the pupils of its class as they are placed now, and the pupils who have an answer on it (a
   * pupil who has moved or left keeps theirs), with the state from consent-state.ts. A teacher's rows are the pupils
   * they teach or mentor, which is what the database lets them read.
   */
  private async build(tx: PrismaClient, user: AuthenticatedUser, lists: ListRow[]): Promise<Map<string, ConsentRow[]>> {
    const schoolId = requireSchoolId(user);
    const result = new Map<string, ConsentRow[]>();
    if (lists.length === 0) return result;
    const isTeacher = user.role === Role.TEACHER;
    const visible = isTeacher ? new Set(await this.idsOf(tx, 'checklist_visible_ids')) : null;
    const mentees = isTeacher ? new Set(await this.idsOf(tx, 'ack_mentee_ids')) : null;
    const listIds = lists.map((list) => list.id);

    const entries = await tx.consentEntry.findMany({ where: { schoolId, listId: { in: listIds } }, orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }] });
    const asks = await tx.consentAsk.findMany({ where: { schoolId, listId: { in: listIds } } });
    // The times as the database keeps them, to the microsecond: a Date keeps milliseconds, and an answer and a request less than a
    // millisecond apart are ordered by the database and not by the page (consent-state.ts, g574-L-2).
    const micros = await this.microsOf(tx, schoolId, listIds);
    const requestIds = asks.map((ask) => ask.ackRequestId);
    const status =
      requestIds.length === 0
        ? []
        : await tx.$queryRaw<StatusRow[]>`SELECT request_id, student_id, asked, acked, waiting, met FROM app.ack_status(${requestIds}::uuid[])`;

    const classIds = [...new Set(lists.map((list) => list.studentGroupId).filter((id): id is string => id !== null))];
    const members: Person[] =
      classIds.length === 0 ? [] : await tx.user.findMany({ where: { schoolId, role: 'STUDENT', isActive: true, studentGroupId: { in: classIds } }, select: PERSON });
    const holders: Person[] = await tx.user.findMany({
      where: { schoolId, role: 'STUDENT', id: { in: [...new Set(entries.map((entry) => entry.studentId))] } },
      select: PERSON,
    });
    const people = new Map<string, Person>([...members, ...holders].map((person) => [person.id, person]));
    const names = await this.namesOf(tx, schoolId, entries.map((entry) => entry.recordedById));

    for (const list of lists) {
      const ids = new Set<string>();
      for (const member of members) if (member.studentGroupId === list.studentGroupId) ids.add(member.id);
      for (const entry of entries) if (entry.listId === list.id) ids.add(entry.studentId);
      const listAsks = asks.filter((ask) => ask.listId === list.id);
      const rows: ConsentRow[] = [];
      for (const id of ids) {
        if (visible && !visible.has(id)) continue;
        const person = people.get(id);
        if (!person) continue;
        const own = entries.filter((entry) => entry.listId === list.id && entry.studentId === id);
        // A guardian's no that has been taken back stays in the history and decides nothing.
        const counting = own.filter((entry) => !entry.retractedAt);
        const stateAsks: StateAsk[] = listAsks.flatMap((ask) => {
          const found = status.find((row) => row.request_id === ask.ackRequestId && row.student_id === id);
          return found
            ? [{ requestId: ask.ackRequestId, askedAt: ask.createdAt, askedAtUs: micros.asks.get(ask.ackRequestId), asked: found.asked, waiting: found.waiting, met: found.met }]
            : [];
        });
        const { state, latest, ask } = consentStateOf(
          counting.map((entry) => ({ id: entry.id, kind: entry.kind as ConsentKind, recordedAt: entry.recordedAt, recordedAtUs: micros.entries.get(entry.id) })),
          stateAsks,
        );
        const view = (entry: (typeof own)[number]): ConsentEntryView => ({
          id: entry.id,
          kind: entry.kind as ConsentKind,
          source: entry.source,
          givenOn: dayOf(entry.givenOn),
          givenBy: entry.givenBy,
          note: entry.note,
          recordedByName: entry.recordedById ? (names.get(entry.recordedById) ?? null) : null,
          recordedAt: entry.recordedAt.toISOString(),
          retractedAt: entry.retractedAt?.toISOString() ?? null,
        });
        const ordered = inOrder(own.map((entry) => ({ ...entry, recordedAtUs: micros.entries.get(entry.id) }))).reverse();
        rows.push({
          studentId: id,
          name: fullName(person),
          className: person.studentGroup?.name ?? null,
          inClass: person.isActive && list.studentGroupId !== null && person.studentGroupId === list.studentGroupId,
          state,
          entry: latest ? view(own.find((entry) => entry.id === latest.id)!) : null,
          history: ordered.map(view),
          ask: ask ? { askedAt: ask.askedAt.toISOString(), guardiansAsked: ask.asked, guardiansWaiting: ask.waiting } : null,
          canWrite: !list.closedAt && person.isActive && (mentees ? mentees.has(id) : adminWrites(user)),
          canWithdraw: latest?.kind === 'GRANTED' && (mentees ? mentees.has(id) : adminWrites(user)),
          ofAge: false,
          guardianNoOn: null,
        });
      }
      rows.sort((a, b) => a.name.localeCompare(b.name, 'sv') || (a.studentId < b.studentId ? -1 : 1));
      result.set(list.id, rows);
    }
    return result;
  }
}
