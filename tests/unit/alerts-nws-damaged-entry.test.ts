/**
 * get_alerts, the banner and the summary when the NWS list has an entry that cannot be read, or is no
 * list at all (plan-alert-damaged-input T1).
 *
 * One damaged entry failed the whole answer, with every sound warning in it. It is now counted in a line
 * of its own, and it never leaves room for an all-clear. Every row but the marine one drives the real
 * `NOAAService` through an adapter of this file, a new service for each body (G70, G166).
 */
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import type { AxiosInstance } from 'axios';
// axios's own unsafe subpath export, as in the stub adapter helper
import settle from 'axios/unsafe/core/settle.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { resolveCriticalAlertBanner } from '../../src/handlers/criticalAlertBanner.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { NOAAService } from '../../src/services/noaa.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeoMetMarineFeature } from '../../src/types/geomet.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimAnswering, nominatimFailing } from '../helpers/nominatimFakes.js';

const KANSAS_CITY = { latitude: 39.0997, longitude: -94.5786 };
const HARO = { latitude: 48.6, longitude: -123.0 };
const WAKE = { latitude: 19.28, longitude: 166.65 };

const TORNADO = {
  properties: {
    event: 'Tornado Warning',
    severity: 'Extreme',
    urgency: 'Immediate',
    certainty: 'Observed',
    response: 'Shelter',
    areaDesc: 'Jackson, MO',
    senderName: 'NWS Kansas City MO',
    status: 'Actual',
    messageType: 'Alert',
    effective: '2026-12-26T12:00:00-06:00',
    expires: '2026-12-26T13:00:00-06:00'
  }
};
const TEST_MESSAGE = { properties: { ...TORNADO.properties, event: 'Tsunami Warning', status: 'Test' } };

const DAMAGED: Array<[string, unknown]> = [
  ['null', null],
  ['a string', 'x'],
  ['a number', 7],
  ['no properties', {}],
  ['properties null', { properties: null }],
  ['properties []', { properties: [] }],
  ['properties a string', { properties: 'x' }]
];

const ONE =
  '⚠️ *1 entry in the National Weather Service list could not be read and is not shown — this is not an all-clear.*\n\n';
const TWO =
  '⚠️ *2 entries in the National Weather Service list could not be read and are not shown — this is not an all-clear.*\n\n';
const NONE_READ = 'ℹ️ **No alert among those that could be read.**\n\n';
const NONE_READ_NWS = 'ℹ️ **No National Weather Service alert could be read.**\n\n';
const LIMIT_LINE = '⚠️ *NWS sends at most 500 messages in one answer';
const FIXED_TEXT = 'NWS answered, but its alert list could not be read. This is not an all-clear.';
const FOOTER = '---\n*Data source: NOAA National Weather Service*\n';

/** A real service whose alerts requests get `bodies` in turn, the last one again and again. */
function noaaWith(...bodies: unknown[]): { noaa: NOAAService; alertUrls: string[] } {
  const noaa = new NOAAService();
  vi.spyOn(noaa, 'getStations').mockResolvedValue({
    type: 'FeatureCollection',
    features: [{ properties: { timeZone: 'America/Chicago' } }]
  } as unknown as Awaited<ReturnType<NOAAService['getStations']>>);
  const alertUrls: string[] = [];
  (noaa as unknown as { client: AxiosInstance }).client.defaults.adapter = config =>
    new Promise((resolve, reject) => {
      const url = config.url ?? '';
      if (!url.startsWith('/alerts')) {
        reject(new Error(`no answer for ${url}`));
        return;
      }
      const data = bodies[Math.min(alertUrls.length, bodies.length - 1)];
      alertUrls.push(url);
      settle(resolve, reject, { status: 200, statusText: '', headers: {}, data, config, request: {} });
    });
  return { noaa, alertUrls };
}

interface Options {
  args?: Record<string, unknown>;
  nominatim?: ReturnType<typeof nominatimAnswering>;
  geoMet?: GeoMetService;
}

async function ask(features: unknown[], { args = {}, nominatim, geoMet }: Options = {}): Promise<string> {
  const result = await handleGetAlerts(
    { ...KANSAS_CITY, ...args },
    noaaWith({ features }).noaa,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    undefined,
    geoMet,
    nominatim
  );
  expect('isError' in result).toBe(false);
  return result.content.map(block => block.text).join('');
}

