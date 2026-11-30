/**
 * Unit tests for the METAR thermal-stress lines (T2, metar-thermal-stress plan):
 * the inputs (fixed native units, sustained wind only), the three frostbite
 * bases, the WBGT sun caveats at the station and at the observation's own time,
 * the gaps, the placement, and the unchanged mild output.
 *
 * Exercises the real `handleGetCurrentConditions` path with plain fake services.
 * Every expected figure is computed here from the real pure functions, never
 * typed by hand (G36). Assertions read the one thermal line, not the report (G96).
 * Unit preferences are set per call (`units`), never through env.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import {
  calculateSimplifiedWbgtF,
  calculateWindChillF,
  getFrostbiteRisk,
  getWbgtCategory
} from '../../src/utils/thermalStress.js';
import { isSunUp } from '../../src/utils/astronomy.js';
import {
  celsiusToFahrenheit,
  fahrenheitToCelsius,
  knotsToMph,
  relativeHumidityFromDewpoint
} from '../../src/utils/units.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AcisService } from '../../src/services/acis.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { BoundingBox, MetarObservation } from '../../src/types/aviationWeather.js';

// ---------------------------------------------------------------------------
// Fixtures — copied from tests/unit/metar-handler.test.ts's minimum pattern
// (base-tree fact 8).
// ---------------------------------------------------------------------------

/** Seattle, WA — a US point, well inside the NOAA routing box. */
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
}

/** obsTime relative to "now" so fixtures never rot into staleness by clock drift. */
function obsTimeMinutesAgo(ageMinutes: number): number {
  return Math.round((Date.now() - ageMinutes * 60000) / 1000);
}

/**
 * A complete, "good" METAR observation near the requested point (~1 km
 * offset, comfortably inside the near band), fresh (20 minutes old).
 * Individual tests override just the fields under test.
 */
function buildMetarObservation(overrides: Partial<MetarObservation> = {}): MetarObservation {
  const nowIso = new Date().toISOString();
  return {
    icaoId: 'KSEA',
    name: 'Seattle-Tacoma Intl',
    lat: SEATTLE.latitude + 0.01,
    lon: SEATTLE.longitude + 0.01,
    elev: 130,
    obsTime: obsTimeMinutesAgo(20),
    reportTime: nowIso,
    receiptTime: nowIso,
    rawOb: 'METAR KSEA 131453Z 19006KT 10SM FEW250 20/10 A3000',
    metarType: 'METAR',
    qcField: 0,
    temp: 20,
    dewp: 10,
    wdir: 190,
    wspd: 6,
    wgst: 18,
    altim: 1015,
    slp: 1016,
    visib: 10,
    clouds: [{ cover: 'FEW', base: 25000 }],
    fltCat: 'VFR',
    wxString: 'BR',
    ...overrides,
  };
}

function buildAviationFake(...tierResponses: MetarObservation[][]) {
  const fn = vi.fn<(box: BoundingBox) => Promise<MetarObservation[]>>();
  for (const response of tierResponses) {
    fn.mockResolvedValueOnce(response);
  }
  fn.mockResolvedValue([]);
  return { getMetarsInBoundingBox: fn };
}

function buildNoaaFake() {
  return {
    getCurrentConditions: vi.fn().mockRejectedValue(new Error('NOAA not expected on the METAR path')),
    getStations: vi.fn().mockRejectedValue(new Error('NOAA not expected on the METAR path')),
    getLatestObservation: vi.fn().mockRejectedValue(new Error('NOAA not expected on the METAR path')),
    getGridpointDataByCoordinates: vi.fn().mockRejectedValue(new Error('NOAA not expected on the METAR path')),
  };
}

function buildOpenMeteoFake() {
  return {
    getCurrentConditions: vi.fn().mockRejectedValue(new Error('Open-Meteo not expected on the METAR path')),
    getWeatherDescription: vi.fn((code: number) => `TESTWX-${code}`),
    getClimateNormals: vi.fn().mockRejectedValue(new Error('normals not requested in these tests')),
  };
}

function buildNceiFake() {
  return { isAvailable: vi.fn().mockReturnValue(false) };
}

interface Fakes {
  noaa: ReturnType<typeof buildNoaaFake>;
  openMeteo: ReturnType<typeof buildOpenMeteoFake>;
  ncei: ReturnType<typeof buildNceiFake>;
  locationStore: Record<string, never>;
  geocoding: Record<string, never>;
}

function buildFakes(): Fakes {
  return {
    noaa: buildNoaaFake(),
    openMeteo: buildOpenMeteoFake(),
    ncei: buildNceiFake(),
    locationStore: {},
    geocoding: {},
  };
}

