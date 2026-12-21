/**
 * The EFFIS fire danger section inside `get_wildfire_info`.
 *
 * It is appended after a successful FIRMS answer only. These rows compare the 7-argument call with
 * the 6-argument call, so the FIRMS text is locked as an exact prefix, and they pin when no EFFIS
 * request starts. The last row goes through the real MCP dispatch. The section's own content rules
 * are in fire-danger-section.test.ts.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Pinned before the static imports below evaluate (GOTCHAS G61). The cache is off because
// clearServiceCaches() clears only NOAA and Open-Meteo (G158).
vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'all';
  process.env.CACHE_ENABLED = 'false';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'wildfire-effis-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { EffisService } from '../../src/services/effis.js';
import { FIRMSService } from '../../src/services/firms.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { NominatimService } from '../../src/services/nominatim.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NIFCService } from '../../src/services/nifc.js';
import type { FIRMSDetection, FIRMSProduct } from '../../src/types/firms.js';
import type { SavedLocation } from '../../src/types/savedLocations.js';
import type { EffisParsed } from '../../src/utils/effisFireDanger.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimAnswering, nominatimFailing } from '../helpers/nominatimFakes.js';

const LISBON = { latitude: 38.72, longitude: -9.14 };
const SACRAMENTO = { latitude: 38.5816, longitude: -121.4944 };
/** Used by the dispatch row only. */
const ATHENS = { latitude: 37.98, longitude: 23.73 };

const NOW = new Date('2026-12-12T12:00:00Z');

/** What every successful EFFIS fake below renders, whole, with the separators the handler adds. */
const APPENDED =
  '\n## Fire Danger Forecast (EFFIS)\n\n' +
  "*Fire Weather Index from the ECMWF forecast for the grid cell (about 8 km), with EFFIS's danger classes. " +
  'It rates how readily a fire would start and spread in the forecast weather. It does not say whether a fire ' +
  "is burning, and EFFIS's answer carries no issue time.*\n\n" +
  '- **Sat Dec 12:** Low (FWI 4.8)\n' +
  '- **Sun Dec 13:** Moderate (FWI 15.7)\n' +
  '- **Mon Dec 14:** High (FWI 30.2)\n\n' +
  '*Source: European Forest Fire Information System (EFFIS), Copernicus Emergency Management Service, ' +
  '© European Union, CC BY 4.0. FWI rounded to one decimal.*\n';

const LOOKUP_FAILED_NOTE =
  '\n*Note: the country lookup service was unavailable, so routing fell back to coordinate checks.*\n';
const NO_DETECTIONS_CAVEAT = 'absence of detections is not an all-clear';

const FWI_BY_DATE: Record<string, number> = { '2026-12-12': 4.8, '2026-12-13': 15.7, '2026-12-14': 30.2 };

async function effisAnswer(_lat: number, _lon: number, date: string): Promise<EffisParsed> {
  const fwi = FWI_BY_DATE[date];
  return fwi === undefined ? { state: 'absent' } : { state: 'value', fwi };
}

function makeEffis(impl: (lat: number, lon: number, date: string) => Promise<EffisParsed> = effisAnswer) {
  const getFireDanger = vi.fn(impl);
  return { service: { getFireDanger } as unknown as EffisService, getFireDanger };
}

function makeNifc() {
  const queryFirePerimeters = vi.fn(async () => ({ features: [] }));
  return { service: { queryFirePerimeters, queryIncidentLocations: async () => ({ features: [] }) } as unknown as NIFCService, queryFirePerimeters };
}

function detectionAt(point: { latitude: number; longitude: number }): FIRMSDetection {
  return {
    ...point,
    frp: 10,
    confidence: 'nominal',
    acquiredAt: new Date().toISOString(),
    daynight: 'N',
    satellite: 'N'
  };
}

type RegionAnswer = { detections: FIRMSDetection[]; lastModified: undefined };

/** Keyless FIRMS. Rows are answered for NOAA-20 only, so counts are not doubled (G167). */
function regionAnswer(product: FIRMSProduct, rows: FIRMSDetection[]): RegionAnswer {
  return { detections: product.id === 'VIIRS_NOAA20_NRT' ? rows : [], lastModified: undefined };
}

function makeFirms(impl: (product: FIRMSProduct) => Promise<RegionAnswer>) {
  const getDetectionsByRegion = vi.fn((_region: string, product: FIRMSProduct) => impl(product));
  const service = { isKeyAvailable: () => false, getDetectionsByRegion } as unknown as FIRMSService;
  return { service, getDetectionsByRegion };
}

const firmsWithFire = () => makeFirms(async (product) => regionAnswer(product, [detectionAt(LISBON)]));
const firmsEmpty = () => makeFirms(async (product) => regionAnswer(product, []));
const firmsDown = () => makeFirms(async () => {
  throw new Error('NASA FIRMS is currently unavailable');
});

