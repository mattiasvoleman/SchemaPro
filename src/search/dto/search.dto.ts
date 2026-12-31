import { Transform } from 'class-transformer';
import { IsString, MaxLength, MinLength } from 'class-validator';

export class SearchDto {
  /** What the reader typed. In the body: it is often a person's name, and a name does not stand in an address or in a server's log. */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'text: det du söker på.' })
  @MinLength(2, { message: 'text: minst två tecken.' })
  @MaxLength(100, { message: 'text: högst 100 tecken.' })
  text!: string;
}
