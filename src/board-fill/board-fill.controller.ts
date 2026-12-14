import { Body, Controller, Delete, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { Area } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { ClientGone } from '../common/utils/client-gone';
import { AskEngineService, type AskEngineAnswer } from './ask-engine.service';
import { BoardFillService, type FillApplyResult, type FillProposal } from './board-fill.service';
import { AskEngineDto, FillApplyDto, FillProposeDto } from './dto/fill.dto';
import { FillReleaseDto } from './dto/fill-release.dto';
import { FillReleaseService, type FillReleaseResult } from './fill-release.service';

/** Lägg det som går (E7a): a proposal for the tray's bricks, and "Ta in". The doors are the board's: Schemaläggning's and Drift's, as the lesson's own. */
@Controller('api/v1/board-fill')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
@Area('SCHEMALAGGNING', 'DRIFT')
export class BoardFillController {
  constructor(
    private readonly fill: BoardFillService,
    private readonly ask: AskEngineService,
    private readonly release: FillReleaseService,
  ) {}

  /**
   * `POST /api/v1/board-fill/propose` — the bricks asked for (marked ones, a class, a year or the school), laid one at a time on the best free time each
   * has, with a room, every one judged as a hand edit is. Nothing written. The answer says how many fitted, which did not and why, and the `basis` Ta in
   * gives back. A POST because the question is a body.
   */
  @Post('propose')
  @HttpCode(200)
  propose(@Body() dto: FillProposeDto, @CurrentUser() user: AuthenticatedUser): Promise<FillProposal> {
    return this.fill.propose(dto, user);
  }

  /**
   * `POST /api/v1/board-fill/ask-engine` — Fråga motorn (E7b): the bricks asked for (as `propose` takes them, at most FILL_ASK_MAX_BRICKS with those held) asked of the engine as ONE question, with every other lesson held where it
   * stands. The answer is one of three: LAID (a proposal that the judge has let through, taken in by `apply` as the fill's own), IMPOSSIBLE (proved, with the lessons in the way named) or UNDECIDED
   * (the engine ran out of its 20 seconds). `hold` names bricks of the selection that stay where a proposal put them (what the fill laid, when the question is about what it left over). Nothing is written and no lesson that stands is moved. 409 BOARD_FILL_ASK_BUSY while Generera or another question runs, 409
   * BOARD_FILL_ASK_CANNOT_HOLD when a lesson that stands cannot be held, 400 BOARD_FILL_ASK_TOO_MANY over that many bricks. A POST because the question is a body.
   *
   * A caller who goes before the answer (Avbryt in the web, a closed tab) lets go of the school's question at once, the call to the engine is closed, and the engine stops its search (g711 M1):
   * the school can ask again straight away. `askId` (a uuid the page makes) names the question for Avbryt's own call below. It is in the query and not in the body: a gateway before the field
   * refuses an unknown field of the body and ignores an unknown one of the query, and the web and the API deploy apart.
   */
  @Post('ask-engine')
  @HttpCode(200)
  askEngine(
    @Body() dto: AskEngineDto,
    @CurrentUser() user: AuthenticatedUser,
    @ClientGone() gone: AbortSignal,
    @Query('askId', new ParseUUIDPipe({ optional: true })) askId?: string,
  ): Promise<AskEngineAnswer> {
    return this.ask.ask(dto, user, gone, askId?.toLowerCase());
  }

  /**
   * `DELETE /api/v1/board-fill/ask-engine/:askId` — Avbryt's own call (g747 MEDEL 1), for a road on which the closed connection does not reach the gateway. Lets go of the school's question when it
   * has this id and is the caller's own, and of nothing else: another administrator's question stays. 204 whether it found one or not, so that a question that had just ended is no error.
   */
  @Delete('ask-engine/:askId')
  @HttpCode(204)
  cancelAsk(@Param('askId', ParseUUIDPipe) askId: string, @CurrentUser() user: AuthenticatedUser): void {
    this.ask.cancel(askId.toLowerCase(), user);
  }

  /**
   * `POST /api/v1/board-fill/apply` — "Ta in": the proposal, written as locked lessons in one transaction after a version. 409 BOARD_FILL_STALE and nothing
   * written when the grundschema is not the one the proposal was made on; 409 MASTER_LESSON_REFUSED when the judge now refuses one of its times;
   * 409 DIRECT_REACH_UNANSWERED in Direkt before the school has answered (P5).
   */
  @Post('apply')
  @HttpCode(200)
  apply(@Body() dto: FillApplyDto, @CurrentUser() user: AuthenticatedUser): Promise<FillApplyResult> {
    return this.fill.apply(dto, user);
  }

  /**
   * `POST /api/v1/board-fill/release` — "Lås upp omgången" (E13): the lessons a Ta in laid or moved, handed to the engine as its own, so that Generera can start from them instead
   * of holding them. Unlocked and the machine's, after a version, in one transaction; nothing moves and no rule is asked. 409 BOARD_FILL_STALE and nothing written when a lesson is gone;
   * 409 BOARD_RELEASE_GENERATE_RUNNING while a Generera of the year goes. The answer says how many were handed over, how many already were, and which were left and why.
   */
  @Post('release')
  @HttpCode(200)
  releaseLessons(@Body() dto: FillReleaseDto, @CurrentUser() user: AuthenticatedUser): Promise<FillReleaseResult> {
    return this.release.release(dto, user);
  }
}
