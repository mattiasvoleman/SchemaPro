import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { FrameTime, PrismaClient } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../database/prisma.service';
import { assertWholeMinutes } from '../common/solver-grid';
import { requireSchoolId } from '../common/utils/request-context';
import { rethrowPrismaError } from '../common/utils/prisma-errors';
import { parseTimeString, toWallClock } from '../common/utils/time';
import type { CreateFrameTimeDto, UpdateFrameTimeDto } from './dto/frame-time.dto';
import { FRAME_TIME_NOT_FOUND, REQUEST_NOT_VALID } from '../common/problems';

/**
 * A frame as the client sees it: clock strings, not 1970 timestamps.
 *
 * Prisma hands a `@db.Time` column back as a Date anchored at 1970-01-01, and
 * `JSON.stringify` turns that into "1970-01-01T15:00:00.000Z". An endpoint that
 * returns the row unserialised therefore sends a timestamp where the form is
 * expecting a clock — the bug that emptied the lunch card's time inputs.
 */
export interface FrameTimeResponse {
  id: string;
  minGradeLevel: number;
  maxGradeLevel: number;
  dayOfWeek: number | null;
  /** HH:MM */
  startTime: string;
  /** HH:MM */
  endTime: string;
  /** Minutes a body needs between two lessons of this stage. */
  changeoverMinutes: number;
}

@Injectable()
export class FrameTimesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(user: AuthenticatedUser): Promise<FrameTimeResponse[]> {
    requireSchoolId(user);
    const rows = await this.prisma.withRls(user, (tx) =>
      tx.frameTime.findMany({
        // The every-day frame first, then Monday onward: the order the form
        // reads in, since the every-day row is the one the weekday rows narrow.
        orderBy: [
          { minGradeLevel: 'asc' },
          { maxGradeLevel: 'asc' },
          { dayOfWeek: { sort: 'asc', nulls: 'first' } },
        ],
      }),
    );
    return rows.map(toResponse);
  }

  async create(dto: CreateFrameTimeDto, user: AuthenticatedUser): Promise<FrameTimeResponse> {
    const schoolId = requireSchoolId(user);
    assertWindow(dto.startTime, dto.endTime);
    assertSpan(dto.minGradeLevel, dto.maxGradeLevel);

    try {
      const row = await this.prisma.withRls(user, (tx) =>
        tx.frameTime.create({
          data: {
            schoolId,
            minGradeLevel: dto.minGradeLevel,
            maxGradeLevel: dto.maxGradeLevel,
            dayOfWeek: dto.dayOfWeek ?? null,
            startTime: parseTimeString(dto.startTime),
            endTime: parseTimeString(dto.endTime),
            changeoverMinutes: dto.changeoverMinutes ?? 0,
          },
        }),
      );
      return toResponse(row);
    } catch (error) {
      rethrowPrismaError(error);
    }
  }

  /**
   * The stored row is read first, and the CHECKS RUN ON THE MERGE.
   *
   * Every field here is optional and every one can break an invariant the
   * payload does not mention: a PATCH carrying only `endTime` can put it before
   * a `startTime` it never sends, and one carrying only `minGradeLevel` can
   * push it past the stored max. Validating the payload alone passes both, and
   * the database CHECK then answers with a constraint-violation the admin
   * cannot act on. Same trap as the timplan's length-only PATCH, which skipped
   * its guard because the guard sat inside the date branch.
   *
   * THE ROW IS READ UNDER A LOCK, IN THE TRANSACTION THAT WRITES IT. The merge
   * is only as good as the row it was made against, and a read in one
   * transaction followed by a write in another lets a concurrent PATCH commit
   * in between. See `lockBounds`.
   */
  async update(
    id: string,
    dto: UpdateFrameTimeDto,
    user: AuthenticatedUser,
  ): Promise<FrameTimeResponse> {
    requireSchoolId(user);

    try {
      const row = await this.prisma.withRls(user, async (tx) => {
        const current = await lockBounds(tx, id);
        if (!current) {
          throw new NotFoundException({ message: `Frame time ${id} not found.`, code: FRAME_TIME_NOT_FOUND });
        }

        assertWindow(dto.startTime ?? toWallClock(current.startTime), dto.endTime ?? toWallClock(current.endTime));
        assertSpan(dto.minGradeLevel ?? current.minGradeLevel, dto.maxGradeLevel ?? current.maxGradeLevel);

        return tx.frameTime.update({
          where: { id },
          data: {
            ...(dto.minGradeLevel !== undefined ? { minGradeLevel: dto.minGradeLevel } : {}),
            ...(dto.maxGradeLevel !== undefined ? { maxGradeLevel: dto.maxGradeLevel } : {}),
            ...(dto.dayOfWeek !== undefined ? { dayOfWeek: dto.dayOfWeek } : {}),
            ...(dto.startTime !== undefined ? { startTime: parseTimeString(dto.startTime) } : {}),
            ...(dto.endTime !== undefined ? { endTime: parseTimeString(dto.endTime) } : {}),
            ...(dto.changeoverMinutes !== undefined
              ? { changeoverMinutes: dto.changeoverMinutes }
              : {}),
          },
        });
      });
      return toResponse(row);
    } catch (error) {
      rethrowPrismaError(error);
    }
  }

  async remove(id: string, user: AuthenticatedUser): Promise<void> {
    requireSchoolId(user);
    try {
      await this.prisma.withRls(user, (tx) => tx.frameTime.delete({ where: { id } }));
    } catch (error) {
      rethrowPrismaError(error);
    }
  }
}

