import { IsUUID } from 'class-validator';

export class HandoverHistoryQuery {
  @IsUUID('4')
  requirementId!: string;
}
