import { Injectable, NotFoundException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { recordRead } from '../access-log/access-log';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { consentStateOf, type ConsentKind, type StateAsk } from '../checklists/consent-state';
import { requireSchoolId } from '../common/utils/request-context';
import { todayInZone } from '../common/utils/time';
import { PrismaService } from '../database/prisma.service';
import { readClassGaps } from './pupil-gaps.read';
import { remainingOf, type OnboardingFacts, type PupilOnboarding } from './pupil-onboarding';

/** app.ack_status's columns used here. */
interface AskRow {
  request_id: string;
  student_id: string;
  asked: number;
  waiting: number;
  met: boolean;
}

const byName = new Intl.Collator('sv', { numeric: true });
const dayOf = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * Ny elev (GET /api/v1/pupil-onboarding/:studentId): one pupil's class, guardians, halves and groups and what is left to
 * do (pupil-onboarding.ts). It reads in one transaction as the person asking, under row security, and writes nothing:
 * every change the page makes goes through the route that owns it. Read in the läslogg as the pupil and their guardians.
 */
@Injectable()
export class PupilOnboardingService {
  constructor(private readonly prisma: PrismaService) {}

  async read(studentId: string, user: AuthenticatedUser): Promise<PupilOnboarding> {
    const schoolId = requireSchoolId(user);
    const now = new Date();
    return this.prisma.withRls(user, async (tx) => {
      const pupil = await tx.user.findFirst({
        where: { id: studentId, schoolId, role: 'STUDENT' },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          isActive: true,
          invitedAt: true,
          adultDate: { select: { adultFrom: true } },
          studentGroup: {
            select: { id: true, name: true, academicYearId: true, academicYear: { select: { name: true, isActive: true, startDate: true } } },
          },
        },
      });
      if (!pupil) throw new NotFoundException({ message: 'Personen finns inte.', code: 'PERSON_NOT_FOUND' });

      const home = pupil.studentGroup;
      const yearId = home?.academicYearId ?? (await tx.academicYear.findFirst({ where: { schoolId, isActive: true }, select: { id: true } }))?.id ?? null;

      const links = await tx.guardianStudent.findMany({
        where: { studentId },
        select: { id: true, guardian: { select: { id: true, firstName: true, lastName: true, email: true, invitedAt: true, isActive: true } } },
        orderBy: [{ guardian: { lastName: 'asc' } }, { guardian: { firstName: 'asc' } }, { guardianId: 'asc' }],
      });

      const [gaps] = home && yearId ? await readClassGaps(tx, user, yearId, [home.id]) : [];
      const halves = gaps?.halves ?? [];
      const memberships =
        yearId === null
          ? []
          : await tx.studentGroupMember.findMany({
              where: { studentId, studentGroup: { academicYearId: yearId } },
              select: { studentGroup: { select: { id: true, name: true, halfOfId: true } } },
            });
      const adultFrom = pupil.adultDate ? dayOf(pupil.adultDate.adultFrom) : null;

      const facts: OnboardingFacts = {
        pupil: {
          id: pupil.id,
          firstName: pupil.firstName,
          lastName: pupil.lastName,
          email: pupil.email,
          phone: pupil.phone,
          isActive: pupil.isActive,
          invitedAt: pupil.invitedAt ? pupil.invitedAt.toISOString() : null,
          adultFrom,
          // The day is Sweden's, as app.pupil_is_of_age counts it.
          ofAge: adultFrom === null ? null : adultFrom <= dayOf(todayInZone('Europe/Stockholm', now)),
        },
        placement: home
          ? {
              classId: home.id,
              className: home.name,
              academicYearId: home.academicYearId,
              academicYearName: home.academicYear.name,
              isActive: home.academicYear.isActive,
              starts: !home.academicYear.isActive && home.academicYear.startDate.getTime() > now.getTime() ? dayOf(home.academicYear.startDate) : null,
            }
          : null,
        groupYearId: yearId,
        guardians: links.map(({ id, guardian }) => ({
          linkId: id,
          guardianId: guardian.id,
          firstName: guardian.firstName,
          lastName: guardian.lastName,
          email: guardian.email,
          invitedAt: guardian.invitedAt ? guardian.invitedAt.toISOString() : null,
          isActive: guardian.isActive,
        })),
        halves: halves.map(({ id, name }) => ({ id, name })),
        halfId: halves.find((half) => half.memberIds.has(studentId))?.id ?? null,
        groups: memberships
          .map((row) => row.studentGroup)
          .filter((group) => group.halfOfId === null)
          .map(({ id, name }) => ({ id, name }))
          .sort((a, b) => byName.compare(a.name, b.name) || (a.id < b.id ? -1 : 1)),
        divisions: (gaps?.divisions ?? []).map((division) => ({ key: division.key, groups: division.groups, member: division.covered.has(studentId) })),
        consents: home && pupil.isActive ? await unaskedConsents(tx, schoolId, home.id, studentId) : [],
      };

      const people = [studentId, ...links.map((link) => link.guardian.id)];
      await recordRead(tx, 'PEOPLE', people, user.channel);
      if (links.length > 0) await recordRead(tx, 'GUARDIANS', people, user.channel);
      await recordRead(tx, 'ROSTER', [studentId], user.channel);
      return { ...facts, remaining: remainingOf(facts) };
    });
  }
}

/**
 * The class's open consent lists where the pupil has neither an answer nor a request that waits: what the list itself
 * calls MISSING (consent-state.ts). A request made before the pupil came did not reach their guardians.
 */
async function unaskedConsents(tx: PrismaClient, schoolId: string, classId: string, studentId: string): Promise<{ listId: string; title: string }[]> {
  const lists = await tx.consentList.findMany({
    where: { schoolId, studentGroupId: classId, closedAt: null },
    select: { id: true, title: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  if (lists.length === 0) return [];
  const listIds = lists.map((list) => list.id);
  const entries = await tx.consentEntry.findMany({
    where: { schoolId, studentId, listId: { in: listIds } },
    select: { id: true, listId: true, kind: true, recordedAt: true },
  });
  const asks = await tx.consentAsk.findMany({ where: { schoolId, listId: { in: listIds } }, select: { ackRequestId: true, listId: true, createdAt: true } });
  const requestIds = asks.map((ask) => ask.ackRequestId);
  const status =
    requestIds.length === 0
      ? []
      : await tx.$queryRaw<AskRow[]>`SELECT request_id, student_id, asked, waiting, met FROM app.ack_status(${requestIds}::uuid[])`;

  return lists
    .filter((list) => {
      const own = entries.filter((entry) => entry.listId === list.id);
      const waiting: StateAsk[] = asks.flatMap((ask) => {
        const found = ask.listId === list.id ? status.find((row) => row.request_id === ask.ackRequestId && row.student_id === studentId) : undefined;
        return found ? [{ requestId: ask.ackRequestId, askedAt: ask.createdAt, asked: found.asked, waiting: found.waiting, met: found.met }] : [];
      });
      return consentStateOf(own.map((entry) => ({ id: entry.id, kind: entry.kind as ConsentKind, recordedAt: entry.recordedAt })), waiting).state === 'MISSING';
    })
    .map((list) => ({ listId: list.id, title: list.title }));
}
