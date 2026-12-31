import { Module } from '@nestjs/common';
import { CoverModule } from '../cover/cover.module';
import { TodayController } from './today.controller';
import { TodayService } from './today.service';

/** *I dag*: the counts of the administrators' start page. CoverModule for the board's own read, so a count is the one the board shows. */
@Module({
  imports: [CoverModule],
  controllers: [TodayController],
  providers: [TodayService],
})
export class TodayModule {}
