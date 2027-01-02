import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { en } from '../i18n/en';
import { sv } from '../i18n/sv';
import { ApiError, apiRequest } from './api';
import { fetchSchoolMenu, menuMissing } from './schoolMenu';

jest.mock('./api', () => ({ ...jest.requireActual('./api'), apiRequest: jest.fn(async () => ({ days: [] })) }));

describe('the school’s menu', () => {
  it('asks the gateway for the days from and to', async () => {
    await expect(fetchSchoolMenu('2027-01-11', '2027-01-17')).resolves.toEqual({ days: [] });
    expect(apiRequest).toHaveBeenCalledWith('/api/v1/menu?from=2027-01-11&to=2027-01-17');
  });

  it('takes a 404, and nothing else, for a gateway without a menu', () => {
    expect(menuMissing(new ApiError(404, 'Cannot GET /api/v1/menu'))).toBe(true);
    expect(menuMissing(new ApiError(503, 'x'))).toBe(false);
    expect(menuMissing(new TypeError('Network request failed'))).toBe(false);
  });

  // CI's mobile job checks out the whole repository, as teachingAdmin.contract.test.ts relies on.
  it.each([
    ['sv', sv.schoolMenu],
    ['en', en.schoolMenu],
  ])('says it in the web’s words, in %s', (language, words) => {
    const web = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'web', 'messages', `${language}.json`), 'utf8')) as {
      readonly schoolMenu: Readonly<Record<string, string>>;
    };
    expect(Object.keys(words).length).toBeGreaterThan(0);
    for (const [key, value] of Object.entries(words)) expect([key, web.schoolMenu[key]]).toEqual([key, value]);
  });
});
