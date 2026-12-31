import { Module } from '@nestjs/common';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';

/** Sök: the school's classes, rooms and people by name. It uses the global PrismaService, and writes nothing. */
@Module({
  controllers: [SearchController],
  providers: [SearchService],
})
export class SearchModule {}
