import { Controller, Get, Header, Param, ParseUUIDPipe, UseGuards } from '@nestjs/common';
import { AsTeacher } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { CallHomeService, type CallHomeView, type MenteeView } from './call-home.service';

/**
 * Ring hem (D3): a teacher's way to a guardian's number. The administrators
 * have the numbers on the pages they already keep them on, so no route here is
 * theirs; one who teaches comes in as the teacher, and gets a teacher's
 * answers.
 */
@Controller('api/v1/call-home')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.TEACHER)
@AsTeacher('The numbers behind Ring hem for the pupils of the person’s own lessons today and of their mentor class: a teaching administrator teaches and mentors like a teacher.')
export class CallHomeController {
  constructor(private readonly callHome: CallHomeService) {}

  @Get('mentees')
  @Header('Cache-Control', 'no-store')
  mentees(@CurrentUser() user: AuthenticatedUser): Promise<{ pupils: MenteeView[] }> {
    return this.callHome.mentees(user);
  }

  @Get('students/:studentId')
  @Header('Cache-Control', 'no-store')
  contacts(
    @Param('studentId', new ParseUUIDPipe({ version: '4' })) studentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<CallHomeView> {
    return this.callHome.contacts(studentId, user);
  }
}
