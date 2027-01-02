import { Module } from '@nestjs/common';
import { SchoolMenuController } from './school-menu.controller';
import { SchoolMenuService } from './school-menu.service';

@Module({
  controllers: [SchoolMenuController],
  providers: [SchoolMenuService],
})
export class SchoolMenuModule {}
