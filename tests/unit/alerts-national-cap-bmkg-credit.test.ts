/**
 * BMKG's credit line (Indonesia, `id`): the footer reads `Sumber: BMKG`, the agency name, the title and
 * link of the public warning index, and the UTC date the answer was made. Plus the byte-identity controls:
 * no other national CAP feed's footer changes.
 *
 * See .devdocs/plan-bmkg-credit-line-impl.md, T2 (rev 2).
 */

import { describe, it, expect, vi, afterEach } from 'vitest';

// Standard pins for the static weatherServer import below (see
// tests/unit/tool-name-parity.test.ts for why each is needed).
vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-national-cap-bmkg-credit-test';
});

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const JAKARTA = { latitude: -6.21, longitude: 106.85 };
const NEW_DELHI = { latitude: 28.61, longitude: 77.21 };
const MANILA = { latitude: 14.6, longitude: 120.98 };
const MEXICO_CITY = { latitude: 19.4326, longitude: -99.1332 };
const BANGKOK = { latitude: 13.75, longitude: 100.5 };

/** A closed ring around Jakarta. */
const RING_AROUND_JAKARTA: Array<[number, number]> = [
  [-7.0, 106.0],
  [-7.0, 107.5],
  [-5.5, 107.5],
  [-5.5, 106.0],
  [-7.0, 106.0]
];

const TITLE = 'Hujan Lebat Jakarta Heavy Rain Warning';

const SOURCE = 'Sumber: BMKG';
const AUTHOR = 'Badan Meteorologi';
const NAME = 'BMKG Weather Alerts';
const LINK = 'https://www.bmkg.go.id/alerts/nowcast/en';
const TAIL = '; alerts shown unmodified as issued, times as published.*';

function exactFooter(date: string): string {
  return `*Data source: Sumber: BMKG — Badan Meteorologi, Klimatologi, dan Geofisika, BMKG Weather Alerts, ${LINK}, accessed ${date} (UTC)${TAIL}`;
}

function warning(overrides: Partial<NationalCapWarning> = {}): NationalCapWarning {
  return {
    identifier: 'ID-1',
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: 'Heavy Rain',
    severity: 'Severe',
    urgency: 'Expected',
    certainty: 'Likely',
    sent: '2026-12-20T06:00:00+07:00',
    expires: '2026-12-21T06:00:00+07:00',
    headline: TITLE,
    description: 'Heavy rain expected.',
    instruction: 'Stay indoors.',
    senderName: 'BMKG',
    areaDesc: ['DKI Jakarta'],
    polygons: [RING_AROUND_JAKARTA],
    countryCode: 'id',
    ...overrides
  };
}

function makeNoaaFake(): NOAAService {
  return {
    getStations: vi.fn(async () => ({ features: [] })),
    getAlerts: vi.fn(async () => ({ updated: '2026-12-20T00:00:00Z', features: [] }))
  } as unknown as NOAAService;
}

function makeGoogleFake(): GoogleWeatherService {
  return {
    isKeyAvailable: vi.fn(() => true),
    getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
  } as unknown as GoogleWeatherService;
}

function makeNationalFake(warnings: NationalCapWarning[]): NationalCapService {
  const answer: NationalCapResult = {
    warnings,
    unavailableCount: 0,
    polygonUnavailableCount: 0,
    indexTrimmed: false
  };
  return { getWarnings: vi.fn(async () => answer) } as unknown as NationalCapService;
}

const emptyStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const emptyGeocoding = { search: vi.fn(async () => []) } as unknown as GeocodingService;
const meteoAlarm = { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService;
const geoMet = { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService;

async function callAlerts(
  args: Record<string, unknown>,
  country: string,
  warnings: NationalCapWarning[],
  national: NationalCapService = makeNationalFake(warnings)
): Promise<string> {
  const out = await handleGetAlerts(
    args,
    makeNoaaFake(),
    emptyStore,
    emptyGeocoding,
    meteoAlarm,
    geoMet,
    nominatimAnswering(country) as NominatimService,
    makeGoogleFake(),
    national,
    undefined,
    undefined
  );
  return out.content[0].text;
}

async function callSummary(args: Record<string, unknown>, warnings: NationalCapWarning[]): Promise<string> {
  const result = await handleGetWeatherSummary(
    { ...args, include: ['alerts'] },
    {} as unknown as NOAAService,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    emptyStore,
    emptyGeocoding,
    undefined,
    undefined,
    nominatimAnswering('id'),
    makeGoogleFake(),
    makeNationalFake(warnings)
  );
  return result.content[0].text;
}

/** The footer line: the last non-empty line of the page, after the `---` rule. */
function footerLine(text: string): string {
  const after = text.slice(text.lastIndexOf('---\n') + 4);
  return after.replace(/\n+$/, '');
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

const ORIGINAL_TZ = process.env.TZ;

function setTz(tz: string): void {
  process.env.TZ = tz;
}

function pinClock(iso: string): void {
  // Fake only Date (G133).
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
}

afterEach(() => {
  vi.useRealTimers();
  if (ORIGINAL_TZ === undefined) {
    delete process.env.TZ;
  } else {
    process.env.TZ = ORIGINAL_TZ;
  }
});

// ---------------------------------------------------------------------------
// Indonesia
// ---------------------------------------------------------------------------

describe('BMKG credit line (id)', () => {
  it('1. a quiet answer carries the exact footer line once, on one line, with the pinned UTC date', async () => {
    pinClock('2026-12-20T10:00:00Z');
    const text = await callAlerts(JAKARTA, 'id', []);

    expect(text).toContain(exactFooter('2026-12-20'));
    expect(count(text, 'Sumber: BMKG')).toBe(1);
    expect(footerLine(text)).toBe(exactFooter('2026-12-20'));
    expect(footerLine(text)).not.toContain('\n');
  });

  it('2. a warning drawn over Jakarta: same footer, the warning title renders above it', async () => {
    pinClock('2026-12-20T10:00:00Z');
    const text = await callAlerts(JAKARTA, 'id', [warning()]);

    expect(text).toContain(exactFooter('2026-12-20'));
    expect(text).toContain(TITLE);
    expect(text.indexOf(TITLE)).toBeLessThan(text.indexOf(exactFooter('2026-12-20')));
  });

  it.each(['summary', 'standard', 'full'])('3. the footer at detail "%s", with a warning drawn over Jakarta', async detail => {
    pinClock('2026-12-20T10:00:00Z');
    const text = await callAlerts({ ...JAKARTA, detail }, 'id', [warning()]);

    expect(text).toContain(exactFooter('2026-12-20'));
    expect(footerLine(text)).toBe(exactFooter('2026-12-20'));
  });

  it('4. the five parts of the credit come in order, inside the footer line', async () => {
    pinClock('2026-12-20T10:00:00Z');
    const text = await callAlerts(JAKARTA, 'id', []);
    const line = footerLine(text);

    const positions = [SOURCE, AUTHOR, NAME, LINK, 'accessed '].map(part => line.indexOf(part));
    expect(positions.every(p => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(new Set(positions).size).toBe(5);
  });

  it('5. east of UTC across local midnight: the date is the UTC day', async () => {
    setTz('Asia/Jakarta');
    // Sentinel: the zone switch took, so a local-date read would give the 21st.
    expect(new Date('2026-12-20T18:30:00Z').getDate()).toBe(21);
    pinClock('2026-12-20T18:30:00Z');

    const text = await callAlerts(JAKARTA, 'id', []);

    expect(text).toContain('accessed 2026-12-20 (UTC)');
    expect(text).toContain(exactFooter('2026-12-20'));
  });

  it('6. west of UTC across local midnight: the date is the UTC day', async () => {
    setTz('America/Los_Angeles');
    // Sentinel: local is still the 20th while UTC is the 21st.
    expect(new Date('2026-12-21T02:00:00Z').getDate()).toBe(20);
    pinClock('2026-12-21T02:00:00Z');

    const text = await callAlerts(JAKARTA, 'id', []);

    expect(text).toContain('accessed 2026-12-21 (UTC)');
    expect(text).toContain(exactFooter('2026-12-21'));
  });

  it('7. the date follows the clock', async () => {
    pinClock('2026-12-20T23:59:59Z');
    const before = await callAlerts(JAKARTA, 'id', []);
    vi.setSystemTime(new Date('2026-12-21T00:00:00Z'));
    const after = await callAlerts(JAKARTA, 'id', []);

    expect(before).toContain('accessed 2026-12-20 (UTC)');
    expect(after).toContain('accessed 2026-12-21 (UTC)');
  });

  it('7b. the clock is read at render, after the warnings arrive: a call that crosses UTC midnight prints the new day', async () => {
    pinClock('2026-12-20T23:59:59Z');
    const answer: NationalCapResult = {
      warnings: [],
      unavailableCount: 0,
      polygonUnavailableCount: 0,
      indexTrimmed: false
    };
    const crossesMidnight = {
      getWarnings: vi.fn(async () => {
        vi.setSystemTime(new Date('2026-12-21T00:00:00Z'));
        return answer;
      })
    } as unknown as NationalCapService;

    const text = await callAlerts(JAKARTA, 'id', [], crossesMidnight);

    expect(crossesMidnight.getWarnings).toHaveBeenCalledTimes(1);
    expect(footerLine(text)).toBe(exactFooter('2026-12-21'));
  });
});

// ---------------------------------------------------------------------------
// Byte-identity controls
// ---------------------------------------------------------------------------

describe('BMKG credit line — other feeds unchanged', () => {
  it('8a. no feed except id sets appendAccessDate', () => {
    const others = Object.keys(NATIONAL_CAP_FEEDS).filter(key => key !== 'id');
    expect(others.length).toBeGreaterThan(10);
    for (const key of others) {
      expect(NATIONAL_CAP_FEEDS[key].appendAccessDate, key).not.toBe(true);
    }
  });

  it.each([
    ['in', NEW_DELHI],
    ['ph', MANILA],
    ['mx', MEXICO_CITY],
    ['th', BANGKOK]
  ] as const)('8b. a quiet %s answer: footer is the attribution alone, no access date', async (key, coords) => {
    const text = await callAlerts(coords, key, []);

    expect(text).toContain(
      `*Data source: ${NATIONAL_CAP_FEEDS[key].attribution}${TAIL}`
    );
    expect(footerLine(text)).toBe(`*Data source: ${NATIONAL_CAP_FEEDS[key].attribution}${TAIL}`);
    expect(text).not.toContain(', accessed ');
  });

  it('9. only id sets the flag', () => {
    const flagged = Object.entries(NATIONAL_CAP_FEEDS)
      .filter(([, feed]) => feed.appendAccessDate === true)
      .map(([key]) => key);
    expect(flagged).toEqual(['id']);
  });
});

// ---------------------------------------------------------------------------
// get_weather_summary (G19)
// ---------------------------------------------------------------------------

describe('BMKG credit line through get_weather_summary', () => {
  it('10. a matched warning, no detail (counts-only default): the titled footer is present', async () => {
    pinClock('2026-12-20T10:00:00Z');
    const text = await callSummary(JAKARTA, [warning()]);

    expect(text).toContain(exactFooter('2026-12-20'));
  });
});
