import { Module } from '@nestjs/common';
import { SchoolContactController } from './school-contact.controller';
import { SchoolContactService } from './school-contact.service';

@Module({
  controllers: [SchoolContactController],
  providers: [SchoolContactService],
})
export class SchoolContactModule {}
