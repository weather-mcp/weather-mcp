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

describe('handleGetWeatherSummary — the GB MeteoAlarm head is scoped to its source (G19)', () => {
  const heading = '## Weather warnings — MeteoAlarm (UK Met Office)';
  const note =
    '**Coverage note:** MeteoAlarm warnings are matched at country level — regional filtering is not yet available — so the warnings in this section may not affect your exact location. Flood warnings from the Environment Agency (England only) are matched separately to flood areas within 1 km of the point, in their own section below.';
  const verdict = '✅ **No active MeteoAlarm weather warnings for United Kingdom.**';
  const pointer = '*Flood warnings are reported separately, in the Environment Agency section below.*';

  it('with the service, the summary (default detail) carries the scoped heading, note and verdict, not the unscoped ones', async () => {
    const text = await callSummary(TETBURY, eaFake());

    expect(text).toContain(heading);
    expect(text).toContain(note);
    expect(text).toContain(`${verdict}\n${pointer}\n`);
    expect(text.indexOf(heading)).toBeLessThan(text.indexOf(note));
    expect(text.indexOf(note)).toBeLessThan(text.indexOf(verdict));
    expect(text.indexOf(verdict)).toBeLessThan(text.indexOf('## Flood warnings — Environment Agency (England)'));
    expect(text).not.toContain('✅ **No active weather alerts for United Kingdom.**');
    expect(text).not.toContain('Warnings below may not affect');
  });

  it('without the service, none of the scoped lines appear', async () => {
    const text = await callSummary(TETBURY);

    expect(text).not.toContain(heading);
    expect(text).not.toContain(verdict);
    expect(text).not.toContain(pointer);
    expect(text).toContain('✅ **No active weather alerts for United Kingdom.**');
  });
});
