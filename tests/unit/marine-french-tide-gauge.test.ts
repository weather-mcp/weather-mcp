/**
 * The French tide gauge part of `get_marine_conditions`: its routing, its failures and its place in the observed
 * section, and the dispatch that supplies it.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'false';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'marine-french-tide-gauge-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  appendObservedSection,
  fetchObservedWaterData,
  type TideGaugeRequest,
} from '../../src/handlers/observedWaterSection.js';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { CoopsService } from '../../src/services/coops.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NdbcService } from '../../src/services/ndbc.js';
import { NOAAService } from '../../src/services/noaa.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { ShomService } from '../../src/services/shom.js';
import type { OpenMeteoMarineResponse } from '../../src/types/openmeteo.js';
import { logger } from '../../src/utils/logger.js';
import { parseShomGauges, parseShomReadings } from '../../src/utils/shomTideGauges.js';

const NOW = Date.parse('2027-01-01T07:33:00Z');
const fixture = (name: string): string => readFileSync(new URL(`../fixtures/shom/${name}`, import.meta.url), 'utf8');
const GAUGES = parseShomGauges(JSON.parse(fixture('tidegauges.json'))).gauges;
const BREST_READINGS = parseShomReadings(fixture('brest.txt'), NOW);
const SILENT = { ...parseShomReadings(fixture('no-rows.txt'), NOW) };

const BREST = { lat: 48.39, lon: -4.486 };
const PARIS = { lat: 48.8566, lon: 2.3522 };
const BOSTON = { lat: 42.3584, lon: -71.0598 };

const OLD_TEXT = [
  '## 🌊 Observed Water Levels, Tides and Buoys',
  '*Observed and preliminary data from NOAA CO-OPS and NDBC — not for navigation.*',
  '',
  'No NOAA tide or water-level station lies within 25 km of this point, and no reporting NDBC buoy within 50 km. Observed water levels and buoys are US-centred (NOAA CO-OPS, NDBC).',
].join('\n');

const noaa = {
  coops: {
    getTideStations: async () => ({ stations: [], trimmed: false }),
    getWaterLevelStations: async () => ({ stations: [], trimmed: false }),
    getTidePredictions: async () => ({ kind: 'no-data' as const }),
    getLatestWaterLevel: async () => ({ kind: 'no-data' as const }),
  },
  ndbc: { getLatestObservations: async () => ({ rows: [], trimmed: false }) },
};

interface Stub {
  request: TideGaugeRequest;
  getGauges: Mock<ShomService['getGauges']>;
  getReadings: Mock<ShomService['getReadings']>;
  lookupCountry: Mock<TideGaugeRequest['lookupCountry']>;
}

function stub(knownCountry: string | undefined, found: string | null = 'fr'): Stub {
  const getGauges = vi.fn<ShomService['getGauges']>(async () => GAUGES);
  const getReadings = vi.fn<ShomService['getReadings']>(async () => BREST_READINGS);
  const lookupCountry = vi.fn<TideGaugeRequest['lookupCountry']>(async () => ({ countryCode: found, lookupFailed: false }));
  return { request: { source: { getGauges, getReadings }, knownCountry, lookupCountry }, getGauges, getReadings, lookupCountry };
}

async function section(at: { lat: number; lon: number }, request: TideGaugeRequest | undefined): Promise<string> {
  const pending = fetchObservedWaterData(at.lat, at.lon, noaa.coops, noaa.ndbc, NOW, undefined, undefined, request);
  return (await appendObservedSection('R', pending, 'Europe/Paris')).replace(/\u202f/g, ' ').slice(2);
}

describe('the French tide gauge part', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
  });
  afterEach(() => vi.restoreAllMocks());

  it('shows the level at Brest below the NOAA line, which drops its US sentence', async () => {
    const s = stub('fr');
    const text = await section(BREST, s.request);
    expect(text).toContain(
      [
        '## 🌊 Observed Water Levels, Tides and Buoys',
        '*Observed and preliminary data from NOAA CO-OPS, NOAA NDBC and French tide gauges (Shom, REFMAR) — not for navigation.*',
        '',
        'No NOAA tide or water-level station lies within 25 km of this point, and no reporting NDBC buoy within 50 km.',
        '',
        '### Sea level now (French tide gauge)',
        '- **Gauge:** BREST, 1.0 km (0.6 mi) SW of this point',
        '- **Operator:** Shom, Marine nationale',
        '- **Sea level:** 4.62 m (15.2 ft) above chart zero',
      ].join('\n')
    );
    expect(text).toContain('- **Observed:** Jan 1, 2027, 8:29 AM GMT+1 (4 minutes ago)');
    expect(text).not.toContain('US-centred');
    expect(s.getReadings.mock.calls.map(([id]) => id)).toEqual(['3']);
    expect(s.lookupCountry).not.toHaveBeenCalled();
  });

  it('asks for the country only when a gauge is in reach, and before any gauge', async () => {
    const french = stub(undefined);
    expect(await section(BREST, french.request)).toContain('BREST');
    expect(french.lookupCountry).toHaveBeenCalledTimes(1);

    const inland = stub(undefined);
    expect(await section(PARIS, inland.request)).toBe(OLD_TEXT);
    expect(inland.lookupCountry).not.toHaveBeenCalled();

    for (const found of ['gb', null]) {
      const other = stub(undefined, found);
      expect(await section(BREST, other.request)).toBe(OLD_TEXT);
      expect(other.getReadings).not.toHaveBeenCalled();
    }
  });

  it('asks nothing for a known other country or a point outside the boxes', async () => {
    for (const [at, code] of [[BREST, 'gb'], [BOSTON, undefined], [BOSTON, 'us']] as const) {
      const s = stub(code);
      expect(await section(at, s.request)).toBe(OLD_TEXT);
      expect(s.getGauges).not.toHaveBeenCalled();
      expect(s.lookupCountry).not.toHaveBeenCalled();
    }
  });

  it('goes on to the next gauge, and is silent when none has a level', async () => {
    const s = stub('fr');
    s.getReadings.mockResolvedValue(SILENT);
    expect(await section(BREST, s.request)).toBe(OLD_TEXT);
    expect(s.getReadings.mock.calls.map(([id]) => id)).toEqual(['3', '152']);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each<[string, typeof SILENT]>([
    ['has an unknown zero', { ...BREST_READINGS, chartZero: false }],
    ['stands still', { ...parseShomReadings(fixture('cancale-stuck.txt'), NOW), station: 'BREST' }],
    ['jumps', parseShomReadings(fixture('brest.txt').replace(';4.6199;', ';9.85;'), NOW)],
  ])('shows the second gauge when the first %s, and asks no third', async (_name, first) => {
    const s = stub('fr');
    const third = { ...(GAUGES.find((g) => g.id === '152') as (typeof GAUGES)[number]), id: '999', name: 'THIRD', longitude: -4.79 };
    s.getGauges.mockResolvedValue([...GAUGES, third]);
    s.getReadings.mockImplementation(async (id) => (id === '3' ? first : { ...BREST_READINGS, station: 'LE_CONQUET' }));
    const text = await section(BREST, s.request);
    expect(text).toContain('- **Gauge:** LE CONQUET, 22.0 km (13.7 mi) W of this point');
    expect(text).toContain('- **Sea level:** 4.62 m (15.2 ft) above chart zero');
    expect(text).toMatch(/\*Source: .*RONIM.*\(Shom; Licence Ouverte 2\.0\)\*/);
    expect(s.getReadings.mock.calls.map(([id]) => id)).toEqual(['3', '152']);
  });

  it('asks the next gauge after a file that cannot be used, and states the failure only when none has a level', async () => {
    const unusable = new Error('Shom tide gauge service returned an unusable response');
    const s = stub('fr');
    s.getReadings.mockRejectedValueOnce(unusable).mockResolvedValue({ ...BREST_READINGS, station: 'LE_CONQUET' });
    const text = await section(BREST, s.request);
    expect(text).toContain('- **Gauge:** LE CONQUET, 22.0 km (13.7 mi) W of this point');
    expect(text).not.toContain('could not be retrieved');

    const silent = stub('fr');
    silent.getReadings.mockRejectedValueOnce(unusable).mockResolvedValue(SILENT);
    expect(await section(BREST, silent.request)).toContain('French tide gauge readings could not be retrieved.');
    expect(silent.getReadings).toHaveBeenCalledTimes(2);
  });

  it('states a failed reading, and is silent about a failed list', async () => {
    const reading = stub('fr');
    reading.getReadings.mockRejectedValue(new Error('x'));
    const text = await section(BREST, reading.request);
    expect(text).toContain('### Sea level now (French tide gauge)\nFrench tide gauge readings could not be retrieved.');
    expect(reading.getReadings).toHaveBeenCalledTimes(1);

    const list = stub('fr');
    list.getGauges.mockRejectedValue(new Error('x'));
    expect(await section(BREST, list.request)).toBe(OLD_TEXT);
    expect(warn.mock.calls).toEqual(
      Array.from({ length: 2 }, () => ['Observed water section part failed', { part: 'tideGaugeFr', securityEvent: false }])
    );
  });

  it('starts no step after 12 seconds, also when the timer could not fire', async () => {
    let clock = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const at = async (readingEndsAt: number): Promise<{ text: string; asked: string[] }> => {
      clock = 0;
      const s = stub('fr');
      s.getReadings.mockImplementation(async (id) => {
        if (id === '3') clock = readingEndsAt;
        return SILENT;
      });
      return { text: await section(BREST, s.request), asked: s.getReadings.mock.calls.map(([id]) => id) };
    };
    expect(await at(11_999)).toEqual({ text: OLD_TEXT, asked: ['3', '152'] });
    const late = await at(12_000);
    expect(late.asked).toEqual(['3']);
    expect(late.text).toContain('French tide gauge readings could not be retrieved.');

    clock = 0;
    const list = stub(undefined);
    list.getGauges.mockImplementation(async () => {
      clock = 12_000;
      return GAUGES;
    });
    expect(await section(BREST, list.request)).toBe(OLD_TEXT);
    expect(list.lookupCountry).not.toHaveBeenCalled();
    expect(list.getReadings).not.toHaveBeenCalled();
  });

  it('hands the service what is left of the 12 seconds', async () => {
    vi.spyOn(performance, 'now').mockReturnValue(0);
    const s = stub('fr');
    const left: Array<number | undefined> = [];
    s.getGauges.mockImplementation(async (remainingMs) => {
      left.push(remainingMs?.());
      return GAUGES;
    });
    s.getReadings.mockImplementation(async (_id, remainingMs) => {
      left.push(remainingMs?.());
      return BREST_READINGS;
    });
    await section(BREST, s.request);
    expect(left).toEqual([12_000, 12_000]);
  });

  it('without the source the section is as before', async () => {
    expect(await section(BREST, undefined)).toBe(OLD_TEXT);
  });
});

