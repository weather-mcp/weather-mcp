/**
 * get_weather_summary reaches the NOAA alerts renderer at `summary` by default (G19), so a generic
 * NWS alert names its hazard there too, and not at `detail: "full"`. Drives the real summary and
 * alerts handlers; only the NOAA service is faked. Alerts are copied from the 2026-12-05 probe
 * bodies through tests/fixtures/nws-alerts-generic-hazard.json.
 */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

interface FixtureAlert {
  properties: Record<string, unknown>;
}

const fixture = JSON.parse(
  readFileSync(new URL('../fixtures/nws-alerts-generic-hazard.json', import.meta.url), 'utf8')
) as { updated: string; features: FixtureAlert[] };
const [SHREVEPORT, PENDLETON, , DENSE_FOG] = fixture.features as [
  FixtureAlert,
  FixtureAlert,
  FixtureAlert,
  FixtureAlert,
];

const SHREVEPORT_HAZARD = '**Hazard:** A SHOWER WILL IMPACT CENTRAL SMITH COUNTY UNTIL 130 PM CST';
const PENDLETON_EXCERPT =
  '**From the description:** Fog is beginning to push south along Oregon Highway 11 per traffic cameras, with satellite also showing areas of fog slowly pushing south from the Oregon and Washington state border.';

/** A US point (Tyler, TX); with no Nominatim wired, it routes to NOAA by the isInUS box. */
const US_POINT = { latitude: 32.35, longitude: -95.3 };

async function summaryAlerts(features: FixtureAlert[], extra: Record<string, unknown> = {}): Promise<string> {
  const noaa = {
    getStations: vi.fn(async () => ({ features: [{ properties: { timeZone: 'America/Chicago' } }] })),
    getAlerts: vi.fn(async () => ({ updated: fixture.updated, features })),
  } as unknown as NOAAService;
  const result = await handleGetWeatherSummary(
    { ...US_POINT, include: ['alerts'], ...extra },
    noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    { get: vi.fn(() => undefined) } as unknown as LocationStore,
    { search: vi.fn(async () => []) } as unknown as GeocodingService
  );
  return result.content[0].text;
}

describe('get_weather_summary: the generic NWS alert hazard line (G19)', () => {
  it('default detail shows both SWS hazard lines', async () => {
    const text = await summaryAlerts([SHREVEPORT, PENDLETON]);
    expect(text).toContain('Special Weather Statement');
    expect(text).toContain(`\n${SHREVEPORT_HAZARD}\n\n**Severity:**`);
    expect(text).toContain(`\n${PENDLETON_EXCERPT}\n\n**Severity:**`);
  });

  it('detail "full" shows neither line and shows the description', async () => {
    const text = await summaryAlerts([SHREVEPORT, PENDLETON], { detail: 'full' });
    expect(text).not.toContain('**Hazard:** ');
    expect(text).not.toContain('**From the description:** ');
    expect(text).toContain('**Description:**\n```\nAt 1245 PM CST, Doppler radar was tracking an intensifying shower 8\n');
  });

  it('a Dense Fog Advisory alone carries no hazard line', async () => {
    const text = await summaryAlerts([DENSE_FOG]);
    expect(text).toContain('Dense Fog Advisory');
    expect(text).not.toContain('**Hazard:** ');
    expect(text).not.toContain('**From the description:** ');
  });
});
