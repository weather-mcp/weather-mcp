/**
 * `clockZoneOfAnswer`: the zone to read the clock of an answer in, when this Node may not know the name that it gives.
 * The zones are literals (G160).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { IANAZone } from 'luxon';
import { clockZoneOfAnswer } from '../../src/utils/timezone.js';

const DELHI = [28.61, 77.21] as const;
const COYHAIQUE = [-45.5712, -72.0685] as const;
const VANCOUVER = [49.2827, -123.1207] as const;
const DECEMBER = Date.UTC(2026, 11, 25, 17, 20);
const JULY = Date.UTC(2026, 6, 10, 17, 20);

const ZONE_DATA = Object.getOwnPropertyDescriptor(process.versions, 'tz') as PropertyDescriptor;
const pretendZoneData = (tz: string): void => { Object.defineProperty(process.versions, 'tz', { ...ZONE_DATA, value: tz }); };
/** A Node with zone data before 2025b. */
function refuseCoyhaique(): void {
  const known = IANAZone.isValidZone.bind(IANAZone);
  vi.spyOn(IANAZone, 'isValidZone').mockImplementation(zone => zone !== 'America/Coyhaique' && known(zone));
}

afterEach(() => {
  vi.restoreAllMocks();
  Object.defineProperty(process.versions, 'tz', ZONE_DATA);
});

describe('clockZoneOfAnswer', () => {
  it.each(['America/Coyhaique', 'UTC', 'GMT', 'Etc/GMT+5'])('a name that Node knows comes back as it is, whatever the offset: %s', zone => {
    expect(clockZoneOfAnswer(zone, 19800, ...DELHI, DECEMBER)).toBe(zone);
  });

  it.each(['Not/AZone', 'local', 'system', '', null, undefined, 7])('for %s, the zone of the coordinates when it has the offset of the answer', zone => {
    expect(clockZoneOfAnswer(zone, 19800, ...DELHI, DECEMBER)).toBe('Asia/Kolkata');
  });

  it.each([
    [20700, '+05:45'],
    [-12600, '-03:30'],
    [-10800, '-03:00'],
    [0, '+00:00'],
    [-0, '+00:00'],
    [50400, '+14:00'],
    [-50400, '-14:00']
  ])('an offset of %s seconds that the zone of the coordinates does not have gives %s', (seconds, zone) => {
    const got = clockZoneOfAnswer('Not/AZone', seconds, ...DELHI, DECEMBER);
    expect(got).toBe(zone);
    // Node reads it as that offset.
    expect(IANAZone.isValidZone(got)).toBe(true);
    expect(IANAZone.create(got).offset(DECEMBER) * 60).toBe(seconds + 0);
  });

  it.each(['-10800', null, undefined, NaN, Infinity, Number.MIN_VALUE, -Number.MIN_VALUE, 30, 10830, 54000, 50460, -54000])('an offset that cannot be used (%s) gives the zone of the coordinates', seconds => {
    expect(clockZoneOfAnswer('Not/AZone', seconds, ...DELHI, DECEMBER)).toBe('Asia/Kolkata');
  });

  it('the offset is compared at the instant that is given', () => {
    expect(clockZoneOfAnswer('Not/AZone', -10800, ...COYHAIQUE, JULY)).toBe('America/Coyhaique');
    refuseCoyhaique();
    // Santiago: -4 in July, -3 in December.
    expect(clockZoneOfAnswer('Not/AZone', -10800, ...COYHAIQUE, JULY)).toBe('-03:00');
    expect(clockZoneOfAnswer('Not/AZone', -10800, ...COYHAIQUE, DECEMBER)).toBe('America/Santiago');
    expect(clockZoneOfAnswer('Not/AZone', -14400, ...COYHAIQUE, JULY)).toBe('America/Santiago');
  });

  it('Coyhaique keeps its offset where Node does not know its name, also while Santiago has the same one', () => {
    refuseCoyhaique();
    expect(clockZoneOfAnswer('America/Coyhaique', -10800, ...COYHAIQUE, DECEMBER)).toBe('-03:00');
    expect(clockZoneOfAnswer('America/Coyhaique', -10800, ...COYHAIQUE, JULY)).toBe('-03:00');
    expect(clockZoneOfAnswer('America/Coyhaique', undefined, ...COYHAIQUE, DECEMBER)).toBe('America/Santiago');
  });

  it.each([-25200, undefined])('Vancouver on zone data that is older than its present rules (offset %s)', seconds => {
    pretendZoneData('2026a');
    expect(clockZoneOfAnswer('Not/AZone', seconds, ...VANCOUVER, DECEMBER)).toBe('-07:00');
  });
});
