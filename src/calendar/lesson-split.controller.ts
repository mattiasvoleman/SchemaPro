import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { Area } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { BlockCardSplitService, type MergeBlockCardResult, type SplitBlockCardResult } from './block-card-split.service';
import { MergeBlockCardDto, SplitBlockCardDto } from './dto/block-card-split.dto';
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
  constructor(
    private readonly splits: LessonSplitService,
    private readonly cards: BlockCardSplitService,
  ) {}

  /**
   * `POST /api/v1/master-lessons/block-card/split` — a parallel block's card from a week (E6-5): every lesson of the card is cut at the Monday `from` (and with `to`, in three) and the move is written on
   * the parts as a card move, in one transaction. The answer's `undo` is the Ångra. 409 `BLOCK_CARD_STALE`, `MASTER_LESSON_REFUSED`, `LESSON_IS_PLACED`; 400 `NOT_A_BLOCK_CARD`, `SPLIT_*`,
   * `BLOCK_SPLIT_TOO_BIG`. Declared before `:id`, whose UUID pipe would refuse the word.
   */
  @Post('block-card/split')
  @HttpCode(200)
  splitCard(@Body() dto: SplitBlockCardDto, @CurrentUser() user: AuthenticatedUser): Promise<SplitBlockCardResult> {
    return this.cards.split(dto, user);
  }

  /** `POST /api/v1/master-lessons/block-card/merge` — the Ångra of a card split: the card moved back and the parts put together, all or nothing. */
  @Post('block-card/merge')
  @HttpCode(200)
  mergeCard(@Body() dto: MergeBlockCardDto, @CurrentUser() user: AuthenticatedUser): Promise<MergeBlockCardResult> {
    return this.cards.merge(dto, user);
  }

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
