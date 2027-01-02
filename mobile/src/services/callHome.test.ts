import { fetchCallHome } from './callHome';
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
