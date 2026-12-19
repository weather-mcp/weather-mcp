/** `src/utils/httpDate.ts`: the dates that HTTP servers send in headers. Literal times only. */
import { describe, it, expect } from 'vitest';
import { expiresLifetimeMs, parseHttpDateMs } from '../../src/utils/httpDate.js';

const SENT = 'Sat, 19 Dec 2026 01:52:42 GMT';
const SENT_MS = Date.UTC(2026, 11, 19, 1, 52, 42);
const DAY = 86_400_000;

describe('parseHttpDateMs', () => {
  it('reads the form that servers send', () => {
    expect(parseHttpDateMs(SENT)).toBe(SENT_MS);
  });

  it.each<[string, unknown]>([
    ['a day that does not exist', 'Wed, 31 Feb 2027 13:00:00 GMT'],
    ['hour 24', 'Wed, 03 Feb 2027 24:00:00 GMT'],
    ['a wrong weekday', 'Mon, 19 Dec 2026 01:52:42 GMT'],
    ['0', '0'],
    ['-1', '-1'],
    ['an empty string', ''],
    ['a 5-digit year', 'Sat, 01 Jan 10000 00:00:00 GMT'],
    ['an ISO stamp', '2026-12-19T01:52:42Z'],
    ['a number', SENT_MS],
    ['a list', [SENT]],
    ['no header', undefined]
  ])('refuses %s', (_label, value) => {
    expect(parseHttpDateMs(value)).toBeUndefined();
  });
});

describe('expiresLifetimeMs', () => {
  const IN_30_MIN = 'Sat, 19 Dec 2026 02:22:42 GMT';

  it.each([0, -DAY, DAY])('is the time between the two headers, with the local clock off by %i ms', off => {
    expect(expiresLifetimeMs(IN_30_MIN, SENT, SENT_MS + off)).toBe(1_800_000);
  });

  it.each<[string, unknown]>([['no Date', undefined], ['an unreadable Date', 'yesterday']])(
    '%s: measured from the local clock', (_label, date) => {
      expect(expiresLifetimeMs(IN_30_MIN, date, SENT_MS + 600_000)).toBe(1_200_000);
    });

  it.each<[string, unknown]>([
    ['equal to Date', SENT],
    ['before Date', 'Sat, 19 Dec 2026 01:52:41 GMT'],
    ['missing', undefined],
    ['0', '0'],
    ['a day that does not exist', 'Wed, 31 Feb 2027 13:00:00 GMT']
  ])('Expires %s: 0', (_label, expires) => {
    expect(expiresLifetimeMs(expires, SENT, SENT_MS)).toBe(0);
  });
});
