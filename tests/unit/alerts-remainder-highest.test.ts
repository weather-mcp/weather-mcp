/**
 * The remainder line of a capped warning list names the highest severity left out when it is more
 * severe than the most common one. A sorted list leaves a higher severity out only when the shown
 * part is already full of it, or, for national CAP, when it sits in the country-level run.
 */

import { describe, it, expect, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { JmaService } from '../../src/services/jma.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import type { NationalCapWarning } from '../../src/types/cap.js';
import type { GoogleWeatherAlert } from '../../src/types/googleWeather.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

type Detail = 'standard' | 'full';

const store = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const geocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;
const unused = {} as never;

/** `[11, 'Severe']` is eleven warnings of that severity. */
type Mix = Array<[number, string]>;
const expand = (mix: Mix): string[] => mix.flatMap(([count, severity]) => Array<string>(count).fill(severity));

const line = (text: string): string | undefined => text.split('\n').find(row => row.startsWith('*…and '));

async function meteoAlarm(mix: Mix, detail: Detail = 'standard'): Promise<string> {
  const warnings: MeteoAlarmWarning[] = expand(mix).map((severity, i) => ({
    identifier: `de-${i}`,
    references: [],
    event: `Warning ${i}`,
    severity,
    areaDesc: []
  }));
  const out = await handleGetAlerts(
    { latitude: 52.52, longitude: 13.405, detail },
    unused as NOAAService,
    store,
    geocoding,
    { getWarnings: vi.fn(async () => warnings) } as unknown as MeteoAlarmService,
    unused as GeoMetService,
    nominatimAnswering('de')
  );
  return out.content[0].text;
}

/** `matched` cover the point; `countryLevel` have no polygon, so they follow them in the list. */
async function nationalCap(matched: Mix, countryLevel: Mix): Promise<string> {
  const ring: Array<[number, number]> = [
    [-35.5, -59.0],
    [-35.5, -57.5],
    [-34.0, -57.5],
    [-34.0, -59.0],
    [-35.5, -59.0]
  ];
  const make = (severity: string, i: number, polygons: NationalCapWarning['polygons']): NationalCapWarning => ({
    identifier: `ar-${polygons.length}-${i}`,
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: `Warning ${i}`,
    severity,
    areaDesc: ['Zona'],
    polygons,
    countryCode: 'ar'
  });
  const warnings = [
    ...expand(matched).map((severity, i) => make(severity, i, [ring])),
    ...expand(countryLevel).map((severity, i) => make(severity, i, []))
  ];
  const out = await handleGetAlerts(
    { latitude: -34.6037, longitude: -58.3816, detail: 'standard' },
    unused as NOAAService,
    store,
    geocoding,
    unused,
    unused,
    nominatimAnswering('ar'),
    unused,
    {
      getWarnings: vi.fn(async () => ({
        warnings,
        unavailableCount: 0,
        polygonUnavailableCount: 0,
        indexTrimmed: false,
        documentOutcomes: { loaded: warnings.length, unusable: 0, refused: 0, unreachable: 0, unsettled: 0 }
      }))
    } as unknown as NationalCapService
  );
  return out.content[0].text;
}

async function google(mix: Mix): Promise<string> {
  const alerts: GoogleWeatherAlert[] = expand(mix).map((severity, i) => ({
    alertId: `g-${i}`,
    alertTitle: `Alert ${i}`,
    severity
  }));
  const out = await handleGetAlerts(
    { latitude: -33.87, longitude: 151.21 },
    unused as NOAAService,
    store,
    geocoding,
    unused,
    unused,
    nominatimAnswering('au'),
    {
      isKeyAvailable: vi.fn(() => true),
      getPublicAlerts: vi.fn(async () => ({ alerts, covered: true }))
    } as unknown as GoogleWeatherService
  );
  return out.content[0].text;
}

/** JMA warning name suffixes: emergency, warning, advisory. */
const EMERGENCY = '特別警報';
const WARNING = '警報';
const ADVISORY = '注意報';

async function jma(mix: Mix): Promise<string> {
  const kinds = expand(mix).map((suffix, i) => ({ name: `強風${i}${suffix}`, status: '継続' }));
  const out = await handleGetAlerts(
    { latitude: 35.6895, longitude: 139.6917 },
    unused as NOAAService,
    store,
    geocoding,
    unused,
    unused,
    nominatimAnswering('jp'),
    { isKeyAvailable: vi.fn(() => false) } as unknown as GoogleWeatherService,
    unused,
    {
      getWarnings: vi.fn(async (officeCode: string) => ({
        officeCode,
        indexStale: false,
        indexClockUnknown: false,
        indexTrimmed: false,
        indexUnparsedEntries: 0,
        document: { publishingOffice: '気象庁', areas: [{ code: '130010', name: '東京地方', kinds }] }
      }))
    } as unknown as JmaService
  );
  return out.content[0].text;
}

const HINT = ' Use detail="full" to see more.';

describe('the remainder line names the highest severity left out', () => {
  it('names one Extreme among Minor from the country-level run', async () => {
    const text = await nationalCap([[14, 'Minor']], [[1, 'Extreme']]);
    expect(line(text)).toBe(`*…and 5 more warnings, mostly Minor, including 1 Extreme.${HINT}*`);
  });

  it('names Severe beside Moderate', async () => {
    const text = await meteoAlarm([[11, 'Severe'], [4, 'Moderate']]);
    expect(line(text)).toBe(`*…and 5 more warnings, mostly Moderate, including 1 Severe.${HINT}*`);
  });

  it('counts both of the highest', async () => {
    const text = await meteoAlarm([[12, 'Extreme'], [5, 'Minor']]);
    expect(line(text)).toBe(`*…and 7 more warnings, mostly Minor, including 2 Extreme.${HINT}*`);
  });

  it('names only the highest of three severities', async () => {
    const text = await meteoAlarm([[11, 'Extreme'], [2, 'Severe'], [3, 'Minor']]);
    expect(line(text)).toBe(`*…and 6 more warnings, mostly Minor, including 1 Extreme.${HINT}*`);
  });

  it('names a ranked severity when Unknown is the most common', async () => {
    const text = await meteoAlarm([[11, 'Minor'], [4, 'Unknown']]);
    expect(line(text)).toBe(`*…and 5 more warnings, mostly Unknown, including 1 Minor.${HINT}*`);
  });

  it('names it for Google alerts, in the normalised words', async () => {
    const text = await google([[11, 'EXTREME'], [4, 'MINOR']]);
    expect(line(text)).toBe(`*…and 5 more alerts, mostly Minor, including 1 Extreme.${HINT}*`);
  });

  it('adds it at detail="full", with no hint', async () => {
    const text = await meteoAlarm([[26, 'Extreme'], [4, 'Minor']], 'full');
    expect(line(text)).toBe('*…and 5 more warnings, mostly Minor, including 1 Extreme.*');
  });

  it.each([
    { name: 'Emergency Warning over Advisory', mix: [[11, EMERGENCY], [4, ADVISORY]] as Mix, tail: 'mostly Advisory, including 1 Emergency Warning' },
    { name: 'Warning over Advisory', mix: [[11, WARNING], [4, ADVISORY]] as Mix, tail: 'mostly Advisory, including 1 Warning' },
    { name: 'Advisory over an unranked kind', mix: [[11, ADVISORY], [4, '情報']] as Mix, tail: 'mostly Unknown, including 1 Advisory' }
  ])('uses the JMA words: $name', async ({ mix, tail }) => {
    expect(line(await jma(mix))).toBe(`*…and 5 more warnings, ${tail}.${HINT}*`);
  });
});

describe('the remainder line is unchanged otherwise', () => {
  it('has the old text when one severity is left out', async () => {
    const text = await meteoAlarm([[15, 'Minor']]);
    expect(line(text)).toBe(`*…and 5 more warnings, mostly Minor.${HINT}*`);
  });

  it('has the old text when two severity words have the same rank', async () => {
    const text = await meteoAlarm([[10, 'Minor'], [3, 'Unknown'], [2, 'Odd']]);
    expect(line(text)).toBe(`*…and 5 more warnings, mostly Unknown.${HINT}*`);
  });

  it('has the old text when the most common severity is the highest left out', async () => {
    const text = await meteoAlarm([[14, 'Severe'], [1, 'Minor']]);
    expect(line(text)).toBe(`*…and 5 more warnings, mostly Severe.${HINT}*`);
  });
});