function callCurrentConditions(
  args: Record<string, unknown>,
  fakes: Fakes,
  aviationWeatherService: { getMetarsInBoundingBox: ReturnType<typeof vi.fn> }
) {
  return handleGetCurrentConditions(
    args,
    fakes.noaa as unknown as NOAAService,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.ncei as unknown as NCEIService,
    fakes.locationStore as unknown as LocationStore,
    fakes.geocoding as unknown as GeocodingService,
    undefined as unknown as AcisService | undefined,
    aviationWeatherService as unknown as AviationWeatherService
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Frozen clocks (G67). Seattle, 2026-06-21: noon PDT and 3 am PDT. */
const DAY_NOW = Date.parse('2026-06-21T19:00:00Z');
const NIGHT_NOW = Date.parse('2026-06-21T10:00:00Z');
const MIN = 60_000;

beforeEach(() => {
  // Only Date is faked: the handler awaits promises, never timers.
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

/** A fixture observed `ageMin` minutes before `nowMs`, with the clock frozen at `nowMs`. */
function freeze(nowMs: number): void {
  vi.setSystemTime(new Date(nowMs));
}
function observedAt(nowMs: number, ageMin = 20): number {
  return Math.round((nowMs - ageMin * MIN) / 1000);
}

/** A fresh object with the named fields deleted (G95: absent, not `undefined`). */
function without(obs: MetarObservation, ...keys: Array<keyof MetarObservation>): MetarObservation {
  const copy: MetarObservation = { ...obs };
  for (const key of keys) {
    delete copy[key];
    expect(key in copy).toBe(false);
  }
  return copy;
}

async function render(obs: MetarObservation, units: 'imperial' | 'metric' = 'imperial'): Promise<string> {
  const result = await callCurrentConditions(
    { ...SEATTLE, source: 'metar', units },
    buildFakes(),
    buildAviationFake([obs])
  );
  return textOf(result);
}

const FROSTBITE_RE = /^🥶 .*$/mu;
const HEAT_RE = /^🥵 .*$/mu;

function line(text: string, re: RegExp): string {
  const match = text.match(re);
  if (!match) {
    throw new Error(`No matching line ${String(re)} in:\n${text}`);
  }
  return match[0];
}

/** What the frostbite line must be, from the real functions. */
function expectedFrostbite(
  valueF: number,
  basis: 'windChill' | 'airTempCalm' | 'airTempNoWind',
  units: 'imperial' | 'metric' = 'imperial'
): string {
  const rounded = Math.round(valueF);
  const risk = getFrostbiteRisk(rounded);
  if (!risk) throw new Error('fixture is outside the frostbite bands');
  const shown = units === 'metric' ? `${Math.round(fahrenheitToCelsius(rounded))}°C` : `${rounded}°F`;
  const lead =
    basis === 'windChill'
      ? `wind chill ${shown} — `
      : basis === 'airTempCalm'
        ? `air temperature ${shown} in calm air — `
        : `air temperature ${shown}, wind not reported — `;
  const trail = basis === 'airTempNoWind' ? ', sooner if it is windy' : '';
  return `🥶 **Frostbite risk (${risk.level}):** ${lead}exposed skin can freeze in ${risk.timeToFrostbite}${trail}. Cover all skin and limit time outdoors.`;
}

const FULL_SUN =
  '*Estimated from temperature and humidity assuming full sun; thresholds vary with acclimatization.*';
const NIGHT =
  '*Estimated from temperature and humidity assuming full sun, but the sun was down at observation time, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*';
const OVERCAST =
  '*Estimated from temperature and humidity assuming full sun, but the sky was overcast at observation time, so actual heat stress is likely lower than estimated. Thresholds vary with acclimatization.*';

/** What the heat line must be, from the real functions. */
function expectedHeat(tempC: number, dewC: number, caveat: string): string {
  const tempF = celsiusToFahrenheit(tempC);
  const wbgt = calculateSimplifiedWbgtF(tempF, relativeHumidityFromDewpoint(tempC, dewC));
  if (wbgt === null) throw new Error('fixture is outside the WBGT domain');
  const rounded = Math.round(wbgt);
  const category = getWbgtCategory(rounded);
  if (!category) throw new Error('fixture is outside the WBGT bands');
  const action = category.description.charAt(0).toLowerCase() + category.description.slice(1);
  return `🥵 **Heat stress (${category.level}):** estimated WBGT ${rounded}°F — ${action} ${caveat}`;
}

/** The first instant (ms) at which the sun is down at a place, between two instants that bracket a sunset. */
function sunsetMs(lat: number, lon: number, upMs: number, downMs: number): number {
  expect(isSunUp(lat, lon, new Date(upMs))).toBe(true);
  expect(isSunUp(lat, lon, new Date(downMs))).toBe(false);
  let lo = upMs;
  let hi = downMs;
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2);
    if (isSunUp(lat, lon, new Date(mid))) lo = mid;
    else hi = mid;
  }
  return hi;
}

// ---------------------------------------------------------------------------
// 1. Frostbite
// ---------------------------------------------------------------------------

describe('METAR frostbite line — value, band and bases', () => {
  // -30 C / 19 kt: raw wind chill -51.9 F (printed with node before writing, G36).
  // Not 20 kt, whose raw value -52.514 sits 0.014 from a .5 rounding half.
  // Rounds to -52, two degrees from the nearest band edge. wgst 40 kt is
  // carried so a gust fed in place of the sustained wind shows (M10).
  const COLD = buildMetarObservation({
    temp: -30,
    dewp: -34,
    wspd: 19,
    wgst: 40,
    obsTime: observedAt(NIGHT_NOW)
  });

  it('echoes the wind chill computed from the sustained wind in native units', async () => {
    freeze(NIGHT_NOW);
    const raw = calculateWindChillF(celsiusToFahrenheit(-30), knotsToMph(19));
    expect(raw).not.toBeNull();
    expect(Math.round(raw as number)).toBe(-52);
    const text = await render(COLD);
    expect(line(text, FROSTBITE_RE)).toBe(expectedFrostbite(raw as number, 'windChill'));
    expect(line(text, FROSTBITE_RE)).toContain('Very High');
  });

  it('shows the same level in the caller unit under metric, with no Fahrenheit', async () => {
    freeze(NIGHT_NOW);
    const raw = calculateWindChillF(celsiusToFahrenheit(-30), knotsToMph(19)) as number;
    const metric = line(await render(COLD, 'metric'), FROSTBITE_RE);
    expect(metric).toBe(expectedFrostbite(raw, 'windChill', 'metric'));
    expect(metric).not.toContain('°F');
    expect(metric).toContain('Very High');
  });

  it('calm air (0 and 2 kt) names the air temperature; 3 kt computes a wind chill (seam 3 mph = 2.607 kt)', async () => {
    freeze(NIGHT_NOW);
    const tempF = celsiusToFahrenheit(-30);
    // literal knots (G160): 2 kt is 2.30 mph, below the 3 mph seam; 3 kt is 3.45 mph.
    for (const wspd of [0, 2]) {
      const text = await render({ ...COLD, wspd });
      expect(line(text, FROSTBITE_RE)).toBe(expectedFrostbite(tempF, 'airTempCalm'));
    }
    const three = calculateWindChillF(tempF, knotsToMph(3));
    expect(three).not.toBeNull();
    const text3 = await render({ ...COLD, wspd: 3 });
    expect(line(text3, FROSTBITE_RE)).toBe(expectedFrostbite(three as number, 'windChill'));
  });

  it('absent or null wind says wind was not reported', async () => {
    freeze(NIGHT_NOW);
    const tempF = celsiusToFahrenheit(-30);
    const absent = without(COLD, 'wspd');
    expect(line(await render(absent), FROSTBITE_RE)).toBe(expectedFrostbite(tempF, 'airTempNoWind'));
    const nulled = { ...COLD, wspd: null };
    expect(line(await render(nulled), FROSTBITE_RE)).toBe(expectedFrostbite(tempF, 'airTempNoWind'));
    expect(line(await render(absent), FROSTBITE_RE)).toContain(', sooner if it is windy');
  });

  it('renders no frostbite line when the temperature is absent', async () => {
    freeze(NIGHT_NOW);
    const text = await render(without(COLD, 'temp'));
    expect(text).not.toMatch(FROSTBITE_RE);
    expect(text).not.toMatch(HEAT_RE);
  });
});

// ---------------------------------------------------------------------------
// 2. Heat and the sun caveats
// ---------------------------------------------------------------------------

describe('METAR heat-stress line — station sun and sky at the observation time', () => {
  // 35 C / dew 26 C / 8 kt. Band and figure are the same on every row; only
  // the caveat moves.
  const HOT = { temp: 35, dewp: 26, wspd: 8 } as const;

  function hot(nowMs: number, overrides: Partial<MetarObservation>): MetarObservation {
    const obs = buildMetarObservation({ ...HOT, obsTime: observedAt(nowMs), ...overrides });
    return obs;
  }
  function sunUpAtObs(obs: MetarObservation): boolean {
    return isSunUp(obs.lat, obs.lon, new Date(obs.obsTime * 1000));
  }

  const rows: Array<{
    name: string;
    now: number;
    sunUp: boolean;
    build: () => MetarObservation;
    caveat: string;
  }> = [
    {
      name: 'day, FEW cloud: the unchanged full-sun caveat',
      now: DAY_NOW,
      sunUp: true,
      build: () => hot(DAY_NOW, { clouds: [{ cover: 'FEW', base: 3000 }] }),
      caveat: FULL_SUN
    },
    {
      name: 'night: the night caveat',
      now: NIGHT_NOW,
      sunUp: false,
      build: () => hot(NIGHT_NOW, { clouds: [{ cover: 'FEW', base: 3000 }] }),
      caveat: NIGHT
    },
    {
      name: 'day, OVC: the overcast caveat',
      now: DAY_NOW,
      sunUp: true,
      build: () => hot(DAY_NOW, { clouds: [{ cover: 'OVC', base: 800 }] }),
      caveat: OVERCAST
    },
    {
      name: 'day, OVX (this feed spells VV002 as OVX): the overcast caveat',
      now: DAY_NOW,
      sunUp: true,
      build: () =>
        hot(DAY_NOW, {
          clouds: [{ cover: 'OVX', base: 200 }],
          rawOb: 'METAR KSEA 211853Z 19008KT 1/2SM FG VV002 35/26 A2994'
        }),
      caveat: OVERCAST
    },
    {
      name: 'day, empty cloud list: neither, so full sun',
      now: DAY_NOW,
      sunUp: true,
      build: () => hot(DAY_NOW, { clouds: [] }),
      caveat: FULL_SUN
    },
    {
      name: 'day, cloud list absent: neither, so full sun',
      now: DAY_NOW,
      sunUp: true,
      build: () => without(hot(DAY_NOW, {}), 'clouds'),
      caveat: FULL_SUN
    },
    {
      name: 'day, a broken layer under an overcast one: overcast wins',
      now: DAY_NOW,
      sunUp: true,
      build: () =>
        hot(DAY_NOW, {
          clouds: [
            { cover: 'BKN', base: 1500 },
            { cover: 'OVC', base: 4000 }
          ]
        }),
      caveat: OVERCAST
    },
    {
      name: 'night AND OVC (G59 combination): night wins',
      now: NIGHT_NOW,
      sunUp: false,
      build: () => hot(NIGHT_NOW, { clouds: [{ cover: 'OVC', base: 800 }] }),
      caveat: NIGHT
    }
  ];

  for (const row of rows) {
    it(row.name, async () => {
      freeze(row.now);
      const obs = row.build();
      expect(sunUpAtObs(obs)).toBe(row.sunUp);
      const text = await render(obs);
      expect(line(text, HEAT_RE)).toBe(expectedHeat(35, 26, row.caveat));
    });
  }

  it('the band and the WBGT figure are identical across every sun row', async () => {
    const prefix = (s: string): string => s.slice(0, s.indexOf(' — '));
    const seen = new Set<string>();
    for (const row of rows) {
      freeze(row.now);
      seen.add(prefix(line(await render(row.build()), HEAT_RE)));
    }
    expect(seen.size).toBe(1);
  });

  describe('the station, not the requested point, and the observation time, not the clock', () => {
    // Station 1.5 degrees of longitude west of the requested point, so its sunset is later.
    const STATION_LON = SEATTLE.longitude - 1.5;
    const EVENING_UP = Date.parse('2026-06-22T02:00:00Z');
    const EVENING_DOWN = Date.parse('2026-06-22T06:00:00Z');
    const stationSunset = sunsetMs(SEATTLE.latitude, STATION_LON, EVENING_UP, EVENING_DOWN);
    const pointSunset = sunsetMs(SEATTLE.latitude, SEATTLE.longitude, EVENING_UP, EVENING_DOWN);

    it('M1: the sun is judged at the station when it differs from the point', async () => {
      expect(pointSunset).toBeLessThan(stationSunset);
      const obsMs = Math.floor((pointSunset + stationSunset) / 2);
      freeze(obsMs + 20 * MIN);
      const obs = buildMetarObservation({
        ...HOT,
        lat: SEATTLE.latitude,
        lon: STATION_LON,
        obsTime: Math.round(obsMs / 1000)
      });
      // precondition: station up, point down, at obsTime
      expect(isSunUp(obs.lat, obs.lon, new Date(obs.obsTime * 1000))).toBe(true);
      expect(isSunUp(SEATTLE.latitude, SEATTLE.longitude, new Date(obs.obsTime * 1000))).toBe(false);
      const text = await render(obs);
      expect(line(text, HEAT_RE)).toBe(expectedHeat(35, 26, FULL_SUN));
    });

    it('M2: the sun is judged at obsTime, not at the server clock', async () => {
      const obsMs = stationSunset - 10 * MIN;
      const nowMs = obsMs + 80 * MIN;
      freeze(nowMs);
      const obs = buildMetarObservation({
        ...HOT,
        lat: SEATTLE.latitude,
        lon: STATION_LON,
        obsTime: Math.round(obsMs / 1000)
      });
      // precondition: up at obsTime, down at the clock
      expect(isSunUp(obs.lat, obs.lon, new Date(obs.obsTime * 1000))).toBe(true);
      expect(isSunUp(obs.lat, obs.lon, new Date(nowMs))).toBe(false);
      const text = await render(obs);
      expect(line(text, HEAT_RE)).toBe(expectedHeat(35, 26, FULL_SUN));
    });
  });
});

// ---------------------------------------------------------------------------
// 3. Gaps
// ---------------------------------------------------------------------------

describe('METAR heat-stress line — missing inputs', () => {
  // 45 C is hot enough that a dew point read as relative humidity 0 would
  // still cross the gate, so an invented 0 % cannot hide (M9).
  const HOT_NO_DEW = buildMetarObservation({ temp: 45, dewp: 20, wspd: 8, obsTime: observedAt(DAY_NOW) });

  it('precondition: relative humidity 0 would cross the WBGT gate at this temperature', () => {
    const wbgt = calculateSimplifiedWbgtF(celsiusToFahrenheit(45), 0);
    expect(Math.round(wbgt as number)).toBeGreaterThanOrEqual(80);
  });

  it('absent dew point renders no heat line and no NaN or undefined', async () => {
    freeze(DAY_NOW);
    const text = await render(without(HOT_NO_DEW, 'dewp'));
    expect(text).not.toMatch(HEAT_RE);
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('undefined');
  });

  it('null dew point renders no heat line and no NaN or undefined', async () => {
    freeze(DAY_NOW);
    const text = await render({ ...HOT_NO_DEW, dewp: null });
    expect(text).not.toMatch(HEAT_RE);
    expect(text).not.toContain('NaN');
    expect(text).not.toContain('undefined');
  });

  it('with the dew point present the same fixture does render the heat line', async () => {
    freeze(DAY_NOW);
    expect(await render(HOT_NO_DEW)).toMatch(HEAT_RE);
  });
});

// ---------------------------------------------------------------------------
// 4. Placement
// ---------------------------------------------------------------------------

describe('METAR thermal-stress line — placement', () => {
  it('the line follows the Temperature line and precedes the Wind line', async () => {
    freeze(NIGHT_NOW);
    const text = await render(buildMetarObservation({ temp: -30, dewp: -34, wspd: 19, obsTime: observedAt(NIGHT_NOW) }));
    const lines = text.split('\n');
    const at = lines.findIndex(l => l.startsWith('**Temperature:**'));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(lines[at + 1]).toMatch(/^🥶 /u);
    expect(lines[at + 2]).toMatch(/^\*\*Wind:\*\*/);
  });

  it('the heat line follows the Temperature line and precedes the Wind line', async () => {
    freeze(DAY_NOW);
    const text = await render(buildMetarObservation({ temp: 35, dewp: 26, wspd: 8, obsTime: observedAt(DAY_NOW) }));
    const lines = text.split('\n');
    const at = lines.findIndex(l => l.startsWith('**Temperature:**'));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(lines[at + 1]).toMatch(/^🥵 /u);
    expect(lines[at + 2]).toMatch(/^\*\*Wind:\*\*/);
  });
});

// ---------------------------------------------------------------------------
// 5. Mild output is unchanged
// ---------------------------------------------------------------------------

describe('METAR thermal-stress line — moderate observation', () => {
  it('renders neither line, in imperial and in metric', async () => {
    freeze(DAY_NOW);
    const obs = buildMetarObservation({ obsTime: observedAt(DAY_NOW) });
    for (const units of ['imperial', 'metric'] as const) {
      const text = await render(obs, units);
      expect(text).not.toMatch(/^🥶 /mu);
      expect(text).not.toMatch(/^🥵 /mu);
    }
  });
});
