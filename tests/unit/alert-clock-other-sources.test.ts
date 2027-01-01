/**
 * The times that the server formats itself in the alerts of other sources than NWS follow the 12-hour or 24-hour
 * setting: Google's (shifted to the offset of the alert), Environment Canada's marine zones, and the avalanche bulletins
 * of Switzerland, Austria and Italy. As in `alert-clock-format.test.ts`, only the form of the clock changes. A time that
 * is printed as its source published it does not follow the setting.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { regionalAvalancheParts } from '../../src/handlers/regionalAvalancheSection.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { NwsAlertsPointOutOfBoundsError } from '../../src/services/noaa.js';
import { logger } from '../../src/utils/logger.js';
import { readRegionalBulletin } from '../../src/utils/regionalAvalanche.js';
import { bulletinAt, readBulletin } from '../../src/utils/slfBulletin.js';
import { clockText } from '../../src/utils/timezone.js';
import { madeWarning, warningList } from '../helpers/meteoAlarmAnswer.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';
import {
  CORTINA, DECEMBER, ITALY_EVENING, OBERGURGL, SALZBURG_TYROL, answerInItaly, changedCaaml, recordedCaaml, withNext
} from '../helpers/regionalAvalancheFixture.js';
import { DAVOS, recordedSlf } from '../helpers/slfFixture.js';

type Form = '12h' | '24h';
type Point = { latitude: number; longitude: number };
interface Sources {
  noaa?: unknown;
  meteoAlarm?: unknown;
  geoMet?: unknown;
  google?: unknown;
  nationalCap?: unknown;
  slf?: unknown;
  regional?: unknown;
}

const none = undefined;
const refusing = { getStations: async () => ({ features: [] }), getAlerts: async () => { throw new NwsAlertsPointOutOfBoundsError(); } };
const SYDNEY = { latitude: -33.87, longitude: 151.21 };
const GEORGIA = { latitude: 49.2, longitude: -123.7 };
const BEAUFORT = { latitude: 70.5, longitude: -135 };

async function ask(point: Point, country: string | null, from: Sources, form?: Form): Promise<string> {
  const result = await handleGetAlerts(
    { ...point, detail: 'full' }, (from.noaa ?? {}) as never, {} as never, {} as never, from.meteoAlarm as never, from.geoMet as never,
    { reverseCountry: async () => country }, from.google as never, from.nationalCap as never,
    none, none, none, none, none, none, none, from.slf as never, from.regional as never, none, form
  );
  return result.content[0].text;
}

const clock12 = /\b(\d{1,2}):(\d{2}) ([AP])M\b/g;
/** Every 12-hour time in the other form. None of the planted source texts has one. */
const toDay = (text: string): string => text.replace(clock12, (_, h: string, m: string, half: string) =>
  `${String((Number(h) % 12) + (half === 'P' ? 12 : 0)).padStart(2, '0')}:${m}`);