const expectNoAllClear = (text: string): void => {
  expect(text).not.toContain('✅');
  expect(text).not.toContain('currently clear');
  expect(text).not.toContain('returned no alerts');
};

let warn: MockInstance<typeof logger.warn>;
const cacheWas = CacheConfig.enabled;

beforeEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = true;
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:30:00-06:00') });
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  (CacheConfig as { enabled: boolean }).enabled = cacheWas;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('get_alerts with a damaged entry beside a warning', () => {
  it.each(DAMAGED.flatMap(([name, entry]) => ['summary', 'standard', 'full'].map(detail => ({ name, entry, detail }))))(
    '$name at $detail: the answer without it, and one line above the count',
    async ({ entry, detail }) => {
      const sound = await ask([TORNADO], { args: { detail } });
      const headline = '⚠️ **1 active alert found**\n\n';
      expect(sound).toContain(`${headline}🔴 **Tornado Warning**\n`);
      for (const features of [[entry, TORNADO], [TORNADO, entry]]) {
        expect(await ask(features, { args: { detail } })).toBe(sound.replace(headline, ONE + headline));
      }
    }
  );

  it('two damaged entries: the plural line', async () => {
    const text = await ask([null, TORNADO, {}]);
    expect(text).toContain(`${TWO}⚠️ **1 active alert found**\n\n`);
  });

  it('an alert with empty properties is shown, with no such line', async () => {
    const text = await ask([{ properties: {} }]);
    expect(text).toContain('⚠️ **1 active alert found**\n\n⚪ **Weather alert (type not given)**\n');
    expect(text).not.toContain('could not be read and');
  });

  it.each([
    ['Alert', '⚠️ **1 active alert found**\n\n🟠 **Weather alert (type not given)**\n\n---\n'],
    ['Update', '⚠️ **1 active alert found**\n\n🟠 **Weather alert (type not given)** (update)\n\n---\n'],
    [
      'Cancel',
      'ℹ️ **Every alert message for this location is a cancellation (1 message).** *It is listed below. This is not an all-clear.*\n\n✖️ **Weather alert (type not given)** — cancelled\n\n' +
        '*This NWS message cancels the alert. It is no longer in effect.*\n\n---\n'
    ]
  ])('a message of type %s with no event has a title', async (messageType, expected) => {
    expect(await ask([{ properties: { ...TORNADO.properties, event: undefined, severity: 'Severe', messageType } }])).toContain(expected);
  });

  it('beside a test message: the line on tests speaks only for what could be read', async () => {
    const text = await ask([TEST_MESSAGE, null]);
    expect(text).toContain(
      `${ONE}ℹ️ **Every message that could be read for this location is marked Test (1 message).** ` +
        '*It is listed below. This is not an all-clear.*\n\nℹ️ **TEST, not a real alert: Tsunami Warning**'
    );
    expect(text).toContain('*NWS sent this message with the status Test. It is not a real alert.*');
    expect(text).not.toContain('Every message that NWS sent for this location');
    expect(text).not.toContain('✅');
  });

  it('after a failed country lookup: the note on that, then the line', async () => {
    const text = await ask([null, TORNADO], { nominatim: nominatimFailing() });
    expect(text).toContain(
      '*Note: the country lookup service was unavailable, so routing fell back to coordinate checks.*\n\n' +
        `${ONE}⚠️ **1 active alert found**\n\n`
    );
  });

  it('the 500-message line counts a damaged entry', async () => {
    const many = (count: number): unknown[] => Array.from({ length: count }, () => TORNADO);
    const args = { active_only: false };
    expect(await ask([...many(499), null], { args })).toContain(`⚠️ **499 alerts found**\n\n${LIMIT_LINE}`);
    expect(await ask([...many(498), null], { args })).not.toContain(LIMIT_LINE);
  });
});

