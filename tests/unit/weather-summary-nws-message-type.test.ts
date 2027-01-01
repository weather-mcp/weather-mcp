/**
 * get_weather_summary reaches the NOAA alerts renderer too (G19), always on the active path: it never
 * forwards `active_only`. A cancellation there is labelled and sorted last, at the summary's default
 * `summary` detail and at an explicit level, and the header still says "active alerts found". Drives
 * the real summary and alerts handlers; only the NOAA service is faked. Records come from
 * tests/fixtures/nws-alerts-message-type.json (live NWS bodies, 2026-12-06).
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
  readFileSync(new URL('../fixtures/nws-alerts-message-type.json', import.meta.url), 'utf8')
) as { updated: string; features: FixtureAlert[] };
const [JEFFERSON_CANCEL, GALE_ALERT] = fixture.features as [FixtureAlert, FixtureAlert];

const CANCEL_OPENING =
  '✖️ **High Wind Watch** — cancelled\n\n*This NWS message cancels the alert. It is no longer in effect.*\n\n---\n';

/** Buffalo, NY; with no Nominatim wired, it routes to NOAA by the isInUS box. */
const US_POINT = { latitude: 42.89, longitude: -78.88 };

async function summaryAlerts(
  features: FixtureAlert[],
  extra: Record<string, unknown> = {}
): Promise<{ text: string; getAlerts: ReturnType<typeof vi.fn> }> {
  const getAlerts = vi.fn(async () => ({ updated: fixture.updated, features }));
  const noaa = {
    getStations: vi.fn(async () => ({ features: [{ properties: { timeZone: 'America/New_York' } }] })),
    getAlerts,
  } as unknown as NOAAService;
  const result = await handleGetWeatherSummary(
    { ...US_POINT, include: ['alerts'], ...extra },
    noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    { get: vi.fn(() => undefined) } as unknown as LocationStore,
    { search: vi.fn(async () => []) } as unknown as GeocodingService
  );
  return { text: result.content[0].text, getAlerts };
}

describe('get_weather_summary: NWS cancellations (G19)', () => {
  for (const extra of [{}, { detail: 'standard' }, { detail: 'full' }]) {
    it(`labels the cancellation, sorts it after the live alert, counts it apart (${JSON.stringify(extra)})`, async () => {
      const { text, getAlerts } = await summaryAlerts([JEFFERSON_CANCEL, GALE_ALERT], extra);

      expect(getAlerts).toHaveBeenCalledWith(US_POINT.latitude, US_POINT.longitude, true);
      expect(text).toContain('\n\n⚠️ **1 active alert found**, and 1 cancelled\n\n🟡 **Gale Warning**\n');
      expect(text).not.toContain('cancelled)');
      expect(text).toContain(CANCEL_OPENING);
      expect(text).not.toContain('🟠 **High Wind Watch**');
      expect(text.indexOf('🟡 **Gale Warning**\n')).toBeLessThan(text.indexOf(CANCEL_OPENING));
    });
  }
});
