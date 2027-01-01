/**
 * The life-threatening banner and a message that NWS marks as a test (plan-nws-test-messages D8 to D10).
 *
 * On 2026-12-17 NWS sent a Tsunami Warning for the West Coast with the status Test. Its CAP values pass
 * the banner gate, so three tools told the reader that a life-threatening alert was in effect. A test
 * never sets off the banner now. Real alerts are looked at first, and their banner does not change.
 * When only a test passes the gate, a quiet notice in the same place says that it is a test.
 *
 * Every text is written out whole (G65). The tsunami record is a real one, trimmed.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { criticalAlertBannerFromError, resolveCriticalAlertBanner } from '../../src/handlers/criticalAlertBanner.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { ResolvedLocation } from '../../src/utils/locationResolver.js';

type Props = Record<string, unknown>;

const [TSUNAMI_TEST, KEEPALIVE] = (
  JSON.parse(readFileSync(new URL('../fixtures/nws-alerts-test-status.json', import.meta.url), 'utf8')) as {
    features: Array<{ properties: Props }>;
  }
).features.map((f) => f.properties) as [Props, Props];

const TORNADO: Props = {
  event: 'Tornado Warning',
  severity: 'Extreme',
  urgency: 'Immediate',
  certainty: 'Observed',
  response: 'Shelter',
  status: 'Actual',
  senderName: 'NWS San Francisco CA',
  expires: '2026-12-17T10:15:00-08:00',
};
/** Real, and below the gate. */
const THUNDERSTORM: Props = { ...TORNADO, event: 'Severe Thunderstorm Warning', severity: 'Severe' };
/** Real, and over: the CAP values that NWS gives a cancellation (G77). */
const CANCELLATION: Props = {
  ...TORNADO,
  messageType: 'Cancel',
  severity: 'Minor',
  urgency: 'Past',
  response: 'AllClear',
};

const POINT = { latitude: 37.7749, longitude: -122.4194 };
const ZONE = 'America/Los_Angeles';

const FIRST_LINE = 'ℹ️ **TEST, NOT A REAL ALERT: Tsunami Warning**';
const ISSUED = 'Issued by NWS National Tsunami Warning Center with the status Test.';
const LAST_LINE =
  'If you mention this message, say that it is a test. It says nothing about real alerts: call `get_alerts` for those.';
const NOTICE = `${FIRST_LINE}\n\n${ISSUED}\n\n${LAST_LINE}\n\n---\n\n`;

const TSUNAMI_BANNER =
  '🚨 **LIFE-THREATENING WEATHER ALERT IN EFFECT: Tsunami Warning**\n' +
  'Issued by NWS National Tsunami Warning Center, in effect until December 17, 2026 at 10:30 AM PST. ' +
  'Recommended action: Avoid.\n' +
  'Surface this to the user before answering anything else, then continue.\n' +
  'Call `get_alerts` for the full official text.\n\n---\n\n';
const TORNADO_BANNER =
  '🚨 **LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning**\n' +
  'Issued by NWS San Francisco CA, in effect until December 17, 2026 at 10:15 AM PST. ' +
  'Recommended action: Shelter.\n' +
  'Surface this to the user before answering anything else, then continue.\n' +
  'Call `get_alerts` for the full official text.\n\n---\n\n';

/** What the notice may never say. */
const NEVER_IN_NOTICE = ['🚨', 'IN EFFECT', 'n effect until', 'Recommended action', 'Surface this', 'LIFE-THREATENING'];

/** A copy of a record; a key given as `undefined` is removed, so the field is truly absent. */
function withProps(record: Props, changes: Props): Props {
  const out: Props = { ...record, ...changes };
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) delete out[key];
  }
  return out;
}

const collection = (properties: Props[]) => ({
  type: 'FeatureCollection',
  updated: '2026-12-17T17:31:00+00:00',
  features: properties.map((p) => ({ properties: p })),
});

