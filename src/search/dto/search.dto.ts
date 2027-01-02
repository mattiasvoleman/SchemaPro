import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class SearchDto {
  /** What the reader typed. In the body: it is often a person's name, and a name does not stand in an address or in a server's log. */
  // NFC: "å" typed or pasted as "a" and a ring (a Mac's file names, some keyboards) is the "å" the register holds.
  @Transform(({ value }) => (typeof value === 'string' ? value.normalize('NFC').trim() : value))
  @IsString({ message: 'text: det du söker på.' })
  @MinLength(2, { message: 'text: minst två tecken.' })
  @MaxLength(100, { message: 'text: högst 100 tecken.' })
  text!: string;

  /** Active pupils alone: no classes, rooms or adults. For a box that takes a pupil, where adults of the same name would otherwise take the places. */
  @IsOptional()
  @IsIn(['PUPILS'], { message: 'only: PUPILS, eller inget.' })
  only?: 'PUPILS';
}
