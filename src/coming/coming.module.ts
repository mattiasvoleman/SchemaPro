import { Module } from '@nestjs/common';
import { ComingDigestJob } from './coming-digest.job';
import { ComingController } from './coming.controller';
import { ComingService } from './coming.service';

@Module({
  controllers: [ComingController],
  providers: [ComingService, ComingDigestJob],
})
export class ComingModule {}
