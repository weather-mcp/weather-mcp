/**
 * `WEATHER_TIME_FORMAT=24h` on the times of get_marine_conditions and of the US gauges in get_river_conditions
 * (code review 2026-12-31). These tools have no clock parameter, so the server's own setting decides. The setting is
 * read when the modules load, so each render imports them anew.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { NearestStation } from '../../src/utils/tides.js';
import type { NearestBuoy } from '../../src/utils/buoyObs.js';
import type { NearestImosBuoy } from '../../src/utils/imosBuoys.js';

const NOW = Date.parse('2026-12-12T21:10:00Z');
/** 9:05 PM, or 21:05. */
const READ_AT = Date.parse('2026-12-12T21:05:00Z');
const HOUR = 3_600_000;
const STATION: NearestStation = {
  station: { id: '1', name: 'Pier', lat: 40, lng: -70, greatlakes: false },
  distanceKm: 1,
  bearing: 0
};

const RENDERS: Record<string, () => Promise<string>> = {
  'tide predictions': async () => (await import('../../src/utils/tides.js'))
    .formatTideLines(STATION, [{ timeMs: READ_AT, feet: 1, kind: 'H' }], NOW - HOUR, 'UTC'),
  'water level': async () => (await import('../../src/utils/tides.js'))
    .formatWaterLevelLines(STATION, [{ timeMs: READ_AT, feet: 1 }], 'MLLW', NOW, 'UTC'),
  'water temperature': async () => (await import('../../src/utils/coopsWaterTemp.js'))
    .formatWaterTempLines(STATION, { timeMs: READ_AT, celsius: 20, flags: '0,0,0' }, NOW, 'UTC'),
  'NDBC buoy': async () => (await import('../../src/utils/buoyObs.js'))
    .formatBuoyLines({ row: { id: 'T1', lat: 40, lon: -70, timeMs: READ_AT, wvht: 1 }, distanceKm: 1, bearing: 0 } as NearestBuoy, NOW, 'UTC'),
  'Australian buoy': async () => (await import('../../src/utils/imosBuoys.js')).formatImosBuoyBlock(
    { row: { institution: 'Op', site: 'Site', lat: -30, lon: 135, timeMs: READ_AT, heightM: 1 }, distanceKm: 1, bearing: 0, ageMs: NOW - READ_AT, stale: false } as NearestImosBuoy,
    'UTC'
  ),
  'rip current issue time': async () => (await import('../../src/utils/surfZoneForecast.js')).formatRipCurrentBlock(
    { zone: 'FLZ173', officeName: 'Miami', issuedAt: '2026-12-12T21:05:00+00:00', timeZone: 'UTC', headlines: [], days: [] },
    'MFL'
  ),
  'marine model time': async () => {
    const { handleGetMarineConditions } = await import('../../src/handlers/marineConditionsHandler.js');
    const result = await handleGetMarineConditions(
      { latitude: 30, longitude: -60 },
      { getStations: async () => ({ features: [] }) } as never,
      { getMarine: async () => ({ timezone: 'UTC', utc_offset_seconds: 0, current: { time: '2026-12-12T21:05', wave_height: 1 } }) } as never,
      {} as never,
      {} as never
    );
    return result.content[0].text;
  },
  'NOAA marine time': async () => {
    const { handleGetMarineConditions } = await import('../../src/handlers/marineConditionsHandler.js');
    const wave = { uom: 'wmoUnit:m', values: [{ validTime: '2026-12-12T18:00:00+00:00/PT12H', value: 1 }] };
    const result = await handleGetMarineConditions(
      { latitude: 43, longitude: -87 },
      {
        getStations: async () => ({ features: [{ properties: { timeZone: 'UTC' } }] }),
        getGridpointDataByCoordinates: async () => ({ properties: { updateTime: '2026-12-12T21:05:00+00:00', waveHeight: wave } }),
        getPointData: async () => ({ properties: { type: 'marine' } })
      } as never,
      {} as never,
      {} as never,
      {} as never
    );
    return result.content[0].text;
  },
  'US river gauge': async () => {
    const { handleGetRiverConditions } = await import('../../src/handlers/riverConditionsHandler.js');
    const status = { primary: 4.2, secondary: 0.05, validTime: '2026-12-12T21:05:00Z', primaryUnit: 'ft', secondaryUnit: 'kcfs', floodCategory: 'no_flooding' };
    const gauge = {
      lid: 'G1', name: 'Gauge', latitude: 42.37, longitude: -71.06, state: { abbreviation: 'MA', name: 'M' }, status: { observed: status, forecast: status }
    };
    const result = await handleGetRiverConditions(
      { latitude: 42.36, longitude: -71.06, radius: 100, source: 'noaa' },
      {
        getNWPSGaugesInBoundingBox: async () => [gauge],
        getNWPSGauge: async () => ({}),
        getNWPSStageFlow: async () => ({})
      } as never,
      {} as never,
      {} as never
    );
    return result.content[0].text;
  }
};

async function renderWith(format: '12h' | '24h', render: () => Promise<string>): Promise<string> {
  vi.stubEnv('WEATHER_TIME_FORMAT', format);
  vi.resetModules();
  return (await render()).replace(/[\u202F\u00A0]/g, ' ');
}

const TWELVE = /\b(\d{1,2}):(\d{2}) ([AP])M\b/g;
const as24 = (text: string): string => text.replace(TWELVE, (_, h: string, m: string, half: string) =>
  `${String((Number(h) % 12) + (half === 'P' ? 12 : 0)).padStart(2, '0')}:${m}`);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }).setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('the 24-hour setting of the server', () => {
  it.each(Object.entries(RENDERS))('%s: only the form of the clock changes', async (_name, render) => {
    const twelve = await renderWith('12h', render);
    expect(twelve.match(TWELVE)?.length ?? 0).toBeGreaterThan(0);
    const day = await renderWith('24h', render);
    expect(day).not.toMatch(TWELVE);
    expect(day).toBe(as24(twelve));
  });

  it('names both ends of a modelled tide window, midnight as 00:00', async () => {
    const start = Date.parse('2026-12-12T20:00:00Z');
    const heights = [0, 0.3, 0.6, 1, 0.6, 0.3, 0, -0.3, -0.6, -1, -0.6, -0.3, 0];
    const render = async (): Promise<string> => (await import('../../src/utils/modelledTide.js')).formatModelledSection(
      { tide: { stamps: heights.map((_, i) => start + i * HOUR), heights }, suppressTideList: false }, start + 60_000, 'UTC'
    );
    expect(await renderWith('12h', render)).toContain('- High: Sat Dec 12, between 11:00 PM and 12:00 AM UTC');
    expect(await renderWith('24h', render)).toContain('- High: Sat Dec 12, between 23:00 and 00:00 UTC');
  });
});
