import type { PrismaClient } from '@prisma/client';
import type { NotificationsService } from '../notifications/notifications.service';
import { swedishWhen, type NoticeLesson } from './cover-notices';
import { sendAccepted, sendClosed, sendRequested, sendUnanswered } from './cover-request-notices';

jest.mock('./cover-notices', () => ({ ...jest.requireActual('./cover-notices'), readNoticeLessons: jest.fn() }));
import { readNoticeLessons } from './cover-notices';

/*
 * K3b (skiva 12, 2026-12-14): vad en kollega och den som frågade får höra om en vikariefråga, ord för ord. Modulen hade inget prov av sig själv; den prövades bara genom att en
 * tjänst anropade den med en låtsad notistjänst, så varje mening, varje ordning och varje singular/plural kunde ändras utan att något föll. En notis som säger "Uppdraget är
 * tillsatt" till den som fick det, eller som nämner fel antal pass, är ett fel som en människa läser. Här prövas varje funktion med de lektioner den läser, utan att nämna något
 * om vad lektionen handlar om (den regeln finns i modulens huvud).
 */

const TZ = 'Europe/Stockholm';
const tx = {} as PrismaClient;
const at = (iso: string) => new Date(iso);
const lesson = (id: string, iso: string): NoticeLesson => ({ id, startsAt: at(iso), subjectName: 'Matematik', groupName: '7A', roomName: 'A101', noted: false });

function setup(lessons: NoticeLesson[]) {
  (readNoticeLessons as jest.Mock).mockResolvedValue(new Map(lessons.map((l) => [l.id, l])));
  const notifyUsers = jest.fn().mockResolvedValue(undefined);
  return { notifications: { notifyUsers } as unknown as NotificationsService, notifyUsers };
}

const FIRST = lesson('l-1', '2027-02-02T07:00:00.000Z');
const SECOND = lesson('l-2', '2027-02-03T07:00:00.000Z');
const when = (l: NoticeLesson) => swedishWhen(l.startsAt, TZ);
const context = (ids: string[]) => ({ requestId: 'req-1', lessonIds: ids });

beforeEach(() => jest.clearAllMocks());

describe('sendRequested: the question, to the colleagues asked', () => {
  const args = (ids: string[], recipientIds = ['u-a', 'u-b']) => ({ schoolId: 's-1', timezone: TZ, context: context(ids), recipientIds, expiresAt: at('2027-02-01T15:30:00.000Z') });

  it('asks each colleague, once, with the lessons by id and time only, and the e-mail says how many and until when', async () => {
    const { notifications, notifyUsers } = setup([FIRST, SECOND]);

    await sendRequested(notifications, tx, args(['l-1', 'l-2']));

    expect(notifyUsers).toHaveBeenCalledTimes(1);
    expect(notifyUsers).toHaveBeenCalledWith(tx, {
      schoolId: 's-1',
      userIds: ['u-a', 'u-b'],
      type: 'COVER_REQUESTED',
      meta: {
        requestId: 'req-1',
        startsAt: '2027-02-02T07:00:00.000Z',
        lessonCount: 2,
        expiresAt: '2027-02-01T15:30:00.000Z',
        lessons: [
          { lessonId: 'l-1', startsAt: '2027-02-02T07:00:00.000Z' },
          { lessonId: 'l-2', startsAt: '2027-02-03T07:00:00.000Z' },
        ],
      },
      email: {
        subject: `Vikariefråga ${when(FIRST)}`,
        body: `Kan du vikariera 2 lektioner från ${when(FIRST)}? Svara i Rastra senast ${swedishWhen(at('2027-02-01T15:30:00.000Z'), TZ)}. Den som tackar ja först får uppdraget.`,
      },
    });
  });

  it('says "en lektion" for one, and takes the lessons in the order of their time, then of their id, whatever order they were named in', async () => {
    const { notifications, notifyUsers } = setup([FIRST]);
    await sendRequested(notifications, tx, args(['l-1']));
    expect((notifyUsers.mock.calls[0]![1] as { email: { body: string } }).email.body).toContain('Kan du vikariera en lektion från');

    const same = lesson('l-0', '2027-02-02T07:00:00.000Z');
    const later = lesson('l-3', '2027-02-02T08:00:00.000Z');
    const second = setup([later, FIRST, same]);
    await sendRequested(second.notifications, tx, args(['l-3', 'l-1', 'l-0']));
    const meta = (second.notifyUsers.mock.calls[0]![1] as { meta: { lessons: Array<{ lessonId: string }>; startsAt: string } }).meta;
    expect(meta.lessons.map((l) => l.lessonId)).toEqual(['l-0', 'l-1', 'l-3']);
    expect(meta.startsAt).toBe('2027-02-02T07:00:00.000Z');
  });

  it('leaves out a lesson it cannot find, and asks about the rest', async () => {
    const { notifications, notifyUsers } = setup([FIRST]);

    await sendRequested(notifications, tx, args(['l-gone', 'l-1']));

    expect((notifyUsers.mock.calls[0]![1] as { meta: { lessonCount: number } }).meta.lessonCount).toBe(1);
  });

  it('asks nobody when no lesson is found, or when nobody is asked, and reads the lessons first either way', async () => {
    const none = setup([]);
    await sendRequested(none.notifications, tx, args(['l-1']));
    expect(none.notifyUsers).not.toHaveBeenCalled();
    const nobody = setup([FIRST]);
    await sendRequested(nobody.notifications, tx, args(['l-1'], []));
    expect(nobody.notifyUsers).not.toHaveBeenCalled();
    expect(readNoticeLessons).toHaveBeenCalledWith(tx, ['l-1']);
  });
});

