/**
 * A MeteoAlarm warning whose `status` cannot be read is not shown and is counted, with and without an
 * identifier, for as long as it would be in force (plan-cap-expiry-reading, D2, D4, D7, D8).
 *
 * Every row runs the real `MeteoAlarmService` on a stubbed feed body (G159), cache on (G21), with a
 * fake `Date`. The expected lines are written out whole.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

// CacheConfig reads this at import (G21).
const { savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  return { savedCacheEnabled: saved };
});

afterAll(() => {
  if (savedCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = savedCacheEnabled;
});

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import { logger } from '../../src/utils/logger.js';

const NOW = new Date('2026-12-24T12:00:00Z');
const DAMAGED = 'Actu\uFFFDl';
const SENDER = 'https://www.example.org/';
const SENT = '2026-12-24T09:00:00+01:00';
const LATER = '2026-12-25T00:00:00+00:00';
const YELLOW = '2; yellow; Moderate';
const GREEN = '1; green; Minor';

const COUNT_1 = '⚠️ *1 entry in the MeteoAlarm feed could not be read and is not shown — this is not an all-clear.*';
const INFO_DE = 'ℹ️ **No active weather alert for Germany among the entries that could be read.**';
const INFO_GB =
  'ℹ️ **No active MeteoAlarm weather warning for United Kingdom among the entries that could be read.**\n' +
  '*Flood warnings are reported separately, in the Environment Agency section below.*';
const ALL_CLEAR = '✅ **No active weather alerts for Germany.**';

interface Fields {
  identifier?: string;
  msgType?: string;
  expires?: string;
  level?: string;
  responseType?: string[];
  names?: string;
  sent?: string;
}

const ABSENT = Symbol('absent');

function entry(status: unknown, fields: Fields = {}): Record<string, unknown> {
  const { identifier, msgType = 'Alert', expires = LATER, level = YELLOW, responseType, names, sent = SENT } = fields;
  return {
    ...(identifier !== undefined ? { identifier } : {}),
    sender: SENDER,
    sent,
    ...(status === ABSENT ? {} : { status }),
    msgType,
    ...(names !== undefined ? { references: `${SENDER},${names},${SENT}` } : {}),
    info: [{
      language: 'en',
      event: `Storm ${identifier ?? 'unnamed'}`,
      severity: 'Moderate',
      expires,
      ...(responseType ? { responseType } : {}),
      area: [{ areaDesc: 'Bavaria' }],
      parameter: [{ valueName: 'awareness_level', value: level }]
    }]
  };
}

function serviceWith(alerts: unknown[]): MeteoAlarmService {
  const service = new MeteoAlarmService();
  vi.spyOn(service as unknown as { makeRequest: (url: string) => Promise<unknown> }, 'makeRequest')
    .mockResolvedValue({ warnings: alerts.map((alert, i) => ({ alert, uuid: `u-${i}` })) });
  return service;
}

const nominatim = {
  reverseCountry: async (): Promise<string | null> => {
    throw new Error('reverse lookup reached');
  }
} satisfies Pick<NominatimService, 'reverseCountry'>;

async function render(service: MeteoAlarmService, country: 'de' | 'gb' = 'de'): Promise<string> {
  const point = country === 'gb' ? { latitude: 51.638, longitude: -2.159 } : { latitude: 52.52, longitude: 13.405 };
  const result = await handleGetAlerts(
    point,
    {} as unknown as NOAAService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    service,
    undefined,
    nominatim,
    undefined,
    undefined,
    undefined,
    country,
    country === 'gb' ? { getFloodWarnings: async () => ({ items: [], unreadable: 0 }) } : undefined
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0].text;
}

async function summary(service: MeteoAlarmService): Promise<string> {
  const berlin = {
    name: 'Berlin, Germany',
    latitude: 52.52,
    longitude: 13.405,
    country_code: 'DE',
    saved_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z'
  };
  const result = await handleGetWeatherSummary(
    { location_name: 'berlin', include: ['alerts'] },
    {} as unknown as NOAAService,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    { get: () => berlin, getAll: () => ({ berlin }) } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    service,
    undefined,
    nominatim as unknown as NominatimService
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0].text;
}

let warnSpy: MockInstance<typeof logger.warn>;
/** Every level of the logger, so that no call can carry a word past the test (G123). */
let logSpies: Array<{ mock: { calls: unknown[][] } }>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  logSpies = [
    warnSpy,
    vi.spyOn(logger, 'info').mockImplementation(() => undefined),
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined),
    vi.spyOn(logger, 'error').mockImplementation(() => undefined)
  ];
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const BAD: Array<[string, unknown]> = [
  ['a damaged letter', DAMAGED],
  ['lower case', 'actual'],
  ['empty', ''],
  ['a space', ' '],
  ['null', null],
  ['a list', ['Actual']],
  ['an object', {}],
  ['zero', 0]
];

