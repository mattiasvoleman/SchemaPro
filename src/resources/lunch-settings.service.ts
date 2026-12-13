import { BadRequestException, Injectable } from '@nestjs/common';
import type { LunchSetting } from '@prisma/client';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { PrismaService } from '../database/prisma.service';
import { offeredMode } from '../common/placement-modes';
import { requireSchoolId } from '../common/utils/request-context';
import { rethrowPrismaError } from '../common/utils/prisma-errors';
import { toWallClock } from '../common/utils/time';
import {
  DAY_END_MINUTES,
  DAY_START_MINUTES,
  SLOT_MINUTES,
  carriesSeconds,
  minutesOf,
} from '../common/solver-grid';

/**
 * What the endpoint answers with, which is not the row.
 *
 * The two time columns come out of Prisma as `Date`s anchored at 1970-01-01,
 * and returning the row unchanged sent "1970-01-01T11:00:00.000Z" to a client
 * asking for a clock. `<input type="time">` refused it — "The specified value
 * '1970-' does not conform to the required format" — and the lunch form drew
 * its start and end empty on every load.
 */
export interface LunchSettingsResponse
  extends Omit<LunchSetting, 'lunchStartTime' | 'lunchEndTime'> {
  /** HH:MM, the wall clock the column actually holds. */
  lunchStartTime: string;
  lunchEndTime: string;
}

function toResponse(row: LunchSetting): LunchSettingsResponse {
  return {
    ...row,
    lunchStartTime: toWallClock(row.lunchStartTime),
    lunchEndTime: toWallClock(row.lunchEndTime),
    // A HARD that rule 1 or 2 is not offered at (the CHECK keeps one out of the
    // table) is read as the SOFT the generator holds it at, so the card draws
    // the mode that is applied and a save does not send the refused one back.
    placementEdgeMode: offeredMode('edge', row.placementEdgeMode),
    placementPlacesMode: offeredMode('places', row.placementPlacesMode),
  };
}
import { parseTimeString } from '../common/utils/time';
import type { UpsertLunchSettingsDto } from './dto/lunch-settings.dto';
import {
  assertPlacesHaveALimit,
  edgeCannotBeHard,
  placesCannotBeHard,
  placesNeedALimit,
  isPlacesNeedALimitCheck,
  placementDataOf,
  touchesPlacesRule,
  type StoredPlacesRule,
} from './placement-rules';
import { CLOCK_OFF_GRID, CLOCK_WHOLE_MINUTES, LUNCH_CLOCK_OUT_OF_DAY, LUNCH_LENGTH_OFF_GRID, LUNCH_WINDOW_TOO_SHORT } from '../common/problems';

/**
 * The solver's time grid, restated.
 *
 * These are the engine's own limits (SCHEDULE_DAY_START_MINUTES 480,
 * SCHEDULE_DAY_END_MINUTES 1080, SLOT_MINUTES 15). Duplicated here on purpose:
 * the engine does reject a window it cannot place, but the proxy discards its
 * error body and rethrows a generic message, so the school would be told only
 * that "the AI engine returned an error" — every time it generated, forever,
 * because a saved setting is replayed on every run. Catching it at the moment
 * the admin types it is the only place the message can still be useful.
 */

