/** Recent US past weather: the official daily table stands above the list of station reports, and only the order changes. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { parseObservedDays } from '../../src/utils/acisObserved.js';
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const DAY = '2026-12-02';
const TABLE = '## Observed at TEST FIELD (official daily record)';
const REPORTS = '# Historical Weather Observations';
const STORMS = '## Storm Reports (NOAA SPC, preliminary)';
const PLACE = { latitude: 38.8951, longitude: -77.0364 };
const SAVED = { location_name: 'home' };
const store = { get: () => ({ name: 'Washington', ...PLACE, country_code: 'us', saved_at: '2026-01-01T00:00:00Z' }) };

const reports = [20, 14, 8].map(hour => ({
  properties: { timestamp: `${DAY}T${String(hour).padStart(2, '0')}:53:00+00:00`, temperature: { unitCode: 'wmoUnit:degC', value: 5 } }
}));
const station = { sid: '1 9', name: 'TEST FIELD', latitude: 38.9, longitude: -77.03, elevationFt: 10, tempCount: 1, precipCount: 1 };
const acis = {
  findObservedStations: () => Promise.resolve([station]),
  getObservedDays: () => Promise.resolve(parseObservedDays({ data: [[DAY, '50', '30', '0.25', '0.0', '0']] }, DAY, DAY))
};
const spc = { getStormReports: () => Promise.resolve({ status: 'not-published' }) };

async function ask(features: unknown[], withTable: boolean, where: Record<string, unknown> = PLACE): Promise<string> {
  return textOf(await handleGetHistoricalWeather(
    { ...where, start_date: DAY, end_date: DAY },
    { getHistoricalObservations: () => Promise.resolve({ features }) } as never,
    NONE, store as never, NONE, spc as never, (withTable ? acis : undefined) as never
  ));
}
const linesOf = (text: string): string[] => text.split('\n').filter(line => line !== '').sort();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-05T12:00:00Z') });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the official daily table and the station reports', () => {
  it('the table comes first, whole, and the reports keep their header and notes', async () => {
    const text = await ask(reports, true);
    const plain = await ask(reports, false);
    expect(text.startsWith(`${TABLE}\n`)).toBe(true);
    // All that stood in the answer without the table follows it, byte for byte.
    expect(text.endsWith(`\n\n${plain}`)).toBe(true);
    expect(plain.startsWith(REPORTS)).toBe(true);
    expect(plain).toContain(STORMS);
    const table = text.slice(0, -plain.length);
    expect(table).toContain('official daily climate record via RCC ACIS');
    expect(table).toContain(`| ${DAY} | 50°F | 30°F | 0.25 in |`);
    expect(table).not.toContain('NOAA Real-time API');
  });

  it('stands below the line of a named place', async () => {
    const text = await ask(reports, true, SAVED);
    expect(text).toMatch(/^\*\*Location:\*\* .*\n\n## Observed at TEST FIELD/);
    expect(linesOf(text)).toEqual(linesOf(await ask(reports, false, SAVED) + text.slice(text.indexOf(TABLE), text.indexOf(REPORTS))));
  });

  it('stays at the end when no report is listed', async () => {
    for (const features of [[], [{ properties: { timestamp: 'x' } }]]) {
      const text = await ask(features, true);
      expect(text.indexOf(TABLE)).toBeGreaterThan(text.indexOf(STORMS));
      expect(text.indexOf(STORMS)).toBeGreaterThan(0);
    }
  });
});