describe('the clock of the answer', () => {
  const LAST_ROW = Date.parse('2027-01-01T07:29:00Z');
  const THREE_HOURS = 10_800_000;
  const MARINE = {
    utc_offset_seconds: 3600,
    timezone: 'Europe/Paris',
    current: { time: '2027-01-01T08:29', interval: 3600, wave_height: 1.4 },
  };
  afterEach(() => vi.restoreAllMocks());

  /** The whole tool; the model report, or the modelled section, arrives `lateMs` after the gauge was read. */
  async function report(
    at: { lat: number; lon: number },
    readAtMs: number,
    lateMs: number,
    late: 'report' | 'modelled' = 'report',
    name = 'BREST'
  ): Promise<string> {
    let now = readAtMs;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const pass = async (part: string): Promise<void> => {
      await new Promise((resolve) => setImmediate(resolve));
      if (part === late) now += lateMs;
    };
    const s = stub('fr');
    s.getReadings.mockResolvedValue({ ...BREST_READINGS, station: name });
    const meteo = {
      getMarine: async () => {
        await pass('report');
        return { latitude: at.lat, longitude: at.lon, ...MARINE };
      },
    } as unknown as OpenMeteoService;
    const seaLevel = {
      getSeaLevelAndTemperature: async () => {
        await pass('report');
        await pass('modelled');
        return {};
      },
    };
    const result = await handleGetMarineConditions(
      { latitude: at.lat, longitude: at.lon },
      { getStations: async () => ({ features: [] }) } as unknown as NOAAService,
      meteo,
      undefined as never,
      undefined as never,
      noaa.coops as unknown as CoopsService,
      noaa.ndbc as unknown as NdbcService,
      late === 'modelled' ? seaLevel : undefined,
      undefined,
      undefined,
      undefined,
      s.request.source,
      { reverseCountry: async () => 'fr' } as unknown as NominatimService
    );
    return (result.content[0]?.text ?? '').replace(/\u202f/g, ' ');
  }

  it.each(['report', 'modelled'] as const)('judges and ages the level after the last wait (%s)', async (late) => {
    const inTime = await report(BREST, LAST_ROW + THREE_HOURS - 2_000, 2_000, late);
    expect(inTime).toContain('- **Observed:** Jan 1, 2027, 8:29 AM GMT+1 (3 hours ago)');
    const expired = await report(BREST, LAST_ROW + THREE_HOURS - 2_000, 2_001, late);
    expect(expired).toContain(OLD_TEXT);
    expect(expired).not.toContain('French');
    expect(await report(BREST, NOW, 120_000, late)).toContain('(6 minutes ago)');
  });

  it('prints the time in the zone of the report, not in that of the coordinates', async () => {
    // North of Cherbourg the coordinates alone give the zone of Guernsey.
    const text = await report({ lat: 49.688447, lon: -1.635508 }, NOW, 0, 'report', 'CHERBOURG');
    expect(text).toContain('**Timezone:** Europe/Paris');
    expect(text).toContain('**Modelled Values For:** Jan 1, 2027, 8:29 AM');
    expect(text).toContain('- **Observed:** Jan 1, 2027, 8:29 AM GMT+1 (4 minutes ago)');
  });
});

