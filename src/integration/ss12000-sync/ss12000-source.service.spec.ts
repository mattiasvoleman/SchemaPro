import { Logger } from '@nestjs/common';
import { createPrismaMock, createTxMock } from '../../../test/utils/prisma-mock';
import type { AuthenticatedUser } from '../../auth/interfaces/authenticated-user.interface';
import type { PrismaService } from '../../database/prisma.service';
import { clearTokenCache } from './client';
import { bindingFor } from './connection';
import type { Ss12000SourceDto } from './dto';
import type { OutboundRequest, OutboundResponse } from './outbound';
import type { SecretBinding } from './secret-box';
import { Ss12000SourceService } from './ss12000-source.service';
import { Ss12000Secrets } from './ss12000-sync.providers';

/**
 * The school's source as its administrator configures it: where a credential may be sent, when a change throws one away, what a
 * change of register asks first, what GET and "Testa anslutning" answer, and when the night's run starts. Nothing here reaches a
 * database or a network; the statements are read as they are sent.
 */

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const SOURCE = '22222222-2222-4222-8222-222222222222';
const USER = '11111111-1111-4111-8111-111111111111';
const ORG_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const ORG_B = 'bbbbbbbb-0000-4000-8000-000000000002';
const BASE = 'https://api.kalla.example/ss12000/v2.0';
const TOKEN = 'https://inloggning.example/connect/token';

const admin = { authId: USER, userId: USER, schoolId: SCHOOL, role: 'SCHOOL_ADMIN' } as AuthenticatedUser;

const secrets = new Ss12000Secrets({ get: () => ({ secretsKey: Buffer.alloc(32, 7) }) } as never);

const stored = (over: Record<string, unknown> = {}) => ({
  id: SOURCE,
  schoolId: SCHOOL,
  name: 'Källan',
  baseUrl: BASE,
  authKind: 'BEARER_TOKEN',
  tokenUrl: null as string | null,
  clientId: null as string | null,
  tokenScope: null,
  tokenAuthStyle: 'BASIC',
  organisationIds: [] as string[],
  schoolUnitCodes: ['12345678'],
  pageSize: 100,
  enabled: true,
  scheduleEnabled: false,
  scheduleAutoApply: false,
  scheduleHourLocal: 3,
  fullEveryDays: 7,
  schedulerClaimedAt: new Date('2026-01-01T00:00:00Z'),
  ...over,
});

const bearer = (over: Partial<Ss12000SourceDto> = {}) => ({ name: 'Källan', baseUrl: BASE, authKind: 'BEARER_TOKEN', ...over }) as Ss12000SourceDto;

function harness(source: Record<string, unknown> | null = stored()) {
  const tx = createTxMock();
  tx.ss12000Source.findFirst.mockResolvedValue(source);
  tx.ss12000Source.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...stored(), ...data }));
  tx.ss12000Source.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ ...source, ...data }));
  tx.user.count.mockResolvedValue(0);
  tx.studentGroup.count.mockResolvedValue(0);
  tx.$queryRaw.mockResolvedValue([]);
  const prisma = createPrismaMock(tx);
  const send = jest.fn<Promise<OutboundResponse>, [OutboundRequest, unknown]>();
  const outbound = { clientOptions: () => ({ policy: { allowLoopback: false }, send }) };
  const service = new Ss12000SourceService(prisma as unknown as PrismaService, secrets, outbound as never);
  return { tx, prisma, send, service };
}

/** The raw statements sent, as their text with `?` for each value, and the values. */
const statements = (tx: ReturnType<typeof createTxMock>) =>
  tx.$queryRaw.mock.calls.map(([sql]) => ({ text: (sql as { strings: string[] }).strings.join('?'), values: (sql as { values: unknown[] }).values }));
const cleared = (tx: ReturnType<typeof createTxMock>) => statements(tx).find((statement) => statement.text.includes('ss12000_clear_source_secrets'))?.values;

const log = () => jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  clearTokenCache();
});

