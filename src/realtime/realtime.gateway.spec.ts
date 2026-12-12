import { Logger } from '@nestjs/common';
import type { JwtService } from '@nestjs/jwt';
import type { Server, Socket } from 'socket.io';
import {
  createPrismaMock,
  createTxMock,
  type PrismaMock,
  type TxMock,
} from '../../test/utils/prisma-mock';
import type { PrismaService } from '../database/prisma.service';
import { RECHECK_MS, RealtimeGateway } from './realtime.gateway';
import {
  COVER_BOARD_UPDATED_EVENT,
  LESSON_UPDATED_EVENT,
  MASTER_TIMETABLE_IDS_MAX,
  MASTER_TIMETABLE_UPDATED_EVENT,
  TIMETABLE_PRESENCE_EVENT,
  type CalendarLessonUpdatedPayload,
} from './realtime.types';

/**
 * A row as Prisma returns it: only the fields the query selected. The shared
 * mock resolves whatever a spec stubs, whole, so a field the service stopped
 * selecting would still reach its output here and be undefined in production.
 */
const asSelected = (row: unknown, select?: Record<string, unknown>): unknown => {
  if (!select || row === null || typeof row !== 'object') return row;
  if (Array.isArray(row)) return row.map((item) => asSelected(item, select));
  return Object.fromEntries(
    Object.entries(select)
      .filter(([, wanted]) => Boolean(wanted))
      .map(([field, wanted]) => [
        field,
        asSelected(
          (row as Record<string, unknown>)[field],
          (wanted as { select?: Record<string, unknown> }).select,
        ),
      ]),
  );
};

const AUTH_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const SCHOOL_ID = '33333333-3333-4333-8333-333333333333';
const TOKEN = 'handshake-jwt';

/** Mirrors the gateway's private SocketProfile shape. */
interface Profile {
  userId: string;
  schoolId: string;
  role: 'TEACHER' | 'SCHOOL_ADMIN' | 'STUDENT' | 'GUARDIAN' | 'SYSTEM_ADMIN';
  label: string;
  editingLessonId: string | null;
}

interface FakeSocket {
  handshake: { auth: Record<string, unknown> };
  data: Record<string, unknown>;
  disconnect: jest.Mock;
  join: jest.Mock;
}

const makeSocket = (auth: Record<string, unknown> = {}): FakeSocket => ({
  handshake: { auth },
  data: {},
  disconnect: jest.fn(),
  join: jest.fn().mockResolvedValue(undefined),
});

/** A socket as `server.in(room).fetchSockets()` reports it. */
const remoteSocket = (profile?: Profile) => ({
  data: profile ? { profile } : {},
});

const profileOf = (overrides: Partial<Profile> = {}): Profile => ({
  userId: USER_ID,
  schoolId: SCHOOL_ID,
  role: 'SCHOOL_ADMIN',
  label: 'Anna B.',
  editingLessonId: null,
  ...overrides,
});

/** Lets the queued `setImmediate` (and its microtasks) run. */
const flushImmediates = () =>
  new Promise<void>((resolve) => setImmediate(resolve));

/**
 * Presence broadcasts are coalesced behind a short timer, so a burst of
 * heartbeats costs one roster emit instead of one per beat. Tests have to let
 * that window close.
 */
const flushPresence = async () => {
  jest.advanceTimersByTime(200);
  await flushImmediates();
};