const noStore = {} as unknown as LocationStore;
const noGeocoding = {} as unknown as GeocodingService;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('get_wildfire_info: the EFFIS section under a FIRMS answer', () => {
  /** The same call without and with the EFFIS service. */
  async function both(
    args: Record<string, unknown>,
    firms: FIRMSService | undefined,
    nominatim: NominatimService,
    effis: EffisService,
    store: LocationStore = noStore,
    geocoding: GeocodingService = noGeocoding
  ) {
    const nifc = makeNifc().service;
    const without = await handleGetWildfireInfo(args, nifc, store, geocoding, firms, nominatim);
    const withEffis = await handleGetWildfireInfo(args, nifc, store, geocoding, firms, nominatim, effis);
    return { without, withEffis, base: without.content[0].text, text: withEffis.content[0].text };
  }

  it('with clusters: the FIRMS text is an exact prefix and the section follows it', async () => {
    const effis = makeEffis();
    const { base, text, withEffis } = await both(
      LISBON, firmsWithFire().service, nominatimAnswering('pt'), effis.service
    );

    expect(base).toContain('🔥 **1 satellite fire detection in the last 24 h');
    expect(text).toBe(base + APPENDED);
    expect(withEffis).not.toHaveProperty('isError');
    expect(effis.getFireDanger.mock.calls).toEqual([
      [LISBON.latitude, LISBON.longitude, '2026-12-12'],
      [LISBON.latitude, LISBON.longitude, '2026-12-13'],
      [LISBON.latitude, LISBON.longitude, '2026-12-14']
    ]);
  });

  it('with no detections: the not-an-all-clear caveat still comes before the section', async () => {
    const { base, text } = await both(
      LISBON, firmsEmpty().service, nominatimAnswering('pt'), makeEffis().service
    );

    expect(base).toContain(NO_DETECTIONS_CAVEAT);
    expect(text).toBe(base + APPENDED);
  });

  it('after a failed country lookup: FIRMS text, then the section, then the lookup note', async () => {
    const { base, text } = await both(
      LISBON, firmsEmpty().service, nominatimFailing(), makeEffis().service
    );

    expect(base.endsWith(LOOKUP_FAILED_NOTE)).toBe(true);
    const firmsText = base.slice(0, -LOOKUP_FAILED_NOTE.length);
    expect(text).toBe(firmsText + APPENDED + LOOKUP_FAILED_NOTE);
  });

  it('a saved place: the location line is still first', async () => {
    const saved: SavedLocation = {
      name: 'Lisboa, Portugal',
      ...LISBON,
      country_code: 'PT',
      saved_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z'
    };
    const store = { get: () => saved, getAll: () => ({ lisbon: saved }) } as unknown as LocationStore;
    const { base, text } = await both(
      { location_name: 'lisbon' }, firmsEmpty().service, nominatimAnswering('pt'), makeEffis().service, store
    );

    expect(text.startsWith('**Location:** lisbon (38.7200, -9.1400)\n\n# Wildfire Information Report')).toBe(true);
    expect(text).toBe(base + APPENDED);
  });

  it('source "firms" in the EFFIS box shows the section', async () => {
    const { base, text } = await both(
      { ...LISBON, source: 'firms' }, firmsEmpty().service, nominatimAnswering('pt'), makeEffis().service
    );
    expect(text).toBe(base + APPENDED);
  });

  it('EFFIS fails: the output equals the call without EFFIS, with no isError', async () => {
    const effis = makeEffis(async () => {
      throw new Error('EFFIS request timed out');
    });
    const { without, withEffis } = await both(
      LISBON, firmsWithFire().service, nominatimAnswering('pt'), effis.service
    );

    expect(effis.getFireDanger).toHaveBeenCalledTimes(3);
    expect(withEffis).toEqual(without);
    expect(withEffis).not.toHaveProperty('isError');
  });

  it('FIRMS fails while EFFIS has values: the error block alone, with isError', async () => {
    const effis = makeEffis();
    const { base, text, withEffis } = await both(
      LISBON, firmsDown().service, nominatimAnswering('pt'), effis.service
    );

    expect(effis.getFireDanger).toHaveBeenCalledTimes(3);
    expect(text).toContain('❌ **Error retrieving wildfire data**');
    expect(text).not.toContain('EFFIS');
    expect(text).toBe(base);
    expect(withEffis.isError).toBe(true);
  });

  it('FIRMS fails while EFFIS never settles: the handler still returns the error block', async () => {
    const effis = makeEffis(() => new Promise<EffisParsed>(() => undefined));
    const { base, text, withEffis } = await both(
      LISBON, firmsDown().service, nominatimAnswering('pt'), effis.service
    );

    expect(effis.getFireDanger).toHaveBeenCalledTimes(3);
    expect(text).toBe(base);
    expect(withEffis.isError).toBe(true);
  });

  it('FIRMS and EFFIS both start before either settles', async () => {
    const started: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const firms = makeFirms(async (product) => {
      started.push('firms');
      await gate;
      return regionAnswer(product, []);
    });
    const effis = makeEffis(async (lat, lon, date) => {
      started.push('effis');
      await gate;
      return effisAnswer(lat, lon, date);
    });

    const pending = handleGetWildfireInfo(
      LISBON, makeNifc().service, noStore, noGeocoding, firms.service, nominatimAnswering('pt'), effis.service
    );
    await new Promise((resolve) => setImmediate(resolve));
    const startedWhileParked = [...started];
    release();
    const result = await pending;

    expect(startedWhileParked).toEqual(['effis', 'effis', 'effis', 'firms', 'firms']);
    expect(result.content[0].text.endsWith(APPENDED)).toBe(true);
  });
});

