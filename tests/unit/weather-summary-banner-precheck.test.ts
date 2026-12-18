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
import { logger } from '../../src/utils/logger.js';
import { CacheConfig } from '../../src/config/cache.js';
import { BANNER_COUNTRY_HEAD_START_MS } from '../../src/handlers/weatherSummaryHandler.js';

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
// Re-captured for plan-lookup-failed-alerts-fallthrough §2: the NOAA arm now carries the lookup-failed note.
const EXPECTED_THROWS = "# Weather Summary\n\n**Location:** 25.6866, -100.3161\n\n**Includes:** alerts\n\n---\n\n# Weather Alerts\n\n**Location:** 25.6866, -100.3161\n**Status:** Active alerts only\n\n*Note: the country lookup service was unavailable, so routing fell back to coordinate checks.*\n\n✅ **No active weather alerts for this location.**\n\nThe area is currently clear of weather warnings, watches, and advisories.\n\n---\n*Data source: NOAA National Weather Service*\n\n---\n\n*Composite summary. Use the individual tools (get_forecast, get_current_conditions, get_alerts, ...) for deeper detail.*\n";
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

/** NOAA calls the banner made: its `getAlerts` passes `0` retries as the 4th argument. */
function bannerFetches(fakes: Fakes): unknown[][] {
  return fakes.noaa.getAlerts.mock.calls.filter((call: unknown[]) => call[3] === 0);
}

/** NOAA calls the alerts section made: no 4th argument. */
function sectionFetches(fakes: Fakes): unknown[][] {
  return fakes.noaa.getAlerts.mock.calls.filter((call: unknown[]) => call[3] === undefined);
}

const REVERSE_FAILED_WARN = 'Reverse country lookup failed; falling back to coordinate routing';

