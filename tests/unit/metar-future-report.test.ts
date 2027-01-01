/**
 * Airport reports (`source: "metar"`) dated later than this computer's clock.
 *
 * Up to five minutes ahead is ordinary clock skew and reads "just now". Past that, the time line and a
 * warning say that the report is ahead; the station, its values and its heat or frostbite line stay,
 * because the server cannot tell a wrong report from a wrong clock. Only the sun is then not known.
 * The NOAA station path has the same rule: tests/unit/noaa-future-report.test.ts.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetarObservation } from '../../src/types/aviationWeather.js';
import { isSunUp } from '../../src/utils/astronomy.js';
import { formatInTimezone, getTimezoneAbbreviation } from '../../src/utils/timezone.js';
import { textOf } from '../helpers/toolResult.js';

const SEVILLE = { latitude: 37.4, longitude: -5.9 };
/** 16:00 in Seville: the sun is up. */
const NOW = Date.parse('2026-08-13T14:00:00Z');
const MINUTE = 60_000;

/** A report so many milliseconds ahead of the clock (behind it when negative); 35 °C and humid unless told otherwise. */
const report = (aheadMs: number, more: Partial<MetarObservation> = {}): MetarObservation => ({
  icaoId: 'LEZL',
  name: 'Seville Arpt',
  lat: 37.42,
  lon: -5.89,
  elev: 34,
  obsTime: (NOW + aheadMs) / 1000,
  reportTime: '2026-08-13T14:00:00.000Z',
  receiptTime: '2026-08-13T14:00:00.000Z',
  rawOb: 'METAR LEZL (the raw text of the fixture)',
  metarType: 'METAR',
  qcField: 0,
  temp: 35,
  dewp: 26,
  wdir: 180,
  wspd: 15,
  altim: 1015,
  visib: 6,
  clouds: [{ cover: 'FEW', base: 25000 }],
  fltCat: 'VFR',
  ...more,
});

async function render(
  stations: MetarObservation[],
  extra: Record<string, unknown> = {},
  lookUp = vi.fn().mockResolvedValue(stations)
): Promise<string> {
  return textOf(
    await handleGetCurrentConditions(
      { ...SEVILLE, source: 'metar', units: 'metric', time_format: '24h', ...extra },
      {} as unknown as NOAAService,
      {} as unknown as OpenMeteoService,
      { isAvailable: () => false } as unknown as NCEIService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService,
      undefined,
      { getMetarsInBoundingBox: lookUp } as unknown as AviationWeatherService
    )
  );
}

/** The date comes from the server's own formatter: its text differs between Node versions (G75, G365). */
const observedLine = (aheadMs: number, age: string): string => {
  const at = new Date(NOW + aheadMs);
  const zone = 'Europe/Madrid';
  return `**Observed:** ${formatInTimezone(at.toISOString(), zone, 'medium', '24h')} ${getTimezoneAbbreviation(zone, at)} (${age})`;
};
const WARNING =
  "⚠️ **This observation is dated later than this computer's clock**, so its age is unknown. The report's time or the clock is wrong. The observation may be old.";
const FULL_SUN = '*Estimated from temperature and humidity assuming full sun; thresholds vary with acclimatization.*';
const OVERCAST = 'but the sky was overcast at observation time, so actual heat stress is likely lower than estimated.';

