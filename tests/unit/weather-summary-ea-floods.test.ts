/**
 * The Environment Agency service is threaded from `handleGetWeatherSummary` through to
 * `handleGetAlerts`'s `gb` arm (G19). Drives the real summary and the real alerts handler with
 * plain fakes; offline. The summary's own default detail is `summary`, so the section renders its
 * counts line.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { parseEaFloods } from '../../src/utils/eaFloodWarnings.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';

const TETBURY = { latitude: 51.638, longitude: -2.159 };
const TETBURY_LIST = parseEaFloods(
  JSON.parse(readFileSync(new URL('../fixtures/ea-floods-tetbury-20261204.json', import.meta.url), 'utf8'))
);

const emptyStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const emptyGeocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;
const nominatim = { reverseCountry: vi.fn(async () => 'gb') } as unknown as NominatimService;

function meteoAlarmFake(): MeteoAlarmService {
  return { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService;
}

function eaFake(): EnvironmentAgencyService {
  return { getFloodWarnings: vi.fn(async () => TETBURY_LIST) } as unknown as EnvironmentAgencyService;
}

async function callSummary(args: Record<string, unknown>, ea?: EnvironmentAgencyService): Promise<string> {
  const base = [
    { ...args, include: ['alerts'] },
    {} as unknown as NOAAService,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    emptyStore,
    emptyGeocoding,
    meteoAlarmFake(),
    undefined,
    nominatim,
    undefined,
    undefined,
    undefined
  ] as const;
  const result = ea
    ? await handleGetWeatherSummary(...base, undefined, undefined, ea)
    : await handleGetWeatherSummary(...base);
  return result.content[0].text;
}

describe('handleGetWeatherSummary — Environment Agency pass-through', () => {
  it('renders the flood section at the summary default detail (counts line) for a gb point', async () => {
    const ea = eaFake();
    const text = await callSummary(TETBURY, ea);

    expect(ea.getFloodWarnings).toHaveBeenCalledTimes(1);
    expect(text).toContain('## Flood warnings — Environment Agency (England)');
    expect(text).toContain('**By severity:**');
    expect(text).toContain('Counts only at detail="summary"');
  });

  it('renders the listed warning at detail="standard"', async () => {
    const ea = eaFake();
    const text = await callSummary({ ...TETBURY, detail: 'standard' }, ea);

    expect(ea.getFloodWarnings).toHaveBeenCalledTimes(1);
    expect(text).toContain('## Flood warnings — Environment Agency (England)');
    expect(text).not.toContain('Counts only at detail="summary"');
  });

  it('without the service the section is absent and the old MeteoAlarm answer stands', async () => {
    const text = await callSummary(TETBURY);

    expect(text).not.toContain('Flood warnings');
    expect(text).toContain('No active weather alerts');
  });
});