describe('sendAccepted: the answer, to the administrator who asked', () => {
  const args = (ids: string[], otherSchools = '') => ({ schoolId: 's-1', timezone: TZ, context: context(ids), senderId: 'u-admin', acceptedByName: 'Anna Berg', otherSchools });

  it('tells the administrator, alone, who said yes, to how many passes and from when, and that the assignment is on the schedule', async () => {
    const { notifications, notifyUsers } = setup([FIRST, SECOND]);

    await sendAccepted(notifications, tx, args(['l-1', 'l-2']));

    expect(notifyUsers).toHaveBeenCalledWith(tx, {
      schoolId: 's-1',
      userIds: ['u-admin'],
      type: 'COVER_REQUEST_ACCEPTED',
      meta: { requestId: 'req-1', startsAt: '2027-02-02T07:00:00.000Z', lessonCount: 2, acceptedByName: 'Anna Berg' },
      email: {
        subject: `Vikarie tillsatt ${when(FIRST)}`,
        body: `Anna Berg har tackat ja till 2 vikariepass från ${when(FIRST)}. Uppdraget är publicerat på schemat.`,
      },
    });
  });

  it('names the other school the colleague is also at then, in the notice and the e-mail', async () => {
    const one = setup([FIRST]);
    await sendAccepted(one.notifications, tx, args(['l-1'], 'Norraskolan'));
    const told = one.notifyUsers.mock.calls[0]![1] as { meta: Record<string, unknown>; email: { body: string } };
    expect(told.meta.otherSchools).toBe('Norraskolan');
    expect(told.email.body).toBe(`Anna Berg har tackat ja till ett vikariepass från ${when(FIRST)}. Uppdraget är publicerat på schemat. Anna Berg står också på Norraskolan den tiden.`);

    const two = setup([FIRST, SECOND]);
    await sendAccepted(two.notifications, tx, args(['l-1', 'l-2'], 'Norraskolan'));
    expect((two.notifyUsers.mock.calls[0]![1] as { email: { body: string } }).email.body).toBe(
      `Anna Berg har tackat ja till 2 vikariepass från ${when(FIRST)}. Uppdraget är publicerat på schemat. Anna Berg står också på Norraskolan någon av tiderna.`,
    );
  });

  it('says "ett vikariepass" for one', async () => {
    const { notifications, notifyUsers } = setup([FIRST]);

    await sendAccepted(notifications, tx, args(['l-1']));

    expect((notifyUsers.mock.calls[0]![1] as { email: { body: string } }).email.body).toBe(`Anna Berg har tackat ja till ett vikariepass från ${when(FIRST)}. Uppdraget är publicerat på schemat.`);
  });

  it('tells nobody when no lesson is found', async () => {
    const { notifications, notifyUsers } = setup([]);

    await sendAccepted(notifications, tx, args(['l-1']));

    expect(notifyUsers).not.toHaveBeenCalled();
  });
});