const count = (text: string, line: string): number => text.split('\n').filter(l => l === line).length;
const riskLine = (text: string): string | undefined => text.split('\n').find(line => /^(🥵|🥶)/u.test(line));
const withoutTime = (text: string): string[] =>
  text.split('\n').filter(line => line !== '' && !line.startsWith('**Observed:**') && line !== WARNING);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('an airport report dated later than the clock', () => {
  it.each<[string, string, Partial<MetarObservation>]>([
    ['hot', '🥵', {}],
    ['cold, with wind', '🥶', { temp: -25, dewp: -30, wspd: 20 }],
  ])('20 minutes ahead, %s: the text says so, and all else is as for a report dated now', async (_kind, sign, more) => {
    const text = await render([report(20 * MINUTE, more)]);
    expect(count(text, observedLine(20 * MINUTE, "20 minutes ahead of this computer's clock"))).toBe(1);
    expect(count(text, WARNING)).toBe(1);
    expect(text).not.toContain('just now');

    const current = await render([report(0, more)]);
    expect(count(current, observedLine(0, 'just now'))).toBe(1);
    expect(riskLine(current)).toContain(sign);
    expect(riskLine(text)).toBe(riskLine(current));
    expect(withoutTime(text)).toEqual(withoutTime(current));
  });

  it.each<[number, string, number]>([
    [300_000, 'just now', 0],
    [301_000, "5 minutes ahead of this computer's clock", 1],
  ])('%i ms ahead reads "%s"', async (ms, age, warnings) => {
    const text = await render([report(ms)]);
    expect(count(text, observedLine(ms, age))).toBe(1);
    expect(count(text, WARNING)).toBe(warnings);
  });

  it('one millisecond past five minutes counts as ahead', async () => {
    vi.setSystemTime(NOW - 1);
    const text = await render([report(300_000)]);
    expect(count(text, observedLine(300_000, "5 minutes ahead of this computer's clock"))).toBe(1);
    expect(count(text, WARNING)).toBe(1);
  });

  it('10 hours ahead, at night: the heat line stays and does not say that the sun was down', async () => {
    const ms = 600 * MINUTE;
    expect(isSunUp(37.42, -5.89, new Date(NOW + ms))).toBe(false);
    const text = await render([report(ms)]);
    expect(count(text, observedLine(ms, "10 hours ahead of this computer's clock"))).toBe(1);
    expect(riskLine(text)).toContain('🥵');
    expect(riskLine(text)).toContain(FULL_SUN);
    expect(text).not.toContain('the sun was down');
  });

  it('20 minutes ahead under an overcast sky: the sky is of the same report, so the heat line still names it', async () => {
    const text = await render([report(20 * MINUTE, { clouds: [{ cover: 'OVC', base: 5000 }] })]);
    expect(riskLine(text)).toContain(OVERCAST);
  });

  it('puts the far-station caveat, the warning and the special-report note in that order, each in its own paragraph', async () => {
    const text = await render([report(20 * MINUTE, { lat: 38.8, metarType: 'SPECI' })]);
    expect(text.split('\n').slice(2, 11)).toEqual([
      '**Station:** Seville Arpt (LEZL) — 156 km N of the requested point, elev 34m',
      observedLine(20 * MINUTE, "20 minutes ahead of this computer's clock"),
      '',
      '⚠️ **Nearest station with a recent report is 156 km away** — conditions at your exact location may differ substantially.',
      '',
      WARNING,
      '',
      '**Special report (SPECI):** issued off the hourly cycle because conditions changed significantly.',
      '',
    ]);
  });

  it('sends the answer to no other station: a fresh report from farther away is not taken', async () => {
    const stations = [report(-10 * MINUTE, { icaoId: 'LEJR', name: 'Jerez Arpt', lat: 36.74, lon: -6.06 }), report(20 * MINUTE)];
    const lookUp = vi.fn().mockResolvedValue(stations);
    const text = await render(stations, {}, lookUp);
    expect(lookUp).toHaveBeenCalledTimes(1);
    expect(text).toContain('# Current Conditions — Seville Arpt (LEZL)');
    expect(text).not.toContain('LEJR');
  });
});

describe('an airport report behind the clock reads as before', () => {
  it.each<[string, number, string, string[]]>([
    ['10 minutes old', -10 * MINUTE, '10 minutes ago', []],
    ['2 hours old', -120 * MINUTE, '2 hours ago',
      ['⚠️ **Observation is 2 hours ago** — no station nearby has reported more recently.', '']],
  ])('%s', async (_name, ms, age, caveat) => {
    expect((await render([report(ms, { temp: 20, dewp: 10 })])).split('\n')).toEqual([
      '# Current Conditions — Seville Arpt (LEZL)',
      '',
      '**Station:** Seville Arpt (LEZL) — 2 km NNE of the requested point, elev 34m',
      observedLine(ms, age),
      '',
      ...caveat,
      '**Temperature:** 20°C (dew point 10°C, humidity 53%)',
      '**Wind:** S (180°) at 28 km/h',
      '**Visibility:** 9.7 km',
      '**Sky:** Few clouds at 7620m',
      '**Pressure:** 1015 hPa (altimeter setting)',
      '**Flight category:** VFR',
      '',
      '`METAR LEZL (the raw text of the fixture)`',
      '',
      '---',
      '*Data source: NOAA Aviation Weather Center (aviationweather.gov) — METAR station observation*',
      '',
    ]);
  });
});
