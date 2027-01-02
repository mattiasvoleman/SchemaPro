import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsISO8601, IsString, Matches, ValidateBy, ValidateIf, ValidateNested } from 'class-validator';
import { MaxCodePoints } from '../../common/utils/max-code-points';
import { hasControlCharacter, MENU_LINES_MAX, MENU_TEXT_MAX, menuText } from '../menu-text';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** At most this many days in one save, and in one read. */
export const MENU_SAVE_DAYS_MAX = 60;
export const MENU_READ_DAYS_MAX = 42;

const IsMenuText = (): PropertyDecorator =>
  ValidateBy({
    name: 'isMenuText',
    validator: {
      validate: (value: unknown) => typeof value !== 'string' || (value.split('\n').length <= MENU_LINES_MAX && !hasControlCharacter(value)),
      defaultMessage: (args) => `${args?.property} must be at most ${MENU_LINES_MAX} lines without control characters.`,
    },
  });

/** GET /api/v1/menu: the days from..to, both included. */
export class SchoolMenuQueryDto {
  @Matches(DATE, { message: 'from must be YYYY-MM-DD.' })
  @IsISO8601({ strict: true }, { message: 'from must be a date that exists.' })
  from!: string;

  @Matches(DATE, { message: 'to must be YYYY-MM-DD.' })
  @IsISO8601({ strict: true }, { message: 'to must be a date that exists.' })
  to!: string;
}

export class SchoolMenuDayDto {
  @Matches(DATE, { message: 'date must be YYYY-MM-DD.' })
  @IsISO8601({ strict: true }, { message: 'date must be a date that exists.' })
  date!: string;

  /** null, or a text with nothing to read, removes the day. Left out it is a 400, so that a client that forgets it removes nothing. */
  @Transform(({ value }) => menuText(value))
  @ValidateIf((day: SchoolMenuDayDto) => day.text !== null)
  @IsString({ message: 'text must be a string or null.' })
  @MaxCodePoints(MENU_TEXT_MAX, { message: `text must be at most ${MENU_TEXT_MAX} characters.` })
  @IsMenuText()
  text!: string | null;

  /**
   * The day's text as the page had read it, null where there was none. The save is made whatever it says; the answer names the days
   * that somebody else has changed in between. Left out, the day is not compared.
   */
  @Transform(({ value }) => menuText(value))
  @ValidateIf((day: SchoolMenuDayDto) => day.previous !== undefined && day.previous !== null)
  @IsString({ message: 'previous must be a string or null.' })
  @MaxCodePoints(MENU_TEXT_MAX, { message: `previous must be at most ${MENU_TEXT_MAX} characters.` })
  previous?: string | null;
}

/** PUT /api/v1/menu: the days named, each once. A day that is not named is left as it is. */
export class SaveSchoolMenuDto {
  @IsArray({ message: 'days must be a list.' })
  @ArrayMinSize(1, { message: 'days must name at least one day.' })
  @ArrayMaxSize(MENU_SAVE_DAYS_MAX, { message: `days must be at most ${MENU_SAVE_DAYS_MAX}.` })
  @ArrayUnique((day: SchoolMenuDayDto) => day?.date, { message: 'days must name each date once.' })
  @ValidateNested({ each: true })
  @Type(() => SchoolMenuDayDto)
  days!: SchoolMenuDayDto[];
}
