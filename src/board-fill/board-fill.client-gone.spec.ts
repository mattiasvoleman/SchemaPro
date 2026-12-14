import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { AddressInfo } from 'node:net';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { AskEngineService } from './ask-engine.service';
import { BoardFillController } from './board-fill.controller';
import { BoardFillService } from './board-fill.service';
import { FillReleaseService } from './fill-release.service';

/*
 * THE CALLER WHO GOES, over a real server (g711 M1): which event of node's says it is the point, and a fake response cannot say. The request's own close comes as soon as its body has been read, which
 * would abort every question as it was asked; the response's close comes when the caller goes, and also when the answer has been sent.
 */
describe('POST board-fill/ask-engine and a caller who goes', () => {
  let app: INestApplication;
  let url: string;
  let signals: AbortSignal[];
  let answer: () => void;
  let called: () => void;
  let asked: Promise<void>;

  const ask = {
    ask: jest.fn(async (_dto: unknown, _user: unknown, gone: AbortSignal) => {
      signals.push(gone);
      called();
      await new Promise<void>((resolve) => (answer = resolve));
      return { outcome: 'UNDECIDED' };
    }),
  };

  beforeAll(async () => {
    const open = { canActivate: () => true };
    const built = await Test.createTestingModule({
      controllers: [BoardFillController],
      providers: [
        { provide: AskEngineService, useValue: ask },
        { provide: BoardFillService, useValue: {} },
        { provide: FillReleaseService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(open)
      .overrideGuard(RolesGuard)
      .useValue(open)
      .compile();
    app = built.createNestApplication();
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/board-fill/ask-engine`;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    signals = [];
    asked = new Promise<void>((resolve) => (called = resolve));
  });

  const send = (signal?: AbortSignal) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ academicYearId: 'y' }), ...(signal ? { signal } : {}) });
  const aborted = (signal: AbortSignal) => new Promise<void>((resolve) => (signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve(), { once: true })));

  it('hands the service a signal that aborts when the caller goes, and not before', async () => {
    const caller = new AbortController();
    const sent = send(caller.signal).catch((error: Error) => error.name);
    await asked;
    // The body has been read by now, and nothing has gone.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(signals[0]!.aborted).toBe(false);

    caller.abort();

    await aborted(signals[0]!);
    expect(await sent).toBe('AbortError');
    answer();
  });

  it('leaves the signal alone for a caller who gets the answer, though its connection closes afterwards', async () => {
    const sent = send();
    await asked;
    answer();
    const response = await sent;
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ outcome: 'UNDECIDED' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(signals[0]!.aborted).toBe(false);
  });
});
