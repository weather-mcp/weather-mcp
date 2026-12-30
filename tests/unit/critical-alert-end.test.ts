/** The end in the banner is the later of `ends` and `expires` (safety review of 2026-12-30, S5). */
import { describe, it, expect } from 'vitest';
import { formatCriticalAlertBanner, isCriticalAlert } from '../../src/utils/criticalAlert.js';

const EXPIRES = '2026-12-29T12:30:00-05:00';
const ENDS = '2026-12-30T06:00:00-05:00';
const WARNING = {
  event: 'Extreme Wind Warning', severity: 'Extreme', urgency: 'Immediate', certainty: 'Observed', response: 'Shelter', senderName: 'NWS X'
};
const line = (times: { ends?: unknown; expires?: unknown }): string =>
  formatCriticalAlertBanner({ ...WARNING, ...times } as Parameters<typeof formatCriticalAlertBanner>[0], 1, 'America/New_York').split('\n')[1];
const until = (when: string): string => `Issued by NWS X, in effect until ${when}. Recommended action: Shelter.`;
const LATE = until('December 30, 2026 at 6:00 AM EST');
const EARLY = until('December 29, 2026 at 12:30 PM EST');

describe('the end in the life-threatening alert banner', () => {
  it('is the later of the two times, whichever field has it', () => {
    expect(line({ expires: EXPIRES, ends: ENDS })).toBe(LATE);
    expect(line({ expires: ENDS, ends: EXPIRES })).toBe(LATE);
  });

  it('compares moments, not text', () => {
    // 11:00Z is 6:00 AM EST; the other text sorts later and names an earlier moment.
    expect(line({ expires: '2026-12-30T11:00:00Z', ends: '2026-12-30T12:00:00+05:00' })).toBe(LATE);
  });

  it.each([undefined, null, '', 'later', '2026-02-30T06:00:00-05:00', '2026-12-31T06:00:00', 5])('takes the other time when one is %j', bad => {
    expect(line({ expires: EXPIRES, ends: bad })).toBe(EARLY);
    expect(line({ expires: bad, ends: EXPIRES })).toBe(EARLY);
  });

  it('has no end when neither can be read', () => {
    expect(line({ expires: 'later', ends: null })).toBe('Issued by NWS X. Recommended action: Shelter.');
  });

  it('is no part of the gate: a message past its expiry still sets off the banner', () => {
    expect(isCriticalAlert({ ...WARNING, expires: '2020-01-01T00:00:00Z', ends: '2020-01-01T00:00:00Z' })).toBe(true);
  });
});
