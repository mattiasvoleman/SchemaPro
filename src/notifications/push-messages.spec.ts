import { PUSH_TEMPLATES, dateOf, pushKindOf, pushText, whenOf, type PushKind, type PushLocale } from './push-messages';
import type { NotificationKind } from './notifications.service';

const TZ = 'Europe/Stockholm';
const KINDS = Object.keys(PUSH_TEMPLATES.sv) as PushKind[];
const LOCALES: PushLocale[] = ['sv', 'en'];

/** Everything a notice's meta carries today that a push must never repeat. */
const SENSITIVE = {
  studentName: 'Ella Ekström',
  teacherName: 'Karin Lund',
  note: 'Sjukskriven, åter onsdag',
  title: 'Föräldramöte 7B',
  subjectName: 'Modersmål arabiska',
  groupName: 'Särskild undervisningsgrupp',
  roomName: 'Kuratorns rum',
  // An avbokning's name is free text the admin typed.
  name: 'Prao Anpassade grundskolan',
};

const META = {
  ...SENSITIVE,
  startsAt: '2026-10-13T06:00:00.000Z',
  date: '2026-10-13',
  startDate: '2026-10-19',
  endDate: '2026-10-21',
  status: 'APPROVED',
  cover: true,
  lessonCount: 3,
};

