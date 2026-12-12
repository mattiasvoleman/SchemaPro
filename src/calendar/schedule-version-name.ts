import { BadRequestException } from '@nestjs/common';
import { VERSION_NAME_INVALID } from '../common/problems';

/**
 * Namnet på en version som en människa har skrivit (E9, g518 L-7): trimmat, och ett namn som inte syns är inget namn.
 *
 * `trim()` tar blanksteg och inget annat. Ett namn av bara nollbreddstecken (U+200B, U+200D, U+FEFF) klarade det och blev en version som ser namnlös ut i
 * listan: en rad man inte kan skilja från nästa. Därför räknas varje blanksteg och varje formattecken (Unicode-kategorin Cf, som nollbreddstecknen, riktnings-
 * och mjuka bindestreck) bort, och finns inget kvar är namnet tomt. Därtill de få tecken som ritar ingenting men inte är blanksteg eller formattecken: den blanka
 * brailletecknet (U+2800), hangulfyllarna (U+115F, U+1160, U+3164, U+FFA0), de osynliga khmervokalerna (U+17B4, U+17B5) och kombinationsfogen (U+034F) (g527). Ett NUL går inte att lagra i Postgres text och skulle komma tillbaka som ett 500 för ett
 * värde avsändaren valt, så det är 400 här.
 *
 * Gäller den som döper och den som sparar; de namn systemet själv ger (en publicering, en säkerhetsversion) går inte hit.
 */
export function requireVersionName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.replace(/[\s\p{Cf}͏ᅟᅠ឴឵⠀ㅤﾠ]/gu, '').length === 0) throw new BadRequestException({ message: 'name: a version needs a name you can see.', code: VERSION_NAME_INVALID });
  if (trimmed.includes('\u0000')) throw new BadRequestException({ message: 'name: a version name has no NUL character.', code: VERSION_NAME_INVALID });
  return trimmed;
}
