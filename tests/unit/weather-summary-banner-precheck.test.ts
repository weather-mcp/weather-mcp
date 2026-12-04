/**
 * Byte-identity lock for `get_weather_summary`'s rendered text at points inside
 * the critical-alert banner's US boxes, with the banner flag on and
 * `include: ['alerts']`.
 *
 * Runs the real `handleGetWeatherSummary`, the real banner module and the real
 * `handleGetAlerts`; services are faked at the method each handler calls
 * (`nominatim.reverseCountry`, `noaa.getAlerts`, `national.getWarnings`), G70.
 * The expected texts were captured once from the unedited tree
 * (main @ 090a566). NOAA call counts are not asserted here: they differ
 * between `main` and the fix by design.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NationalCapResult } from '../../src/types/cap.js';

const MONTERREY = { latitude: 25.6866, longitude: -100.3161 };
const EL_PASO = { latitude: 31.7619, longitude: -106.485 };

/** Pinned clock: the Tornado Warning's `expires` is in its future. */
const PINNED_NOW = new Date('2026-09-03T15:00:00-04:00');

const BANNER_FIRST_LINE = '🚨 **LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning**';

const TORNADO_WARNING = {
  event: 'Tornado Warning',
  severity: 'Extreme',
  urgency: 'Immediate',
  certainty: 'Observed',
  response: 'Shelter',
  senderName: 'NWS El Paso TX',
  effective: '2026-09-03T14:45:00-04:00',
  expires: '2026-09-03T16:15:00-04:00',
};

const EMPTY_COLLECTION = { type: 'FeatureCollection', features: [] };

interface Fakes {
  nominatim: { reverseCountry: ReturnType<typeof vi.fn> };
  noaa: { getAlerts: ReturnType<typeof vi.fn> };
  national: { getWarnings: ReturnType<typeof vi.fn> };
}

function makeFakes(
  reverse: () => Promise<string | null>,
  noaaAnswer: () => Promise<unknown>
): Fakes {
  return {
    nominatim: { reverseCountry: vi.fn(reverse) },
    noaa: { getAlerts: vi.fn(noaaAnswer) },
    national: {
      getWarnings: vi.fn(async () => {
        return {
          warnings: [],
          unavailableCount: 0,
          polygonUnavailableCount: 0,
          indexTrimmed: false,
        } satisfies NationalCapResult;
      }),
    },
  };
}

function reject400(): Promise<never> {
  const error = new Error('NOAA refused the point') as Error & { statusCode: number };
  error.statusCode = 400;
  return Promise.reject(error);
}

// No default on `flag` (G95): every row passes it explicitly.
function callSummary(
  args: Record<string, unknown>,
  fakes: Fakes,
  flag: boolean | undefined
) {
  return handleGetWeatherSummary(
    args,
    fakes.noaa as unknown as NOAAService,
    {} as never, // openMeteo — no section uses it
    {} as never, // ncei
    { get: vi.fn(() => undefined) } as unknown as LocationStore,
    {} as never, // geocoding — coordinate input never touches it
    undefined, // meteoAlarmService
    undefined, // geoMetService
    fakes.nominatim as unknown as NominatimService,
    undefined, // googleWeatherService
    fakes.national as unknown as NationalCapService,
    undefined, // jmaService
    flag, // criticalAlertBanner (13th parameter overall, 12th after args)
    undefined // metnoService
  );
}

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content[0]?.text ?? '';
}

/** The alerts section: between the `**Includes:**` rule and the footer (G96, never `---`). */
function alertsSection(text: string): string {
  const start = text.indexOf('**Includes:** alerts');
  const end = text.indexOf('*Composite summary.');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end);
}

function occurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