describe.each(BAD)('a MeteoAlarm status that cannot be read: %s', (_name, status) => {
  it.each([['with', 'A'], ['without', undefined]])('%s an identifier: the count, and no all-clear', async (_w, identifier) => {
    const alerts = [entry(status, { identifier })];
    expect(await serviceWith(alerts).getWarnings('de')).toMatchObject({ length: 0, unreadableCount: 1 });
    const text = await render(serviceWith(alerts));
    expect(text).toContain(`${COUNT_1}\n\n${INFO_DE}\n`);
    expect(text).not.toContain('✅');
    expect(text).not.toContain('Storm');
  });
});

describe('the count of an unreadable MeteoAlarm status', () => {
  it('Great Britain has its own headline', async () => {
    const text = await render(serviceWith([entry(DAMAGED, { identifier: 'A' })]), 'gb');
    expect(text).toContain(`${COUNT_1}\n\n${INFO_GB}`);
    expect(text).not.toContain('✅ **No active MeteoAlarm');
  });

  it('the summary says the same', async () => {
    const text = await summary(serviceWith([entry(DAMAGED, { identifier: 'A' })]));
    expect(text).toContain(COUNT_1);
    expect(text).toContain(INFO_DE);
    expect(text).not.toContain('✅');
  });

  it('beside a warning in force: that one prints, and the count', async () => {
    const text = await render(serviceWith([entry(DAMAGED, { identifier: 'A' }), entry('Actual', { identifier: 'B' })]));
    expect(text).toContain(COUNT_1);
    expect(text).toContain('⚠️ **1 active warning for Germany**');
    expect(text).toContain('Storm B');
    expect(text).not.toContain('Storm A');
  });

  it.each<[string, Record<string, unknown>[]]>([
    ['a green entry', [entry(DAMAGED, { identifier: 'A', level: GREEN })]],
    ['an AllClear entry', [entry(DAMAGED, { identifier: 'A', responseType: ['AllClear'], names: 'B', sent: LATER, expires: LATER })]],
    ['an ended warning', [entry(DAMAGED, { identifier: 'A', expires: '2026-12-24T11:00:00+00:00' })]],
    ['a warning that a readable Cancel ends', [
      entry(DAMAGED, { identifier: 'A' }),
      entry('Actual', { identifier: 'C', msgType: 'Cancel', names: 'A' })
    ]],
    ['a readable test with no identifier', [entry('Test')]]
  ])('%s keeps the ✅ and is not mentioned', async (_name, alerts) => {
    const text = await render(serviceWith(alerts));
    expect(text).toContain(ALL_CLEAR);
    expect(text).not.toContain('not listed');
    expect(text).not.toContain('could not be read');
  });

  it('is the same on a cached read, adds to the parse-time count, and ends at the expiry', async () => {
    const service = serviceWith([
      entry(DAMAGED, { identifier: 'A', expires: '2026-12-24T12:04:00Z' }),
      entry('Actual', { identifier: undefined })
    ]);
    const counts: Array<number | undefined> = [];
    for (const minute of [0, 1, 3, 4]) {
      vi.setSystemTime(NOW.getTime() + minute * 60_000);
      counts.push((await service.getWarnings('de')).unreadableCount);
    }
    expect(counts).toEqual([2, 2, 2, 1]);
    expect((service as unknown as { makeRequest: MockInstance }).makeRequest).toHaveBeenCalledTimes(1);
  });

  it.each([['null first', [null, ABSENT]], ['absent first', [ABSENT, null]]])(
    'a copy with status null does not hide the copy with none: %s',
    async (_name, statuses) => {
      const list = await serviceWith(statuses.map(status => entry(status, { identifier: 'A' }))).getWarnings('de');
      expect(list.map(warning => warning.identifier)).toEqual(['A']);
      expect(list.unreadableCount).toBe(1);
    }
  );

  it('logs a count and a fixed reason, never the word (G123)', async () => {
    const service = serviceWith([entry('Sentinel-7731', { identifier: 'A' })]);
    const text = (await render(service)) + (await render(service));
    const expected = [
      'MeteoAlarm warnings with an unreadable status not shown',
      { country: 'de', count: 1, reason: 'unreadable-status', securityEvent: true }
    ];
    expect(warnSpy.mock.calls).toEqual([expected, expected]);
    expect(text).not.toContain('Sentinel');
    expect(JSON.stringify(logSpies.map(spy => spy.mock.calls))).not.toContain('Sentinel');
  });
});
