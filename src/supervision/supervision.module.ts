import { Module } from '@nestjs/common';
import { SupervisionAreasController, SupervisionShiftsController, SupervisionWeekController } from './supervision.controller';
import { SupervisionProposalService } from './supervision-proposal.service';
import { SupervisionService } from './supervision.service';

@Module({
  controllers: [SupervisionAreasController, SupervisionShiftsController, SupervisionWeekController],
  providers: [SupervisionService, SupervisionProposalService],
})
export class SupervisionModule {}