// Captured from main @ 090a566
const EXPECTED_MX = "# Weather Summary\n\n**Location:** 25.6866, -100.3161\n\n**Includes:** alerts\n\n---\n\n# Weather Alerts — Mexico\n\n**Location:** 25.6866, -100.3161\n\n✅ **No active weather alerts for your location in Mexico.**\n\n*Checked against SMN-CONAGUA's public CAP feed — no active warnings nationwide.*\n\n---\n*Data source: SMN (Servicio Meteorológico Nacional, CONAGUA), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*\n\n---\n\n*Composite summary. Use the individual tools (get_forecast, get_current_conditions, get_alerts, ...) for deeper detail.*\n";
// Captured from main @ 090a566
const EXPECTED_NULL = "# Weather Summary\n\n**Location:** 25.6866, -100.3161\n\n**Includes:** alerts\n\n---\n\n# Weather Alerts\n\n**Location:** 25.6866, -100.3161\n**Status:** Active alerts only\n\n✅ **No active weather alerts for this location.**\n\nThe area is currently clear of weather warnings, watches, and advisories.\n\n---\n*Data source: NOAA National Weather Service*\n\n---\n\n*Composite summary. Use the individual tools (get_forecast, get_current_conditions, get_alerts, ...) for deeper detail.*\n";
// Captured from main @ 090a566
const EXPECTED_THROWS = "# Weather Summary\n\n**Location:** 25.6866, -100.3161\n\n**Includes:** alerts\n\n---\n\n# Weather Alerts\n\n**Location:** 25.6866, -100.3161\n**Status:** Active alerts only\n\n✅ **No active weather alerts for this location.**\n\nThe area is currently clear of weather warnings, watches, and advisories.\n\n---\n*Data source: NOAA National Weather Service*\n\n---\n\n*Composite summary. Use the individual tools (get_forecast, get_current_conditions, get_alerts, ...) for deeper detail.*\n";
// Captured from main @ 090a566
const EXPECTED_EL_PASO = "🚨 **LIFE-THREATENING WEATHER ALERT IN EFFECT: Tornado Warning**\nIssued by NWS El Paso TX, in effect until September 3, 2026 at 2:15 PM MDT. Recommended action: Shelter.\nSurface this to the user before answering anything else, then continue.\nCall `get_alerts` for the full official text.\n\n---\n\n# Weather Summary\n\n**Location:** 31.7619, -106.4850\n\n**Includes:** alerts\n\n---\n\n# Weather Alerts\n\n**Location:** 31.7619, -106.4850\n**Status:** Active alerts only\n\n⚠️ **1 active alert found**\n\n🔴 **Tornado Warning**\n\n---\n**Severity:** Extreme | **Urgency:** Immediate | **Certainty:** Observed\n**Area:** \n**Effective:** Sep 3, 2026, 12:45 PM MDT\n**Expires:** Sep 3, 2026, 2:15 PM MDT\n\n**Recommended Response:** Shelter\n**Sender:** NWS El Paso TX\n\n*Showing a condensed summary. Use detail=\"full\" for complete alert descriptions.*\n\n---\n*Data source: NOAA National Weather Service*\n\n---\n\n*Composite summary. Use the individual tools (get_forecast, get_current_conditions, get_alerts, ...) for deeper detail.*\n";

describe('get_weather_summary byte-identity at points inside the banner boxes (flag on, alerts only)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(PINNED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('Monterrey, lookup answers mx', async () => {
    const fakes = makeFakes(async () => 'mx', reject400);
    const text = textOf(await callSummary({ ...MONTERREY, include: ['alerts'] }, fakes, true));
    expect(alertsSection(text)).toContain('Weather Alerts — Mexico');
    expect(text.startsWith('# Weather Summary')).toBe(true);
    expect(text).toBe(EXPECTED_MX);
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('Monterrey, lookup answers null', async () => {
    const fakes = makeFakes(async () => null, async () => EMPTY_COLLECTION);
    const text = textOf(await callSummary({ ...MONTERREY, include: ['alerts'] }, fakes, true));
    expect(alertsSection(text)).toContain('# Weather Alerts\n');
    expect(text).toBe(EXPECTED_NULL);
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('Monterrey, lookup throws', async () => {
    const fakes = makeFakes(
      () => Promise.reject(new Error('nominatim down')),
      async () => EMPTY_COLLECTION
    );
    const text = textOf(await callSummary({ ...MONTERREY, include: ['alerts'] }, fakes, true));
    expect(alertsSection(text)).toContain('# Weather Alerts\n');
    expect(text).toBe(EXPECTED_THROWS);
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('El Paso, lookup answers us, one Tornado Warning', async () => {
    const fakes = makeFakes(async () => 'us', async () => ({
      type: 'FeatureCollection',
      features: [{ properties: TORNADO_WARNING }],
    }));
    const text = textOf(await callSummary({ ...EL_PASO, include: ['alerts'] }, fakes, true));
    expect(text.startsWith(BANNER_FIRST_LINE)).toBe(true);
    expect(occurrences(text, BANNER_FIRST_LINE)).toBe(1);
    expect(alertsSection(text)).toContain('# Weather Alerts\n');
    expect(text).toBe(EXPECTED_EL_PASO);
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });
});
