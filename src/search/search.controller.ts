import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { AnyAdministrator } from '../auth/decorators/area.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../auth/enums/role.enum';
import { ReadsOnly } from '../auth/huvudman-reader';
import type { AuthenticatedUser } from '../auth/interfaces/authenticated-user.interface';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { SearchDto } from './dto/search.dto';
import { SearchService, type SearchView } from './search.service';

/**
 * Sök (/admin/search). A POST that writes nothing of the school's (the läslogg's record of the hits aside): the text is in the body, so that a name never stands in an address.
 * Every administrator reads, whatever the profile, the huvudman's reader included, who reads the same people in the register.
 */
@Controller('api/v1/search')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(Role.SCHOOL_ADMIN)
@AnyAdministrator('Reads only: a search writes nothing.')
export class SearchController {
  constructor(private readonly searches: SearchService) {}

  @Post()
  @HttpCode(200)
  @ReadsOnly('A search: a POST so that the text, often a name, is in the body; the register it searches is one the huvudman’s reader reads.')
  search(@Body() dto: SearchDto, @CurrentUser() user: AuthenticatedUser): Promise<SearchView> {
    return this.searches.search(dto.text, user, dto.only);
  }
}