describe('push messages', () => {
  it('has the same kinds and the same placeholders in Swedish and English', () => {
    expect(Object.keys(PUSH_TEMPLATES.en).sort()).toEqual(KINDS.sort());
    const holes = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const kind of KINDS) {
      const sv = PUSH_TEMPLATES.sv[kind];
      const en = PUSH_TEMPLATES.en[kind];
      for (const context of [true, false].flatMap((approved) => [1, 3].flatMap((lessons) => ['', 'Norraskolan'].map((otherSchools) => ({ approved, lessons, otherSchools }))))) {
        const pick = (t: unknown) =>
          typeof t === 'function' ? (t as (c: typeof context) => string)(context) : (t as string);
        expect(holes(pick(en.one))).toEqual(holes(pick(sv.one)));
        expect(holes(pick(en.bare))).toEqual([]);
        expect(holes(pick(sv.bare))).toEqual([]);
      }
      expect(holes(en.many)).toEqual(holes(sv.many));
      expect(sv.title).not.toBe(en.title);
    }
  });

  it.each(KINDS.flatMap((kind) => LOCALES.flatMap((locale) => [1, 3].map((count) => [kind, locale, count] as const))))(
    'never repeats a name, a note, a title, a subject, a group or a room: %s %s ×%d',
    (kind, locale, count) => {
      const text = pushText(kind, META, locale, TZ, count);
      const written = `${text.title} ${text.body}`;
      for (const value of Object.values(SENSITIVE)) {
        for (const word of value.split(' ')) {
          if (word.length > 3) expect(written).not.toContain(word);
        }
      }
      expect(Buffer.byteLength(JSON.stringify(text), 'utf8')).toBeLessThan(300);
      expect(written).not.toMatch(/\{\w+\}/);
    },
  );

  it('names the other school a colleague who said yes is also at then, and only then', () => {
    const meta = { startsAt: '2026-10-13T06:00:00.000Z', lessonCount: 1, otherSchools: 'Norraskolan' };
    expect(pushText('COVER_REQUEST_ACCEPTED', meta, 'sv', TZ).body).toBe('En kollega har tackat ja till passet tis 13 okt 08:00 och står också på Norraskolan den tiden.');
    expect(pushText('COVER_REQUEST_ACCEPTED', { ...meta, lessonCount: 2 }, 'sv', TZ).body).toBe('En kollega har tackat ja till passen från tis 13 okt 08:00 och står också på Norraskolan någon av tiderna.');
    expect(pushText('COVER_REQUEST_ACCEPTED', meta, 'en', TZ).body).toBe('A colleague has said yes to the lesson Tue 13 Oct 08:00, and is also at Norraskolan at that time.');
    expect(pushText('COVER_REQUEST_ACCEPTED', { ...meta, lessonCount: 2 }, 'en', TZ).body).toBe('A colleague has said yes to the lessons from Tue 13 Oct 08:00, and is also at Norraskolan at one of those times.');
    expect(pushText('COVER_REQUEST_ACCEPTED', { startsAt: meta.startsAt, lessonCount: 1 }, 'sv', TZ).body).toBe('En kollega har tackat ja till passet tis 13 okt 08:00.');
  });

  it('says when on the school clock, in each language', () => {
    expect(pushText('LESSON_CANCELLED', META, 'sv', TZ)).toEqual({ title: 'Inställd lektion', body: 'En lektion tis 13 okt 08:00 är inställd.' });
    expect(pushText('LESSON_CANCELLED', META, 'en', TZ)).toEqual({ title: 'Lesson cancelled', body: 'A lesson Tue 13 Oct 08:00 is cancelled.' });
    expect(pushText('LESSON_SUBSTITUTE', META, 'sv', TZ).body).toBe('En lektion tis 13 okt 08:00 har en vikarie.');
    expect(pushText('LESSON_SUBSTITUTE_COVER', META, 'sv', TZ).body).toBe('Du har ett vikariepass tis 13 okt 08:00.');
    expect(pushText('LESSON_COVER_WITHDRAWN', META, 'sv', TZ).body).toBe('Vikariepasset tis 13 okt 08:00 är avbokat.');
    expect(pushText('LESSON_ROOM_CHANGED', META, 'sv', TZ).body).toBe('En lektion tis 13 okt 08:00 har bytt sal.');
    expect(pushText('SCHEDULE_CHANGED', META, 'sv', TZ).body).toBe('Schemat har ändrats.');
    expect(pushText('ABSENCE_UNREPORTED', META, 'sv', TZ).body).toBe('Oanmäld frånvaro 13 okt. Öppna appen för att se mer.');
    expect(pushText('ABSENCE_UNREPORTED', META, 'en', TZ).body).toBe('Unreported absence 13 Oct. Open the app to see more.');
    expect(pushText('LEAVE_DECIDED', META, 'sv', TZ).body).toBe('Ledighetsansökan 19 okt–21 okt har beviljats.');
    expect(pushText('LEAVE_DECIDED', { ...META, status: 'REJECTED' }, 'en', TZ).body).toBe('The leave request 19 Oct–21 Oct has been rejected.');
    expect(pushText('ROOM_BOOKING_DECIDED', META, 'sv', TZ).body).toBe('Din lokalbokning tis 13 okt 08:00 har godkänts.');
    expect(pushText('ROOM_BOOKING_DECIDED', { ...META, status: 'REJECTED' }, 'sv', TZ).body).toBe('Din lokalbokning tis 13 okt 08:00 har avslagits.');
    expect(pushText('LESSON_REINSTATED', META, 'sv', TZ)).toEqual({ title: 'Lektion enligt schema', body: 'En lektion tis 13 okt 08:00 blir av som planerat.' });
    expect(pushText('LESSON_REINSTATED', META, 'en', TZ).body).toBe('A lesson Tue 13 Oct 08:00 goes ahead as planned.');
    expect(pushText('LESSON_SUPERVISED_STUDY', META, 'sv', TZ)).toEqual({ title: 'Självstudier', body: 'En lektion tis 13 okt 08:00 blir självstudier under tillsyn.' });
    expect(pushText('LESSON_SUPERVISED_STUDY', META, 'en', TZ).body).toBe('A lesson Tue 13 Oct 08:00 becomes supervised self-study.');
  });

  it('tells the mentor a leave request waits, with its days and neither the pupil nor the reason', () => {
    const meta = { studentName: 'Ella Elev', reason: 'Begravning', startDate: '2026-10-19', endDate: '2026-10-21', schoolDays: 3 };
    expect(pushText('LEAVE_REQUESTED', meta, 'sv', TZ)).toEqual({ title: 'Ledighet', body: 'En ledighetsansökan 19 okt–21 okt väntar på ditt beslut.' });
    expect(pushText('LEAVE_REQUESTED', meta, 'en', TZ).body).toBe('A leave request 19 Oct–21 Oct is waiting for your decision.');
    expect(pushText('LEAVE_REQUESTED', { ...meta, endDate: '2026-10-19' }, 'sv', TZ).body).toBe('En ledighetsansökan 19 okt väntar på ditt beslut.');
    expect(pushText('LEAVE_REQUESTED', {}, 'sv', TZ).body).toBe('En ledighetsansökan väntar på ditt beslut.');
    expect(pushText('LEAVE_REQUESTED', meta, 'sv', TZ, 2).body).toBe('2 ledighetsansökningar väntar på ditt beslut.');
    for (const locale of ['sv', 'en'] as const) {
      expect(JSON.stringify(pushText('LEAVE_REQUESTED', meta, locale, TZ))).not.toMatch(/Ella|Begravning/);
    }
  });

  it('says how many of the person’s lessons an avbokning takes, over which days, and never its name', () => {
    expect(pushText('CANCELLATION_DIGEST', META, 'sv', TZ)).toEqual({ title: 'Inställda lektioner', body: '3 lektioner 19 okt–21 okt är inställda.' });
    expect(pushText('CANCELLATION_DIGEST', META, 'en', TZ).body).toBe('3 lessons 19 Oct–21 Oct are cancelled.');
    const oneDay = { startDate: '2026-10-19', endDate: '2026-10-19', lessonCount: 1 };
    expect(pushText('CANCELLATION_DIGEST', oneDay, 'sv', TZ).body).toBe('En lektion 19 okt är inställd.');
    expect(pushText('CANCELLATION_DIGEST', oneDay, 'en', TZ).body).toBe('A lesson 19 Oct is cancelled.');
    expect(pushText('CANCELLATION_DIGEST_REVERSED', META, 'sv', TZ)).toEqual({
      title: 'Lektioner blir av',
      body: '3 inställda lektioner 19 okt–21 okt blir av som planerat.',
    });
    expect(pushText('CANCELLATION_DIGEST_REVERSED', oneDay, 'en', TZ).body).toBe('A cancelled lesson 19 Oct goes ahead as planned.');
    // Without a count or the days, the bare words.
    expect(pushText('CANCELLATION_DIGEST', { startDate: '2026-10-19', endDate: '2026-10-21' }, 'sv', TZ).body).toBe('Lektioner är inställda.');
    expect(pushText('CANCELLATION_DIGEST', { lessonCount: 2 }, 'sv', TZ).body).toBe('Lektioner är inställda.');
    expect(pushText('CANCELLATION_DIGEST', { ...META, lessonCount: 1.5 }, 'en', TZ).body).toBe('Lessons are cancelled.');
  });

  it('counts several notices of a kind in one push', () => {
    expect(pushText('LESSON_CANCELLED', META, 'sv', TZ, 3).body).toBe('3 lektioner är inställda.');
    expect(pushText('LESSON_SUBSTITUTE_COVER', META, 'en', TZ, 2).body).toBe('You have 2 new cover lessons.');
    // No number: a push planned for two children may be sent when one of them has come of age (of-age-delivery.ts).
    expect(pushText('ABSENCE_UNREPORTED', META, 'sv', TZ, 2).body).toBe('Oanmäld frånvaro 13 okt. Öppna appen för att se mer.');
    expect(pushText('ABSENCE_UNREPORTED', META, 'en', TZ, 2).body).toBe('Unreported absence 13 Oct. Open the app to see more.');
    expect(pushText('ABSENCE_UNREPORTED', {}, 'sv', TZ, 2).body).toBe('Oanmäld frånvaro. Öppna appen för att se mer.');
    expect(pushText('ABSENCE_UNREPORTED', {}, 'en', TZ, 2).body).toBe('Unreported absence. Open the app to see more.');
  });

  // The phone shows the owning app's name and icon above every push, and the
  // gateway does not know which of the two apps holds a token. A product name
  // in a text would be wrong in one of them, and stale at the next rename.
  it('names no product in any title or body, in either language', () => {
    const contexts = [true, false].flatMap((approved) => [0, 1, 3].flatMap((lessons) => ['', 'Norraskolan'].map((otherSchools) => ({ approved, lessons, otherSchools }))));
    const metas = [META, { ...META, status: 'REJECTED', lessonCount: 1 }, {}];
    const named: string[] = [];
    let seen = 0;
    const look = (where: string, text: string) => {
      seen += 1;
      if (/SchemaPro|Rastra/i.test(text)) named.push(`${where}: ${text}`);
    };
    for (const locale of LOCALES) {
      for (const kind of KINDS) {
        const template = PUSH_TEMPLATES[locale][kind];
        look(`${locale} ${kind} title`, template.title);
        look(`${locale} ${kind} many`, template.many);
        for (const context of contexts) {
          for (const part of ['one', 'bare'] as const) {
            const text = template[part];
            const where = `${locale} ${kind} ${part} (approved=${context.approved}, lessons=${context.lessons})`;
            look(where, typeof text === 'function' ? text(context) : text);
          }
        }
        for (const [index, meta] of metas.entries()) {
          for (const count of [1, 3]) {
            const { title, body } = pushText(kind, meta, locale, TZ, count);
            look(`${locale} ${kind} meta#${index} ×${count}`, `${title} ${body}`);
          }
        }
      }
    }
    expect(named).toEqual([]);
    expect(seen).toBe(LOCALES.length * KINDS.length * (2 + contexts.length * 2 + metas.length * 2));
  });

  it('falls back to a body without a time when the meta has none', () => {
    expect(pushText('LESSON_CANCELLED', {}, 'sv', TZ).body).toBe('En lektion är inställd.');
    expect(pushText('LESSON_CANCELLED', { startsAt: 'not a date' }, 'en', TZ).body).toBe('A lesson is cancelled.');
    expect(pushText('LEAVE_DECIDED', { status: 'APPROVED', startDate: '2026-10-19' }, 'sv', TZ).body).toBe('En ledighetsansökan har beviljats.');
    expect(pushText('ROOM_BOOKING_DECIDED', { status: 'REJECTED' }, 'en', TZ).body).toBe('Your room booking has been rejected.');
  });

  it('crosses the change to winter time on the school clock', () => {
    expect(whenOf('2026-10-24T06:00:00.000Z', 'sv', TZ)).toBe('lör 24 okt 08:00');
    expect(whenOf('2026-10-26T07:00:00.000Z', 'sv', TZ)).toBe('mån 26 okt 08:00');
    expect(whenOf('2026-10-25T00:30:00.000Z', 'en', TZ)).toBe('Sun 25 Oct 02:30');
    expect(whenOf('2026-10-25T01:30:00.000Z', 'en', TZ)).toBe('Sun 25 Oct 02:30');
    expect(whenOf(undefined, 'sv', TZ)).toBeNull();
    expect(dateOf('2026-02-30x', 'sv')).toBeNull();
    expect(dateOf(20261013, 'sv')).toBeNull();
  });

  it('pushes a substitute’s own booking as its own kind, and a teacher’s absence report never', () => {
    expect(pushKindOf('LESSON_SUBSTITUTE', { cover: true })).toBe('LESSON_SUBSTITUTE_COVER');
    expect(pushKindOf('LESSON_SUBSTITUTE', {})).toBe('LESSON_SUBSTITUTE');
    expect(pushKindOf('TEACHER_ABSENCE_REPORTED', {})).toBeNull();
    expect(pushKindOf('CANCELLATION_DIGEST', { reversed: true })).toBe('CANCELLATION_DIGEST_REVERSED');
    expect(pushKindOf('CANCELLATION_DIGEST', { reversed: false })).toBe('CANCELLATION_DIGEST');
    const all: NotificationKind[] = [
      'ABSENCE_UNREPORTED',
      'LEAVE_DECIDED',
      'LESSON_CANCELLED',
      'LESSON_SUBSTITUTE',
      'LESSON_ROOM_CHANGED',
      'SCHEDULE_CHANGED',
      'ROOM_BOOKING_DECIDED',
      'LESSON_COVER_WITHDRAWN',
      'LESSON_REINSTATED',
      'LESSON_SUPERVISED_STUDY',
      'CANCELLATION_DIGEST',
      'LEAVE_REQUESTED',
    ];
    for (const type of all) expect(KINDS).toContain(pushKindOf(type, {}));
  });

  it('asks for an answer and not for a confirmation about a consent, and never pushes one taken back', () => {
    expect(pushKindOf('ACK_REQUESTED', { consent: true })).toBe('ACK_REQUESTED_CONSENT');
    expect(pushKindOf('ACK_REMINDER', { consent: true })).toBe('ACK_REMINDER_CONSENT');
    expect(pushKindOf('ACK_REQUESTED', {})).toBe('ACK_REQUESTED');
    expect(pushKindOf('CONSENT_WITHDRAWN', {})).toBeNull();
    for (const locale of ['sv', 'en'] as const) {
      for (const kind of ['ACK_REQUESTED_CONSENT', 'ACK_REMINDER_CONSENT'] as const) {
        expect(pushText(kind, { consent: true, title: 'Fotografering' }, locale, 'Europe/Stockholm').body).not.toMatch(/bekräfta|confirm|Fotografering/i);
      }
    }
  });
});
