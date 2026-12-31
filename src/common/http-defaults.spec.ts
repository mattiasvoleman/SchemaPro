import { gzipSync, deflateSync } from 'node:zlib';
import { BadRequestException, Body, Controller, Get, Header, Module, Post, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { configureBodyParsers, configureHttpEdge, jsonParseRefusal, KEPT_BY_NO_CACHE, keptByNoCache, MAX_BODY_SIZE } from './http-defaults';

@Controller('echo')
class EchoController {
  @Post()
  echo(@Body() body: unknown): { got: unknown } {
    return { got: body };
  }

  @Get()
  read(): { name: string } {
    return { name: 'Ella' };
  }

  @Get('broken')
  broken(): never {
    throw new Error('broken');
  }

  @Get('cached')
  @Header('Cache-Control', 'private, max-age=3600')
  cached(): { name: string } {
    return { name: 'LGR22' };
  }
}

@Module({ controllers: [EchoController] })
class EchoModule {}

describe('configureBodyParsers', () => {
  it('reads JSON and form bodies up to the limit and never inflates one', () => {
    const useBodyParser = jest.fn();
    const use = jest.fn();
    configureBodyParsers({ useBodyParser, use } as unknown as NestExpressApplication);

    expect(useBodyParser).toHaveBeenCalledWith('json', { limit: MAX_BODY_SIZE, inflate: false });
    expect(useBodyParser).toHaveBeenCalledWith('urlencoded', {
      limit: MAX_BODY_SIZE,
      extended: true,
      inflate: false,
    });
    // The error middleware comes after both parsers, or it would not see their errors.
    expect(use).toHaveBeenCalledWith(jsonParseRefusal);
    expect(use.mock.invocationCallOrder[0]).toBeGreaterThan(Math.max(...useBodyParser.mock.invocationCallOrder));
  });

  describe('jsonParseRefusal', () => {
    it('passes a body-parser syntax error on as a 400 with the code a page words, and Node\'s sentence is gone', () => {
      const next = jest.fn();
      const parse = Object.assign(new SyntaxError('Unexpected end of JSON input'), { type: 'entity.parse.failed', status: 400 });

      jsonParseRefusal(parse, {}, {}, next);

      const [refusal] = next.mock.calls[0] as [BadRequestException];
      expect(refusal).toBeInstanceOf(BadRequestException);
      expect(refusal.getResponse()).toEqual({ message: 'The request body is not valid JSON.', code: 'REQUEST_BODY_NOT_JSON' });
    });

    it.each([
      ['an error of another kind', Object.assign(new Error('too large'), { type: 'entity.too.large' })],
      ['a syntax error with no type (nothing body-parser threw)', new SyntaxError('bad')],
      ['something that is not an error', 'boom'],
      ['nothing', undefined],
    ])('passes %s on untouched', (_name, error) => {
      const next = jest.fn();
      jsonParseRefusal(error, {}, {}, next);
      expect(next).toHaveBeenCalledWith(error);
    });
  });

  describe('over HTTP', () => {
    let app: INestApplication;

    beforeAll(async () => {
      const nest = await NestFactory.create<NestExpressApplication>(EchoModule, { logger: false });
      configureBodyParsers(nest);
      await nest.init();
      app = nest;
    });

    afterAll(async () => {
      await app.close();
    });

    it('reads a plain JSON body', async () => {
      const res = await request(app.getHttpServer())
        .post('/echo')
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ a: 1 }));

      expect(res.status).toBe(201);
      expect(res.body).toEqual({ got: { a: 1 } });
    });

    // GHSA-27r3-jxmh-p828 lives in body-parser's inflate path: a compressed
    // body is refused before anything decompresses it.
    it.each([
      ['gzip', gzipSync(Buffer.from(JSON.stringify({ a: 1 })))],
      ['deflate', deflateSync(Buffer.from(JSON.stringify({ a: 1 })))],
    ])('refuses a %s-encoded JSON body with 415 and never reaches the handler', async (encoding, payload) => {
      const res = await request(app.getHttpServer())
        .post('/echo')
        .set('Content-Type', 'application/json')
        .set('Content-Encoding', encoding)
        .send(payload);

      expect(res.status).toBe(415);
      expect(res.body).not.toHaveProperty('got');
    });

    it('answers an invalid JSON body 400 with the code, not with Node\'s sentence', async () => {
      const res = await request(app.getHttpServer())
        .post('/echo')
        .set('Content-Type', 'application/json')
        .send('{"rows": [');

      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ message: 'The request body is not valid JSON.', code: 'REQUEST_BODY_NOT_JSON' });
    });

    it('refuses a gzip-encoded form body with 415', async () => {
      const res = await request(app.getHttpServer())
        .post('/echo')
        .set('Content-Type', 'application/x-www-form-urlencoded')
        .set('Content-Encoding', 'gzip')
        .send(gzipSync(Buffer.from('a=1')));

      expect(res.status).toBe(415);
    });
  });
});