describe('get_wildfire_info: no EFFIS request', () => {
  // Lisbon is inside the EFFIS box, so its two rows pin the handler's own condition. The box gate
  // alone would also stop the two Sacramento rows; they pin the result, not which check gave it.
  it('source "nifc" inside the EFFIS box asks NIFC only', async () => {
    const nifc = makeNifc();
    const effis = makeEffis();
    const result = await handleGetWildfireInfo(
      { ...LISBON, source: 'nifc' }, nifc.service, noStore, noGeocoding,
      firmsEmpty().service, nominatimAnswering('pt'), effis.service
    );

    expect(nifc.queryFirePerimeters).toHaveBeenCalledTimes(1);
    expect(effis.getFireDanger).not.toHaveBeenCalled();
    expect(result.content[0].text).not.toContain('EFFIS');
  });

  it('a FIRMS route with no FIRMS service falls back to NIFC and asks no EFFIS', async () => {
    const nifc = makeNifc();
    const effis = makeEffis();
    const result = await handleGetWildfireInfo(
      LISBON, nifc.service, noStore, noGeocoding, undefined, nominatimAnswering('pt'), effis.service
    );

    expect(nifc.queryFirePerimeters).toHaveBeenCalledTimes(1);
    expect(effis.getFireDanger).not.toHaveBeenCalled();
    expect(result.content[0].text).not.toContain('EFFIS');
  });

  it('an auto US point asks NIFC only', async () => {
    const nifc = makeNifc();
    const effis = makeEffis();
    await handleGetWildfireInfo(
      SACRAMENTO, nifc.service, noStore, noGeocoding,
      firmsEmpty().service, nominatimAnswering('us'), effis.service
    );

    expect(nifc.queryFirePerimeters).toHaveBeenCalledTimes(1);
    expect(effis.getFireDanger).not.toHaveBeenCalled();
  });

  it('source "firms" at a US point asks FIRMS only', async () => {
    const firms = firmsEmpty();
    const effis = makeEffis();
    const result = await handleGetWildfireInfo(
      { ...SACRAMENTO, source: 'firms' }, makeNifc().service, noStore, noGeocoding,
      firms.service, nominatimAnswering('us'), effis.service
    );

    expect(firms.getDetectionsByRegion).toHaveBeenCalledTimes(2);
    expect(effis.getFireDanger).not.toHaveBeenCalled();
    expect(result.content[0].text).not.toContain('EFFIS');
  });
});

describe('get_wildfire_info through the MCP dispatch', () => {
  let tempDir: string;
  let client: Client;

  beforeEach(async () => {
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-wildfire-effis-'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json'))
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'wildfire-effis-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('the dispatch passes the EFFIS service, and the section ends the answer', async () => {
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue('gr');
    vi.spyOn(FIRMSService.prototype, 'isKeyAvailable').mockReturnValue(false);
    const firms = vi.spyOn(FIRMSService.prototype, 'getDetectionsByRegion')
      .mockImplementation(async (_region, product) => regionAnswer(product, [detectionAt(ATHENS)]));
    vi.spyOn(FIRMSService.prototype, 'hasGlobalDetections').mockResolvedValue(true);
    const effis = vi.spyOn(EffisService.prototype, 'getFireDanger').mockImplementation(effisAnswer);

    const result = await client.callTool({ name: 'get_wildfire_info', arguments: ATHENS });
    const { text } = (result.content as Array<{ type: string; text: string }>)[0];

    expect(firms).toHaveBeenCalledTimes(2);
    expect(effis).toHaveBeenCalledTimes(3);
    expect(text.startsWith('# Wildfire Information Report')).toBe(true);
    expect(text).toContain('🔥 **1 satellite fire detection in the last 24 h');
    expect(text.endsWith(APPENDED)).toBe(true);
    expect(result).not.toHaveProperty('isError');
  });
});
