import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AddressCeiling } from '../common/caller-throttler.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Area } from '../auth/decorators/area.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { UsersService, type PersonView, type UserCounts } from './users.service';
import type { InvitationChannelView } from './dto/invitation-channel.dto';
import { InvitationChannelService } from './invitation-channel';
import { InvitationThrottlerGuard, PER_ADDRESS_INVITATIONS } from './invitation-throttler.guard';
import { BulkDeleteDto } from '../common/bulk';
import { BulkUpdateStudentsDto, CreateUserDto, InviteUsersDto, UpdateUserDto } from './dto/user.dto';

@Controller('api/v1/users')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
@Area('PERSONAL')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    private readonly channel: InvitationChannelService,
  ) {}

  /** The school's people with contact details; recorded in the läslogg. */
  @Get()
  list(@CurrentUser() user: AuthenticatedUser): Promise<PersonView[]> {
    return this.users.list(user);
  }

  /** People per role, for the dashboard. */
  @Get('counts')
  counts(@CurrentUser() user: AuthenticatedUser): Promise<UserCounts> {
    return this.users.counts(user);
  }

  @Post()
  create(@Body() dto: CreateUserDto, @CurrentUser() user: AuthenticatedUser) {
    return this.users.create(dto, user);
  }

  /**
   * Sends the invitation for one person. Separate from creation on purpose:
   * an admin decides when a school's people are contacted.
   */
  @Post(':id/invite')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  invite(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.users.invite(id, user);
  }

  /**
   * Sends invitations to a selected set — the whole class, a whole year, a part of twenty of them at a time from the web. Limited per
   * LOGIN (InvitationThrottlerGuard) and not per address: a school is one address, and five a minute for it stopped a run at the sixth
   * part and took every other administrator of the school with it. The global guard keeps a ceiling of its own for the route.
   */
  @Post('invitations')
  @HttpCode(HttpStatus.OK)
  @AddressCeiling(PER_ADDRESS_INVITATIONS)
  @UseGuards(InvitationThrottlerGuard)
  inviteMany(@Body() dto: InviteUsersDto, @CurrentUser() user: AuthenticatedUser) {
    return this.users.inviteMany(dto.userIds, user, { resend: dto.resend === true });
  }

  /**
   * How an invitation reaches the person, for the administrator's start page: whether the API can make a login at all, and what the
   * operator has said of the project's sender (AUTH_SMTP). Nothing of any person.
   */
  @Get('invitation-channel')
  invitationChannel(): InvitationChannelView {
    return this.channel.read();
  }

  /** The pupils who left school and are still active, by läsår (ids), or of one läsår; recorded in the läslogg. */
  @Get('students/left-school')
  leftSchool(
    @CurrentUser() user: AuthenticatedUser,
    @Query('academicYearId', new ParseUUIDPipe({ optional: true })) academicYearId?: string,
  ) {
    return this.users.leftSchool(user, academicYearId);
  }

  /** The same as counts, which name nobody. */
  @Get('students/left-school/counts')
  leftSchoolCounts(@CurrentUser() user: AuthenticatedUser) {
    return this.users.leftSchoolCounts(user);
  }

  /**
   * Massåtgärder: many pupils removed at once, all or nothing; with dryRun,
   * what would go, what would not and why, and what goes with them. Pupils
   * only. Answers 200 with the report either way (src/common/bulk.ts).
   */
  @Post('students/bulk-delete')
  @HttpCode(HttpStatus.OK)
  bulkRemoveStudents(@Body() dto: BulkDeleteDto, @CurrentUser() user: AuthenticatedUser) {
    return this.users.bulkRemoveStudents(dto, user);
  }

  /** Massåtgärder: a class or a status set on many pupils at once, all or nothing. */
  @Post('students/bulk-update')
  @HttpCode(HttpStatus.OK)
  bulkUpdateStudents(@Body() dto: BulkUpdateStudentsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.users.bulkUpdateStudents(dto, user);
  }

  /** The school's administrators with their profile and HR-läs. */
  @Get('administrators')
  administrators(@CurrentUser() user: AuthenticatedUser) {
    return this.users.administrators(user);
  }

  /** The person's role history, for every administrator to read. */
  @Get(':id/role-changes')
  roleChanges(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.users.roleChanges(id, user);
  }

  @Patch(':id')
  update(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @Body() dto: UpdateUserDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.users.update(id, dto, user);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @Param('id', new ParseUUIDPipe({ version: '4' })) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<void> {
    await this.users.remove(id, user);
  }
}
