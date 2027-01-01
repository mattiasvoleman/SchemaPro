import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { DATE_RANGE_ORDER, RANGE_TOO_LONG } from '../common/problems';
import { requireSchoolId } from '../common/utils/request-context';
import { parseDateString, todayInZone } from '../common/utils/time';
import { PrismaService } from '../database/prisma.service';
import { MENU_READ_DAYS_MAX, type SaveSchoolMenuDto, type SchoolMenuQueryDto } from './dto/school-menu.dto';

export interface SchoolMenuDayView {
  date: string;
  /** One dish per line. */
  text: string;
}

export interface SchoolMenuView {
  days: SchoolMenuDayView[];
}

export interface SchoolMenuSaved {
  /** The days of this save that somebody else had changed since the page read them; what was sent is what they hold now. */
  changed: string[];
}

/** A day older than this is removed at the school's next save, and a save that names one is refused. */
export const MENU_KEPT_DAYS = 400;

const DAY_MS = 86_400_000;
const isoDay = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * Matsedeln (20270510090000): one text per school and day. Everybody signed in at the school reads it and an administrator with
 * Drift writes it; the database's arms ask the same, and stamp who and when.
 */
@Injectable()
export class SchoolMenuService {
  constructor(private readonly prisma: PrismaService) {}

  async read(query: SchoolMenuQueryDto, user: AuthenticatedUser): Promise<SchoolMenuView> {
    const schoolId = requireSchoolId(user);
    const from = parseDateString(query.from);
    const to = parseDateString(query.to);
    if (to < from) throw new BadRequestException({ message: 'to must be from or later.', code: DATE_RANGE_ORDER });
    if ((to.getTime() - from.getTime()) / DAY_MS >= MENU_READ_DAYS_MAX) {
      throw new BadRequestException({
        message: `to must be at most ${MENU_READ_DAYS_MAX} days from from.`,
        code: RANGE_TOO_LONG,
        params: { max: MENU_READ_DAYS_MAX },
      });
    }
    const rows = await this.prisma.withRls(user, (tx) =>
      tx.schoolMenuDay.findMany({ where: { schoolId, date: { gte: from, lte: to } }, select: { date: true, text: true }, orderBy: { date: 'asc' } }),
    );
    return { days: rows.map((row) => ({ date: isoDay(row.date), text: row.text })) };
  }

  async save(dto: SaveSchoolMenuDto, user: AuthenticatedUser): Promise<SchoolMenuSaved> {
    const schoolId = requireSchoolId(user);
    const days = dto.days.map((day) => ({ ...day, at: parseDateString(day.date) }));
    const oldest = new Date(todayInZone('Europe/Stockholm').getTime() - MENU_KEPT_DAYS * DAY_MS);
    // Written now it would be removed at the next save: refused instead, before anything is read or removed.
    if (days.some((day) => day.at < oldest)) {
      throw new BadRequestException({ message: `date must be at most ${MENU_KEPT_DAYS} days back.`, code: RANGE_TOO_LONG, params: { max: MENU_KEPT_DAYS } });
    }
    return this.prisma.withRls(user, async (tx) => {
      // One save of a school's menu at a time, so that nothing is written between the read below and the writes.
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`SchoolMenu:${schoolId}`}, 0))`);
      await tx.schoolMenuDay.deleteMany({ where: { schoolId, date: { lt: oldest } } });
      const rows = await tx.schoolMenuDay.findMany({ where: { schoolId, date: { in: days.map((day) => day.at) } }, select: { date: true, text: true } });
      const stored = new Map(rows.map((row) => [isoDay(row.date), row.text]));
      const held = (date: string): string | null => stored.get(date) ?? null;

      // A day that already holds what is sent is not written, so a save sent twice is one save, and not a change somebody else made.
      const writes = days.filter((day) => day.text !== held(day.date));
      const changed = writes.filter((day) => day.previous !== undefined && day.previous !== held(day.date)).map((day) => day.date).sort();

      const removed = writes.filter((day) => day.text === null).map((day) => day.at);
      if (removed.length > 0) await tx.schoolMenuDay.deleteMany({ where: { schoolId, date: { in: removed } } });
      const added = writes.flatMap((day) => (day.text !== null && !stored.has(day.date) ? [{ schoolId, date: day.at, text: day.text }] : []));
      if (added.length > 0) await tx.schoolMenuDay.createMany({ data: added });
      for (const day of writes) {
        if (day.text === null || !stored.has(day.date)) continue;
        await tx.schoolMenuDay.update({ where: { schoolId_date: { schoolId, date: day.at } }, data: { text: day.text }, select: { date: true } });
      }
      return { changed };
    });
  }
}