describe("get_weather_summary's country pre-check before the banner (one shared lookup)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(PINNED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('Monterrey, lookup answers mx: no NOAA call at all, the section routes to mx, the head-start timer is cleared', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(PINNED_NOW);
    const fakes = makeFakes(async () => 'mx', reject400);
    const text = textOf(await callSummary({ ...MONTERREY, include: ['alerts'] }, fakes, true));
    // The lookup won the race, so no head-start timer is left armed.
    expect(vi.getTimerCount()).toBe(0);
    expect(alertsSection(text)).toContain('Weather Alerts — Mexico');
    expect(fakes.noaa.getAlerts).not.toHaveBeenCalled();
    expect(fakes.national.getWarnings).toHaveBeenCalledTimes(1);
    expect(fakes.national.getWarnings.mock.calls[0]?.[0]).toBe('mx');
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('El Paso, lookup answers us: one banner fetch, one section fetch, one banner', async () => {
    const fakes = makeFakes(async () => 'us', async () => ({
      type: 'FeatureCollection',
      features: [{ properties: TORNADO_WARNING }],
    }));
    const text = textOf(await callSummary({ ...EL_PASO, include: ['alerts'] }, fakes, true));
    expect(bannerFetches(fakes)).toHaveLength(1);
    expect(sectionFetches(fakes)).toHaveLength(1);
    expect(fakes.noaa.getAlerts).toHaveBeenCalledTimes(2);
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(text.startsWith(BANNER_FIRST_LINE)).toBe(true);
    expect(occurrences(text, BANNER_FIRST_LINE)).toBe(1);
  });

  it('Monterrey, lookup answers null: the banner keeps geography, the section is NOAA', async () => {
    const fakes = makeFakes(async () => null, async () => EMPTY_COLLECTION);
    const text = textOf(await callSummary({ ...MONTERREY, include: ['alerts'] }, fakes, true));
    expect(bannerFetches(fakes)).toHaveLength(1);
    expect(sectionFetches(fakes)).toHaveLength(1);
    expect(fakes.national.getWarnings).not.toHaveBeenCalled();
    expect(alertsSection(text)).toContain('*Data source: NOAA National Weather Service*');
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('Monterrey, lookup throws: geography for both, one lookup, one failure warn', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const fakes = makeFakes(
      () => Promise.reject(new Error('nominatim down')),
      async () => EMPTY_COLLECTION
    );
    const text = textOf(await callSummary({ ...MONTERREY, include: ['alerts'] }, fakes, true));
    expect(bannerFetches(fakes)).toHaveLength(1);
    expect(sectionFetches(fakes)).toHaveLength(1);
    expect(alertsSection(text)).toContain('*Data source: NOAA National Weather Service*');
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    const failureWarns = warn.mock.calls.filter((call) => call[0] === REVERSE_FAILED_WARN);
    expect(failureWarns).toHaveLength(1);
  });

  it('cache off (G169), lookup answers null: still one lookup, shared by the banner and the section', async () => {
    const cacheSpy = vi.spyOn(CacheConfig, 'enabled', 'get').mockReturnValue(false);
    try {
      expect(CacheConfig.enabled).toBe(false);
      const fakes = makeFakes(async () => null, async () => EMPTY_COLLECTION);
      const text = textOf(await callSummary({ ...MONTERREY, include: ['alerts'] }, fakes, true));
      expect(alertsSection(text)).toContain('# Weather Alerts\n');
      expect(bannerFetches(fakes)).toHaveLength(1);
      expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    } finally {
      cacheSpy.mockRestore();
    }
  });

  it('Monterrey, mx arrives after the head start: the banner keeps geography, the section uses mx from the shared lookup', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(PINNED_NOW);
    const lateMs = BANNER_COUNTRY_HEAD_START_MS + 500;
    const fakes = makeFakes(
      () => new Promise<string | null>((resolve) => setTimeout(() => resolve('mx'), lateMs)),
      reject400
    );
    let settled = false;
    const pending = callSummary({ ...MONTERREY, include: ['alerts'] }, fakes, true).then((result) => {
      settled = true;
      return result;
    });

    // Inside the head start the banner has not fetched yet.
    await vi.advanceTimersByTimeAsync(BANNER_COUNTRY_HEAD_START_MS - 1);
    expect(fakes.noaa.getAlerts).not.toHaveBeenCalled();
    // The head start ends: the banner fetches on geography, with no code.
    await vi.advanceTimersByTimeAsync(1);
    expect(bannerFetches(fakes)).toHaveLength(1);
    expect(settled).toBe(false);
    // The lookup answers mx later; the section awaits the same promise.
    await vi.advanceTimersByTimeAsync(lateMs);
    const text = textOf(await pending);

    expect(alertsSection(text)).toContain('Weather Alerts — Mexico');
    expect(text.startsWith('# Weather Summary')).toBe(true);
    expect(bannerFetches(fakes)).toHaveLength(1);
    expect(sectionFetches(fakes)).toHaveLength(0);
    expect(fakes.national.getWarnings).toHaveBeenCalledTimes(1);
    expect(fakes.national.getWarnings.mock.calls[0]?.[0]).toBe('mx');
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// T3: gating rows. The `current` section is mocked at the module seam (as in
// critical-alert-summary.test.ts), so its call order can be compared with the
// country lookup's. Nothing else in this file includes `current`.
// ---------------------------------------------------------------------------

const currentMock = vi.hoisted(() => vi.fn());
vi.mock('../../src/handlers/currentConditionsHandler.js', () => ({
  handleGetCurrentConditions: (...args: unknown[]) => currentMock(...args),
}));

const MIDWAY = { latitude: 28.21, longitude: -177.38 };
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
const GUAM = { latitude: 13.4443, longitude: 144.7937 };
const PARIS = { latitude: 48.8566, longitude: 2.3522 };

interface SummaryOptions {
  /** What `locationStore.get` returns for any alias. */
  saved?: Record<string, unknown>;
  /** Omit the Nominatim service altogether. */
  noNominatim?: boolean;
  geoMet?: { getAlerts: ReturnType<typeof vi.fn>; getMarineZones: ReturnType<typeof vi.fn> };
}

// `flag` has no default (G95).
function callSummaryWith(
  args: Record<string, unknown>,
  fakes: Fakes,
  flag: boolean | undefined,
  options: SummaryOptions
) {
  return handleGetWeatherSummary(
    args,
    fakes.noaa as unknown as NOAAService,
    {} as never,
    {} as never,
    { get: vi.fn(() => options.saved) } as unknown as LocationStore,
    {} as never,
    undefined,
    options.geoMet as never,
    options.noNominatim ? undefined : (fakes.nominatim as unknown as NominatimService),
    undefined,
    fakes.national as unknown as NationalCapService,
    undefined,
    flag,
    undefined
  );
}

function firstOrder(mock: { mock: { invocationCallOrder: number[] } }): number {
  const order = mock.mock.invocationCallOrder[0];
  expect(order).toBeDefined();
  return order as number;
}

describe("get_weather_summary's pre-check gating (when no lookup precedes the banner)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(PINNED_NOW);
    currentMock.mockReset();
    currentMock.mockResolvedValue({ content: [{ type: 'text', text: '# Current Weather Conditions\nSunny' }] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("include ['current'] only, Monterrey: no lookup, one banner fetch on geography", async () => {
    const fakes = makeFakes(async () => 'mx', async () => EMPTY_COLLECTION);
    await callSummaryWith({ ...MONTERREY, include: ['current'] }, fakes, true, {});
    expect(fakes.nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(bannerFetches(fakes)).toHaveLength(1);
    expect(currentMock).toHaveBeenCalledTimes(1);
  });

  it('saved Monterrey with country_code MX: no lookup, no banner fetch, routed to mx', async () => {
    const fakes = makeFakes(async () => 'mx', reject400);
    const text = textOf(await callSummaryWith(
      { location_name: 'monterrey', include: ['alerts'] },
      fakes,
      true,
      { saved: { ...MONTERREY, country_code: 'MX' } }
    ));
    expect(fakes.nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(fakes.noaa.getAlerts).not.toHaveBeenCalled();
    expect(fakes.national.getWarnings).toHaveBeenCalledTimes(1);
    expect(fakes.national.getWarnings.mock.calls[0]?.[0]).toBe('mx');
    expect(alertsSection(text)).toContain('Weather Alerts — Mexico');
  });

  it("saved Monterrey with country_code '  ': the banner reads it as known (no fetch); the section's own lookup runs once, after current", async () => {
    const fakes = makeFakes(async () => 'mx', reject400);
    const text = textOf(await callSummaryWith(
      { location_name: 'monterrey', include: ['current', 'alerts'] },
      fakes,
      true,
      { saved: { ...MONTERREY, country_code: '  ' } }
    ));
    expect(fakes.noaa.getAlerts).not.toHaveBeenCalled();
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(firstOrder(fakes.nominatim.reverseCountry)).toBeGreaterThan(firstOrder(currentMock));
    expect(fakes.national.getWarnings.mock.calls[0]?.[0]).toBe('mx');
    expect(text).toContain('Weather Alerts — Mexico');
  });

  it('Paris, outside every box: no banner fetch; the one lookup is the section\'s own, after current', async () => {
    const fakes = makeFakes(async () => 'fr', reject400);
    await callSummaryWith({ ...PARIS, include: ['current', 'alerts'] }, fakes, true, {});
    expect(fakes.noaa.getAlerts).not.toHaveBeenCalled();
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(firstOrder(fakes.nominatim.reverseCountry)).toBeGreaterThan(firstOrder(currentMock));
  });

  it('flag absent, Monterrey: the lookup is the section\'s, after current; flag on: before current (the pair, G54)', async () => {
    const off = makeFakes(async () => 'mx', reject400);
    await callSummaryWith({ ...MONTERREY, include: ['current', 'alerts'] }, off, undefined, {});
    expect(off.noaa.getAlerts).not.toHaveBeenCalled();
    expect(off.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    const currentOff = firstOrder(currentMock);
    expect(firstOrder(off.nominatim.reverseCountry)).toBeGreaterThan(currentOff);

    currentMock.mockClear();
    const on = makeFakes(async () => 'mx', reject400);
    await callSummaryWith({ ...MONTERREY, include: ['current', 'alerts'] }, on, true, {});
    expect(on.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(firstOrder(on.nominatim.reverseCountry)).toBeLessThan(firstOrder(currentMock));
  });

  it('Nominatim absent, Monterrey: one banner fetch on geography, as before', async () => {
    const fakes = makeFakes(async () => 'mx', async () => EMPTY_COLLECTION);
    await callSummaryWith({ ...MONTERREY, include: ['alerts'] }, fakes, true, { noNominatim: true });
    expect(bannerFetches(fakes)).toHaveLength(1);
    expect(fakes.nominatim.reverseCountry).not.toHaveBeenCalled();
  });
});

describe('get_weather_summary: other countries inside the banner boxes', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(PINNED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('an injected `um` at Midway skips the banner (injected-code contract, live answer not yet measured)', async () => {
    const fakes = makeFakes(async () => 'um', reject400);
    await callSummary({ ...MIDWAY, include: ['alerts'] }, fakes, true);
    expect(bannerFetches(fakes)).toHaveLength(0);
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('Toronto, lookup answers ca: no NOAA call, the section is GeoMet', async () => {
    const fakes = makeFakes(async () => 'ca', reject400);
    const geoMet = { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) };
    const text = textOf(await callSummaryWith(
      { ...TORONTO, include: ['alerts'] },
      fakes,
      true,
      { geoMet }
    ));
    expect(fakes.noaa.getAlerts).not.toHaveBeenCalled();
    expect(geoMet.getAlerts).toHaveBeenCalledTimes(1);
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(alertsSection(text)).not.toContain('*Data source: NOAA National Weather Service*');
  });

  it('Guam, lookup answers us: one banner fetch (the code-alone set)', async () => {
    const fakes = makeFakes(async () => 'us', async () => EMPTY_COLLECTION);
    await callSummary({ ...GUAM, include: ['alerts'] }, fakes, true);
    expect(bannerFetches(fakes)).toHaveLength(1);
    expect(sectionFetches(fakes)).toHaveLength(1);
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it('Tortola, lookup answers vg: no banner fetch (the territory box admits it, the code vetoes it)', async () => {
    const fakes = makeFakes(async () => 'vg', reject400);
    await callSummary({ latitude: 18.4207, longitude: -64.6399, include: ['alerts'] }, fakes, true);
    expect(bannerFetches(fakes)).toHaveLength(0);
    expect(fakes.nominatim.reverseCountry).toHaveBeenCalledTimes(1);
  });
});

describe('get_weather_summary: a malformed country answer never vetoes the banner', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(PINNED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const WARNING = async () => ({
    type: 'FeatureCollection',
    features: [{ properties: TORNADO_WARNING }],
  });

  it("El Paso, ' US ' inside the head start: one banner fetch, the NOAA section renders", async () => {
    const fakes = makeFakes(async () => ' US ', WARNING);
    const text = textOf(await callSummary({ ...EL_PASO, include: ['alerts'] }, fakes, true));
    expect(bannerFetches(fakes)).toHaveLength(1);
    expect(sectionFetches(fakes)).toHaveLength(1);
    expect(text.startsWith(BANNER_FIRST_LINE)).toBe(true);
    expect(alertsSection(text)).toContain('*Data source: NOAA National Weather Service*');
  });

  it("El Paso, ' US ' after the head start: one banner fetch, the NOAA section renders", async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(PINNED_NOW);
    const fakes = makeFakes(
      () => new Promise<string | null>((resolve) => setTimeout(() => resolve(' US '), 1600)),
      WARNING
    );
    const pending = callSummary({ ...EL_PASO, include: ['alerts'] }, fakes, true);
    await vi.advanceTimersByTimeAsync(1600);
    const text = textOf(await pending);
    expect(bannerFetches(fakes)).toHaveLength(1);
    expect(sectionFetches(fakes)).toHaveLength(1);
    expect(text.startsWith(BANNER_FIRST_LINE)).toBe(true);
    expect(alertsSection(text)).toContain('*Data source: NOAA National Weather Service*');
  });

  it("El Paso, '  ': the banner fetches, the section takes the NOAA route on geography", async () => {
    const fakes = makeFakes(async () => '  ', WARNING);
    const text = textOf(await callSummary({ ...EL_PASO, include: ['alerts'] }, fakes, true));
    expect(bannerFetches(fakes)).toHaveLength(1);
    expect(sectionFetches(fakes)).toHaveLength(1);
    expect(text.startsWith(BANNER_FIRST_LINE)).toBe(true);
    expect(alertsSection(text)).toContain('*Data source: NOAA National Weather Service*');
  });
});

describe('get_weather_summary: the head start ends at 1,500 ms (literals, not the constant)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(PINNED_NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('mx at 1501 ms: the banner NOAA fetch has already started at 1500 ms', async () => {
    const fakes = makeFakes(
      () => new Promise<string | null>((resolve) => setTimeout(() => resolve('mx'), 1501)),
      reject400
    );
    const pending = callSummary({ ...MONTERREY, include: ['alerts'] }, fakes, true);
    await vi.advanceTimersByTimeAsync(1499);
    expect(bannerFetches(fakes)).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(bannerFetches(fakes)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const text = textOf(await pending);
    expect(alertsSection(text)).toContain('Weather Alerts — Mexico');
  });
});