const NOT_FOUND = { status: 404, response: { message: 'Skolan har inget källsystem.', code: 'SS12000_SOURCE_NOT_FOUND' } };

describe('GET the source', () => {
  it('answers every column but the scheduler’s claim, and of each credential only its kind and when it was set', async () => {
    const { tx, prisma, service } = harness();
    const setAt = new Date('2026-10-01T08:00:00Z');
    tx.$queryRaw.mockResolvedValue([{ kind: 'BEARER_TOKEN', set_at: setAt }]);
    const { schedulerClaimedAt: _claimed, ...columns } = stored();
    await expect(service.get(admin)).resolves.toStrictEqual({ ...columns, secrets: { BEARER_TOKEN: { setAt } } });
    expect(prisma.withRls).toHaveBeenCalledWith(admin, expect.any(Function));
    expect(tx.ss12000Source.findFirst).toHaveBeenCalledWith({ where: { schoolId: SCHOOL } });
    expect(statements(tx)).toEqual([{ text: 'SELECT kind, set_at FROM app.ss12000_source_secret_presence(?::uuid)', values: [SOURCE] }]);
  });

  it('answers no credential where none is stored, also when the database answers nothing at all', async () => {
    const { tx, service } = harness();
    tx.$queryRaw.mockResolvedValue(null);
    expect((await service.get(admin)).secrets).toEqual({});
  });

  it('is a 404 for a school with no source, and asks for no credential', async () => {
    const { tx, service } = harness(null);
    await expect(service.get(admin)).rejects.toMatchObject(NOT_FOUND);
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('PUT the source: what is refused before the database is asked', () => {
  const refusal = async (dto: Ss12000SourceDto) => {
    const { prisma, service } = harness();
    const error = await service.put(admin, dto).then(
      () => null,
      (thrown: { status: number; response: { message: string; code: string } }) => ({ status: thrown.status, ...thrown.response }),
    );
    expect(prisma.withRls).not.toHaveBeenCalled();
    return error;
  };
  const oauth = (over: Partial<Ss12000SourceDto> = {}) => bearer({ authKind: 'OAUTH2_CLIENT_CREDENTIALS', tokenUrl: TOKEN, clientId: 'rastra', ...over });

  it('a base URL the sync may not call', async () => {
    expect(await refusal(bearer({ baseUrl: 'http://api.kalla.example/v2.0' }))).toEqual({
      status: 400,
      code: 'SS12000_URL_INVALID',
      message: 'baseUrl: https, utan inloggningsuppgifter, fråga eller avslutande snedstreck.',
    });
  });

  it('a base URL that ends in a slash, which a token URL may', async () => {
    expect(await refusal(bearer({ baseUrl: `${BASE}/` }))).toMatchObject({ code: 'SS12000_URL_INVALID' });
    const { service } = harness(null);
    await expect(service.put(admin, oauth({ tokenUrl: `${TOKEN}/` }))).resolves.toBeDefined();
  });

  it('a token URL the sync may not call', async () => {
    expect(await refusal(oauth({ tokenUrl: 'https://anna:hemligt@inloggning.example/token' }))).toEqual({
      status: 400,
      code: 'SS12000_URL_INVALID',
      message: 'tokenUrl: https, utan inloggningsuppgifter, fråga eller fragment.',
    });
  });

  const together = { status: 400, code: 'SS12000_CLIENT_INCOMPLETE', message: 'tokenUrl och clientId anges tillsammans.' };

  it('a token URL without a client, and a client without a token URL', async () => {
    expect(await refusal(oauth({ clientId: null }))).toEqual(together);
    expect(await refusal(oauth({ tokenUrl: undefined }))).toEqual(together);
  });

  it('OAuth2 with neither', async () => {
    expect(await refusal(oauth({ tokenUrl: null, clientId: null }))).toEqual({
      status: 400,
      code: 'SS12000_CLIENT_INCOMPLETE',
      message: 'OAuth2 behöver tokenUrl och clientId.',
    });
  });

  it('a static token with a token URL', async () => {
    expect(await refusal(bearer({ tokenUrl: TOKEN, clientId: 'rastra' }))).toEqual({
      status: 400,
      code: 'SS12000_CLIENT_INCOMPLETE',
      message: 'En statisk token har ingen tokenUrl.',
    });
  });
});

describe('PUT the source: a school’s first', () => {
  it('writes the form as it is meant: the name trimmed, what was left out as nothing, and who made it', async () => {
    const { tx, service } = harness(null);
    await service.put(admin, bearer({ name: '  Källan  ' }));
    expect(tx.ss12000Source.create).toHaveBeenCalledWith({
      data: {
        schoolId: SCHOOL,
        name: 'Källan',
        baseUrl: BASE,
        authKind: 'BEARER_TOKEN',
        tokenUrl: null,
        clientId: null,
        tokenScope: null,
        tokenAuthStyle: 'BASIC',
        createdById: USER,
      },
    });
    expect(tx.ss12000Source.findFirst).toHaveBeenCalledWith({ where: { schoolId: SCHOOL } });
    expect(tx.ss12000Source.update).not.toHaveBeenCalled();
  });

  it('keeps what was given: the client, its scope and style, the skolenheter once each in lower case, the page size and a switch that is off', async () => {
    const { tx, service } = harness(null);
    const view = await service.put(
      { ...admin, userId: undefined },
      bearer({
        authKind: 'OAUTH2_CLIENT_CREDENTIALS',
        tokenUrl: TOKEN,
        clientId: 'rastra',
        tokenScope: 'las',
        tokenAuthStyle: 'FORM',
        organisationIds: [ORG_A.toUpperCase(), ORG_A, ORG_B],
        pageSize: 250,
        enabled: false,
      }),
    );
    expect(tx.ss12000Source.create.mock.calls[0]![0].data).toMatchObject({
      tokenUrl: TOKEN,
      clientId: 'rastra',
      tokenScope: 'las',
      tokenAuthStyle: 'FORM',
      organisationIds: [ORG_A, ORG_B],
      pageSize: 250,
      enabled: false,
      createdById: null,
    });
    expect(view).toMatchObject({ clientId: 'rastra', secrets: {} });
    expect(view).not.toHaveProperty('schedulerClaimedAt');
  });
});

describe('PUT the source: a change', () => {
  const oauthRow = (over: Record<string, unknown> = {}) => stored({ authKind: 'OAUTH2_CLIENT_CREDENTIALS', tokenUrl: TOKEN, clientId: 'rastra', ...over });
  const oauth = (over: Partial<Ss12000SourceDto> = {}) => bearer({ authKind: 'OAUTH2_CLIENT_CREDENTIALS', tokenUrl: TOKEN, clientId: 'rastra', ...over });
  const written = (tx: ReturnType<typeof createTxMock>) => tx.ss12000Source.update.mock.calls[0]![0] as { where: unknown; data: Record<string, unknown> };
  const RESTART = { modifiedCursor: null, deletedCursor: null, lastFullAt: null, incrementalUnsupported: false };

  it('on the same hosts throws no credential away and starts nothing over', async () => {
    const said = log();
    const { tx, service } = harness(oauthRow());
    await service.put(admin, oauth({ name: 'Ny', baseUrl: 'https://api.kalla.example/ss12000/v2.1', tokenUrl: 'https://inloggning.example/oauth/token' }));
    expect(written(tx).where).toEqual({ id: SOURCE });
    expect(written(tx).data).toStrictEqual({
      name: 'Ny',
      baseUrl: 'https://api.kalla.example/ss12000/v2.1',
      authKind: 'OAUTH2_CLIENT_CREDENTIALS',
      tokenUrl: 'https://inloggning.example/oauth/token',
      clientId: 'rastra',
      tokenScope: null,
      tokenAuthStyle: 'BASIC',
    });
    expect(cleared(tx)).toBeUndefined();
    expect(said).not.toHaveBeenCalled();
    expect(tx.user.count).not.toHaveBeenCalled();
  });

  it('to another host for the source throws away what was sent there, keeps the client secret, and starts over', async () => {
    const said = log();
    const { tx, service } = harness(oauthRow());
    await service.put(admin, oauth({ baseUrl: 'https://api.annan.example/ss12000/v2.0' }));
    expect(cleared(tx)).toEqual([SOURCE, ['BEARER_TOKEN', 'CLIENT_KEY_PEM', 'CLIENT_CERT_PEM']]);
    expect(statements(tx)[0]!.text).toBe('SELECT app.ss12000_clear_source_secrets(?::uuid, ?::"Ss12000SecretKind"[])');
    expect(written(tx).data).toMatchObject({ ...RESTART, schoolUnitCodes: [] });
    expect(said).toHaveBeenCalledWith(`SS12000 source credentials cleared [school=${SCHOOL}, kinds=BEARER_TOKEN,CLIENT_KEY_PEM,CLIENT_CERT_PEM]`);
  });

  it('to another host for the token throws away the client secret alone, and leaves the cursors and the units', async () => {
    log();
    const { tx, service } = harness(oauthRow());
    await service.put(admin, oauth({ tokenUrl: 'https://annan.example/connect/token' }));
    expect(cleared(tx)).toEqual([SOURCE, ['CLIENT_SECRET']]);
    expect(written(tx).data).not.toHaveProperty('modifiedCursor');
    expect(written(tx).data).not.toHaveProperty('schoolUnitCodes');
  });

  it('that gives or takes away the token URL counts as another host for it', async () => {
    log();
    const gained = harness(stored());
    await gained.service.put(admin, oauth());
    expect(cleared(gained.tx)).toEqual([SOURCE, ['CLIENT_SECRET']]);
    const lost = harness(oauthRow());
    await lost.service.put(admin, bearer());
    expect(cleared(lost.tx)).toEqual([SOURCE, ['CLIENT_SECRET']]);
  });

  it('that moves both throws all four away', async () => {
    log();
    const { tx, service } = harness(oauthRow());
    await service.put(admin, oauth({ baseUrl: 'https://api.annan.example/v2.0', tokenUrl: 'https://annan.example/token' }));
    expect(cleared(tx)).toEqual([SOURCE, ['BEARER_TOKEN', 'CLIENT_KEY_PEM', 'CLIENT_CERT_PEM', 'CLIENT_SECRET']]);
  });

  const linked = () => stored({ organisationIds: [ORG_A, ORG_B] });

  it('that names the same skolenheter, in any order and case, or none at all, starts nothing over', async () => {
    for (const organisationIds of [[ORG_B.toUpperCase(), ORG_A], undefined]) {
      const { tx, service } = harness(linked());
      tx.user.count.mockResolvedValue(3);
      await service.put(admin, bearer({ organisationIds }));
      expect(written(tx).data).not.toHaveProperty('modifiedCursor');
      expect(tx.user.count).not.toHaveBeenCalled();
    }
  });

  it('to other skolenheter asks first where people or classes are linked, and says how many', async () => {
    for (const organisationIds of [[ORG_A], [ORG_A, 'cccccccc-0000-4000-8000-000000000003'], [ORG_A, ORG_B, 'cccccccc-0000-4000-8000-000000000003']]) {
      const { tx, service } = harness(linked());
      tx.user.count.mockResolvedValue(3);
      tx.studentGroup.count.mockResolvedValue(2);
      await expect(service.put(admin, bearer({ organisationIds }))).rejects.toMatchObject({
        status: 409,
        response: {
          message: 'Personer och klasser är kopplade till källsystemet. Bekräfta att organisationen eller adressen byts; nästa synk blir en full synk.',
          code: 'SS12000_SOURCE_RELINK_REQUIRED',
          params: { linked: 5 },
        },
      });
      expect(tx.user.count).toHaveBeenCalledWith({ where: { schoolId: SCHOOL, ss12000Id: { not: null } } });
      expect(tx.studentGroup.count).toHaveBeenCalledWith({ where: { schoolId: SCHOOL, ss12000Id: { not: null } } });
      expect(tx.ss12000Source.update).not.toHaveBeenCalled();
    }
  });

  it('to no skolenhet at all is another choice too: it asks first', async () => {
    const { tx, service } = harness(linked());
    tx.user.count.mockResolvedValue(3);
    await expect(service.put(admin, bearer({ organisationIds: [] }))).rejects.toMatchObject({ response: { code: 'SS12000_SOURCE_RELINK_REQUIRED' } });
    expect(tx.ss12000Source.update).not.toHaveBeenCalled();
  });

  it('to another host asks the same, also for one linked class and no person', async () => {
    const { tx, service } = harness(linked());
    tx.studentGroup.count.mockResolvedValue(1);
    await expect(service.put(admin, bearer({ baseUrl: 'https://api.annan.example/v2.0' }))).rejects.toMatchObject({ response: { params: { linked: 1 } } });
  });

  it('goes through once it is confirmed, and where nothing is linked, and starts over', async () => {
    log();
    const confirmed = harness(linked());
    confirmed.tx.user.count.mockResolvedValue(3);
    await confirmed.service.put(admin, bearer({ organisationIds: [ORG_A], confirmRelink: true }));
    expect(written(confirmed.tx).data).toMatchObject({ ...RESTART, organisationIds: [ORG_A] });
    expect(written(confirmed.tx).data).not.toHaveProperty('schoolUnitCodes');
    const unlinked = harness(linked());
    await unlinked.service.put(admin, bearer({ organisationIds: [ORG_A] }));
    expect(written(unlinked.tx).data).toMatchObject(RESTART);
  });

  it('asks nothing of a source that has no skolenhet yet: nothing can be linked through it', async () => {
    log();
    const { tx, service } = harness(stored());
    tx.user.count.mockResolvedValue(3);
    await service.put(admin, bearer({ baseUrl: 'https://api.annan.example/v2.0' }));
    expect(tx.user.count).not.toHaveBeenCalled();
    expect(written(tx).data).toMatchObject(RESTART);
  });
});

describe('PUT a credential', () => {
  const setAt = new Date('2026-10-02T09:00:00Z');
  const sourceId = SOURCE;

  it('is sealed for this source and the host it is sent to, and answered with its kind and time alone', async () => {
    const said = log();
    const { tx, service } = harness(stored({ tokenUrl: TOKEN }));
    tx.$queryRaw.mockResolvedValue([{ set_at: setAt }]);
    await expect(service.putSecret(admin, 'CLIENT_SECRET', 'mycket-hemligt')).resolves.toStrictEqual({ kind: 'CLIENT_SECRET', setAt });
    expect(tx.ss12000Source.findFirst).toHaveBeenCalledWith({ where: { schoolId: SCHOOL } });
    const [statement] = statements(tx);
    expect(statement!.text).toBe('SELECT app.ss12000_set_source_secret(?::uuid, ?::"Ss12000SecretKind", ?, ?, ?, ?) AS set_at');
    const [id, kind, ciphertext, iv, authTag, keyId] = statement!.values as [string, string, Buffer, Buffer, Buffer, string];
    expect([id, kind]).toEqual([sourceId, 'CLIENT_SECRET']);
    const binding = bindingFor({ id: SOURCE, schoolId: SCHOOL, baseUrl: BASE, tokenUrl: TOKEN }, 'CLIENT_SECRET') as SecretBinding;
    expect(secrets.box.open({ ciphertext, iv, authTag, keyId }, binding)).toBe('mycket-hemligt');
    expect(said).toHaveBeenCalledWith(`SS12000 source credential set [school=${SCHOOL}, kind=CLIENT_SECRET]`);
    expect(JSON.stringify(said.mock.calls)).not.toContain('mycket-hemligt');
  });

  it('answers a time of its own where the database answers no row', async () => {
    log();
    const { service } = harness();
    await expect(service.putSecret(admin, 'BEARER_TOKEN', 'abc')).resolves.toEqual({ kind: 'BEARER_TOKEN', setAt: expect.any(Date) });
  });

  it('is a 503 without INTEGRATION_SECRETS_KEY, and nothing is stored', async () => {
    const { tx, prisma } = harness();
    const unkeyed = new Ss12000SourceService(prisma as unknown as PrismaService, new Ss12000Secrets(undefined), {} as never);
    await expect(unkeyed.putSecret(admin, 'BEARER_TOKEN', 'abc')).rejects.toMatchObject({
      status: 503,
      response: { message: 'Hemligheter kan inte sparas: INTEGRATION_SECRETS_KEY är inte konfigurerad.', code: 'SS12000_SECRETS_NOT_CONFIGURED' },
    });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it('of the wrong shape is a 400 with its own code, and reaches no database', async () => {
    const { prisma, service } = harness();
    await expect(service.putSecret(admin, 'BEARER_TOKEN', 'två ord')).rejects.toMatchObject({
      status: 400,
      response: { message: 'Värdet har inte rätt form för sin typ.', code: 'SS12000_SECRET_MALFORMED' },
    });
    expect(prisma.withRls).not.toHaveBeenCalled();
  });

  it('is a 404 with no source, and a 409 for a client secret with no token URL to send it to', async () => {
    const none = harness(null);
    await expect(none.service.putSecret(admin, 'BEARER_TOKEN', 'abc')).rejects.toMatchObject(NOT_FOUND);
    const { tx, service } = harness();
    await expect(service.putSecret(admin, 'CLIENT_SECRET', 'abc')).rejects.toMatchObject({
      status: 409,
      response: { message: 'En klienthemlighet behöver en tokenUrl.', code: 'SS12000_SOURCE_NO_TOKEN_URL' },
    });
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  const refusedBy = (code: string) => Object.assign(new Error('refused'), { meta: { driverAdapterError: { cause: { originalCode: code } } } });

  it('that the database refuses the caller is a 403, and any other failure is passed on', async () => {
    const forbidden = harness();
    forbidden.tx.$queryRaw.mockRejectedValue(refusedBy('SS403'));
    await expect(forbidden.service.putSecret(admin, 'BEARER_TOKEN', 'abc')).rejects.toMatchObject({
      status: 403,
      response: { message: 'Bara skolans administratör.', code: 'SS12000_SECRET_REFUSED' },
    });
    const other = harness();
    const failure = refusedBy('23505');
    other.tx.$queryRaw.mockRejectedValue(failure);
    await expect(other.service.putSecret(admin, 'BEARER_TOKEN', 'abc')).rejects.toBe(failure);
  });
});

describe('DELETE a credential', () => {
  it('clears that kind of this school’s source, and says whether there was one', async () => {
    for (const [answer, was] of [[[{ cleared: '1' }], true], [[{ cleared: 0 }], false], [[], false]] as const) {
      const { tx, service } = harness();
      tx.$queryRaw.mockResolvedValue(answer);
      await expect(service.clearSecret(admin, 'BEARER_TOKEN')).resolves.toStrictEqual({ kind: 'BEARER_TOKEN', cleared: was });
      expect(tx.ss12000Source.findFirst).toHaveBeenCalledWith({ where: { schoolId: SCHOOL }, select: { id: true } });
      expect(statements(tx)).toEqual([
        { text: 'SELECT app.ss12000_clear_source_secrets(?::uuid, ARRAY[?]::"Ss12000SecretKind"[]) AS cleared', values: [SOURCE, 'BEARER_TOKEN'] },
      ]);
    }
  });

  it('is a 404 with no source', async () => {
    const { service } = harness(null);
    await expect(service.clearSecret(admin, 'BEARER_TOKEN')).rejects.toMatchObject(NOT_FOUND);
  });
});

describe('"Testa anslutning"', () => {
  const sealedToken = () => {
    const binding = bindingFor({ id: SOURCE, schoolId: SCHOOL, baseUrl: BASE, tokenUrl: null }, 'BEARER_TOKEN') as SecretBinding;
    const sealed = secrets.box.seal('nyckeln', binding);
    return { kind: 'BEARER_TOKEN', ciphertext: sealed.ciphertext, iv: sealed.iv, auth_tag: sealed.authTag, key_id: sealed.keyId };
  };
  const unit = (n: number) => ({
    id: `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`,
    displayName: `Skola ${n}`,
    organisationType: 'Skolenhet',
    schoolUnitCode: `${n}`,
    schoolTypes: ['GR'],
  });
  const page = (data: unknown[], pageToken: string | null = null): OutboundResponse => ({
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: Buffer.from(JSON.stringify({ data, pageToken })),
  });
  const ready = (over: Record<string, unknown> = {}) => {
    const h = harness(stored(over));
    h.tx.$queryRaw.mockResolvedValue([sealedToken()]);
    return h;
  };
  const written = (tx: ReturnType<typeof createTxMock>) => tx.ss12000Source.update.mock.calls[0]![0];

  it('gets the skolenheter with the stored credential, outside any transaction, and answers only what the admin picks from', async () => {
    const said = log();
    const { tx, prisma, send, service } = ready();
    let transactionsAtSend = 0;
    send.mockImplementation(async () => {
      transactionsAtSend = prisma.withRls.mock.calls.length;
      return page([unit(1), { id: 'inte ett id' }]);
    });
    await expect(service.test(admin)).resolves.toStrictEqual({
      ok: true,
      code: 'OK',
      tokenOk: true,
      organisations: [{ id: unit(1).id, displayName: 'Skola 1', schoolUnitCode: '1', organisationType: 'Skolenhet' }],
    });
    expect(transactionsAtSend).toBe(1);
    const [request] = send.mock.calls[0]!;
    expect(request.url.href).toBe(`${BASE}/organisations?type=Skolenhet&limit=100`);
    expect(request.headers.authorization).toBe('Bearer nyckeln');
    expect(statements(tx)).toEqual([{ text: 'SELECT kind, ciphertext, iv, auth_tag, key_id FROM app.ss12000_source_secrets(?::uuid)', values: [SOURCE] }]);
    expect(tx.ss12000Source.findFirst).toHaveBeenCalledWith({ where: { schoolId: SCHOOL } });
    expect(written(tx)).toStrictEqual({ where: { id: SOURCE }, data: { lastTestedAt: expect.any(Date), lastTestOutcome: 'OK' } });
    expect(said).toHaveBeenCalledWith(`SS12000 connection test [school=${SCHOOL}, outcome=OK, organisations=1]`);
  });

  it('lists at most 500 skolenheter, asks for no more than that in a page, and stops asking once it has them', async () => {
    log();
    const { send, service } = ready({ pageSize: 1000 });
    const from = (start: number) => Array.from({ length: 300 }, (_, i) => unit(start + i));
    send.mockResolvedValueOnce(page(from(1), 'nästa')).mockResolvedValueOnce(page(from(301), 'ännu en'));
    const result = await service.test(admin);
    expect(result.organisations).toHaveLength(500);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]![0].url.searchParams.get('limit')).toBe('500');
  });

  it('that the source refuses is answered with its code, the token having been had, and the code is written', async () => {
    log();
    const { tx, send, service } = ready();
    send.mockResolvedValue({ status: 401, headers: {}, body: Buffer.from('nyckeln') });
    await expect(service.test(admin)).resolves.toStrictEqual({ ok: false, code: 'SS12000_UNAUTHORIZED', tokenOk: true, organisations: [] });
    expect(written(tx).data.lastTestOutcome).toBe('SS12000_UNAUTHORIZED');
  });

  it('with no credential stored never calls the source', async () => {
    log();
    const { tx, send, service } = harness();
    await expect(service.test(admin)).resolves.toStrictEqual({ ok: false, code: 'SS12000_SECRET_MISSING', tokenOk: false, organisations: [] });
    expect(send).not.toHaveBeenCalled();
    expect(written(tx).data.lastTestOutcome).toBe('SS12000_SECRET_MISSING');
  });

  it('that fails in some other way says no more than that it did', async () => {
    log();
    const { send, service } = ready();
    send.mockRejectedValue(new Error('socket hang up, Authorization: Bearer nyckeln'));
    await expect(service.test(admin)).resolves.toStrictEqual({ ok: false, code: 'SS12000_UNEXPECTED', tokenOk: true, organisations: [] });
  });

  it('is a 404 with no source, and writes nothing', async () => {
    const { tx, service } = harness(null);
    await expect(service.test(admin)).rejects.toMatchObject(NOT_FOUND);
    expect(tx.ss12000Source.update).not.toHaveBeenCalled();
  });
});

describe('the night’s schedule', () => {
  /** Half past ten on an autumn evening in UTC: already the next day in Stockholm. */
  const evening = () => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'], now: new Date('2026-10-10T22:30:00Z') });
  const written = (tx: ReturnType<typeof createTxMock>) => tx.ss12000Source.update.mock.calls[0]![0] as { where: unknown; data: Record<string, unknown> };

  it('turned on today starts the coming night: today, in the school’s zone, counts as run', async () => {
    evening();
    const said = log();
    for (const [timezone, today] of [['Europe/Stockholm', '2026-10-11'], ['UTC', '2026-10-10']] as const) {
      const { tx, service } = harness();
      tx.school.findFirst.mockResolvedValue({ timezone });
      await service.patchSchedule(admin, { scheduleEnabled: true, scheduleAutoApply: true, scheduleHourLocal: 0, fullEveryDays: 14 });
      expect(tx.school.findFirst).toHaveBeenCalledWith({ where: { id: SCHOOL }, select: { timezone: true } });
      expect(written(tx)).toStrictEqual({
        where: { id: SOURCE },
        data: { scheduleEnabled: true, scheduleAutoApply: true, scheduleHourLocal: 0, fullEveryDays: 14, lastScheduledLocalDate: new Date(`${today}T00:00:00Z`) },
      });
    }
    expect(said).toHaveBeenCalledWith(`SS12000 schedule [school=${SCHOOL}, enabled=true, autoApply=true]`);
  });

  it('turned on for a school whose zone is not found takes Stockholm’s day', async () => {
    evening();
    log();
    const { tx, service } = harness();
    tx.school.findFirst.mockResolvedValue(null);
    await service.patchSchedule(admin, { scheduleEnabled: true });
    expect(written(tx).data.lastScheduledLocalDate).toEqual(new Date('2026-10-11T00:00:00Z'));
  });

  it('left on keeps its day and what was not sent', async () => {
    log();
    const { tx, service } = harness(stored({ scheduleEnabled: true, scheduleAutoApply: true }));
    const view = await service.patchSchedule(admin, {});
    expect(written(tx).data).toStrictEqual({ scheduleEnabled: true, scheduleAutoApply: true });
    expect(tx.school.findFirst).not.toHaveBeenCalled();
    expect(view.secrets).toEqual({});
  });

  it('turned off applies nothing by itself, whatever was asked', async () => {
    log();
    const { tx, service } = harness(stored({ scheduleEnabled: true, scheduleAutoApply: true }));
    await service.patchSchedule(admin, { scheduleEnabled: false, scheduleAutoApply: true });
    expect(written(tx).data).toStrictEqual({ scheduleEnabled: false, scheduleAutoApply: false });
    expect(tx.school.findFirst).not.toHaveBeenCalled();
  });

  it('is a 404 with no source', async () => {
    const { tx, service } = harness(null);
    await expect(service.patchSchedule(admin, { scheduleEnabled: true })).rejects.toMatchObject(NOT_FOUND);
    expect(tx.ss12000Source.update).not.toHaveBeenCalled();
    expect(tx.ss12000Source.findFirst).toHaveBeenCalledWith({ where: { schoolId: SCHOOL } });
  });
});