const google = (alert: Record<string, unknown> = {}) => ({
  isKeyAvailable: () => true,
  getPublicAlerts: async () => ({
    covered: true,
    alerts: [{
      alertId: 'a', alertTitle: { text: 'Storm until 21:15' }, severity: 'SEVERE', description: 'Von 18:00 bis 21:15 Uhr.', instruction: ['Bis 21:15 Uhr.'],
      startTime: '2026-12-30T10:05:00Z', expirationTime: '2026-12-30T14:30:00Z', timezoneOffset: '36000s', ...alert
    }]
  })
});
const marine = (name: string) => ({
  getAlerts: async () => [],
  getMarineZones: async () =>
    (JSON.parse(readFileSync(new URL(`../fixtures/geomet-marine-${name}.json`, import.meta.url), 'utf8')) as { features: unknown[] }).features
});
const alarm = { getWarnings: async () => warningList([madeWarning()]) };
const slf = { getBulletinAt: async (latitude: number, longitude: number) => bulletinAt(readBulletin(recordedSlf())!, latitude, longitude) };
/** One marine zone around a point in the Beaufort Sea that no other source covers. */
const farZone = {
  getMarineZones: async () => [{
    type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[-136, 71], [-134, 71], [-134, 72], [-136, 72], [-136, 71]]] },
    properties: { area: { value: { en: 'Far Zone' } }, lastUpdated: '2026-12-17T00:05:00Z' }
  }]
};
const regional = (bodies: Record<string, unknown>) => ({ getBulletin: async (service: 'AT-07') => readRegionalBulletin(bodies[service], service) });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: DECEMBER });
  for (const level of ['info', 'warn', 'error', 'debug'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

/** The higher level at the edge has not begun, so the answer has the time of its start twice. */
const HIGHER_LATER = regional({
  'AT-05': changedCaaml({
    validTime: { startTime: '2026-12-27T19:00:00Z', endTime: '2026-12-28T19:00:00Z' }, dangerRatings: [{ mainValue: 'high', validTimePeriod: 'all_day' }]
  }, 'AT-05-21', 'salzburg'),
  'AT-07': changedCaaml({ dangerRatings: [{ mainValue: 'moderate', validTimePeriod: 'all_day' }] }, 'AT-07-06')
});

const CASES: Array<[string, Point, string | null, Sources, string[]]> = [
  ['Google', SYDNEY, 'au', { google: google() }, ['**Effective:** 2026-12-30 8:05 PM (+10:00)\n', '**Expires:** 2026-12-31 12:30 AM (+10:00)\n']],
  ['Google, when the feed of the country is down', { latitude: 18.47, longitude: -69.9 }, 'do',
    { google: google({ timezoneOffset: '-14400s' }), nationalCap: { getWarnings: async () => { throw new Error('down'); } } },
    ['**Effective:** 2026-12-30 6:05 AM (-04:00)\n', '**Expires:** 2026-12-30 10:30 AM (-04:00)\n']],
  ['Google, below the answer of the feed of the country', { latitude: 18.47, longitude: -69.9 }, 'do',
    { google: google({ timezoneOffset: '-14400s' }), nationalCap: { getWarnings: async () => ({ warnings: [], unavailableCount: 0, trimmed: false }) } },
    ['\n## Google Weather API\n', '**Effective:** 2026-12-30 6:05 AM (-04:00)\n', '**Expires:** 2026-12-30 10:30 AM (-04:00)\n']],
  ['Google, after NWS refused a point with no country', BEAUFORT, 'fail', { noaa: refusing, google: google(), geoMet: marine('beaufort') },
    ['**Effective:** 2026-12-30 8:05 PM (+10:00)\n', 'was last updated 2026-12-17 12:50 PM UTC, so']],
  ["Canada's marine zones", GEORGIA, 'ca', { geoMet: marine('georgia') }, ['for this zone updated 2026-12-17 11:12 PM UTC.*']],
  ["Canada's marine zones, where NWS refused", BEAUFORT, null, { noaa: refusing, geoMet: marine('beaufort') }, ['was last updated 2026-12-17 12:50 PM UTC, so']],
  ["Canada's marine zones, where no source covers the place", { latitude: 71.5, longitude: -135 }, null, { geoMet: farZone },
    ['was last updated 2026-12-17 12:05 AM UTC, so']],
  ['Switzerland', DAVOS, 'ch', { meteoAlarm: alarm, slf }, [
    'valid until 2026-12-28 5:00 PM Swiss time. Details below.', '**Valid:** 2026-12-27 5:00 PM to 2026-12-28 5:00 PM Swiss time\n',
    '**Published:** 2026-12-27 5:00 PM Swiss time\n'
  ]],
  ['Austria', OBERGURGL, 'at', { meteoAlarm: alarm, regional: regional({ 'AT-07': recordedCaaml() }) }, [
    'valid until 2026-12-28 5:00 PM local time. Details below.', '**Valid:** 2026-12-27 5:00 PM to 2026-12-28 5:00 PM local time\n',
    '**Published:** 2026-12-27 5:00 PM local time\n'
  ]],
  ['Austria, beside a higher level that has not begun', SALZBURG_TYROL, 'at', { meteoAlarm: alarm, regional: HIGHER_LATER },
    ['has 4 High from 2026-12-27 8:00 PM. Details', 'is valid from 2026-12-27 8:00 PM local time']]
];

describe('get_alerts, the times that the server formats', () => {
  it.each(CASES)('%s', async (_name, point, country, from, times) => {
    const askIn = async (form?: Form): Promise<string> => {
      if (country !== 'fail') return ask(point, country, from, form);
      const result = await handleGetAlerts(
        { ...point, detail: 'full' }, from.noaa as never, {} as never, {} as never, none, from.geoMet as never,
        { reverseCountry: async () => { throw new Error('down'); } }, from.google as never,
        none, none, none, none, none, none, none, none, none, none, none, form
      );
      return result.content[0].text;
    };
    const half = await askIn('12h');
    const day = await askIn('24h');
    for (const time of times) {
      expect(half).toContain(time);
      expect(day).toContain(toDay(time));
    }
    expect(day).not.toMatch(/\d [AP]M\b/);
    expect(day).toBe(toDay(half));
    expect(await askIn()).toBe(half);
  });

  it('has the next bulletin of Italy in the form that is set', () => {
    const answer = answerInItaly(CORTINA, { 'IT-34': withNext('IT-34', recordedCaaml('venetoDecember28'), recordedCaaml('venetoLatest')) });
    const textIn = (form: Form): string => {
      const { topLine, section } = regionalAvalancheParts(answer, 'full', ITALY_EVENING, form, 'km');
      return topLine + section;
    };
    expect(textIn('12h')).toContain('**Next bulletin, valid from 2026-12-29 12:00 AM to 2026-12-30 12:00 AM local time:**');
    expect(textIn('24h')).toContain('**Next bulletin, valid from 2026-12-29 00:00 to 2026-12-30 00:00 local time:**');
    expect(textIn('24h')).toBe(toDay(textIn('12h')));
  });

  it('leaves the times of a source as published, also those of Google with no usable offset', async () => {
    for (const form of ['12h', '24h'] as const) {
      const europe = await ask(DAVOS, 'ch', { meteoAlarm: alarm }, form);
      expect(europe).toContain('**Issued:** 2026-12-24 08:16 (+01:00)\n');
      expect(europe).toContain('**Expires:** 2099-12-31 23:00 (+01:00)\n');
      const text = await ask(SYDNEY, 'au', { google: google({ timezoneOffset: undefined }) }, form);
      expect(text).toContain('**Effective:** 2026-12-30 10:05 (UTC)\n');
      expect(text).toContain('Storm until 21:15');
      expect(text).toContain('Von 18:00 bis 21:15 Uhr.');
      expect(text).toContain('Source: Includes weather data from Google');
    }
  });

  it('follows the setting of the server', async () => {
    vi.stubEnv('WEATHER_TIME_FORMAT', '24h');
    vi.resetModules();
    const { handleGetAlerts: handle } = await import('../../src/handlers/alertsHandler.js');
    const result = await handle({ ...SYDNEY }, {} as never, {} as never, {} as never, none, none, nominatimAnswering('au') as never, google() as never);
    expect(result.content[0].text).toContain('**Effective:** 2026-12-30 20:05 (+10:00)\n');
  });

  it('follows the clock of the call in the summary', async () => {
    const summary = async (clock: Record<string, unknown>): Promise<string> => {
      const result = await handleGetWeatherSummary(
        { ...GEORGIA, include: ['alerts'], ...clock }, refusing as never, {} as never, {} as never, {} as never, {} as never,
        none, marine('georgia') as never, nominatimAnswering('ca') as never
      );
      return result.content[0].text;
    };
    expect(await summary({ time_format: '24h' })).toContain('updated 2026-12-17 23:12 UTC');
    expect(await summary({ time_format: '12h' })).toContain('updated 2026-12-17 11:12 PM UTC');
  });
});

describe('clockText', () => {
  it.each([['00:00', '12:00 AM'], ['00:05', '12:05 AM'], ['09:59', '9:59 AM'], ['12:00', '12:00 PM'], ['13:07', '1:07 PM'], ['23:59', '11:59 PM']])(
    '%s', (time, half) => {
      expect(clockText(time, '12h')).toBe(half);
      expect(clockText(time, '24h')).toBe(time);
    }
  );
});