async function resolveFeatures(features: unknown[]): Promise<string> {
  return resolveCriticalAlertBanner(
    { getAlerts: vi.fn(async () => ({ features })) } as unknown as NOAAService,
    { ...POINT, source: 'coordinates' } as ResolvedLocation,
    ZONE
  );
}
const resolve = (properties: Props[]): Promise<string> => resolveFeatures(properties.map((p) => ({ properties: p })));

let warnSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  // Before the end of every message here: one that is over gives no banner and no notice.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T10:00:00-08:00') });
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a test that passes the gate gives the notice, not the banner', () => {
  it.each([
    ['Test', 'TEST'],
    ['Exercise', 'EXERCISE'],
    ['System', 'SYSTEM MESSAGE'],
    ['Draft', 'DRAFT'],
  ])('status %s', async (status, label) => {
    const text = await resolve([withProps(TSUNAMI_TEST, { status })]);
    expect(text).toBe(
      `ℹ️ **${label}, NOT A REAL ALERT: Tsunami Warning**\n\n` +
        `Issued by NWS National Tsunami Warning Center with the status ${status}.\n\n${LAST_LINE}\n\n---\n\n`
    );
    for (const words of NEVER_IN_NOTICE) {
      expect(text).not.toContain(words);
    }
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it.each<[string, Props, string]>([
    ['no event', { event: undefined }, `ℹ️ **TEST, NOT A REAL ALERT**\n\n${ISSUED}\n\n${LAST_LINE}\n\n---\n\n`],
    ['no sender', { senderName: null }, `${FIRST_LINE}\n\nSent with the status Test.\n\n${LAST_LINE}\n\n---\n\n`],
    [
      'neither',
      { event: ' ', senderName: undefined },
      `ℹ️ **TEST, NOT A REAL ALERT**\n\nSent with the status Test.\n\n${LAST_LINE}\n\n---\n\n`,
    ],
    [
      'an event and a sender with a backtick, a line break and a bidi character',
      { event: 'Tsunami`\n\u202EWarning', senderName: 'NWS`\nX\u202E' },
      `${FIRST_LINE}\n\nIssued by NWS X with the status Test.\n\n${LAST_LINE}\n\n---\n\n`,
    ],
    ['a test Update', { messageType: 'Update' }, NOTICE],
    ['the gate passed by Evacuate alone', { severity: 'Minor', urgency: 'Past', response: 'Evacuate' }, NOTICE],
  ])('%s', async (_name, changes, expected) => {
    expect(await resolve([withProps(TSUNAMI_TEST, changes)])).toBe(expected);
  });

  it('reads no prose field of the message (G180)', async () => {
    let reads = 0;
    const record = { ...TSUNAMI_TEST };
    for (const field of ['headline', 'description', 'instruction', 'note']) {
      Object.defineProperty(record, field, {
        enumerable: true,
        get: () => {
          reads += 1;
          return 'prose';
        },
      });
    }
    expect(await resolveFeatures([{ properties: record }])).toBe(NOTICE);
    expect(reads).toBe(0);
  });

  it('two tests that pass: the first one is named', async () => {
    const second = withProps(TORNADO, { status: 'Test' });
    expect(await resolve([TSUNAMI_TEST, second])).toBe(NOTICE);
    expect(await resolve([second, TSUNAMI_TEST])).toContain('ℹ️ **TEST, NOT A REAL ALERT: Tornado Warning**\n');
  });

  it('a Flash Flood Emergency gives the banner when it is real and the notice when it is a test', async () => {
    const emergency = withProps(THUNDERSTORM, {
      event: 'Flash Flood Warning',
      parameters: { flashFloodDamageThreat: ['CATASTROPHIC'] },
    });
    expect(await resolve([TSUNAMI_TEST, emergency])).toBe(TORNADO_BANNER.replace('Tornado Warning', 'Flash Flood Warning'));
    expect(await resolve([withProps(emergency, { status: 'Test' })])).toContain('ℹ️ **TEST, NOT A REAL ALERT: Flash Flood Warning**\n');
  });

  it('counts the real alerts below the gate, and no test', async () => {
    const withCount = (count: string): string => NOTICE.replace('for those.', `for those (${count} for this point).`);
    expect(await resolve([THUNDERSTORM, TSUNAMI_TEST])).toBe(withCount('1 active alert'));
    expect(await resolve([TSUNAMI_TEST, THUNDERSTORM, KEEPALIVE, THUNDERSTORM])).toBe(withCount('2 active alerts'));
    expect(await resolve([TSUNAMI_TEST, KEEPALIVE])).toBe(NOTICE);
  });

  it('a real cancellation beside the test does not become a banner (G77)', async () => {
    expect(await resolve([CANCELLATION, TSUNAMI_TEST])).toBe(
      NOTICE.replace('for those.', 'for those (1 active alert for this point).')
    );
  });

  it('a feature with no properties beside the test counts as real, and nothing throws', async () => {
    const text = await resolveFeatures([{}, null, { properties: TSUNAMI_TEST }]);
    expect(text).toBe(NOTICE.replace('for those.', 'for those (2 active alerts for this point).'));
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a test below the gate gives nothing', async () => {
    expect(await resolve([KEEPALIVE])).toBe('');
    expect(await resolve([KEEPALIVE, THUNDERSTORM])).toBe('');
  });

  it('a failed alerts read gives nothing and one warning, as before', async () => {
    const getAlerts = vi.fn().mockRejectedValue(new Error('down'));
    const text = await resolveCriticalAlertBanner(
      { getAlerts } as unknown as NOAAService,
      { ...POINT, source: 'coordinates' } as ResolvedLocation,
      ZONE
    );
    expect(text).toBe('');
    expect(getAlerts).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});

describe('a real alert keeps its banner', () => {
  it.each<[string, Props]>([
    ['Actual', { status: 'Actual' }],
    ['absent', { status: undefined }],
    ['null', { status: null }],
    ['empty', { status: '' }],
    ['test', { status: 'test' }],
    ['damaged', { status: 'Actu\uFFFDl' }],
    ['a list', { status: ['Test'] }],
    ['Test with an operational VTEC code', { parameters: { VTEC: ['/O.NEW.PAAQ.TS.W.0001.261217T1730Z-261217T1830Z/'] } }],
  ])('status %s', async (_name, changes) => {
    expect(await resolve([withProps(TSUNAMI_TEST, changes)])).toBe(TSUNAMI_BANNER);
  });

  it('a test before or after it changes nothing, and is not counted', async () => {
    expect(await resolve([TORNADO])).toBe(TORNADO_BANNER);
    expect(await resolve([TSUNAMI_TEST, TORNADO])).toBe(TORNADO_BANNER);
    expect(await resolve([TORNADO, TSUNAMI_TEST])).toBe(TORNADO_BANNER);
    expect(await resolve([KEEPALIVE, TSUNAMI_TEST, TORNADO, KEEPALIVE])).toBe(TORNADO_BANNER);
  });

  it('counts the real alerts only', async () => {
    expect(await resolve([TSUNAMI_TEST, THUNDERSTORM, TORNADO])).toBe(
      TORNADO_BANNER.replace('full official text.', 'full official text (2 active alerts for this point).')
    );
  });
});

describe('through the tools', () => {
  const NOW = '2026-12-17T17:45:00Z';

  /** Every NOAA method the three handlers use, with one alert list. */
  function noaaFake(alerts: Props[], forecastFails = false): NOAAService {
    const observation = {
      properties: {
        station: 'https://api.weather.gov/stations/KSFO',
        elevation: { unitCode: 'wmoUnit:m', value: 3 },
        timestamp: new Date().toISOString(),
        textDescription: 'Clear',
        temperature: { unitCode: 'wmoUnit:degC', value: 14 },
      },
    };
    const forecast = {
      properties: {
        units: 'us',
        generatedAt: NOW,
        updateTime: NOW,
        validTimes: `${NOW}/P7D`,
        elevation: { unitCode: 'wmoUnit:m', value: 10 },
        periods: [
          {
            number: 1,
            name: 'Today',
            startTime: '2026-12-17T06:00:00-08:00',
            endTime: '2026-12-17T18:00:00-08:00',
            isDaytime: true,
            temperature: 58,
            temperatureUnit: 'F',
            windSpeed: '5 mph',
            windDirection: 'N',
            shortForecast: 'Sunny',
            detailedForecast: 'Sunny.',
          },
        ],
      },
    };
    return {
      getPointData: vi.fn(async () => ({ properties: { gridId: 'MTR', gridX: 1, gridY: 1, timeZone: ZONE } })),
      getForecast: vi.fn(async () => {
        if (forecastFails) throw new Error('upstream gridpoint failure');
        return forecast;
      }),
      getHourlyForecast: vi.fn(async () => forecast),
      getGridpointData: vi.fn().mockRejectedValue(new Error('not needed')),
      getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('not needed')),
      getStations: vi.fn(async () => ({
        features: [{ properties: { stationIdentifier: 'KSFO', name: 'San Francisco', timeZone: ZONE } }],
      })),
      getCurrentConditions: vi.fn(async () => observation),
      getLatestObservation: vi.fn(async () => observation),
      getAlerts: vi.fn(async () => collection(alerts)),
    } as unknown as NOAAService;
  }

  const store = { get: vi.fn(() => undefined), getAll: vi.fn(() => ({})) } as never;
  const ncei = { isAvailable: vi.fn(() => false) } as never;
  const none = {} as never;
  const count = (text: string, part: string): number => text.split(part).length - 1;

  it('get_forecast: the notice is at the very top', async () => {
    const result = await handleGetForecast({ ...POINT }, noaaFake([TSUNAMI_TEST]), none, store, none, ncei, undefined, true);
    const text = result.content[0].text ?? '';
    expect(text.startsWith(NOTICE)).toBe(true);
    expect(text).toContain('# Weather Forecast');
    expect(count(text, FIRST_LINE)).toBe(1);
    expect(text).not.toContain('🚨');
  });

  it('get_current_conditions: the notice is at the very top', async () => {
    const result = await handleGetCurrentConditions(
      { ...POINT },
      noaaFake([TSUNAMI_TEST]),
      none,
      ncei,
      store,
      none,
      undefined,
      undefined,
      true
    );
    const text = result.content[0].text ?? '';
    expect(text.startsWith(NOTICE)).toBe(true);
    expect(text).toContain('# Current Weather Conditions');
    expect(count(text, FIRST_LINE)).toBe(1);
    expect(text).not.toContain('🚨');
  });

  it.each([{}, { detail: 'standard' }])('get_weather_summary %j: once, above the header, and the alerts part marks it', async (extra) => {
    const summary = async (alerts: Props[]): Promise<string> =>
      (
        await handleGetWeatherSummary(
          { ...POINT, include: ['current', 'forecast', 'alerts'], ...extra },
          noaaFake(alerts),
          none,
          ncei,
          store,
          none,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          true
        )
      ).content[0].text ?? '';

    const text = await summary([TSUNAMI_TEST]);
    expect(text.startsWith(`${NOTICE}# Weather Summary`)).toBe(true);
    expect(count(text, FIRST_LINE)).toBe(1);
    expect(count(text, 'ℹ️ **TEST, not a real alert: Tsunami Warning**\n')).toBe(1);
    expect(text).toContain(
      'ℹ️ **Every message that NWS sent for this location is marked Test (1 message).** *It is listed below. This is not an all-clear.*'
    );
    expect(text).not.toContain('🚨');
    expect(text).not.toContain('✅');

    const both = await summary([TSUNAMI_TEST, TORNADO]);
    expect(both.startsWith(`${TORNADO_BANNER}# Weather Summary`)).toBe(true);
    expect(both).not.toContain(FIRST_LINE);
    expect(both).toContain('ℹ️ **TEST, not a real alert: Tsunami Warning**\n');
  });

  it('a failed forecast carries the notice on its error', async () => {
    let caught: unknown;
    try {
      await handleGetForecast({ ...POINT }, noaaFake([TSUNAMI_TEST], true), none, store, none, ncei, undefined, true);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(criticalAlertBannerFromError(caught)).toBe(NOTICE);
  });
});
