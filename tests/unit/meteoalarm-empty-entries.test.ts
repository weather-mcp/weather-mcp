/**
 * MeteoAlarm entries with nothing in them (plan-alert-damaged-input T2): no `alert`, or an `alert` with no
 * `info`. Nothing says that such an entry held no warning, so it is counted, and an empty list beside it
 * gives no ✅. A cancellation and a message marked as not real are not counted.
 *
 * The real service on a stubbed feed body, a new one for each body (G166). The same document in the short
 * list of the Netherlands is locked in `meteoalarm-atom-source.test.ts` ("no info": count 1, not 2).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const VIENNA = { latitude: 48.2082, longitude: 16.3738 };
const ONE = '⚠️ *1 entry in the MeteoAlarm feed could not be read and is not shown — this is not an all-clear.*\n\n';
const NONE_READ = 'ℹ️ **No active weather alert for Austria among the entries that could be read.**\n\n';

const envelope = { sender: 'https://www.zamg.ac.at/', sent: '2026-12-26T09:00:00+01:00', status: 'Actual', msgType: 'Alert' };
const WARNING = {
  ...envelope,
  identifier: 'OLD',
  info: [
    {
      language: 'en',
      event: 'Orange wind warning',
      severity: 'Severe',
      expires: '2026-12-27T12:00:00Z',
      area: [{ areaDesc: 'Wien' }]
    }
  ]
};
const NAMES_OLD = { references: `${envelope.sender},OLD,${envelope.sent}` };

/** An entry with this alert; `undefined` leaves the alert out. */
const entry = (alert?: Record<string, unknown>): Record<string, unknown> => ({ uuid: 'u', ...(alert ? { alert } : {}) });
const empty = (over: Record<string, unknown> = {}): Record<string, unknown> => entry({ ...envelope, ...over });

const FORMS: Array<[string, Record<string, unknown>]> = [
  ['no alert', entry()],
  ['an identifier and no info', empty({ identifier: 'A' })],
  ['an identifier and an empty info', empty({ identifier: 'A', info: [] })],
  ['neither identifier nor info', empty()],
  ['no identifier and an empty info', empty({ info: [] })]
];

function serviceWith(...warnings: unknown[]) {
  const service = new MeteoAlarmService();
  const request = vi
    .spyOn(service as unknown as { makeRequest: (url: string) => Promise<unknown> }, 'makeRequest')
    .mockResolvedValue({ warnings });
  return { service, request };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:00:00Z') });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the count', () => {
  const read = async (...warnings: unknown[]) => {
    const list = await serviceWith(...warnings).service.getWarnings('at');
    return { ids: list.map(warning => warning.identifier), count: list.unreadableCount };
  };

  it.each(FORMS)('%s: no record, counted once', async (_name, form) => {
    expect(await read(form)).toEqual({ ids: [], count: 1 });
  });

  it('all of them in one feed: five', async () => {
    expect(await read(...FORMS.map(([, form]) => form))).toEqual({ ids: [], count: 5 });
  });

  it.each(['Test', 'Exercise', 'System', 'Draft'].flatMap(status => [
    { status, identifier: 'A' },
    { status, identifier: undefined }
  ]))('a message marked $status (identifier $identifier) is not counted', async over => {
    expect(await read(empty(over))).toEqual({ ids: [], count: undefined });
  });

  it.each([undefined, null, 7, 'Actua'])('a status of %j is counted', async status => {
    expect(await read(empty({ identifier: 'A', status }))).toEqual({ ids: [], count: 1 });
  });

  it('a cancellation with references ends the warning and is not counted', async () => {
    const cancel = empty({ identifier: 'C', msgType: 'Cancel', ...NAMES_OLD });
    expect(await read(entry(WARNING), cancel)).toEqual({ ids: [], count: undefined });
  });

  it.each([
    ['no references', { identifier: 'C', msgType: 'Cancel' }],
    ['no identifier', { msgType: 'Cancel', ...NAMES_OLD }]
  ])('a cancellation with %s ends nothing and is not counted', async (_name, over) => {
    expect(await read(entry(WARNING), empty(over))).toEqual({ ids: ['OLD'], count: undefined });
  });

  it('an update with no info leaves the old warning and is counted', async () => {
    const update = empty({ identifier: 'N', msgType: 'Update', ...NAMES_OLD });
    expect(await read(entry(WARNING), update)).toEqual({ ids: ['OLD'], count: 1 });
  });

  it('is the same on a second read, from one request', async () => {
    const { service, request } = serviceWith(entry(WARNING), entry());
    for (let i = 0; i < 2; i++) {
      const list = await service.getWarnings('at');
      expect(list.map(warning => warning.identifier)).toEqual(['OLD']);
      expect(list.unreadableCount).toBe(1);
    }
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('the answer', () => {
  it.each(FORMS)('get_alerts, %s: the line and ℹ️, no ✅', async (_name, form) => {
    const result = await handleGetAlerts(
      VIENNA,
      {} as unknown as NOAAService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService,
      serviceWith(form).service,
      undefined,
      nominatimAnswering('at')
    );
    const text = result.content.map(block => block.text).join('');
    expect(text).toContain(ONE + NONE_READ);
    expect(text).not.toContain('✅');
    expect('isError' in result).toBe(false);
  });

  it('get_weather_summary: the same', async () => {
    const result = await handleGetWeatherSummary(
      { ...VIENNA, include: ['alerts'] },
      {} as unknown as NOAAService,
      {} as never,
      {} as never,
      { get: () => undefined } as unknown as LocationStore,
      {} as unknown as GeocodingService,
      serviceWith(empty({ identifier: 'A' })).service,
      undefined,
      nominatimAnswering('at')
    );
    expect(result.content[0].text).toContain(ONE + NONE_READ);
    expect(result.content[0].text).not.toContain('✅');
  });
});
