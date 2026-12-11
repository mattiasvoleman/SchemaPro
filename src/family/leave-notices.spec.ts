import { consentNoticeEntries, type ConsentNoticeRow } from './leave-notices';

/*
 * K6b: the consent notices of a pass over many requests become one entry per request, each naming its own request, so that the
 * delivery can hold back the mail of a request that has ended and send the others (notifications/leave-delivery.ts).
 */

const SCHOOL = '33333333-3333-4333-8333-333333333333';
const R1 = '11111111-1111-4111-8111-111111111111';
const R2 = '22222222-2222-4222-8222-222222222222';

const row = (type: string, userId: string, request: string, schoolId = SCHOOL): ConsentNoticeRow => ({
  notificationId: `n-${userId}-${request.slice(0, 4)}`,
  userId,
  email: `${userId}@example.invalid`,
  type,
  meta: { leaveRequestId: request },
  schoolId,
});

describe('consentNoticeEntries', () => {
  it('makes one entry per request and kind, each with the request it is about, and none of the others in it', () => {
    const entries = consentNoticeEntries([
      row('LEAVE_CONSENT_REMINDER', 'bo', R1),
      row('LEAVE_CONSENT_REMINDER', 'bo', R2),
      row('LEAVE_CONSENT_REMINDER', 'carl', R2),
      row('LEAVE_CONSENT_REQUESTED', 'bo', R1),
    ]);
    expect(entries.map((entry) => [entry.type, entry.meta['leaveRequestId'], entry.recipients.map((r) => r.userId)])).toEqual([
      ['LEAVE_CONSENT_REMINDER', R1, ['bo']],
      ['LEAVE_CONSENT_REMINDER', R2, ['bo', 'carl']],
      ['LEAVE_CONSENT_REQUESTED', R1, ['bo']],
    ]);
  });

  it('keeps the schools apart, and says nothing of the request but its id', () => {
    const OTHER = '44444444-4444-4444-8444-444444444444';
    const entries = consentNoticeEntries([row('LEAVE_CONSENT_REQUESTED', 'bo', R1), row('LEAVE_CONSENT_REQUESTED', 'bo', R1, OTHER)]);
    expect(entries.map((entry) => entry.schoolId).sort()).toEqual([SCHOOL, OTHER].sort());
    for (const entry of entries) expect(Object.keys(entry.meta)).toEqual(['leaveRequestId']);
  });
});
