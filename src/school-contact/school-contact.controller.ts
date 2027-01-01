import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { Area } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { SchoolContactDto } from './dto/school-contact.dto';
import { SchoolContactService, type SchoolContactView } from './school-contact.service';

/** The school's own telephone numbers and address: everybody at the school reads them, Drift writes them. */
@Controller('api/v1/school-contact')
@UseGuards(JwtAuthGuard, RolesGuard)
export class SchoolContactController {
  constructor(private readonly contact: SchoolContactService) {}

  @Get()
  @Roles(Role.SCHOOL_ADMIN, Role.TEACHER, Role.STUDENT, Role.GUARDIAN)
  read(@CurrentUser() user: AuthenticatedUser): Promise<SchoolContactView> {
    return this.contact.read(user);
  }

  @Put()
  @Roles(Role.SCHOOL_ADMIN)
  @Area('DRIFT')
  save(@Body() dto: SchoolContactDto, @CurrentUser() user: AuthenticatedUser): Promise<SchoolContactView> {
    return this.contact.save(dto, user);
  }
}
