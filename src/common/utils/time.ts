import { BadRequestException } from '@nestjs/common';
import { DATE_INVALID, TIME_INVALID } from '../problems';

/** Parses "HH:MM" or "HH:MM:SS" into a Date suitable for Prisma `@db.Time`. */
export function parseTimeString(time: string): Date {
  const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(time);
  if (!match) {
    throw new BadRequestException({ message: `Invalid time: ${time}. Expected HH:MM.`, code: TIME_INVALID, params: { value: time } });
  }
  const date = new Date(0);
  date.setUTCHours(Number(match[1]), Number(match[2]), Number(match[3] ?? 0), 0);
  return date;
}

/** Parses "YYYY-MM-DD" into a Date suitable for Prisma `@db.Date`. */
export function parseDateString(date: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new BadRequestException({ message: `Invalid date: ${date}. Expected YYYY-MM-DD.`, code: DATE_INVALID, params: { value: date, kind: 'FORMAT' } });
  }
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException({ message: `Invalid date: ${date}.`, code: DATE_INVALID, params: { value: date, kind: 'NO_SUCH_DATE' } });
  }
  return parsed;
}

/**
 * A `@db.Time` column back out as the wall clock it is: "HH:MM".
 *
 * The inverse of `parseTimeString`, and the missing half of it. Prisma hands a
 * time column back as a `Date` anchored at 1970-01-01, which `JSON.stringify`
 * turns into "1970-01-01T11:00:00.000Z" — so an endpoint that returns the row
 * unserialised sends a timestamp where the client is expecting a clock. The
 * lunch card sliced the first five characters off it, as its comment said
 * PostgreSQL's own format allowed, and put "1970-" into an `<input type="time">`
 * that then rendered empty every time the page loaded.
 *
 * READ IN UTC ON PURPOSE. The stored value is a wall clock with no day and no
 * zone attached; reading it in local time would turn 11:00 into 12:00 for half
 * the year in Stockholm, which is the trap `formatTime` on the web still falls
 * into for this shape. There is nothing to convert — the digits ARE the answer.
 */
export function toWallClock(time: Date): string {
  const hours = time.getUTCHours().toString().padStart(2, '0');
  const minutes = time.getUTCMinutes().toString().padStart(2, '0');
  return `${hours}:${minutes}`;
}

/** An Area/City name or UTC: what a school's stored zone can be, as `app.is_school_zone` reads it in the database. */
const SCHOOL_ZONE = /^(utc|etc\/gmt(0|[+-]0|\+([1-9]|1[0-2])|-([1-9]|1[0-4]))|[a-z_]+(-[a-z_]+)*(\/[a-z_]+(-[a-z_]+)*)+)$/i;
const zoneRead = new Map<string, string>();

/**
 * The zone a school's stored value is read as: the value itself, or
 * Europe/Stockholm for one that is no zone name. `app.school_date_at` and the
 * nightly claim answer alike (20270409090000), so that a school with such a
 * value has one day everywhere and not an error in one place and another day in
 * the next. `Intl` alone would take `+01`, and read it the other way round than
 * the database does.
 */
export function schoolZone(value: string): string {
  let zone = zoneRead.get(value);
  if (zone === undefined) {
    zone = 'Europe/Stockholm';
    if (SCHOOL_ZONE.test(value)) {
      try {
        new Intl.DateTimeFormat('en', { timeZone: value });
        zone = value;
      } catch {
        // No zone by that name: Stockholm, as in the database.
      }
    }
    zoneRead.set(value, zone);
  }
  return zone;
}

/**
 * The calendar day it is right now IN A SCHOOL'S TIMEZONE, as the UTC midnight
 * that `@db.Date` columns store.
 *
 * `new Date()` with `setUTCHours(0,0,0,0)` gives the UTC day, and for an hour
 * or two after local midnight that is YESTERDAY in Stockholm. Anywhere that
 * compares it against a DATE column to mean "from today onwards" is then off by
 * a day for that window — which is harmless when it merely widens a read, and
 * is not harmless at all when it decides which lessons may be deleted: a day
 * the school has already taught becomes deletable.
 *
 * Formatted through `en-CA`, whose short date format IS yyyy-mm-dd, so the
 * parts do not have to be reassembled by hand.
 */
export function todayInZone(timeZone: string, now: Date = new Date()): Date {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: schoolZone(timeZone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  return new Date(`${day}T00:00:00.000Z`);
}

/**
 * Converts a wall-clock time in a given IANA timezone to the corresponding
 * UTC instant. Used when materializing calendar lessons so "09:00" means
 * 09:00 in the school's timezone regardless of server locale.
 */
export function zonedTimeToUtc(
  dateString: string,
  timeString: string,
  timeZone: string,
): Date {
  const naive = new Date(`${dateString}T${normalizeTime(timeString)}Z`);

  // Determine the timezone offset at (approximately) that instant, then
  // shift the naive UTC timestamp by it. A second pass handles DST edges.
  let utc = shiftByZoneOffset(naive, timeZone);
  utc = shiftByZoneOffset(naive, timeZone, utc);
  return utc;
}

function normalizeTime(time: string): string {
  return /^\d{2}:\d{2}$/.test(time) ? `${time}:00` : time;
}

/**
 * One formatter per zone: constructing an Intl.DateTimeFormat costs far more than formatting with one, and a
 * term of 20 days is 40 conversions (a series of external bookings, a publication's thousands).
 */
const ZONE_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = ZONE_FORMATTERS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    ZONE_FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

function shiftByZoneOffset(naive: Date, timeZone: string, probe?: Date): Date {
  const reference = probe ?? naive;
  const formatter = zoneFormatter(timeZone);

  const parts = formatter.formatToParts(reference);
  const get = (type: string): number =>
    Number(parts.find((part) => part.type === type)?.value ?? '0');

  const asIfUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour') % 24,
    get('minute'),
    get('second'),
  );
  const offsetMs = asIfUtc - reference.getTime();
  return new Date(naive.getTime() - offsetMs);
}
