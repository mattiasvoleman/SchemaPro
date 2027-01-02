import { callable, fetchCallHome, fetchMentees } from './callHome';
import { apiRequest } from './api';

jest.mock('./api', () => ({ apiRequest: jest.fn() }));
const request = jest.mocked(apiRequest);

const answer = { ofAge: false, pupilPhone: null, guardians: [{ id: 'g1', firstName: 'Gun', lastName: 'Nord', phone: '070-000 00 00' }] };

beforeEach(() => {
  request.mockReset();
});

it('asks the gateway for one pupil, and asks the phone to keep no answer', async () => {
  request.mockResolvedValue(answer);
  await expect(fetchCallHome('s1')).resolves.toEqual(answer);
  expect(request).toHaveBeenCalledWith('/api/v1/call-home/students/s1', { noStore: true });
});

it.each([
  ['nothing', null],
  ['a list', []],
  ['no guardians', { ofAge: false, pupilPhone: null }],
  ['a number that is no text', { ...answer, guardians: [{ id: 'g1', firstName: 'Gun', lastName: 'Nord', phone: 70 }] }],
])('does not take %s for an answer', async (_what, body) => {
  request.mockResolvedValue(body);
  await expect(fetchCallHome('s1')).rejects.toThrow('does not know');
});

const mentee = { id: 's1', firstName: 'Ada', lastName: 'Ek', className: '7A' };

it('asks for the mentor class and asks the phone to keep no answer; a pupil keeps name and class alone', async () => {
  request.mockResolvedValue({ pupils: [{ ...mentee, phone: '070-000 00 00' }, { ...mentee, id: 's2', className: null }] });
  await expect(fetchMentees()).resolves.toEqual([mentee, { ...mentee, id: 's2', className: null }]);
  expect(request).toHaveBeenCalledWith('/api/v1/call-home/mentees', { noStore: true });
});

it('hands the signal on, so that a question can be given up', async () => {
  const { signal } = new AbortController();
  request.mockResolvedValue({ pupils: [] });
  await fetchMentees(signal);
  expect(request.mock.calls).toEqual([['/api/v1/call-home/mentees', { noStore: true, signal }]]);
});

it.each([
  ['nothing', null],
  ['a list', []],
  ['a pupil with no name', { pupils: [{ id: 's1', className: null }] }],
  ['a class that is no text', { pupils: [{ ...mentee, className: 7 }] }],
])('does not take %s for a mentor class', async (_what, body) => {
  request.mockResolvedValue(body);
  await expect(fetchMentees()).rejects.toThrow('does not know');
});

/* web/lib/call-home.test.ts has the same cases. */
it.each<[string, string | null]>([
  ['070-123 45 67', '0701234567'],
  ['070.123.45.67', '0701234567'],
  ['+46 (0)70-123 45 67', '+46701234567'],
  ['(+46) 70 123 45 67', '+46701234567'],
  ['(08) 123 45', '0812345'],
  ['070-123 45 67 ankn. 12', '0701234567'],
  ['070-123 45 67, 073-111 22 33', '0701234567'],
  ['mamma 070-123 45 67 efter 17', '0701234567'],
  ['(mormor) 070-123 45 67', '0701234567'],
  ['12345', null],
  ['123456789012345', null],
  ['070 123\u201345 67', '0701234567'],
  ['070\u2011123 45 67', '0701234567'],
  ['070-123 45 67 (2)', '0701234567'],
  ['070-123 45 67 (8-17)', '0701234567'],
  ['070-123 45 67 8-17', null],
  ['+46 70-123 45 67 8-17', null],
  ['0046 70 123 45 67', '0046701234567'],
  ['0046 70 123 45 67 8-17', null],
  ['+46 70 123 45 67 1', null],
  ['+46 8 123 456 78', '+46812345678'],
  ['+358 40 123 4567', '+358401234567'],
  ['1) 070-123 45 67', '0701234567'],
  ['tel. 1: 070-123 45 67', '0701234567'],
  ['ny 1.1.2027: 070-123 45 67', '0701234567'],
  ['2026-08-01 070-123 45 67', '0701234567'],
  ['box 123 45, 070-123 45 67', '0701234567'],
  ['1234567890123456', null],
  ['1234', null],
  ['2 barn hemma', null],
  ['070/123 45 67', null],
  ['saknas', null],
  ['', null],
])('a person’s number %j dials %j', (text, dials) => {
  expect(callable(text)).toBe(dials);
});
