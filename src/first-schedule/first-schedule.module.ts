import { Module } from '@nestjs/common';
import { BoardFillModule } from '../board-fill/board-fill.module';
import { BoardTrayModule } from '../board-tray/board-tray.module';
import { CalendarModule } from '../calendar/calendar.module';
import { OptimizationModule } from '../optimization/optimization.module';
import { SwapsModule } from '../swaps/swaps.module';
import { FirstScheduleController } from './first-schedule.controller';
import { FirstScheduleService } from './first-schedule.service';
import { FirstScheduleWriter } from './first-schedule.writer';

/** Lägg ett första schema (F1b): the job over the board's own services. Its sweep registers with the global JobRunner when the module starts. */
@Module({
  // OptimizationModule for the engine's step (M15 B): the week as Generera builds it, and the call.
  imports: [CalendarModule, BoardTrayModule, BoardFillModule, SwapsModule, OptimizationModule],
  controllers: [FirstScheduleController],
  providers: [FirstScheduleService, FirstScheduleWriter],
})
export class FirstScheduleModule {}