describe('sendClosed: the end of the question, to the colleagues who did not get it', () => {
  const args = (reason: 'TAKEN' | 'WITHDRAWN' | 'NOT_NEEDED', over: Record<string, unknown> = {}) => ({
    schoolId: 's-1',
    timezone: TZ,
    context: context(['l-1', 'l-2']),
    recipientIds: ['u-a'],
    reason,
    ...over,
  });

  it.each([
    ['TAKEN', (w: string) => `Uppdraget är tillsatt ${w}`, (w: string) => `Vikariefrågan om 2 lektioner från ${w} är redan tillsatt av en kollega. Tack för att du ville hjälpa till.`],
    ['WITHDRAWN', (w: string) => `Vikariefrågan är återkallad ${w}`, (w: string) => `Vikariefrågan om 2 lektioner från ${w} är återkallad. Du behöver inte svara.`],
    ['NOT_NEEDED', (w: string) => `Vikariefrågan behövs inte längre ${w}`, (w: string) => `Vikariefrågan om 2 lektioner från ${w} behövs inte längre. Du behöver inte svara.`],
  ] as const)('says %s in its own sentence, with the reason in the meta and the lessons by id and time', async (reason, subject, body) => {
    const { notifications, notifyUsers } = setup([FIRST, SECOND]);

    await sendClosed(notifications, tx, args(reason));

    expect(notifyUsers).toHaveBeenCalledWith(tx, {
      schoolId: 's-1',
      userIds: ['u-a'],
      type: 'COVER_REQUEST_CLOSED',
      meta: {
        requestId: 'req-1',
        startsAt: '2027-02-02T07:00:00.000Z',
        lessonCount: 2,
        reason,
        lessons: [
          { lessonId: 'l-1', startsAt: '2027-02-02T07:00:00.000Z' },
          { lessonId: 'l-2', startsAt: '2027-02-03T07:00:00.000Z' },
        ],
      },
      email: { subject: subject(when(FIRST)), body: body(when(FIRST)) },
    });
  });

  it('says "en lektion" for one lesson', async () => {
    const { notifications, notifyUsers } = setup([FIRST]);

    await sendClosed(notifications, tx, args('WITHDRAWN', { context: context(['l-1']) }));

    expect((notifyUsers.mock.calls[0]![1] as { email: { body: string } }).email.body).toContain('Vikariefrågan om en lektion från');
  });

  it('tells it under a key per question when it is given one, so that nobody is told twice, and under none when it is not', async () => {
    const keyed = setup([FIRST]);
    await sendClosed(keyed.notifications, tx, args('TAKEN', { idempotencyKey: 'taken:abc' }));
    expect(keyed.notifyUsers.mock.calls[0]![1]).toMatchObject({ idempotencyKey: 'taken:abc:req-1' });
    const unkeyed = setup([FIRST]);
    await sendClosed(unkeyed.notifications, tx, args('TAKEN'));
    expect(unkeyed.notifyUsers.mock.calls[0]![1]).not.toHaveProperty('idempotencyKey');
  });

  it('tells nobody when no lesson is found or nobody is left to tell', async () => {
    const none = setup([]);
    await sendClosed(none.notifications, tx, args('TAKEN'));
    expect(none.notifyUsers).not.toHaveBeenCalled();
    const nobody = setup([FIRST]);
    await sendClosed(nobody.notifications, tx, args('TAKEN', { recipientIds: [] }));
    expect(nobody.notifyUsers).not.toHaveBeenCalled();
  });
});

