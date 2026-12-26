import { Module } from '@nestjs/common';
import { BoardTrayModule } from '../board-tray/board-tray.module';
import { CalendarModule } from '../calendar/calendar.module';
import { OptimizationModule } from '../optimization/optimization.module';
import { AskEngineService } from './ask-engine.service';
import { BoardFillController } from './board-fill.controller';
import { BoardFillService } from './board-fill.service';
import { FillReleaseService } from './fill-release.service';

/** Lägg det som går (E7a): a proposal for the tray, and the write that takes it in. Fråga motorn (E7b): the same bricks asked of the engine, with the rest of the week held. */
@Module({
  imports: [CalendarModule, BoardTrayModule, OptimizationModule],
  controllers: [BoardFillController],
  providers: [BoardFillService, AskEngineService, FillReleaseService],
  exports: [BoardFillService, FillReleaseService],
})
export class BoardFillModule {}
