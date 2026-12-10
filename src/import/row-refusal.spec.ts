import { BadRequestException, ConflictException, ForbiddenException, HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ROW_NOT_SAVED, errorLabel, rowRefusalText } from './row-refusal';

const prismaRefusal = () =>
  new Prisma.PrismaClientKnownRequestError(
    'Invalid `prisma.user.create()` invocation in\n/app/dist/src/users/users.service.js:812:44\n\n  data: { email: "alma.berg@skola.example" }\n\nRaw query failed.',
    { code: 'P2010', clientVersion: 'test' },
  );

describe('rowRefusalText: what a school is told about a row the write refused (g433-L-1, g601-L-1)', () => {
  it('says the sentence of one of our own refusals: an HttpException is written for the school, in Swedish', () => {
    expect(rowRefusalText(new BadRequestException('Klassen finns inte i skolan.'))).toBe('Klassen finns inte i skolan.');
    expect(rowRefusalText(new ForbiddenException({ code: 'X', message: 'Du får inte skriva den raden.' }))).toBe('Du får inte skriva den raden.');
    expect(rowRefusalText(new HttpException({ message: ['Förnamn saknas.', 'Efternamn saknas.'] }, 400))).toBe('Förnamn saknas. Efternamn saknas.');
    expect(rowRefusalText(new ConflictException('Finns redan.'))).toBe('Finns redan.');
  });

  it('says the plain sentence for anything else: a Prisma error, an Error from below, a bare value', () => {
    for (const error of [prismaRefusal(), new Error('connection terminated'), new TypeError('x is not a function'), 'kaboom', null, undefined, 42]) {
      expect(rowRefusalText(error)).toBe(ROW_NOT_SAVED);
    }
    expect(rowRefusalText(prismaRefusal(), 'Tjänsten kunde inte sparas.')).toBe('Tjänsten kunde inte sparas.');
  });

  it('says the plain sentence for one of ours that has no sentence', () => {
    expect(rowRefusalText(new HttpException({ code: 'X' }, 400))).toBe(ROW_NOT_SAVED);
    expect(rowRefusalText(new HttpException({ message: '  ' }, 400))).toBe(ROW_NOT_SAVED);
    expect(rowRefusalText(new HttpException({ message: [] }, 400))).toBe(ROW_NOT_SAVED);
  });

  it('never carries a path, a frame of source or a value of the row', () => {
    expect(rowRefusalText(prismaRefusal())).not.toMatch(/prisma|invocation|\/app\/|skola\.example/i);
  });
});

describe('errorLabel: what a log says of a refusal', () => {
  it('is the class, and the code of a database error, and never a message', () => {
    expect(errorLabel(prismaRefusal())).toBe('PrismaClientKnownRequestError P2010');
    expect(errorLabel(new Error('connection terminated for alma.berg@skola.example'))).toBe('Error');
    expect(errorLabel(new BadRequestException('Klassen finns inte.'))).toBe('BadRequestException');
    expect(errorLabel('kaboom')).toBe('unknown');
  });
});