describe('configureHttpEdge', () => {
  const appMock = () => ({ enableCors: jest.fn(), useBodyParser: jest.fn(), use: jest.fn() });

  it('enables CORS BEFORE the body parsers: what a parser refuses must pass cors() on its way out, or a browser never reads it', () => {
    const app = appMock();

    configureHttpEdge(app as unknown as NestExpressApplication, ['https://app.example']);

    expect(app.enableCors).toHaveBeenCalledWith(expect.objectContaining({ origin: ['https://app.example'], credentials: true }));
    expect(app.enableCors.mock.invocationCallOrder[0]).toBeLessThan(Math.min(...app.useBodyParser.mock.invocationCallOrder));
  });

  it('names Retry-After as a header the web may read: a browser hides every header it is not told about', () => {
    const app = appMock();

    configureHttpEdge(app as unknown as NestExpressApplication, ['https://app.example']);

    expect(app.enableCors).toHaveBeenCalledWith(expect.objectContaining({ exposedHeaders: ['Retry-After'] }));
  });

  it('tells every cache to keep nothing before CORS and the parsers can answer', () => {
    const app = appMock();

    configureHttpEdge(app as unknown as NestExpressApplication, ['https://app.example']);

    expect(app.use.mock.calls[0]).toEqual([keptByNoCache]);
    expect(app.use.mock.invocationCallOrder[0]).toBeLessThan(app.enableCors.mock.invocationCallOrder[0]!);
  });

  it('sets the body limits and no CORS when no origin is configured', () => {
    const app = appMock();

    configureHttpEdge(app as unknown as NestExpressApplication, []);

    expect(app.enableCors).not.toHaveBeenCalled();
    expect(app.useBodyParser).toHaveBeenCalledWith('json', expect.objectContaining({ limit: MAX_BODY_SIZE }));
  });
});

describe('what a cache may keep, over HTTP', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const nest = await NestFactory.create<NestExpressApplication>(EchoModule, { logger: false });
    configureHttpEdge(nest, ['https://app.example']);
    await nest.init();
    app = nest;
  });

  afterAll(async () => {
    await app.close();
  });

  const cacheControl = async (asked: request.Test) => (await asked).headers['cache-control'];

  it('is nothing, for a read, a write, a path that is not there, a body that is refused and a preflight', async () => {
    const server = app.getHttpServer();
    // The value itself, once: every other row compares with the constant, which a wrong value would follow.
    expect(KEPT_BY_NO_CACHE).toBe('private, no-store');
    expect(await cacheControl(request(server).get('/echo'))).toBe(KEPT_BY_NO_CACHE);
    expect(await cacheControl(request(server).get('/echo/broken'))).toBe(KEPT_BY_NO_CACHE);
    expect(await cacheControl(request(server).post('/echo').send({ a: 1 }))).toBe(KEPT_BY_NO_CACHE);
    expect(await cacheControl(request(server).get('/nowhere'))).toBe(KEPT_BY_NO_CACHE);
    expect(await cacheControl(request(server).post('/echo').set('Content-Type', 'application/json').send('{'))).toBe(KEPT_BY_NO_CACHE);
    expect(await cacheControl(request(server).options('/echo').set('Origin', 'https://app.example').set('Access-Control-Request-Method', 'GET'))).toBe(KEPT_BY_NO_CACHE);
  });

  it('is what the handler says, where it says something', async () => {
    expect(await cacheControl(request(app.getHttpServer()).get('/echo/cached'))).toBe('private, max-age=3600');
  });
});
