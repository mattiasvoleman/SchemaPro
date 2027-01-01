import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { en } from '../i18n/en';
import { sv } from '../i18n/sv';
import { dialled, fetchSchoolContact, keepSchoolContact, keptSchoolContact, waysOf, type SchoolContact } from './schoolContact';
import { getAccessToken } from './supabase';

jest.mock('./supabase', () => ({ getAccessToken: jest.fn(), getSupabase: jest.fn() }));
const mockItems = new Map<string, string>();
let mockBroken = false;
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'when-unlocked-this-device-only',
  setItemAsync: jest.fn(async (key: string, value: string) => {
    if (mockBroken) throw new Error('locked');
    mockItems.set(key, value);
  }),
  getItemAsync: jest.fn(async (key: string) => {
    if (mockBroken) throw new Error('locked');
    return mockItems.get(key) ?? null;
  }),
}));

/* How the school is reached: what is asked for, what is kept and for whom, what a tap dials, and the web's words beside the app's. */

const ALL: SchoolContact = { absencePhone: '010-123 45 67', phone: '+46 (0)10 123 45 00', email: 'skolan@example.com' };
const fetchMock = jest.fn();

beforeEach(() => {
  process.env['EXPO_PUBLIC_API_BASE_URL'] = 'https://api.example.test';
  Object.defineProperty(global, 'fetch', { value: fetchMock, writable: true, configurable: true });
  fetchMock.mockReset();
  (getAccessToken as jest.Mock).mockResolvedValue('jwt');
  mockItems.clear();
  mockBroken = false;
});
const answers = (body: unknown): void => void fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify(body) });

describe('fetchSchoolContact', () => {
  it('asks the gateway, and takes the three fields and nothing else', async () => {
    answers({ ...ALL, updatedById: 'u9' });
    await expect(fetchSchoolContact()).resolves.toEqual(ALL);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.example.test/api/v1/school-contact');
    expect(fetchMock.mock.calls[0]![1].headers).toMatchObject({ 'Cache-Control': 'no-store' });
  });

  it.each([['null', null], ['an empty object', {}], ['a number that is no text', { ...ALL, phone: 8 }], ['a field left out', { phone: null, email: null }]])('fails on %s', async (_, body) => {
    answers(body);
    await expect(fetchSchoolContact()).rejects.toThrow('a form this app does not know');
  });
});

describe('what is kept on the phone', () => {
  it('is the last answer, for the one it was given to alone', async () => {
    await keepSchoolContact('u1', ALL);
    await expect(keptSchoolContact('u1')).resolves.toEqual(ALL);
    await expect(keptSchoolContact('u2')).resolves.toBeNull();
    expect([...mockItems.keys()]).toEqual(['sp_school_contact']);
  });

  it.each(['', 'null', '{', '[]', '{"userId":"u1"}', '{"userId":"u1","contact":{"phone":8}}'])('is nothing where the phone holds %p', async (text) => {
    mockItems.set('sp_school_contact', text);
    await expect(keptSchoolContact('u1')).resolves.toBeNull();
  });

  it('is nothing, and no error, on a phone that cannot read or write it', async () => {
    mockBroken = true;
    await expect(keepSchoolContact('u1', ALL)).resolves.toBeUndefined();
    await expect(keptSchoolContact('u1')).resolves.toBeNull();
  });
});

describe('the ways', () => {
  it('are in the order a family asks for them, each to dial or write to', () => {
    expect(waysOf(ALL, false)).toEqual([
      { label: 'absence', text: '010-123 45 67', href: 'tel:0101234567' },
      { label: 'office', text: '+46 (0)10 123 45 00', href: 'tel:+46101234500' },
      { label: 'email', text: 'skolan@example.com', href: 'mailto:skolan@example.com' },
    ]);
  });

  it('say one number for both once, however it is written', () => {
    expect(waysOf({ absencePhone: '010-123 45 67', phone: '010 1234567', email: null }, false)).toEqual([{ label: 'phone', text: '010 1234567', href: 'tel:0101234567' }]);
  });

  it('give staff the office’s number and never the one for pupils’ absence', () => {
    expect(waysOf(ALL, true).map((way) => way.label)).toEqual(['office', 'email']);
    expect(waysOf({ ...ALL, phone: ALL.absencePhone }, true).map((way) => way.label)).toEqual(['office', 'email']);
    expect(waysOf({ ...ALL, phone: null, email: null }, true)).toEqual([]);
  });

  it.each(['absencePhone', 'phone', 'email'] as const)('are %s alone where that is all there is, and none where there is nothing', (field) => {
    const none: SchoolContact = { absencePhone: null, phone: null, email: null };
    expect(waysOf(none, false)).toEqual([]);
    expect(waysOf({ ...none, [field]: ALL[field] }, false).map((way) => way.text)).toEqual([ALL[field]]);
  });

  it('write to the address as it stands', () => {
    expect(waysOf({ absencePhone: null, phone: null, email: 'frånvaro?cc=a&b@skolan.example' }, false)[0]!.href).toBe('mailto:fr%C3%A5nvaro%3Fcc%3Da%26b@skolan.example');
  });
});

describe('beside the web', () => {
  const WEB = join(__dirname, '..', '..', '..', 'web');

  it('dials what the web dials', () => {
    const cases = [...readFileSync(join(WEB, 'lib', 'school-contact.contract.test.ts'), 'utf8').matchAll(/^ {4}\["([0-9+() -]+)", "(\+?[0-9]+)"\],$/gm)];
    expect(cases.length).toBeGreaterThan(5);
    for (const [, written, number] of cases) expect([written, dialled(written!)]).toEqual([written, number]);
  });

  it.each([['sv', sv], ['en', en]] as const)('says in %s what the web says', (locale, app) => {
    const line = JSON.parse(readFileSync(join(WEB, 'messages', `${locale}.json`), 'utf8')).schoolContact.line as Record<string, string>;
    const { cannotOpen, ...mine } = app.schoolContact;
    expect(mine).toEqual(line);
    expect(cannotOpen).toContain('{way}');
  });
});
