import { Body, Controller, Get, Put, Query, UseGuards } from '@nestjs/common';
import { Area } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { SaveSchoolMenuDto, SchoolMenuQueryDto } from './dto/school-menu.dto';
import { SchoolMenuService, type SchoolMenuSaved, type SchoolMenuView } from './school-menu.service';

/** The school's menu: everybody at the school reads it, Drift writes it. */
@Controller('api/v1/menu')
@UseGuards(JwtAuthGuard, RolesGuard)
export class SchoolMenuController {
  constructor(private readonly menu: SchoolMenuService) {}

  @Get()
  @Roles(Role.SCHOOL_ADMIN, Role.TEACHER, Role.STUDENT, Role.GUARDIAN)
  read(@Query() query: SchoolMenuQueryDto, @CurrentUser() user: AuthenticatedUser): Promise<SchoolMenuView> {
    return this.menu.read(query, user);
  }

  @Put()
  @Roles(Role.SCHOOL_ADMIN)
  @Area('DRIFT')
  save(@Body() dto: SaveSchoolMenuDto, @CurrentUser() user: AuthenticatedUser): Promise<SchoolMenuSaved> {
    return this.menu.save(dto, user);
  }
}
