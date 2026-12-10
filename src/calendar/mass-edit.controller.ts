import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { Area } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { MassDeleteDto, MassEditDto, MassRestoreDto } from './dto/mass-edit.dto';
import { MassEditService, type MassDeleteResult, type MassEditResult } from './mass-edit.service';

/** Flera på en gång (E5b): a change of many lessons of the grundschema in one transaction. Its own route and its own file; the writes are the hand edit's. */
@Controller('api/v1/master-lessons/bulk')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
@Area('SCHEMALAGGNING', 'DRIFT')
export class MassEditController {
  constructor(private readonly massEdit: MassEditService) {}

  /**
   * `POST /api/v1/master-lessons/bulk` — change many lessons at once, or ask what changing them would do. Each lesson is written as a PATCH of it alone is (judged,
   * locked when it moves, logged, announced, its published lessons moved), in one transaction after a safety version. A lesson that cannot go is a clash: `onClash`
   * says whether the request is cancelled (the default: 409 MASS_EDIT_HAS_CLASHES with how many go and how many do not, nothing written) or the rest is written and
   * those are set aside on the tray (`PARK`). `dryRun` answers what the same request would do and writes nothing. The answer carries the request that puts it back.
   */
  @Post()
  @HttpCode(200)
  edit(@Body() dto: MassEditDto, @CurrentUser() user: AuthenticatedUser): Promise<MassEditResult> {
    return this.massEdit.edit(dto, user);
  }

  /** Ta bort i mängd (g683 F2): the lessons removed in one transaction after a safety version. At most as many as Parkera takes. */
  @Post('delete')
  @HttpCode(200)
  remove(@Body() dto: MassDeleteDto, @CurrentUser() user: AuthenticatedUser): Promise<MassDeleteResult> {
    return this.massEdit.removeMany(dto, user);
  }

  /** Its Ångra: the lessons as they were, made again in one transaction (each judged), with new ids. */
  @Post('restore')
  @HttpCode(200)
  restore(@Body() dto: MassRestoreDto, @CurrentUser() user: AuthenticatedUser): Promise<{ lessonIds: string[] }> {
    return this.massEdit.createMany(dto, user);
  }
}
