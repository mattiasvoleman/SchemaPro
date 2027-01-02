import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Area } from '../auth/decorators/area.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import {
  CalendarLessonsService,
  type LessonActionResult,
  type SubstituteResult,
  type SubstituteSuggestion,
} from './calendar-lessons.service';
import {
  AssignSubstituteDto,
  CancelLessonDto,
  ChangeRoomDto,
} from './dto/lesson-action.dto';
import { DayMoveService, type DayMovePreview, type DayMoveStanding } from './day-move.service';
import { DayMoveDto, DayMovePreviewDto, DayMoveStandingDto } from './dto/day-move.dto';
import { ExtraLessonDto, ExtraLessonPreviewDto } from './dto/extra-lesson.dto';
import { ExtraLessonService } from './extra-lesson.service';
import { StandingStopsDto, StandingStopsQueryDto } from './dto/standing-stops.dto';
import type { DayMoveStop, DayMoveVerdict } from './day-move-rules';
import type { LessonStops } from './standing-stops';

/**
 * Day-to-day lesson operations for school admins: cancel, reinstate and
 * assign a substitute teacher. All actions broadcast realtime updates.
 */
@Controller('api/v1/calendar-lessons')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
@Area('DRIFT')
export class CalendarLessonsController {
  constructor(
    private readonly lessons: CalendarLessonsService,
    private readonly dayMoves: DayMoveService,
    private readonly extras: ExtraLessonService,
  ) {}

  /** What stands against an extra lesson on one date (G6). Writes nothing. */
  @Post('preview')
  @HttpCode(200)
  previewExtra(@Body() dto: ExtraLessonPreviewDto, @CurrentUser() user: AuthenticatedUser): Promise<DayMoveVerdict> {
    return this.extras.preview(dto, user);
  }

  @Post()
  addExtra(@Body() dto: ExtraLessonDto, @CurrentUser() user: AuthenticatedUser): Promise<LessonActionResult> {
    return this.extras.add(dto, user);
  }

  /** Ta bort: only a lesson that was added for its day. */
  @Delete(':id')
  removeExtra(@Param('id', new ParseUUIDPipe({ version: '4' })) id: string, @CurrentUser() user: AuthenticatedUser): Promise<{ id: string }> {
    return this.extras.remove(id, user);
  }

  /** The date's moved lessons that something stands against where they are now. */
  @Get('moved-stops')
  movedStops(@Query() query: DayMoveStandingDto, @CurrentUser() user: AuthenticatedUser): Promise<DayMoveStanding[]> {
    return this.dayMoves.standing(query.date, user);
  }

  /** What stands against moving the lesson to another time of its week, for this time only. Writes nothing. */
  @Post(':id/move/preview')
  @HttpCode(200)
  previewMove(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: DayMovePreviewDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DayMovePreview> {
    return this.dayMoves.preview(id, dto, user);
  }

  @Patch(':id/move')
  move(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: DayMoveDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<LessonActionResult> {
    return this.dayMoves.move(id, dto, user);
  }

  @Patch(':id/cancel')
  cancel(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: CancelLessonDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<LessonActionResult> {
    return this.lessons.cancel(id, dto, user);
  }

  @Patch(':id/reinstate')
  reinstate(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<LessonActionResult & { stops?: DayMoveStop[] }> {
    return this.dayMoves.reinstate(id, user);
  }

  /** What stands against each lesson where it is: asked before one is reinstated, and after an undo on the cover board. With `?open=1`, also a lesson whose teacher is only absent. */
  @Post('standing-stops')
  @HttpCode(200)
  standingStops(@Body() dto: StandingStopsDto, @Query() query: StandingStopsQueryDto, @CurrentUser() user: AuthenticatedUser): Promise<LessonStops[]> {
    return this.dayMoves.standingStops(dto.lessonIds, user, query.open === '1');
  }

  @Patch(':id/substitute')
  assignSubstitute(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: AssignSubstituteDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<SubstituteResult> {
    return this.lessons.assignSubstitute(id, dto, user);
  }

  /** Qualified, currently-free teachers who can cover this lesson. */
  @Get(':id/substitute-suggestions')
  suggestSubstitutes(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<SubstituteSuggestion[]> {
    return this.lessons.suggestSubstitutes(id, user);
  }

  @Patch(':id/room-change')
  changeRoom(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: ChangeRoomDto,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<LessonActionResult> {
    return this.lessons.changeRoom(id, dto, user);
  }
}