function toResponse(row: FrameTime): FrameTimeResponse {
  return {
    id: row.id,
    minGradeLevel: row.minGradeLevel,
    maxGradeLevel: row.maxGradeLevel,
    dayOfWeek: row.dayOfWeek,
    startTime: toWallClock(row.startTime),
    endTime: toWallClock(row.endTime),
    changeoverMinutes: row.changeoverMinutes,
  };
}

/**
 * A frame is a window, so it has to hold something.
 *
 * Compared as MINUTES, not as strings. The DTO's regex admits both HH:MM and
 * HH:MM:SS, and a lexical compare across the two lengths reads "09:00" as
 * before "09:00:30" — a thirty-second frame, accepted as a window. Minutes are
 * also the precision every other part of this app schedules in, so a row that
 * cannot be expressed on the grid should not be storable.
 */
function assertWindow(startTime: string, endTime: string): void {
  assertWholeMinutes('startTime', startTime);
  assertWholeMinutes('endTime', endTime);

  if (minutesOf(startTime) >= minutesOf(endTime)) {
    throw new BadRequestException({ message: 'startTime must be before endTime.', code: REQUEST_NOT_VALID, params: { reason: 'STARTTIME_MUST_BE_BEFORE_ENDTIME' } });
  }
}

/** "HH:MM" or "HH:MM:SS" -> minutes since midnight. Seconds are dropped, not
 *  rounded: the grid has no place to put them and silently moving a boundary
 *  is worse than ignoring a precision nobody can enter through the UI. */
function minutesOf(time: string): number {
  const [hours, minutes] = time.split(':');
  return Number(hours) * 60 + Number(minutes);
}

function assertSpan(minGradeLevel: number, maxGradeLevel: number): void {
  if (minGradeLevel > maxGradeLevel) {
    throw new BadRequestException({ message: 'minGradeLevel must not be above maxGradeLevel.', code: REQUEST_NOT_VALID, params: { reason: 'MINGRADELEVEL_MUST_NOT_BE_ABOVE' } });
  }
}

/** What update() merges a PATCH against: the window and the span. */
type StoredBounds = Pick<FrameTime, 'startTime' | 'endTime' | 'minGradeLevel' | 'maxGradeLevel'>;

/**
 * The bounds update() merges against, read under a row lock in the transaction
 * that writes them.
 *
 * A read in the same transaction does not hold the row still by itself:
 * `withRls` runs at READ COMMITTED, where a plain read takes no lock. Two
 * PATCHes against 08:00-09:30, one moving the start to 09:00 and one moving the
 * end to 08:30, would both read the untouched row, both pass, and the second
 * write would land on top of the first. FOR UPDATE makes the second reader wait
 * for that commit and merge against what it wrote, so it gets the 400 it would
 * have got a moment later.
 *
 * THE TABLE'S CHECKS DO NOT MAKE THIS REDUNDANT. They keep 09:00-08:30 out, but
 * as a constraint violation nothing maps, which the admin reads as a 500. And
 * the window CHECK is weaker than assertWindow: `"endTime" > "startTime"` on a
 * TIME(0) column admits a window seconds long. A start moved to 09:00 racing an
 * end moved to 09:00:30 passes both guards against the old row and the CHECK on
 * the new one, and a thirty-second frame is stored. The span is read here too
 * because assertSpan merges against the same row and races the same way, though
 * only into its CHECK, which says what the guard says.
 *
 * Raw SQL because Prisma has no locking read. A raw `time` column comes back as
 * the same 1970-01-01 Date the model API returns, so `toWallClock` reads it
 * unchanged. Under RLS the lock also needs the UPDATE policy to admit the row —
 * the permission the write needs anyway — so a row the caller may not change
 * reads as missing, which is the 404 a frame in another school already got.
 */
async function lockBounds(tx: PrismaClient, id: string): Promise<StoredBounds | undefined> {
  const [row] = await tx.$queryRaw<StoredBounds[]>`
    SELECT "startTime", "endTime", "minGradeLevel", "maxGradeLevel"
    FROM "FrameTimes"
    WHERE "id" = ${id}::uuid
    FOR UPDATE
  `;
  return row;
}
