import { Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  MessageBody,
  ConnectedSocket,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import type { UserRole } from '@prisma/client';
import { PrismaService, type SubjectSession } from '../database/prisma.service';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface';
import { huvudmanReaderOf } from '../auth/huvudman-reader';
import { SCHOOL_HEADER, closedSchoolsOf, schoolChoiceOf } from '../auth/school-choice';
import {
  COVER_BOARD_UPDATED_EVENT,
  CRISIS_UPDATED_EVENT,
  LESSON_UPDATED_EVENT,
  MASTER_TIMETABLE_IDS_MAX,
  MASTER_TIMETABLE_UPDATED_EVENT,
  TIMETABLE_PRESENCE_EVENT,
  type CalendarLessonUpdatedPayload,
  type CoverBoardUpdatedPayload,
  type CrisisUpdatedPayload,
  type MasterTimetableUpdatedPayload,
  type TimetablePeer,
} from './realtime.types';

interface SocketProfile {
  userId: string;
  schoolId: string;
  role: UserRole;
  /** Display label for presence chips — "First L." (no email, no full PII). */
  label: string;
  /** Master-lesson id this user is currently editing, if any. */
  editingLessonId: string | null;
  /**
   * Huvudman (20261212090000): the huvudman's reader, who has no row at the
   * school and edits nothing: never an editor in the roster.
   */
  reader?: true;
}

/**
 * Who belongs in the staff room. A socket is not a lighter-weight way in than
 * the database: a pupil's session is the same session RLS refuses the whole
 * school to, so it must not be handed the school's traffic over a channel that
 * asks no policy anything.
 */
const STAFF_ROLES: readonly UserRole[] = ['TEACHER', 'SCHOOL_ADMIN'];

const isStaff = (profile: SocketProfile): boolean =>
  STAFF_ROLES.includes(profile.role);

/**
 * Who is in the presence roster, and who is told it: the school's administrators (the `admin:<school>` room), and not the staff room.
 * The roster is a label ("First L.") and the master lesson each is editing, i.e. a colleague's name and what they are doing right now, and
 * only an administrator's board sends a pulse (omgång 16, decision 6, mr-8). A teacher's socket used to be sent it, and used to be in it.
 * A class teacher who moves and splits the template when publishing a draft does it on a page with no socket, and has never been in the roster.
 * Everyone in `admin:` is in it, whether the board, the cover board or Krisläge opened the connection (a name with no lesson open).
 */
const isAdmin = (profile: SocketProfile): boolean => profile.role === 'SCHOOL_ADMIN';

/**
 * Presence rebroadcast coalescing window, in milliseconds.
 *
 * Every presence heartbeat walks every socket in the school room and emits the
 * whole roster back to all of them, so a client that heartbeats in a loop
 * multiplies its own traffic by the number of connected staff. Coalescing per
 * school turns any burst into one broadcast; it is a throttle, not a debounce,
 * because the roster is a snapshot and only the last one matters.
 */
const PRESENCE_COALESCE_MS = 100;

/**
 * How often a connected socket's login is looked up again, in milliseconds (g672-F5).
 *
 * The role was read once, when the socket connected, and the rooms followed from it: an administrator who was demoted, deactivated or removed kept
 * `admin:<school>` (the presence roster, the cover board, the draft mode of the grundschema) until the connection broke, which can be days. The login is
 * therefore resolved again, as at the connection, once a minute for every socket this instance holds, and the rooms follow the answer: a socket whose
 * login no longer resolves is disconnected, and one whose role or school changed leaves the rooms it no longer belongs in and joins those it now does.
 * The window in which a revoked role still hears the school is a minute plus the length of one pass, and no longer than that while a pass is shorter than a minute.
 * A pass looks the sockets up one after another, one transaction each on one connection, and a tick that comes while a pass runs is skipped. Measured against a real
 * database and real sockets (g718): 303 sockets took 3.7 s, about 12 ms each, so about 5 000 sockets on one instance fill the minute, and beyond that the window is the
 * length of a pass and grows with the number of sockets. Nothing logs how long a pass took; a warning when one takes more than half of this is the follow-up if it is needed.
 */
export const RECHECK_MS = 60_000;

/** What a socket is looked up again by: the verified subject and the school choice the handshake made. */
interface SocketIdentity {
  sub: string;
  session: SubjectSession;
}

/** The rooms a profile belongs in: its own, the staff's, the admins'. A reader (a huvudman's läsare) has no row, so no room of its own. */
const roomsOf = (profile: SocketProfile): string[] => {
  if (profile.reader) return [`staff:${profile.schoolId}`, `admin:${profile.schoolId}`];
  const rooms = [`user:${profile.userId}`];
  if (isStaff(profile)) rooms.push(`staff:${profile.schoolId}`);
  // The admins alone: a DRAFT school's grundschema edits are a draft that
  // teachers do not see (Publicering, 20261011100000), so they are announced
  // here and not in the staff room.
  if (profile.role === 'SCHOOL_ADMIN') rooms.push(`admin:${profile.schoolId}`);
  return rooms;
};

/**
 * Socket.IO gateway for live schedule updates.
 *
 * ## Auth
 * Clients send their Supabase access token in the handshake `auth.token`
 * field (never in the URL). The gateway verifies the signature/expiry and
 * resolves the profile from the `Users` table — same trust chain as the HTTP
 * JWT strategy. Unauthenticated sockets are disconnected immediately.
 *
 * A login with rows at several schools (Flera skolor per inloggning) names
 * the school in `auth.school`, as X-School-Id does over HTTP; the socket is
 * that row's, in that school's rooms. A school that cannot be followed
 * disconnects, as an unknown one would; none named is the login's row that
 * took the login first.
 *
 * ## Rooms
 * Every socket joins `user:<userId>`. Staff — teachers and school admins —
 * additionally join `staff:<schoolId>`.
 *
 * There used to be one `school:<schoolId>` room that every authenticated
 * principal joined, and every lesson update went to it. A pupil therefore
 * received the subject, room, status and roster of lessons the database
 * refuses to show them, and the presence roster of the admins editing the
 * timetable along with it. The socket is not a side door: it now carries a
 * lesson only to the teachers who teach it, and the timetable-editor traffic
 * only to the staff who can open the editor. Both of those are exactly who
 * the clients subscribe from — the wire events are unchanged and no client
 * needed a line altered.
 *
 * The timetable-editor traffic is the admins' alone since omgång 16
 * (`admin:<schoolId>`, decision 6): the presence roster (who is editing which
 * lesson) and the change signal (`master_timetable_updated`, which names
 * lessons). Only the timetable board's page (/admin/timetable) and the cover
 * board hear them, and /admin/* is the admins'; a teacher has no use for a
 * colleague's name and what they have open, or for which lessons were just
 * changed. A class teacher moves and splits the template when publishing a
 * draft (class-teacher-engine.ts) with no socket of their own: nothing of
 * theirs is waiting for the signal.
 *
 * CORS reuses the HTTP `CORS_ORIGINS` allowlist, applied by `CorsIoAdapter`
 * (registered in main.ts) at socket.io server-construction time. The decorator
 * intentionally does NOT set `origin` here — the adapter is the single source
 * of truth so browser origins cannot be reflected indiscriminately.
 */
@WebSocketGateway({
  transports: ['websocket'],
})
export class RealtimeGateway implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RealtimeGateway.name);
  /** One pending roster broadcast per school; see PRESENCE_COALESCE_MS. */
  private readonly pendingPresence = new Map<string, NodeJS.Timeout>();
  /** The pass that looks the sockets' logins up again (RECHECK_MS), and whether one is running. */
  private recheckTimer: NodeJS.Timeout | undefined;
  private rechecking = false;

  @WebSocketServer()
  private server!: Server;

  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    const token = this.extractToken(client);
    if (!token) {
      client.disconnect(true);
      return;
    }

    let payload: JwtPayload;
    try {
      payload = await this.jwtService.verifyAsync<JwtPayload>(token);
    } catch {
      client.disconnect(true);
      return;
    }
    if (!payload.sub) {
      client.disconnect(true);
      return;
    }

    // Identity lookup by the verified subject claim, mirroring
    // JwtStrategy.validate. See withVerifiedSubject: this is scoped to the
    // subject rather than attempting (and failing) to bypass RLS.
    let school: string | undefined;
    try {
      school = schoolChoiceOf({ [SCHOOL_HEADER]: this.extractSchool(client) });
    } catch {
      client.disconnect(true);
      return;
    }
    const closedSchools = closedSchoolsOf(payload.rastra_closed_schools);
    const session = { ...(school ? { school } : {}), ...(closedSchools ? { closedSchools } : {}) };
    const resolved = await this.resolveProfile(payload.sub, session);
    if (!resolved) {
      client.disconnect(true);
      return;
    }
    client.data['profile'] = resolved;
    client.data['identity'] = { sub: payload.sub, session } satisfies SocketIdentity;
    await client.join(roomsOf(resolved));
    // Only opaque ids in logs — never emails or names.
    this.logger.log(resolved.reader ? `Socket connected [huvudmanMember=${resolved.userId}]` : `Socket connected [user=${resolved.userId}]`);
  }

  /**
   * Who a login is at the school its session names, as the database answers it: the login's own active row, or, with no active row there, the huvudman's
   * reader (20261212090000), or nobody. Used when a socket connects and again by the recheck, so the two always agree.
   *
   * The reader is in that school's staff and admin rooms, as its läsare is, and in no other school's: a socket is no wider a way in than the database's
   * answer for the same choice.
   */
  private async resolveProfile(sub: string, session: SubjectSession): Promise<SocketProfile | null> {
    const profile = await this.prisma.withVerifiedSubject(
      sub,
      (db) =>
        db.user.findFirst({
          where: { authId: sub },
          select: {
            id: true,
            schoolId: true,
            role: true,
            isActive: true,
            firstName: true,
            lastName: true,
          },
        }),
      session,
    );
    if (!profile || !profile.isActive) {
      const reader = await huvudmanReaderOf(this.prisma, sub, session);
      if (!reader) return null;
      return {
        userId: reader.memberId,
        schoolId: reader.schoolId,
        role: 'SCHOOL_ADMIN',
        label: `${reader.firstName} ${reader.lastName.charAt(0)}.`,
        editingLessonId: null,
        reader: true,
      };
    }
    return {
      userId: profile.id,
      schoolId: profile.schoolId,
      role: profile.role,
      label: `${profile.firstName} ${profile.lastName.charAt(0)}.`,
      editingLessonId: null,
    };
  }

  /** Starts the recheck (RECHECK_MS). Nothing is held open by it at shutdown. */
  onModuleInit(): void {
    this.recheckTimer = setInterval(() => {
      this.recheckSockets().catch(() => {
        // A pass that failed as a whole (the server's socket list) leaves every socket as it was; the next one tries again.
        this.logger.warn('Socket recheck failed');
      });
    }, RECHECK_MS);
    this.recheckTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.recheckTimer) clearInterval(this.recheckTimer);
    this.recheckTimer = undefined;
  }

  /**
   * One pass of the recheck: every socket of this instance, one after the other (a pass that is still running when the next is due is not started
   * twice). The sockets of other instances are rechecked by those.
   */
  async recheckSockets(): Promise<void> {
    if (this.rechecking) return;
    this.rechecking = true;
    try {
      for (const socket of [...this.server.sockets.sockets.values()]) await this.recheckSocket(socket);
    } finally {
      this.rechecking = false;
    }
  }

  /**
   * One socket's login, resolved again. A login that no longer resolves (the row is gone, deactivated, or the huvudman's membership ended) is
   * disconnected. A changed role or school moves the socket between rooms, and a demoted administrator leaves the roster. An answer the database could not
   * give (an error) changes nothing: a hiccup is not a revocation, and the next pass asks again.
   */
  private async recheckSocket(socket: Socket): Promise<void> {
    const profile = socket.data['profile'] as SocketProfile | undefined;
    const identity = socket.data['identity'] as SocketIdentity | undefined;
    // A socket that is still connecting has neither yet, and handleConnection decides it.
    if (!profile || !identity) return;
    let fresh: SocketProfile | null;
    try {
      fresh = await this.resolveProfile(identity.sub, identity.session);
    } catch {
      return;
    }
    if (!fresh) {
      this.logger.log(`Socket disconnected, its login no longer resolves [user=${profile.userId}]`);
      socket.disconnect(true);
      return;
    }
    const was = roomsOf(profile);
    const now = roomsOf(fresh);
    const wasAdminAt = isAdmin(profile) ? profile.schoolId : undefined;
    // The rooms first, so that a failure part-way leaves the older, wider set to be narrowed by the next pass and not a half-moved one.
    for (const room of was) if (!now.includes(room)) await socket.leave(room);
    const joining = now.filter((room) => !was.includes(room));
    if (joining.length > 0) await socket.join(joining);
    profile.userId = fresh.userId;
    profile.schoolId = fresh.schoolId;
    profile.role = fresh.role;
    profile.label = fresh.label;
    if (fresh.reader) profile.reader = true;
    else delete profile.reader;
    if (!isAdmin(profile)) profile.editingLessonId = null;
    // The roster the admins see follows the rooms: a socket that left `admin:` is no longer in it, one that joined is.
    const roster = new Set<string>();
    if (wasAdminAt && (!isAdmin(profile) || wasAdminAt !== profile.schoolId)) roster.add(wasAdminAt);
    if (isAdmin(profile) && was.join() !== now.join()) roster.add(profile.schoolId);
    for (const schoolId of roster) this.schedulePresence(schoolId);
    if (was.join() !== now.join()) this.logger.log(`Socket rooms followed the login [user=${profile.userId}]`);
  }

  handleDisconnect(client: Socket): void {
    // Rooms are cleaned up automatically by socket.io; peers just need a
    // fresh roster without the departed editor.
    const profile = client.data['profile'] as SocketProfile | undefined;
    if (profile && isAdmin(profile)) {
      // Fire after socket.io finishes removing the socket from its rooms.
      setImmediate(() => this.schedulePresence(profile.schoolId));
    }
  }

  /**
   * Presence heartbeat from the timetable editor. `editingLessonId` is the
   * master lesson the admin currently has open (soft edit-lock), or null.
   * Every change re-broadcasts the school's full roster.
   */
  @SubscribeMessage('timetable:presence')
  async onPresence(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { editingLessonId?: string | null } | undefined,
  ): Promise<void> {
    const profile = client.data['profile'] as SocketProfile | undefined;
    // Silently ignored rather than answered with an error: a pupil's or a
    // teacher's client never sends this (only an admin's timetable board
    // does), so anything that does is either a stale build or somebody
    // probing, and neither deserves a reply that confirms the room.
    if (!profile || !isAdmin(profile)) return;
    // The huvudman's reader edits nothing, so holds no lesson.
    profile.editingLessonId =
      typeof body?.editingLessonId === 'string' && !profile.reader ? body.editingLessonId : null;
    this.schedulePresence(profile.schoolId);
  }

  /** Coalesces a burst of heartbeats into one roster broadcast per school. */
  private schedulePresence(schoolId: string): void {
    if (this.pendingPresence.has(schoolId)) return;
    const timer = setTimeout(() => {
      this.pendingPresence.delete(schoolId);
      // Nothing awaits a timer, so a rejection here would be unhandled, and
      // Node ends the process on one by default. Today nothing rejects:
      // broadcastPresence awaits only fetchSockets() and a synchronous emit,
      // and CorsIoAdapter extends the in-memory IoAdapter, whose fetchSockets
      // does not fail. An adapter that can — a Redis adapter — would turn one
      // hiccup into that exit, and a roster that failed to refresh is not
      // worth it: the next heartbeat or disconnect sends a fresh one, and the
      // entry is already cleared so it can.
      this.broadcastPresence(schoolId).catch(() => {
        this.logger.warn(`Presence broadcast failed [school=${schoolId}]`);
      });
    }, PRESENCE_COALESCE_MS);
    // Nothing should be held open by a roster refresh at shutdown.
    timer.unref?.();
    this.pendingPresence.set(schoolId, timer);
  }

  /** Roster of the school's connected admins + what each one is editing, to the admins (see isAdmin). */
  private async broadcastPresence(schoolId: string): Promise<void> {
    const sockets = await this.server.in(`admin:${schoolId}`).fetchSockets();
    const peers: TimetablePeer[] = [];
    const seen = new Set<string>();
    for (const socket of sockets) {
      const profile = socket.data['profile'] as SocketProfile | undefined;
      if (!profile || seen.has(profile.userId)) continue;
      seen.add(profile.userId);
      peers.push({
        userId: profile.userId,
        label: profile.label,
        editingLessonId: profile.editingLessonId,
      });
    }
    this.server.to(`admin:${schoolId}`).emit(TIMETABLE_PRESENCE_EVENT, { peers });
  }

  /**
   * Notifies a school's ADMINS that the master timetable changed (clients refetch). It went to the whole staff room for a change in Direkt and to the admins
   * for a draft; since omgång 16 (P2b, g672 F1) it goes to the admins in both. It names lessons (`lessonIds`, opaque ids), when a change touched a few, and
   * nobody in the staff room listens: the web hears it only under /admin/* (the timetable board, the cover board), the app not at all, and a class teacher's
   * page (/teacher/klass-schema) has no socket. A teacher's socket learned which lessons and when an administrator (or a class teacher, publishing a draft)
   * had just changed them, a live stream no teacher has a use for.
   */
  emitMasterTimetableUpdated(schoolId: string, lessonIds?: readonly string[]): void {
    const payload: MasterTimetableUpdatedPayload = { changedAt: new Date().toISOString() };
    // Which lessons, when it is a few (MasterTimetableUpdatedPayload).
    if (lessonIds !== undefined && lessonIds.length > 0 && lessonIds.length <= MASTER_TIMETABLE_IDS_MAX) {
      payload.lessonIds = [...new Set(lessonIds)];
    }
    this.server.to(`admin:${schoolId}`).emit(MASTER_TIMETABLE_UPDATED_EVENT, payload);
  }

  /**
   * The cover board changed for these days: to the school's admins only
   * (`admin:<school>`), dates and a timestamp only. Nothing in it says who is
   * away, let alone why — a payload a teacher's socket would never get, and
   * still one that would not hurt if it did.
   */
  emitCoverBoardUpdated(schoolId: string, payload: CoverBoardUpdatedPayload): void {
    this.server.to(`admin:${schoolId}`).emit(COVER_BOARD_UPDATED_EVENT, payload);
  }

  /**
   * An alarm changed: to the staff room when it started or ended, to the
   * school's admins when a mark came in. An id and a time, nothing more
   * (CrisisUpdatedPayload).
   */
  emitCrisisUpdated(schoolId: string, payload: CrisisUpdatedPayload, audience: 'staff' | 'admin'): void {
    this.server.to(`${audience}:${schoolId}`).emit(CRISIS_UPDATED_EVENT, payload);
  }

  /**
   * Emits a lesson update to the teachers who teach it, and nobody else.
   *
   * The school room is deliberately gone from this list. The payload carries
   * the lesson's subject, room, status and its whole roster — a teacher's
   * offline attendance cache is built from exactly that — and the only client
   * that subscribes is the teacher app. Broadcasting it school-wide handed
   * every pupil and guardian the timetable the database keeps from them, for
   * the benefit of nobody at all.
   *
   * `schoolId` stays in the signature: it is what the log line is keyed on,
   * and a future audience (a substitute, a duty admin) is a school-scoped
   * question.
   */
  emitLessonUpdated(
    schoolId: string,
    teacherIds: readonly string[],
    payload: CalendarLessonUpdatedPayload,
  ): void {
    if (teacherIds.length === 0) {
      this.logger.debug(
        `Lesson update has no assigned teacher to notify [school=${schoolId}]`,
      );
      return;
    }
    this.server
      .to(teacherIds.map((teacherId) => `user:${teacherId}`))
      .emit(LESSON_UPDATED_EVENT, payload);
  }

  /** The school the socket names (handshake `auth.school`), if it names one. */
  private extractSchool(client: Socket): string | undefined {
    const auth = client.handshake.auth as Record<string, unknown>;
    return typeof auth['school'] === 'string' ? auth['school'] : undefined;
  }

  private extractToken(client: Socket): string | null {
    const auth = client.handshake.auth as Record<string, unknown>;
    return typeof auth['token'] === 'string' && auth['token'].length > 0
      ? auth['token']
      : null;
  }
}
