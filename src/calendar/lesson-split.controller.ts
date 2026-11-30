import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { Area } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { MergeMasterLessonsDto, SplitMasterLessonDto } from './dto/split-master-lesson.dto';
import { LessonSplitService, type MergeCandidate, type MergeResult, type SplitResult } from './lesson-split.service';

/**
 * Veckor på brädet (E6-2): dela en lektion från en vecka, slå ihop två halvor, och fråga vilka lektioner en kan slås ihop med. Samma dörr som resten av grundschemat:
 * en administratör med Schemaläggning (som skriver) och Drift.
 */
@Controller('api/v1/master-lessons')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
@Area('SCHEMALAGGNING', 'DRIFT')
export class LessonSplitController {
  constructor(private readonly splits: LessonSplitService) {}

  /**
   * `POST /api/v1/master-lessons/merge` — puts two halves of one lesson together again: the same in everything but the weeks, and the weeks follow on from each other.
   * 409 `MERGE_NOT_THE_SAME` (with the fields), `MERGE_RECURRENCE`, `MERGE_OVERLAP` or `MERGE_GAP` when they may not.
   */
  @Post('merge')
  @HttpCode(200)
  merge(@Body() dto: MergeMasterLessonsDto, @CurrentUser() user: AuthenticatedUser): Promise<MergeResult> {
    return this.splits.merge(dto, user);
  }

  /** `GET /api/v1/master-lessons/:id/merge-candidates` — the lessons this one can be put together with, and the window each merge would give. A reading. */
  @Get(':id/merge-candidates')
  mergeCandidates(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @CurrentUser() user: AuthenticatedUser): Promise<MergeCandidate[]> {
    return this.splits.mergeCandidates(id, user);
  }

  /**
   * `POST /api/v1/master-lessons/:id/split` — cuts a lesson at the Monday `from` (and with `to`, a day in the last week of a period, in three): `before` keeps the
   * lesson's id, `middle` is the part that gets a change next, `after` the rest. 400 `SPLIT_*` for a cut that cannot be made, 409 `SPLIT_BLOCK`, `LESSON_IS_PLACED`.
   */
  @Post(':id/split')
  @HttpCode(200)
  split(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: SplitMasterLessonDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<SplitResult> {
    return this.splits.split(id, dto, user);
  }
}