describe('RealtimeGateway', () => {
  let gateway: RealtimeGateway;
  let tx: TxMock;
  let prisma: PrismaMock;
  let jwt: { verifyAsync: jest.Mock };
  let emit: jest.Mock;
  let fetchSockets: jest.Mock;
  let server: { to: jest.Mock; in: jest.Mock };

  beforeEach(() => {
    // setImmediate stays real: the gateway defers the post-disconnect roster
    // refresh onto it, and a faked one would never run.
    jest.useFakeTimers({ doNotFake: ['setImmediate', 'nextTick'] });
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
    tx = createTxMock();
    prisma = createPrismaMock(tx);
    jwt = { verifyAsync: jest.fn() };
    emit = jest.fn();
    fetchSockets = jest.fn().mockResolvedValue([]);
    server = {
      to: jest.fn().mockReturnValue({ emit }),
      in: jest.fn().mockReturnValue({ fetchSockets }),
    };
    gateway = new RealtimeGateway(
      jwt as unknown as JwtService,
      prisma as unknown as PrismaService,
    );
    (gateway as unknown as { server: unknown }).server =
      server as unknown as Server;
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  const connect = (client: FakeSocket) =>
    gateway.handleConnection(client as unknown as Socket);

  const activeProfileRow = (overrides: Record<string, unknown> = {}) => ({
    id: USER_ID,
    schoolId: SCHOOL_ID,
    role: 'SCHOOL_ADMIN',
    isActive: true,
    firstName: 'Anna',
    lastName: 'Bergström',
    email: 'anna.bergstrom@school.se',
    ...overrides,
  });

  /** The profile as the lookup returns it: only the columns it selected. */
  const arrangeProfile = (row: Record<string, unknown>) =>
    tx.user.findFirst.mockImplementation(
      ({ select }: { select?: Record<string, unknown> }) =>
        Promise.resolve(asSelected(row, select)),
    );

  describe('handleConnection (auth path)', () => {
    it('disconnects a socket with no token before verifying anything', async () => {
      const client = makeSocket({});

      await connect(client);

      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(jwt.verifyAsync).not.toHaveBeenCalled();
      expect(prisma.withVerifiedSubject).not.toHaveBeenCalled();
    });

    it('treats an empty-string or non-string token as absent', async () => {
      for (const token of ['', 42]) {
        const client = makeSocket({ token });
        await connect(client);
        expect(client.disconnect).toHaveBeenCalledWith(true);
      }
      expect(jwt.verifyAsync).not.toHaveBeenCalled();
    });

    it('disconnects on a bad signature without touching the database', async () => {
      jwt.verifyAsync.mockRejectedValue(new Error('invalid signature'));
      const client = makeSocket({ token: TOKEN });

      await connect(client);

      expect(jwt.verifyAsync).toHaveBeenCalledWith(TOKEN);
      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(prisma.withVerifiedSubject).not.toHaveBeenCalled();
      expect(client.join).not.toHaveBeenCalled();
    });

    it('disconnects a verified token that carries no subject', async () => {
      jwt.verifyAsync.mockResolvedValue({ role: 'authenticated' });
      const client = makeSocket({ token: TOKEN });

      await connect(client);

      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(prisma.withVerifiedSubject).not.toHaveBeenCalled();
    });

    it('resolves the profile via withVerifiedSubject scoped to the verified sub', async () => {
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID });
      arrangeProfile(activeProfileRow());
      const client = makeSocket({ token: TOKEN });

      await connect(client);

      // Tenancy: identity bootstrap must use the verified-subject wrapper —
      // withSystemTransaction sets no claims and matches zero rows; withRls
      // would need a principal that does not exist yet.
      expect(prisma.withVerifiedSubject).toHaveBeenCalledWith(
        AUTH_ID,
        expect.any(Function),
        {},
      );
      expect(prisma.withRls).not.toHaveBeenCalled();
      expect(prisma.withSystemTransaction).not.toHaveBeenCalled();
      expect(tx.user.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { authId: AUTH_ID } }),
      );
    });

    it('looks the row up at the school the socket names, with the hook\'s closed schools (Flera skolor)', async () => {
      const closed = { '44444444-4444-4444-8444-444444444444': 'sso_required' };
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID, rastra_closed_schools: closed });
      arrangeProfile(activeProfileRow());
      const client = makeSocket({ token: TOKEN, school: SCHOOL_ID.toUpperCase() });

      await connect(client);

      expect(prisma.withVerifiedSubject).toHaveBeenCalledWith(AUTH_ID, expect.any(Function), {
        school: SCHOOL_ID,
        closedSchools: closed,
      });
      expect(client.join).toHaveBeenCalledWith(expect.arrayContaining([`staff:${SCHOOL_ID}`]));
    });

    it('puts each of a login\'s sockets in the rooms of the school it names, and no other (Flera skolor)', async () => {
      // Two tabs of one login, at school A and at school B: the database
      // answers each lookup with that school's row (RLS), and each socket
      // joins that row's rooms only, so B's tab hears B's lessons and none
      // of A's.
      const OTHER = '44444444-4444-4444-8444-444444444444';
      const OTHER_ROW = '55555555-5555-4555-8555-555555555555';
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID });
      prisma.withVerifiedSubject.mockImplementation(
        (_sub: string, _fn: unknown, session: { school?: string }) =>
          Promise.resolve(
            session.school === OTHER
              ? activeProfileRow({ id: OTHER_ROW, schoolId: OTHER, role: 'TEACHER' })
              : activeProfileRow(),
          ),
      );
      const atA = makeSocket({ token: TOKEN, school: SCHOOL_ID });
      const atB = makeSocket({ token: TOKEN, school: OTHER });

      await connect(atA);
      await connect(atB);

      expect(atA.join).toHaveBeenCalledWith([`user:${USER_ID}`, `staff:${SCHOOL_ID}`, `admin:${SCHOOL_ID}`]);
      expect(atB.join).toHaveBeenCalledWith([`user:${OTHER_ROW}`, `staff:${OTHER}`]);
    });

    it("puts the huvudman's reader in the school's staff and admin rooms only, never as an editor (Huvudman)", async () => {
      // No row at the school named: the database answers the lookup with
      // nothing, and the reader's lookup with the reader there.
      const MEMBER = '66666666-6666-4666-8666-666666666666';
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID });
      tx.user.findFirst.mockResolvedValue(null);
      tx.$queryRaw.mockResolvedValue([
        { member_id: MEMBER, huvudman_id: 'h', huvudman_name: 'Exempelby kommun', member_role: 'PLANERARE',
          first_name: 'Pia', last_name: 'Planerare', school_id: SCHOOL_ID },
      ]);
      const client = makeSocket({ token: TOKEN, school: SCHOOL_ID });

      await connect(client);

      expect(client.join).toHaveBeenCalledWith([`staff:${SCHOOL_ID}`, `admin:${SCHOOL_ID}`]);
      expect(client.disconnect).not.toHaveBeenCalled();
      const profile = client.data['profile'] as { label: string; reader?: true; editingLessonId: string | null };
      expect(profile).toMatchObject({ label: 'Pia P.', reader: true });
      await gateway.onPresence(client as unknown as Socket, { editingLessonId: 'lesson-1' });
      expect(profile.editingLessonId).toBeNull();
    });

    it("asks for the reader under the hook's closed schools too, as JwtStrategy does (Huvudman)", async () => {
      const closed = { [SCHOOL_ID]: 'sso_required' };
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID, rastra_closed_schools: closed });
      tx.user.findFirst.mockResolvedValue(null);
      // The database answers no reader at a school the hook closed.
      tx.$queryRaw.mockResolvedValue([]);
      const client = makeSocket({ token: TOKEN, school: SCHOOL_ID });

      await connect(client);

      // The row's lookup and the reader's, both under the same choice and closures.
      expect(prisma.withVerifiedSubject).toHaveBeenCalledTimes(2);
      for (const call of prisma.withVerifiedSubject.mock.calls) {
        expect(call[2]).toEqual({ school: SCHOOL_ID, closedSchools: closed });
      }
      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(client.join).not.toHaveBeenCalled();
    });

    it("asks for no reader when the socket names no school", async () => {
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID });
      tx.user.findFirst.mockResolvedValue(null);
      const client = makeSocket({ token: TOKEN });

      await connect(client);

      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(tx.$queryRaw).not.toHaveBeenCalled();
    });

    it('disconnects a socket that names a school in no form the database could match', async () => {
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID });
      const client = makeSocket({ token: TOKEN, school: 'skolan' });

      await connect(client);

      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(prisma.withVerifiedSubject).not.toHaveBeenCalled();
    });

    it('disconnects a subject with no profile row', async () => {
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID });
      tx.user.findFirst.mockResolvedValue(null);
      const client = makeSocket({ token: TOKEN });

      await connect(client);

      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(client.join).not.toHaveBeenCalled();
    });

    it('disconnects a deactivated profile even though the row exists', async () => {
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID });
      arrangeProfile(
        activeProfileRow({ isActive: false }),
      );
      const client = makeSocket({ token: TOKEN });

      await connect(client);

      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(client.join).not.toHaveBeenCalled();
    });

    it('puts staff in the school room with a PII-reduced label', async () => {
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID });
      arrangeProfile(activeProfileRow());
      const client = makeSocket({ token: TOKEN });

      await connect(client);

      expect(client.disconnect).not.toHaveBeenCalled();
      // An admin also joins the admins' room, where a DRAFT school's draft
      // edits are announced (Publicering); a teacher does not (below).
      expect(client.join).toHaveBeenCalledWith([
        `user:${USER_ID}`,
        `staff:${SCHOOL_ID}`,
        `admin:${SCHOOL_ID}`,
      ]);
      // Presence label is "First L." — never the full surname or an email.
      expect(client.data['profile']).toEqual({
        userId: USER_ID,
        schoolId: SCHOOL_ID,
        role: 'SCHOOL_ADMIN',
        label: 'Anna B.',
        editingLessonId: null,
      });
    });

    it('counts a teacher as staff, not only an admin', async () => {
      // The staff room is teachers' and school admins' alike: a teacher hears
      // master-timetable changes as much as an admin does, and not the roster
      // of who is editing what, which is the admins' (omgång 16, decision 6).
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID });
      arrangeProfile(activeProfileRow({ role: 'TEACHER' }));
      const client = makeSocket({ token: TOKEN });

      await connect(client);

      expect(client.join).toHaveBeenCalledWith([
        `user:${USER_ID}`,
        `staff:${SCHOOL_ID}`,
      ]);
    });

    it.each(['STUDENT', 'GUARDIAN'])(
      'leaves a %s out of the staff room entirely',
      async (role) => {
        // There used to be one room every authenticated principal joined, and
        // every lesson update went to it — so a pupil received the subject,
        // room, status and roster of lessons the database refuses to show them.
        // A socket is not a lighter-weight way in than a query.
        jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID });
        arrangeProfile(activeProfileRow({ role }));
        const client = makeSocket({ token: TOKEN });

        await connect(client);

        expect(client.disconnect).not.toHaveBeenCalled();
        expect(client.join).toHaveBeenCalledWith([`user:${USER_ID}`]);
      },
    );
  });

  describe('onPresence', () => {
    const presence = (client: FakeSocket, body?: { editingLessonId?: unknown }) =>
      gateway.onPresence(
        client as unknown as Socket,
        body as { editingLessonId?: string | null } | undefined,
      );

    it('ignores heartbeats from a socket that never authenticated', async () => {
      const client = makeSocket();

      await presence(client, { editingLessonId: 'lesson-1' });

      expect(fetchSockets).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('records the edited lesson and broadcasts a deduplicated roster', async () => {
      const client = makeSocket();
      const mine = profileOf();
      client.data['profile'] = mine;
      const peer = profileOf({
        userId: 'peer-1',
        label: 'Berit C.',
        editingLessonId: 'lesson-2',
      });
      fetchSockets.mockResolvedValue([
        remoteSocket(mine),
        remoteSocket(peer),
        remoteSocket(), // pre-auth straggler — must be skipped
        remoteSocket(peer), // second tab of the same user — deduped
      ]);

      await presence(client, { editingLessonId: 'lesson-9' });
      await flushPresence();

      // The admins' room, in and out: a colleague's name and the lesson they have open is not the whole staff room's (omgång 16, decision 6).
      expect(server.in).toHaveBeenCalledWith(`admin:${SCHOOL_ID}`);
      expect(server.to).toHaveBeenCalledWith(`admin:${SCHOOL_ID}`);
      expect(server.in).not.toHaveBeenCalledWith(`staff:${SCHOOL_ID}`);
      expect(server.to).not.toHaveBeenCalledWith(`staff:${SCHOOL_ID}`);
      expect(emit).toHaveBeenCalledWith(TIMETABLE_PRESENCE_EVENT, {
        peers: [
          {
            userId: USER_ID,
            label: 'Anna B.',
            editingLessonId: 'lesson-9',
          },
          {
            userId: 'peer-1',
            label: 'Berit C.',
            editingLessonId: 'lesson-2',
          },
        ],
      });
    });

    it("lists the huvudman's reader in the roster by name with no lesson open, as the sakbeskrivning says (7.2, point 9)", async () => {
      // The reader sits in the admins' room as a SCHOOL_ADMIN with no row at the school, and edits nothing (handleConnection).
      const client = makeSocket();
      const reader = { ...profileOf({ userId: 'reader-1', label: 'Pia P.' }), reader: true as const };
      client.data['profile'] = reader;
      fetchSockets.mockResolvedValue([remoteSocket(profileOf()), remoteSocket(reader)]);

      await presence(client, { editingLessonId: 'lesson-1' });
      await flushPresence();

      expect(server.in).toHaveBeenCalledWith(`admin:${SCHOOL_ID}`);
      expect(emit).toHaveBeenCalledWith(TIMETABLE_PRESENCE_EVENT, {
        peers: [
          { userId: USER_ID, label: 'Anna B.', editingLessonId: null },
          { userId: 'reader-1', label: 'Pia P.', editingLessonId: null },
        ],
      });
    });

    it('clears the soft edit-lock when the body has no lesson id', async () => {
      const client = makeSocket();
      const mine = profileOf({ editingLessonId: 'lesson-9' });
      client.data['profile'] = mine;
      fetchSockets.mockResolvedValue([remoteSocket(mine)]);

      await presence(client, undefined);
      await flushPresence();
      expect(mine.editingLessonId).toBeNull();

      // A non-string id (bad client) is treated as "not editing" too.
      mine.editingLessonId = 'lesson-9';
      await presence(client, { editingLessonId: 42 });
      await flushPresence();
      expect(mine.editingLessonId).toBeNull();
      expect(emit).toHaveBeenCalledTimes(2);
    });

    it.each(['STUDENT', 'GUARDIAN', 'TEACHER'])('ignores a heartbeat from a %s', async (role) => {
      // The presence roster names the admins who are connected and the lesson
      // each has open. A pupil's or a teacher's client never sends this (only an
      // admin edits the master timetable), so anything that does is a stale
      // build or somebody probing — and neither gets an answer that confirms
      // the room exists. A teacher's heartbeat used to put them in the roster
      // that went to the whole staff room (mr-8).
      const client = makeSocket();
      client.data['profile'] = profileOf({ role: role as 'STUDENT' });

      await presence(client, { editingLessonId: 'lesson-1' });
      await flushPresence();

      expect(server.in).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('costs one broadcast however fast the heartbeats arrive', async () => {
      // Each broadcast walks every socket in the room and emits the roster back
      // to all of them, so an unthrottled heartbeat multiplies its own traffic
      // by the number of connected staff.
      const client = makeSocket();
      const mine = profileOf();
      client.data['profile'] = mine;
      fetchSockets.mockResolvedValue([remoteSocket(mine)]);

      for (let beat = 0; beat < 20; beat++) {
        await presence(client, { editingLessonId: `lesson-${beat}` });
      }
      await flushPresence();

      expect(emit).toHaveBeenCalledTimes(1);
      // The last state wins: a roster is a snapshot, not a stream.
      expect(emit).toHaveBeenCalledWith(TIMETABLE_PRESENCE_EVENT, {
        peers: [
          { userId: USER_ID, label: 'Anna B.', editingLessonId: 'lesson-19' },
        ],
      });
    });
  });

  describe('handleDisconnect', () => {
    it('rebroadcasts the school roster after an editor leaves', async () => {
      const client = makeSocket();
      client.data['profile'] = profileOf();
      fetchSockets.mockResolvedValue([]);

      gateway.handleDisconnect(client as unknown as Socket);
      await flushImmediates();
      await flushPresence();

      expect(server.in).toHaveBeenCalledWith(`admin:${SCHOOL_ID}`);
      expect(server.to).toHaveBeenCalledWith(`admin:${SCHOOL_ID}`);
      expect(emit).toHaveBeenCalledWith(TIMETABLE_PRESENCE_EVENT, {
        peers: [],
      });
    });

    it.each(['STUDENT', 'TEACHER'])('does not refresh the roster when a %s disconnects', async (role) => {
      // A pupil or a teacher was never in it, so their leaving changes nothing
      // — and a roster walk per disconnect is work the school pays for nothing.
      const client = makeSocket();
      client.data['profile'] = profileOf({ role: role as 'STUDENT' });

      gateway.handleDisconnect(client as unknown as Socket);
      await flushImmediates();
      await flushPresence();

      expect(server.in).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('does nothing for a socket that never authenticated', async () => {
      gateway.handleDisconnect(makeSocket() as unknown as Socket);
      await flushImmediates();

      expect(server.in).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });

    it('logs a failed roster broadcast instead of leaving the rejection unhandled', async () => {
      // Nothing awaits the coalesced broadcast: it runs from a timer, and an
      // escaping rejection is unhandled, which Node treats as fatal by
      // default. The in-memory adapter main uses never rejects fetchSockets,
      // so the mock stands in for one that can — a Redis adapter losing its
      // connection — where a hiccup on a disconnect must cost one roster, not
      // the process.
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const client = makeSocket();
      client.data['profile'] = profileOf();
      fetchSockets.mockRejectedValue(new Error('adapter down'));

      gateway.handleDisconnect(client as unknown as Socket);
      await flushImmediates();
      await flushPresence();

      expect(warn).toHaveBeenCalledWith(
        `Presence broadcast failed [school=${SCHOOL_ID}]`,
      );
      expect(emit).not.toHaveBeenCalled();
    });
  });

  describe('emitMasterTimetableUpdated', () => {
    it('notifies the admins with the change instant, and not the staff room (g672 F1)', () => {
      const NOW = new Date('2026-08-07T09:30:00.000Z');
      jest.useFakeTimers().setSystemTime(NOW);
      try {
        gateway.emitMasterTimetableUpdated(SCHOOL_ID);
      } finally {
        jest.useRealTimers();
      }

      expect(server.to).toHaveBeenCalledWith(`admin:${SCHOOL_ID}`);
      // The room a teacher is in. The signal named lessons and when they changed, and no teacher client listens (the web hears it only under /admin/*).
      expect(server.to).not.toHaveBeenCalledWith(`staff:${SCHOOL_ID}`);
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith(MASTER_TIMETABLE_UPDATED_EVENT, {
        changedAt: '2026-08-07T09:30:00.000Z',
      });
    });

    it('reaches exactly one room, the admins\' of the school it names, with lessons and without', () => {
      gateway.emitMasterTimetableUpdated(SCHOOL_ID, ['a']);
      gateway.emitMasterTimetableUpdated(SCHOOL_ID);
      expect(server.to.mock.calls.map((call) => call[0])).toEqual([`admin:${SCHOOL_ID}`, `admin:${SCHOOL_ID}`]);
    });

    describe('which lessons changed (lessonIds)', () => {
      const payload = () => emit.mock.calls.at(-1)![1] as { changedAt: string; lessonIds?: string[] };

      it('names them, once each, when a few changed', () => {
        gateway.emitMasterTimetableUpdated(SCHOOL_ID, ['a', 'b', 'a']);
        expect(payload().lessonIds).toEqual(['a', 'b']);
        expect(typeof payload().changedAt).toBe('string');
      });

      it('names none when the caller does not know, so that a client reads the year', () => {
        gateway.emitMasterTimetableUpdated(SCHOOL_ID);
        expect(payload()).not.toHaveProperty('lessonIds');
        gateway.emitMasterTimetableUpdated(SCHOOL_ID, []);
        expect(payload()).not.toHaveProperty('lessonIds');
      });

      it('names none when there are more than a client is better off reading one by one than the year', () => {
        const many = Array.from({ length: MASTER_TIMETABLE_IDS_MAX + 1 }, (_, index) => `lesson-${index}`);
        gateway.emitMasterTimetableUpdated(SCHOOL_ID, many);
        expect(payload()).not.toHaveProperty('lessonIds');
        gateway.emitMasterTimetableUpdated(SCHOOL_ID, many.slice(0, MASTER_TIMETABLE_IDS_MAX));
        expect(payload().lessonIds).toHaveLength(MASTER_TIMETABLE_IDS_MAX);
      });

      it('carries nothing but opaque ids and the instant: no lesson, no teacher, no room', () => {
        gateway.emitMasterTimetableUpdated(SCHOOL_ID, ['00000000-0000-4000-8000-000000000001']);
        expect(Object.keys(payload()).sort()).toEqual(['changedAt', 'lessonIds']);
      });
    });
  });

  describe('emitCoverBoardUpdated', () => {
    it('reaches the school’s admins only, with dates and a timestamp and nothing else', () => {
      gateway.emitCoverBoardUpdated(SCHOOL_ID, { from: '2026-10-14', to: '2026-10-16', changedAt: '2026-10-14T06:00:00.000Z' });
      expect(server.to).toHaveBeenCalledWith(`admin:${SCHOOL_ID}`);
      expect(server.to).not.toHaveBeenCalledWith(`staff:${SCHOOL_ID}`);
      expect(emit).toHaveBeenCalledWith(COVER_BOARD_UPDATED_EVENT, {
        from: '2026-10-14',
        to: '2026-10-16',
        changedAt: '2026-10-14T06:00:00.000Z',
      });
      expect(Object.keys(emit.mock.calls[0][1]).sort()).toEqual(['changedAt', 'from', 'to']);
    });
  });

  describe('emitLessonUpdated', () => {
    it('reaches the teachers who teach it, and nobody else', () => {
      // The payload carries the lesson's subject, room, status and its whole
      // roster; the teacher app builds its offline attendance cache from it.
      // It used to go to a room every pupil and guardian was in as well.
      const payload = {
        lessonId: 'lesson-1',
        updatedLesson: { id: 'lesson-1' },
      } as unknown as CalendarLessonUpdatedPayload;

      gateway.emitLessonUpdated(SCHOOL_ID, ['t-1', 't-2'], payload);

      expect(server.to).toHaveBeenCalledWith(['user:t-1', 'user:t-2']);
      expect(emit).toHaveBeenCalledWith(LESSON_UPDATED_EVENT, payload);
    });

    it('emits nothing at all when the lesson has no assigned teacher', () => {
      // socket.io treats an empty room list as "everyone", so the guard is not
      // a tidiness measure — without it an unassigned lesson would broadcast
      // its roster to every socket on the server, across schools.
      gateway.emitLessonUpdated(SCHOOL_ID, [], {
        lessonId: 'lesson-1',
        updatedLesson: { id: 'lesson-1' },
      } as unknown as CalendarLessonUpdatedPayload);

      expect(server.to).not.toHaveBeenCalled();
      expect(emit).not.toHaveBeenCalled();
    });
  });

  describe('recheckSockets: the role is read again, not once (g672-F5)', () => {
    type Recheckable = FakeSocket & { leave: jest.Mock };
    /** A socket that has connected as the row says, held by the server as a live one. */
    const live = async (row: Record<string, unknown> = activeProfileRow(), auth: Record<string, unknown> = {}): Promise<Recheckable> => {
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID });
      arrangeProfile(row);
      const client = Object.assign(makeSocket({ token: TOKEN, ...auth }), { leave: jest.fn().mockResolvedValue(undefined) });
      await connect(client);
      const held = ((server as unknown as { sockets?: { sockets: Map<string, unknown> } }).sockets ??= { sockets: new Map() }).sockets;
      held.set(`socket-${held.size}`, client);
      client.join.mockClear();
      return client;
    };
    const profileOfSocket = (client: Recheckable) => client.data['profile'] as Profile & { reader?: true };
    const NOBODY = () => tx.$queryRaw.mockResolvedValue([]);
    const MEMBER = '66666666-6666-4666-8666-666666666666';
    const readerRow = [{ member_id: MEMBER, huvudman_id: 'h', huvudman_name: 'Exempelby kommun', member_role: 'PLANERARE', first_name: 'Pia', last_name: 'Planerare', school_id: SCHOOL_ID }];

    it('changes nothing for a login whose answer is the same, and asks the database again with the connection\'s own choice', async () => {
      const client = await live(activeProfileRow(), { school: SCHOOL_ID });
      prisma.withVerifiedSubject.mockClear();

      await gateway.recheckSockets();

      expect(prisma.withVerifiedSubject).toHaveBeenCalledTimes(1);
      expect(prisma.withVerifiedSubject).toHaveBeenCalledWith(AUTH_ID, expect.any(Function), { school: SCHOOL_ID });
      expect(client.leave).not.toHaveBeenCalled();
      expect(client.join).not.toHaveBeenCalled();
      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('takes a demoted administrator out of the admins\' room, keeps the staff room, and refreshes the roster the others see', async () => {
      const client = await live(activeProfileRow({ role: 'SCHOOL_ADMIN' }));
      profileOfSocket(client).editingLessonId = 'lesson-1';
      arrangeProfile(activeProfileRow({ role: 'TEACHER' }));

      await gateway.recheckSockets();

      expect(client.leave).toHaveBeenCalledTimes(1);
      expect(client.leave).toHaveBeenCalledWith(`admin:${SCHOOL_ID}`);
      expect(client.join).not.toHaveBeenCalled();
      expect(client.disconnect).not.toHaveBeenCalled();
      expect(profileOfSocket(client)).toMatchObject({ role: 'TEACHER', editingLessonId: null });
      // The roster of the admins that remain is sent again, without this socket (it is no longer in the room it is read from).
      fetchSockets.mockResolvedValue([]);
      await flushPresence();
      expect(server.to).toHaveBeenCalledWith(`admin:${SCHOOL_ID}`);
      expect(emit).toHaveBeenCalledWith(TIMETABLE_PRESENCE_EVENT, { peers: [] });
    });

    it('puts a teacher who became an administrator in the admins\' room', async () => {
      const client = await live(activeProfileRow({ role: 'TEACHER' }));
      arrangeProfile(activeProfileRow({ role: 'SCHOOL_ADMIN' }));

      await gateway.recheckSockets();

      expect(client.join).toHaveBeenCalledWith([`admin:${SCHOOL_ID}`]);
      expect(client.leave).not.toHaveBeenCalled();
      expect(profileOfSocket(client).role).toBe('SCHOOL_ADMIN');
    });

    it('moves a socket whose answer is another school\'s row to that school\'s rooms and no longer the old ones', async () => {
      const OTHER = '44444444-4444-4444-8444-444444444444';
      const OTHER_ROW = '55555555-5555-4555-8555-555555555555';
      const client = await live(activeProfileRow({ role: 'TEACHER' }));
      arrangeProfile(activeProfileRow({ id: OTHER_ROW, schoolId: OTHER, role: 'TEACHER' }));

      await gateway.recheckSockets();

      expect(client.leave.mock.calls.map(([room]) => room).sort()).toEqual([`staff:${SCHOOL_ID}`, `user:${USER_ID}`]);
      expect(client.join).toHaveBeenCalledWith([`user:${OTHER_ROW}`, `staff:${OTHER}`]);
      expect(profileOfSocket(client)).toMatchObject({ userId: OTHER_ROW, schoolId: OTHER });
    });

    it('disconnects a login that was deactivated, whose row is gone, or whose reader membership ended', async () => {
      for (const arrange of [
        () => { arrangeProfile(activeProfileRow({ isActive: false })); NOBODY(); },
        () => { tx.user.findFirst.mockResolvedValue(null); NOBODY(); },
      ]) {
        const client = await live();
        arrange();

        await gateway.recheckSockets();

        expect(client.disconnect).toHaveBeenCalledWith(true);
        expect(client.leave).not.toHaveBeenCalled();
        (server as unknown as { sockets: { sockets: Map<string, unknown> } }).sockets.sockets.clear();
      }
      // A huvudman's reader, who had a row at no school: their membership ended.
      tx.user.findFirst.mockResolvedValue(null);
      tx.$queryRaw.mockResolvedValue(readerRow);
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID });
      const reader = Object.assign(makeSocket({ token: TOKEN, school: SCHOOL_ID }), { leave: jest.fn() });
      await connect(reader);
      (server as unknown as { sockets: { sockets: Map<string, unknown> } }).sockets.sockets.set('reader', reader);
      expect(reader.disconnect).not.toHaveBeenCalled();
      NOBODY();

      await gateway.recheckSockets();

      expect(reader.disconnect).toHaveBeenCalledWith(true);
    });

    it('keeps a huvudman\'s reader where it is while the membership holds', async () => {
      tx.user.findFirst.mockResolvedValue(null);
      tx.$queryRaw.mockResolvedValue(readerRow);
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID });
      const reader = Object.assign(makeSocket({ token: TOKEN, school: SCHOOL_ID }), { leave: jest.fn() });
      await connect(reader);
      reader.join.mockClear();
      const held = ((server as unknown as { sockets?: { sockets: Map<string, unknown> } }).sockets ??= { sockets: new Map() }).sockets;
      held.set('reader', reader);

      await gateway.recheckSockets();

      expect(reader.disconnect).not.toHaveBeenCalled();
      expect(reader.leave).not.toHaveBeenCalled();
      expect(reader.join).not.toHaveBeenCalled();
      expect((reader.data['profile'] as { reader?: true }).reader).toBe(true);
    });

    it('turns a reader into the person the login has become: the reader mark goes and the person\'s own room comes, so the person can hold a lesson in the roster (found open in the review of #718)', async () => {
      tx.user.findFirst.mockResolvedValue(null);
      tx.$queryRaw.mockResolvedValue(readerRow);
      jwt.verifyAsync.mockResolvedValue({ sub: AUTH_ID });
      const client = Object.assign(makeSocket({ token: TOKEN, school: SCHOOL_ID }), { leave: jest.fn().mockResolvedValue(undefined) });
      await connect(client);
      client.join.mockClear();
      const held = ((server as unknown as { sockets?: { sockets: Map<string, unknown> } }).sockets ??= { sockets: new Map() }).sockets;
      held.set('reader', client);
      // The huvudman's member is given a row at the school, as an administrator.
      arrangeProfile(activeProfileRow({ role: 'SCHOOL_ADMIN' }));

      await gateway.recheckSockets();

      expect(client.join).toHaveBeenCalledWith([`user:${USER_ID}`]);
      expect(client.leave).not.toHaveBeenCalled();
      expect(profileOfSocket(client).reader).toBeUndefined();
      // Now an editor: the heartbeat of their board is kept, which a reader's is not.
      await gateway.onPresence(client as unknown as Socket, { editingLessonId: 'lesson-9' });
      expect(profileOfSocket(client).editingLessonId).toBe('lesson-9');
    });

    it('says the new roster when a teacher becomes an administrator, and keeps the name the person has now', async () => {
      const client = await live(activeProfileRow({ role: 'TEACHER' }));
      arrangeProfile(activeProfileRow({ role: 'SCHOOL_ADMIN', firstName: 'Berit', lastName: 'Cederström' }));

      await gateway.recheckSockets();
      fetchSockets.mockResolvedValue([remoteSocket(profileOfSocket(client))]);
      await flushPresence();

      expect(profileOfSocket(client).label).toBe('Berit C.');
      expect(server.to).toHaveBeenCalledWith(`admin:${SCHOOL_ID}`);
      expect(emit).toHaveBeenCalledWith(TIMETABLE_PRESENCE_EVENT, { peers: [{ userId: USER_ID, label: 'Berit C.', editingLessonId: null }] });
    });

    it('treats an error from the database as no answer: nothing is revoked and nothing moves, and the next pass asks again', async () => {
      const client = await live(activeProfileRow({ role: 'SCHOOL_ADMIN' }));
      prisma.withVerifiedSubject.mockRejectedValueOnce(new Error('connection terminated'));

      await gateway.recheckSockets();

      expect(client.disconnect).not.toHaveBeenCalled();
      expect(client.leave).not.toHaveBeenCalled();
      arrangeProfile(activeProfileRow({ role: 'TEACHER' }));
      await gateway.recheckSockets();
      expect(client.leave).toHaveBeenCalledWith(`admin:${SCHOOL_ID}`);
    });

    it('leaves a socket that has not finished connecting to handleConnection', async () => {
      const connecting = Object.assign(makeSocket({ token: TOKEN }), { leave: jest.fn() });
      ((server as unknown as { sockets?: { sockets: Map<string, unknown> } }).sockets ??= { sockets: new Map() }).sockets.set('connecting', connecting);
      prisma.withVerifiedSubject.mockClear();

      await gateway.recheckSockets();

      expect(prisma.withVerifiedSubject).not.toHaveBeenCalled();
      expect(connecting.disconnect).not.toHaveBeenCalled();
    });

    it('does not start a pass while one is running', async () => {
      await live();
      let release!: () => void;
      prisma.withVerifiedSubject.mockClear();
      prisma.withVerifiedSubject.mockImplementation(() => new Promise((resolve) => { release = () => resolve(activeProfileRow()); }));

      const first = gateway.recheckSockets();
      await gateway.recheckSockets();
      expect(prisma.withVerifiedSubject).toHaveBeenCalledTimes(1);
      release();
      await first;
      // It is free again afterwards.
      prisma.withVerifiedSubject.mockImplementation(() => Promise.resolve(activeProfileRow()));
      await gateway.recheckSockets();
      expect(prisma.withVerifiedSubject).toHaveBeenCalledTimes(2);
    });

    it('runs every RECHECK_MS once the module is up, and stops when it is taken down', async () => {
      const client = await live(activeProfileRow({ role: 'SCHOOL_ADMIN' }));
      arrangeProfile(activeProfileRow({ role: 'TEACHER' }));
      gateway.onModuleInit();

      await jest.advanceTimersByTimeAsync(RECHECK_MS - 1);
      expect(client.leave).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(client.leave).toHaveBeenCalledWith(`admin:${SCHOOL_ID}`);

      gateway.onModuleDestroy();
      arrangeProfile(activeProfileRow({ role: 'SCHOOL_ADMIN' }));
      await jest.advanceTimersByTimeAsync(RECHECK_MS * 3);
      expect(client.join).not.toHaveBeenCalled();
    });

    it('is one minute: the window in which a revoked role still hears the school', () => {
      expect(RECHECK_MS).toBe(60_000);
    });
  });
});