describe('sendUnanswered: nobody said yes, to the administrator who asked', () => {
  const args = (ids: string[]) => ({ schoolId: 's-1', timezone: TZ, context: context(ids), senderId: 'u-admin' });

  it('says that nobody answered, in the same type as the colleagues’ end, with the reason UNANSWERED, and that the passes still need somebody', async () => {
    const { notifications, notifyUsers } = setup([FIRST, SECOND]);

    await sendUnanswered(notifications, tx, args(['l-1', 'l-2']));

    expect(notifyUsers).toHaveBeenCalledTimes(1);
    const call = notifyUsers.mock.calls[0]![1] as { userIds: string[]; type: string; meta: Record<string, unknown>; email: { subject: string; body: string } };
    expect(call).toMatchObject({ schoolId: 's-1', userIds: ['u-admin'], type: 'COVER_REQUEST_CLOSED' });
    expect(call.meta).toMatchObject({ requestId: 'req-1', lessonCount: 2, reason: 'UNANSWERED', startsAt: '2027-02-02T07:00:00.000Z' });
    expect(call.email.subject).toBe(`Ingen har tackat ja ${when(FIRST)}`);
    expect(call.email.body).toContain(`Ingen kollega tackade ja till vikariefrågan om 2 lektioner från ${when(FIRST)} innan den gick ut. Passen behöver`);
  });

  it('says it in the singular for one lesson, and tells nobody when no lesson is found', async () => {
    const one = setup([FIRST]);
    await sendUnanswered(one.notifications, tx, args(['l-1']));
    expect((one.notifyUsers.mock.calls[0]![1] as { email: { body: string } }).email.body).toContain('om en lektion från');
    expect((one.notifyUsers.mock.calls[0]![1] as { email: { body: string } }).email.body).toContain('Passet behöver');
    const none = setup([]);
    await sendUnanswered(none.notifications, tx, args(['l-1']));
    expect(none.notifyUsers).not.toHaveBeenCalled();
  });
});

describe('what no notice says, whoever it is sent to', () => {
  // The lessons of `setup` are called Matematik, 7A and A101: nothing a notice says may carry them, in the meta, in the subject line or in the text (the head of the module).
  const senders: Array<[string, (n: NotificationsService) => Promise<void>]> = [
    ['sendRequested', (n) => sendRequested(n, tx, { schoolId: 's-1', timezone: TZ, context: context(['l-1', 'l-2']), recipientIds: ['u-a'], expiresAt: at('2027-02-01T15:30:00.000Z') })],
    ['sendAccepted', (n) => sendAccepted(n, tx, { schoolId: 's-1', timezone: TZ, context: context(['l-1', 'l-2']), senderId: 'u-admin', acceptedByName: 'Anna Berg', otherSchools: 'Norraskolan' })],
    ['sendClosed TAKEN', (n) => sendClosed(n, tx, { schoolId: 's-1', timezone: TZ, context: context(['l-1']), recipientIds: ['u-a'], reason: 'TAKEN' })],
    ['sendClosed WITHDRAWN', (n) => sendClosed(n, tx, { schoolId: 's-1', timezone: TZ, context: context(['l-1']), recipientIds: ['u-a'], reason: 'WITHDRAWN' })],
    ['sendClosed NOT_NEEDED', (n) => sendClosed(n, tx, { schoolId: 's-1', timezone: TZ, context: context(['l-1']), recipientIds: ['u-a'], reason: 'NOT_NEEDED' })],
    ['sendUnanswered', (n) => sendUnanswered(n, tx, { schoolId: 's-1', timezone: TZ, context: context(['l-1', 'l-2']), senderId: 'u-admin' })],
  ];

  it.each(senders)('%s names no subject, class or room', async (_name, send) => {
    const { notifications, notifyUsers } = setup([FIRST, SECOND]);

    await send(notifications);

    expect(notifyUsers).toHaveBeenCalledTimes(1);
    const said = JSON.stringify(notifyUsers.mock.calls[0]![1]);
    for (const word of ['Matematik', '7A', 'A101']) expect(said).not.toContain(word);
  });
});
