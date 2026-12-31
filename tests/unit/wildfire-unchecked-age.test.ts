/** get_wildfire_info, satellite path: data whose age could not be checked are used, and one line says so. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { canCheckLastModified, canCheckMaxDate } from '../../src/utils/firmsProducts.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const NOW = Date.parse('2026-11-24T12:00:00Z');
const FRESH = new Date(NOW - 600_000).toUTCString();
const note = (names: string): string =>
  `*Note: it could not be checked whether the data of ${names} are up to date. They are included, and newer detections can be missing.*\n\n`;
const FIRE = {
  latitude: 38.72, longitude: -9.14, frp: 10, confidence: 'nominal', acquiredAt: new Date(NOW - 3_600_000).toISOString(), daynight: 'D', satellite: 'N20'
};

type File = [rows: object[], lastModified: string | undefined];
async function ask(noaa20: File, noaa21: File, probe: boolean | 'unknown' | Error = true, keyed?: Map<string, string> | 'failed') {
  const files: Record<string, File> = { VIIRS_NOAA20_NRT: noaa20, VIIRS_NOAA21_NRT: noaa21 };
  const service = {
    isKeyAvailable: () => keyed !== undefined,
    getProductAvailability: () => Promise.resolve(keyed === 'failed' ? undefined : keyed),
    getDetectionsByBbox: (...args: unknown[]) => Promise.resolve(files[(args[5] as { id: string }).id][0]),
    getDetectionsByRegion: (_region: string, product: { id: string }) =>
      Promise.resolve({ detections: files[product.id][0], lastModified: files[product.id][1] }),
    hasGlobalDetections: () => (probe instanceof Error ? Promise.reject(probe) : Promise.resolve(probe === 'unknown' ? undefined : probe))
  };
  const result = await handleGetWildfireInfo({ latitude: 38.72, longitude: -9.14, source: 'firms' }, NONE, NONE, NONE, service as never);
  expect(Object.keys(result)).toEqual(['content']);
  return textOf(result);
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(() => { vi.useRealTimers(); });

it('without a key: names the satellites with no usable date, and adds only that line', async () => {
  const checked = await ask([[FIRE], FRESH], [[], FRESH]);
  expect(checked).not.toContain('could not be checked');
  const one = await ask([[FIRE], undefined], [[], FRESH]);
  expect(one).toContain(note('NOAA-20'));
  expect(one.replace(note('NOAA-20'), '')).toBe(checked);
  expect(await ask([[FIRE], 'soon'], [[], undefined])).toContain(note('NOAA-20 and NOAA-21'));
});

it('a date that no calendar has tells no age, and the data are used', async () => {
  vi.setSystemTime(Date.parse('2026-03-03T12:00:00Z'));
  const fire = { ...FIRE, acquiredAt: '2026-03-03T11:00:00.000Z' };
  const real = await ask([[fire], 'Tue, 03 Mar 2026 11:00:00 GMT'], [[], 'Tue, 03 Mar 2026 11:00:00 GMT']);
  expect(real).not.toContain('could not be checked');
  const impossible = await ask([[fire], 'Tue, 31 Feb 2026 11:00:00 GMT'], [[], 'Tue, 03 Mar 2026 11:00:00 GMT']);
  expect(impossible).toContain(note('NOAA-20'));
  expect(impossible.replace(note('NOAA-20'), '')).toBe(real);
});

it.each([['unknown' as const], [new Error('boom')]])('an empty file whose worldwide check could not tell (%s) has the line, with no all-clear', async (probe) => {
  const text = await ask([[], FRESH], [[], FRESH], probe);
  expect(text).toContain(note('NOAA-20 and NOAA-21'));
  expect(text).toContain('**No satellite fire detections in the last 24 h');
  expect(text).toContain('absence of detections is not an all-clear');
});

it('with a key: a failed or incomplete list of dates has the line', async () => {
  const day = '2026-11-24';
  expect(await ask([[FIRE], ''], [[], ''], true, 'failed')).toContain(note('NOAA-20 and NOAA-21'));
  expect(await ask([[FIRE], ''], [[], ''], true, new Map([['VIIRS_NOAA20_NRT', day]]))).toContain(note('NOAA-21'));
  expect(await ask([[FIRE], ''], [[], ''], true, new Map([['VIIRS_NOAA20_NRT', day], ['VIIRS_NOAA21_NRT', day]]))).not.toContain('could not be checked');
});

it('a date ahead of our clock tells no age, but a clock that is a little off does no harm', () => {
  const at = (ms: number): string => new Date(NOW + ms).toUTCString();
  expect([-600_000, 3_600_000, 3_601_000].map(ms => canCheckLastModified(at(ms), NOW))).toEqual([true, true, false]);
  expect(['2026-11-20', '2026-11-24', '2026-11-25', '2026-02-31', 'x'].map(day => canCheckMaxDate(day, NOW))).toEqual([true, true, false, false, false]);
});