describe('the dispatch', () => {
  it('hands the Shom service to the tool for a saved French place, with no country lookup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'weather-mcp-french-gauge-'));
    const file = join(dir, 'locations.json');
    const place = { name: 'Brest, France', latitude: BREST.lat, longitude: BREST.lon, country_code: 'fr', saved_at: '2027-01-01T00:00:00.000Z' };
    writeFileSync(file, JSON.stringify({ brest: place }));
    vi.spyOn(Date, 'now').mockReturnValue(NOW);
    vi.spyOn(NOAAService.prototype, 'getStations').mockRejectedValue(new Error('not US'));
    vi.spyOn(CoopsService.prototype, 'getTideStations').mockResolvedValue({ stations: [], trimmed: false });
    vi.spyOn(CoopsService.prototype, 'getWaterLevelStations').mockResolvedValue({ stations: [], trimmed: false });
    vi.spyOn(CoopsService.prototype, 'getWaterTempStations').mockResolvedValue({ stations: [], trimmed: false });
    vi.spyOn(NdbcService.prototype, 'getLatestObservations').mockResolvedValue({ rows: [], trimmed: false });
    vi.spyOn(OpenMeteoService.prototype, 'getSeaLevelAndTemperature').mockResolvedValue({});
    vi.spyOn(OpenMeteoService.prototype, 'getMarine').mockResolvedValue({
      latitude: BREST.lat,
      longitude: BREST.lon,
      utc_offset_seconds: 3600,
      timezone: 'Europe/Paris',
      current: { time: '2027-01-01T08:00', interval: 3600, wave_height: 1.4, wave_direction: 160, wave_period: 9 },
    } as OpenMeteoMarineResponse);
    const lookup = vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('fr');
    vi.spyOn(ShomService.prototype, 'getGauges').mockResolvedValue(GAUGES);
    vi.spyOn(ShomService.prototype, 'getReadings').mockResolvedValue(BREST_READINGS);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: new LocationStore(file) }).connect(serverTransport);
    const client = new Client({ name: 'french-gauge-test', version: '0.0.0' });
    await client.connect(clientTransport);
    try {
      const ask = async (place: Record<string, unknown>): Promise<string> => {
        const result = await client.callTool({ name: 'get_marine_conditions', arguments: place });
        return (result.content as Array<{ text: string }>)[0]?.text ?? '';
      };
      expect(await ask({ location_name: 'brest' })).toContain('**Sea level:** 4.62 m (15.2 ft) above chart zero');
      expect(lookup).not.toHaveBeenCalled();
      expect(await ask({ latitude: BREST.lat, longitude: BREST.lon })).toContain('**Sea level:** 4.62 m');
      expect(lookup).toHaveBeenCalledTimes(1);
    } finally {
      await client.close();
      vi.restoreAllMocks();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
