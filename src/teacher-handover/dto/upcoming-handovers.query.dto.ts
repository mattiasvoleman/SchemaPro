import { IsUUID } from 'class-validator';

export class UpcomingHandoversQuery {
  @IsUUID('4')
  academicYearId!: string;
}
