import { Module } from '@nestjs/common';
import { CallHomeController } from './call-home.controller';
import { CallHomeService } from './call-home.service';

/** Ring hem (D3): a guardian's number to the pupil's mentor and to the teachers who have the pupil today. */
@Module({
  controllers: [CallHomeController],
  providers: [CallHomeService],
})
export class CallHomeModule {}
