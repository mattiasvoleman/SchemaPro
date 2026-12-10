import { Body, Controller, Post, UseGuards, UsePipes } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Area } from '../auth/decorators/area.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { ImportBodyDoor } from './import-body-door.pipe';
import { ImportService } from './import.service';
import {
  ImportGroupsDto,
  ImportGuardiansDto,
  ImportMembershipsDto,
  ImportRequirementsDto,
  ImportRoomTypesDto,
  ImportRoomsDto,
  ImportSubjectsDto,
  ImportStudentsDto,
  ImportTeacherDutiesDto,
  ImportTeacherQualificationsDto,
  ImportTeachersDto,
  ImportTimplanDto,
} from './dto/import.dto';

/**
 * CSV import endpoints. The browser parses the file (web/lib/csv.ts) and posts
 * typed rows; templates are generated client-side, so download needs no
 * endpoint. People imports fan out one Supabase invite per created row —
 * throttled hard, since a single request already represents up to 500 invites.
 */
@Controller('api/v1/import')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
@Throttle({ default: { limit: 10, ttl: 60_000 } })
// The door on the values of every import: no personnummer, no NUL (import-body-door.pipe.ts). After the global ValidationPipe, which has judged the shape.
@UsePipes(ImportBodyDoor)
export class ImportController {
  constructor(private readonly imports: ImportService) {}

  @Post('teachers')
  @Area('PERSONAL')
  importTeachers(@Body() dto: ImportTeachersDto, @CurrentUser() user: AuthenticatedUser) {
    return this.imports.importTeachers(dto, user);
  }

  @Post('students')
  @Area('PERSONAL')
  importStudents(@Body() dto: ImportStudentsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.imports.importStudents(dto, user);
  }

  /**
   * Vårdnadshavare and their link to a pupil, one row per link. PERSONAL like
   * the people imports and the link on the people page, which it writes the
   * same way (origin MANUAL).
   */
  @Post('guardians')
  @Area('PERSONAL')
  importGuardians(@Body() dto: ImportGuardiansDto, @CurrentUser() user: AuthenticatedUser) {
    return this.imports.importGuardians(dto, user);
  }

  @Post('groups')
  @Area('PLANERING')
  importGroups(@Body() dto: ImportGroupsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.imports.importGroups(dto, user);
  }

  @Post('subjects')
  @Area('PLANERING')
  importSubjects(@Body() dto: ImportSubjectsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.imports.importSubjects(dto, user);
  }

  @Post('room-types')
  @Area('PLANERING')
  importRoomTypes(
    @Body() dto: ImportRoomTypesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.imports.importRoomTypes(dto, user);
  }

  /** Salar: create-only by name, the room type by name — see the service. */
  @Post('rooms')
  @Area('PLANERING')
  importRooms(@Body() dto: ImportRoomsDto, @CurrentUser() user: AuthenticatedUser) {
    return this.imports.importRooms(dto, user);
  }

  @Post('group-members')
  @Area('PLANERING')
  importMemberships(
    @Body() dto: ImportMembershipsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.imports.importMemberships(dto, user);
  }

  /**
   * Behörigheter per teacher and subject. Updates a changed span or kind like
   * the timplan import, for the same reason: a behörighetslista is a document
   * a school keeps editing, not a set of things that exist or do not.
   */
  @Post('teacher-qualifications')
  @Area('PLANERING')
  importTeacherQualifications(
    @Body() dto: ImportTeacherQualificationsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.imports.importTeacherQualifications(dto, user);
  }

  /**
   * Uppdrag per teacher for one läsår. Updates a changed figure like the
   * behörigheter; never a blocked time — see the service.
   */
  @Post('teacher-duties')
  @Area('PLANERING')
  importTeacherDuties(
    @Body() dto: ImportTeacherDutiesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.imports.importTeacherDuties(dto, user);
  }

  /**
   * A lokal timplan's cells into a DRAFT plan; updates changed cells like the
   * requirements import. 409 for a decided plan — see the service.
   */
  @Post('timplan')
  @Area('PLANERING')
  importTimplan(@Body() dto: ImportTimplanDto, @CurrentUser() user: AuthenticatedUser) {
    return this.imports.importTimplan(dto, user);
  }

  /** The timplan also updates existing rows — see the service. */
  @Post('requirements')
  @Area('PLANERING')
  importRequirements(
    @Body() dto: ImportRequirementsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.imports.importRequirements(dto, user);
  }
}
