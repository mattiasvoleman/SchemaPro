import { Module } from '@nestjs/common';
import { ComingController } from './coming.controller';
import { ComingService } from './coming.service';

@Module({
  controllers: [ComingController],
  providers: [ComingService],
})
export class ComingModule {}