@Injectable()
export class LunchSettingsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The school's row, or null when nobody has defined lunch yet.
   *
   * Null rather than a fabricated default: "not yet decided" and "decided to be
   * 11:00" are different facts, and the publish warning depends on telling them
   * apart.
   */
  async get(user: AuthenticatedUser): Promise<LunchSettingsResponse | null> {
    // async, so a principal with no school rejects rather than throwing before
    // the promise exists — a caller awaiting this should not have to also
    // wrap the call itself in a try.
    const schoolId = requireSchoolId(user);
    const row = await this.prisma.withRls(user, (tx) =>
      tx.lunchSetting.findUnique({ where: { schoolId } }),
    );
    return row === null ? null : toResponse(row);
  }

  async upsert(
    dto: UpsertLunchSettingsDto,
    user: AuthenticatedUser,
  ): Promise<LunchSettingsResponse> {
    const schoolId = requireSchoolId(user);
    this.assertFitsTheSolverGrid(dto);
    // Rules 1 and 2 are offered as OFF or SOFT until a hard one is measured
    // (BESLUT 3 and 4 in the PR of Placeringsregler); the database refuses
    // them for every other way in (…_off_or_soft_check), the engine still
    // knows HARD. Only rule 3 is offered hard (src/common/placement-modes.ts).
    if (dto.placementEdgeMode === 'HARD') throw edgeCannotBeHard();
    if (dto.placementPlacesMode === 'HARD') throw placesCannotBeHard();

    const data = {
      lunchEnabled: dto.lunchEnabled,
      lunchStartTime: parseTimeString(dto.lunchStartTime),
      lunchEndTime: parseTimeString(dto.lunchEndTime),
      lunchMinutes: dto.lunchMinutes,
      diningSeats: dto.diningSeats ?? null,
      maxLessonsPerDayPerGroup: dto.maxLessonsPerDayPerGroup ?? null,
      // Only when sent: an older tab's PUT names no switch and changes none.
      ...(dto.generatorKeepsTravelTime !== undefined
        ? { generatorKeepsTravelTime: dto.generatorKeepsTravelTime }
        : {}),
      ...(dto.generatorKeepsPupilGapsDown !== undefined
        ? { generatorKeepsPupilGapsDown: dto.generatorKeepsPupilGapsDown }
        : {}),
      ...(dto.generatorKeepsConsecutiveTeaching !== undefined
        ? { generatorKeepsConsecutiveTeaching: dto.generatorKeepsConsecutiveTeaching }
        : {}),
      // Bästa möjliga schema: the school's switch, and an older tab's PUT
      // that names none must not take back what a colleague turned on.
      ...(dto.generatorBestEffort !== undefined ? { generatorBestEffort: dto.generatorBestEffort } : {}),
      // Placeringsregler: the columns the request names, and only those.
      ...placementDataOf(dto),
    };

    try {
      return toResponse(
        await this.prisma.withRls(user, async (tx) => {
          // Rule 2 that is on needs a limit, judged on the row as it would
          // be, so the stored row is read, in this same transaction, only when
          // the request says something about that rule.
          let stored: StoredPlacesRule | null = null;
          if (touchesPlacesRule(dto)) {
            stored = await tx.lunchSetting.findUnique({
              where: { schoolId },
              select: {
                placementPlacesMode: true,
                maxClassRoomsPerDay: true,
                maxTeacherRoomsPerDay: true,
                maxClassBuildingsPerDay: true,
                maxTeacherBuildingsPerDay: true,
              },
            });
            assertPlacesHaveALimit(dto, stored);
          }
          return tx.lunchSetting.upsert({
            where: { schoolId },
            // INSERT ... ON CONFLICT DO UPDATE: Postgres judges the CHECKs on
            // the row the create half proposes BEFORE it finds the conflict.
            // A request that names rule 2's mode and not its limits (absent
            // keeps, says the contract) proposes a row with no limit, and
            // LunchSettings_placementPlaces_needs_a_limit_check refuses it
            // although the stored row is fine. So the create half carries the
            // stored rule 2 under what the request names. A school's first
            // row has no stored rule (null) and starts from the defaults.
            create: { schoolId, ...stored, ...data },
            update: data,
          });
        }),
      );
    } catch (error) {
      // The database's CHECK says the same as the read above, for the request
      // that raced another between the read and the write.
      if (isPlacesNeedALimitCheck(error)) throw placesNeedALimit();
      rethrowPrismaError(error);
    }
  }

  /**
   * Every rejection here is one the engine would otherwise raise mid-generation,
   * where nobody can read it. The messages are Swedish because an admin reads
   * them in the lunch form.
   *
   * THE SECONDS GO FIRST, BEFORE ANY OF THE ARITHMETIC BELOW — see
   * `assertWholeMinutes` for why every clock DTO admits them at all. This is
   * one of the only two routes in the app where they reach a CHECK rather than
   * merely landing off the grid: `11:00:30`-`11:30` measured here is a window a
   * whole thirty minutes wide with both edges on the grid, while
   * LunchSettings_window_fits_break counts 1770 seconds against the 1800 it
   * needs and answers with a bare 500.
   *
   * Only the START can reach that CHECK — seconds on the end widen the window,
   * so they pass it and are stored off the grid instead. Both are refused, but
   * they are not the same claim, and the spec rows say which is which.
   */
  private assertFitsTheSolverGrid(dto: UpsertLunchSettingsDto): void {
    for (const [label, which, value] of [
      ['Starttiden', 'LUNCH_START', dto.lunchStartTime],
      ['Sluttiden', 'LUNCH_END', dto.lunchEndTime],
    ] as const) {
      // Swedish, and its own sentence rather than the shared English one, for
      // the reason the rest of this function's messages are Swedish: an admin
      // reads them in the lunch form. `carriesSeconds` carries the argument.
      if (carriesSeconds(value)) {
        throw new BadRequestException(
          { message: `${label} anges i hela minuter — schemaläggaren räknar i ${SLOT_MINUTES}-minuterssteg, och sekunder går inte att lägga på det rutnätet.`, code: CLOCK_WHOLE_MINUTES, params: { which, slot: SLOT_MINUTES } },
        );
      }
    }

    const start = minutesOf(dto.lunchStartTime);
    const end = minutesOf(dto.lunchEndTime);

    for (const [label, which, value] of [
      ['Starttiden', 'LUNCH_START', start],
      ['Sluttiden', 'LUNCH_END', end],
    ] as const) {
      if (value < DAY_START_MINUTES || value > DAY_END_MINUTES) {
        throw new BadRequestException(
          { message: `${label} måste ligga mellan 08:00 och 18:00.`, code: LUNCH_CLOCK_OUT_OF_DAY, params: { which } },
        );
      }
      if ((value - DAY_START_MINUTES) % SLOT_MINUTES !== 0) {
        throw new BadRequestException(
          { message: `${label} måste vara ett jämnt intervall om ${SLOT_MINUTES} minuter, till exempel 11:00 eller 11:${String(SLOT_MINUTES).padStart(2, '0')}.`, code: CLOCK_OFF_GRID, params: { which, slot: SLOT_MINUTES, example: '11:00', next: `11:${String(SLOT_MINUTES).padStart(2, '0')}` } },
        );
      }
    }

    if (dto.lunchMinutes % SLOT_MINUTES !== 0) {
      throw new BadRequestException(
        { message: `Lunchens längd måste vara ett helt antal ${SLOT_MINUTES}-minutersintervall.`, code: LUNCH_LENGTH_OFF_GRID, params: { slot: SLOT_MINUTES } },
      );
    }
    if (end - start < dto.lunchMinutes) {
      throw new BadRequestException(
        { message: `Lunchfönstret är ${end - start} minuter långt och rymmer inte en lunch på ${dto.lunchMinutes} minuter.`, code: LUNCH_WINDOW_TOO_SHORT, params: { width: end - start, lunch: dto.lunchMinutes } },
      );
    }
  }
}
