import { planNotice, type Channels, type PlanSources, type PushTarget } from './notification-plan';
import type { QueuedNotice } from './notification-queue';
import type { NotificationKind } from './notifications.service';

/**
 * A type of PUSHED_OR_MAILED (Kommande's daily summary): a push to whoever has a device the push goes to, an e-mail to whoever has
 * none, never both to one person. Every other type goes both ways, as before.
 */

const row = (type: NotificationKind, people: string[]): QueuedNotice =>
  ({
    schoolId: 'school',
    entries: [{ type, meta: { day: '2027-01-12' }, n: people.length, email: { subject: 's', body: 'b' } }],
    recipientIds: people,
    notificationIds: people.map((id) => `notice-${id}`),
  }) as unknown as QueuedNotice;

const channels = (over: Partial<Channels> = {}): Channels => ({ mail: true, push: true, from: 'from@example.invalid', ...over });

const target = (user: string): PushTarget => ({ token_id: `token-${user}`, user_id: user, token: `expo-${user}`, locale: 'sv', timezone: 'Europe/Stockholm' });

/** `app` has a device (the push asks app.push_targets, which leaves out whoever opted out); `no` opted out. */
function sources(app: string[], no: string[] = []): PlanSources & { asked: string[][] } {
  const asked: string[][] = [];
  return {
    asked,
    optOuts: async (_school, userIds) => new Set(userIds.filter((id) => no.includes(id))),
    addresses: async (_school, userIds) => new Map(userIds.filter((id) => id !== 'nomail').map((id) => [id, `${id}@example.invalid`])),
    pushTargets: async (_school, userIds) => {
      asked.push(userIds);
      return userIds.filter((id) => app.includes(id) && !no.includes(id)).map(target);
    },
  };
}

const mailed = (plan: Awaited<ReturnType<typeof planNotice>>) => plan.mail.flatMap((packet) => packet.bcc).sort();
const pushed = (plan: Awaited<ReturnType<typeof planNotice>>) => plan.push.flat().map((push) => push.t).sort();

describe('planNotice, a type that is pushed or mailed', () => {
  it('pushes to whoever has the app and mails whoever has not, and neither to whoever said no', async () => {
    const plan = await planNotice(row('COMING_DIGEST', ['app', 'web', 'no', 'nomail']), channels(), sources(['app'], ['no']));
    expect(pushed(plan)).toEqual(['token-app']);
    expect(mailed(plan)).toEqual(['web@example.invalid']);
    expect(plan.push.flat()[0]).toMatchObject({ ti: 'Kommande', b: 'Kommande har ändrats. Öppna appen för att se mer.', y: 'COMING_DIGEST' });
  });

  it('mails everybody who has not said no when push is off', async () => {
    const asked = sources(['app'], ['no']);
    const plan = await planNotice(row('COMING_DIGEST', ['app', 'web', 'no']), channels({ push: false }), asked);
    expect(mailed(plan)).toEqual(['app@example.invalid', 'web@example.invalid']);
    expect(plan.push).toEqual([]);
    expect(asked.asked).toEqual([]);
  });

  it('pushes alone when nothing can be mailed', async () => {
    const plan = await planNotice(row('COMING_DIGEST', ['app', 'web']), channels({ mail: false }), sources(['app']));
    expect(plan.mail).toEqual([]);
    expect(pushed(plan)).toEqual(['token-app']);
  });

  it('asks for the devices of a large school in chunks, and mails none of those it reaches', async () => {
    const people = Array.from({ length: 1201 }, (_, i) => `p${i}`);
    const asked = sources(people.slice(0, 1200));
    const plan = await planNotice(row('COMING_DIGEST', people), channels(), asked);
    expect(mailed(plan)).toEqual(['p1200@example.invalid']);
    // Once for the mail and once for the push, five hundred at a time.
    expect(asked.asked.map((ids) => ids.length)).toEqual([500, 500, 201, 500, 500, 201]);
  });

  it('leaves every other type both ways', async () => {
    const plan = await planNotice(row('LEAVE_DECIDED', ['app', 'web']), channels(), sources(['app']));
    expect(mailed(plan)).toEqual(['app@example.invalid', 'web@example.invalid']);
    expect(pushed(plan)).toEqual(['token-app']);
  });
});

describe('planNotice, a week’s vikarie lessons told as one (G5c)', () => {
  const substitutes = (metas: Record<string, unknown>[]): QueuedNotice =>
    ({
      schoolId: 'school',
      entries: metas.map((meta) => ({ type: 'LESSON_SUBSTITUTE', meta, n: 1 })),
      recipientIds: metas.map(() => 'app'),
      notificationIds: metas.map((_, i) => `notice-${i}`),
    }) as unknown as QueuedNotice;
  const week = (cover: boolean) => ({ startsAt: '2027-01-11T07:00:00.000Z', lessonCount: 5, week: 2, lessons: [{}, {}], ...(cover ? { cover: true } : {}) });
  const one = (cover: boolean) => ({ startsAt: '2027-01-18T07:00:00.000Z', ...(cover ? { cover: true } : {}) });
  const bodies = async (metas: Record<string, unknown>[]) =>
    (await planNotice(substitutes(metas), channels(), sources(['app']))).push.flat().map((push) => push.b);

  it('says how many lessons one week’s notice holds', async () => {
    expect(await bodies([week(false)])).toEqual(['5 lektioner har vikarie.']);
    expect(await bodies([week(true)])).toEqual(['Du har 5 nya vikariepass.']);
  });

  it('adds up with the lessons told one at a time, in one push of each kind', async () => {
    expect(await bodies([week(false), one(false)])).toEqual(['6 lektioner har vikarie.']);
    // The class's notice of another lesson is its own push: the two kinds do not add up.
    const both = await bodies([week(true), one(true), one(false)]);
    expect(both).toHaveLength(2);
    expect(both).toContain('Du har 6 nya vikariepass.');
  });
});

describe('planNotice, a week’s vikariepass taken away by an Ångra, told as one (D9)', () => {
  const withdrawals = (metas: Record<string, unknown>[]): QueuedNotice =>
    ({
      schoolId: 'school',
      entries: metas.map((meta) => ({ type: 'LESSON_COVER_WITHDRAWN', meta, n: 1 })),
      recipientIds: metas.map(() => 'app'),
      notificationIds: metas.map((_, i) => `notice-${i}`),
    }) as unknown as QueuedNotice;

  it('counts the lessons of the week’s notice in the one push', async () => {
    const week = { startsAt: '2027-01-11T07:00:00.000Z', lessonCount: 5, week: 2, lessons: [{}, {}] };
    const one = { startsAt: '2027-01-18T07:00:00.000Z' };
    const bodies = async (metas: Record<string, unknown>[]) => (await planNotice(withdrawals(metas), channels(), sources(['app']))).push.flat().map((push) => push.b);
    expect(await bodies([week, one])).toEqual(['6 vikariepass är avbokade.']);
  });
});