describe('get_alerts with only damaged entries', () => {
  it.each([true, false])('active_only %s: its own line, no all-clear', async active_only => {
    const text = await ask([null], { args: { active_only } });
    expect(text).toContain(ONE + NONE_READ + FOOTER);
    expectNoAllClear(text);
  });

  it('at Wake Island: the same, not the line for a place that NWS does not serve', async () => {
    const text = await ask([null, 7], { args: WAKE, nominatim: nominatimAnswering('us') });
    expect(text).toContain(TWO + NONE_READ + FOOTER);
    expectNoAllClear(text);
  });

  it('beside a Canadian gale warning: the line speaks only for NWS', async () => {
    const { latitude: la, longitude: lo } = HARO;
    const zone = {
      type: 'Feature',
      id: 'syn-haro',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [lo - 0.05, la - 0.05],
            [lo + 0.05, la - 0.05],
            [lo + 0.05, la + 0.05],
            [lo - 0.05, la + 0.05],
            [lo - 0.05, la - 0.05]
          ]
        ]
      },
      properties: {
        area: { value: { en: 'Haro Strait' } },
        lastUpdated: '2026-12-26T10:00:00Z',
        warnings: {
          locations: [
            {
              name: { en: 'Haro Strait - all' },
              events: [{ name: { en: 'Gale warning' }, status: { en: 'IN EFFECT' } }]
            }
          ]
        }
      }
    } as unknown as GeoMetMarineFeature;
    const geoMet = {
      getAlerts: vi.fn(async () => []),
      getMarineZones: vi.fn(async () => [zone])
    } as unknown as GeoMetService;
    const text = await ask([null], { args: HARO, nominatim: nominatimFailing(), geoMet });
    expect(text).toContain(ONE + NONE_READ_NWS + FOOTER);
    expect(text.indexOf('- **Gale warning**')).toBeGreaterThan(text.indexOf(NONE_READ_NWS));
    expect(text).not.toContain(NONE_READ);
    expectNoAllClear(text);
  });
});

describe('the banner', () => {
  const banner = (noaa: NOAAService): Promise<string> =>
    resolveCriticalAlertBanner(noaa, { ...KANSAS_CITY, country_code: 'us' } as never, 'America/Chicago');

  it('stands beside a damaged entry', async () => {
    expect(await banner(noaaWith({ features: [null, TORNADO] }).noaa)).toContain('Tornado Warning');
  });

  it('is absent when the body is no list, with one log line in all', async () => {
    expect(await banner(noaaWith({ title: 'x' }).noaa)).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('get_weather_summary', () => {
  const summary = async (...bodies: unknown[]): Promise<{ text: string; alertUrls: string[] }> => summaryAt(undefined, ...bodies);
  const summaryAt = async (detail: string | undefined, ...bodies: unknown[]): Promise<{ text: string; alertUrls: string[] }> => {
    const { noaa, alertUrls } = noaaWith(...bodies);
    const out = await handleGetWeatherSummary(
      { ...KANSAS_CITY, include: ['alerts'], detail },
      noaa,
      {} as never,
      {} as never,
      { get: () => undefined } as unknown as LocationStore,
      {} as never,
      undefined,
      undefined,
      nominatimAnswering('us'),
      undefined,
      undefined,
      undefined,
      true
    );
    return { text: out.content[0].text, alertUrls };
  };

  it('a body with no list, then a tornado warning: the section and the banner show it', async () => {
    const { text, alertUrls } = await summary({ title: 'x' }, { features: [TORNADO] });
    expect(alertUrls).toHaveLength(2);
    expect(text).toContain('LIFE-THREATENING');
    expect(text).toContain('🔴 **Tornado Warning**\n');
  });

  it.each([undefined, 'standard'])('an alert with empty properties has its title at detail %s', async detail => {
    const { text } = await summaryAt(detail, { features: [{ properties: {} }] });
    expect(text).toContain('⚠️ **1 active alert found**\n\n⚪ **Weather alert (type not given)**\n');
    expect(text).not.toContain('✅');
  });

  it('two bodies with no list: the section says so, and there is no all-clear', async () => {
    const { text, alertUrls } = await summary({ title: 'x' });
    expect(alertUrls).toHaveLength(2);
    expect(text).toContain('alerts (unavailable)');
    expect(text).toContain(FIXED_TEXT);
    expect(text).not.toContain('✅');
  });
});
