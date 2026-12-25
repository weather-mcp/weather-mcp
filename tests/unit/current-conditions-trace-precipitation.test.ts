/**
 * get_current_conditions (NOAA path), the Recent Precipitation section.
 *
 * A US station sends no value when it was dry, and the NWS API turns a trace
 * (`P0000`, `60000`) into 0. So an amount that prints as 0 reads `trace`, and
 * an amount that is not usable has no line.
 *
 * Fake patterns follow tests/unit/current-conditions-observation-types.test.ts
 * (copied, not imported). The clock is pinned (Date only). Every row states all
 * three amounts, the absent ones included (G95).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { textOf } from '../helpers/toolResult.js';

/** Washington, DC — inside the US routing boxes, so auto routes to NOAA. */
const US_COORDS = { latitude: 38.8951, longitude: -77.0364 };
const NOW = new Date('2026-08-13T12:00:00Z');
const TEN_MINUTES_AGO = '2026-08-13T11:50:00.000Z';
const STATION_URL = 'https://api.weather.gov/stations/KAAA';

type Units = 'imperial' | 'metric';
const UNITS: Units[] = ['imperial', 'metric'];

/** The report does not hold the key at all. */
const ABSENT = Symbol('absent');

interface Amounts {
  last1: unknown;
  last3: unknown;
  last6: unknown;
}

function mm(value: unknown): unknown {
  return { unitCode: 'wmoUnit:mm', value };
}

function inches(value: unknown): unknown {
  return { unitCode: 'wmoUnit:[in_i]', value };
}

function buildFakes({ last1, last3, last6 }: Amounts) {
  const properties: Record<string, unknown> = {
    '@id': `${STATION_URL}/observations/latest`,
    '@type': 'wx:ObservationStation',
    elevation: { unitCode: 'wmoUnit:m', value: 10 },
    station: STATION_URL,
    timestamp: TEN_MINUTES_AGO,
    textDescription: 'Light Rain',
    temperature: { unitCode: 'wmoUnit:degC', value: 15 },
    windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 10 },
  };
  if (last1 !== ABSENT) properties.precipitationLastHour = last1;
  if (last3 !== ABSENT) properties.precipitationLast3Hours = last3;
  if (last6 !== ABSENT) properties.precipitationLast6Hours = last6;
  return {
    noaa: {
      getStations: vi.fn().mockResolvedValue({
        type: 'FeatureCollection',
        features: [
          {
            properties: {
              '@id': STATION_URL,
              '@type': 'wx:ObservationStation',
              elevation: { unitCode: 'wmoUnit:m', value: 10 },
              stationIdentifier: 'KAAA',
              name: 'Alpha Field',
              timeZone: 'America/New_York',
            },
          },
        ],
      }),
      getLatestObservation: vi.fn().mockResolvedValue({ properties }),
      getObservations: vi.fn().mockRejectedValue(new Error('no list expected')),
      getGridpointDataByCoordinates: vi.fn().mockResolvedValue({ properties: {} }),
    },
    openMeteo: { getCurrentConditions: vi.fn(), getWeatherDescription: vi.fn(), getClimateNormals: vi.fn() },
    ncei: { isAvailable: vi.fn().mockReturnValue(false) },
  };
}

type ToolHandler = typeof handleGetCurrentConditions | typeof handleGetWeatherSummary;

async function render(
  amounts: Amounts,
  units: Units,
  handler: ToolHandler = handleGetCurrentConditions,
  args: Record<string, unknown> = {}
): Promise<string> {
  const fakes = buildFakes(amounts);
  const result = await handler(
    { ...US_COORDS, units, ...args },
    fakes.noaa as unknown as NOAAService,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.ncei as unknown as NCEIService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
  return textOf(result);
}

const HEADING = '## Recent Precipitation';

/** The heading and the lines under it, or an empty list when there is no section. */
function precipitationSection(text: string): string[] {
  const lines = text.split('\n');
  const start = lines.indexOf(HEADING);
  if (start === -1) return [];
  const rest = lines.slice(start);
  const end = rest.findIndex(line => line === '' || line === '---');
  return end === -1 ? rest : rest.slice(0, end);
}

function expectNoZeroAmount(text: string): void {
  expect(text).not.toContain('0.00 in');
  expect(text).not.toContain('** 0.0 mm');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('an amount that prints as 0, or is less than a station can measure, is a trace', () => {
  for (const units of UNITS) {
    it.each([
      ['Last Hour', { last1: mm(0), last3: ABSENT, last6: ABSENT }],
      ['Last 3 Hours', { last1: ABSENT, last3: mm(0), last6: ABSENT }],
      ['Last 6 Hours', { last1: ABSENT, last3: ABSENT, last6: mm(0) }],
    ])(`${units}: 0 in the %s`, async (label, amounts) => {
      const text = await render(amounts, units);
      expect(precipitationSection(text)).toEqual([HEADING, `**${label}:** trace`]);
      expectNoZeroAmount(text);
    });
  }

  it.each<[Units, number, string]>([
    ['imperial', 0.1, 'trace'],
    ['metric', 0.1, 'trace'],
    ['metric', 0.126, 'trace'],
    ['metric', 0.127, '0.1 mm'],
    ['imperial', 0.254, '0.01 in'],
    ['metric', 0.254, '0.3 mm'],
    ['imperial', 0.126, 'trace'],
    ['imperial', 0.127, '0.01 in'],
    ['imperial', 0.13, '0.01 in'],
    ['metric', 0.04, 'trace'],
    ['metric', 0.05, 'trace'],
    ['metric', 0.06, 'trace'],
    ['imperial', 0.3, '0.01 in'],
    ['metric', 0.3, '0.3 mm'],
  ])('%s: %d mm prints %s', async (units, amount, expected) => {
    const text = await render({ last1: mm(amount), last3: ABSENT, last6: ABSENT }, units);
    expect(precipitationSection(text)).toEqual([HEADING, `**Last Hour:** ${expected}`]);
    expectNoZeroAmount(text);
  });

  it('reads a report in inches', async () => {
    const text = await render({ last1: inches(0), last3: inches(0.5), last6: ABSENT }, 'imperial');
    expect(precipitationSection(text)).toEqual([
      HEADING,
      '**Last Hour:** trace',
      '**Last 3 Hours:** 0.50 in',
    ]);
    expectNoZeroAmount(text);
  });

  it.each<[Units, string, string]>([
    ['imperial', '0.20 in', '0.55 in'],
    ['metric', '5.0 mm', '14.0 mm'],
  ])('%s: a trace beside measured amounts', async (units, threeHours, sixHours) => {
    const text = await render({ last1: mm(0), last3: mm(5), last6: mm(14) }, units);
    expect(precipitationSection(text)).toEqual([
      HEADING,
      '**Last Hour:** trace',
      `**Last 3 Hours:** ${threeHours}`,
      `**Last 6 Hours:** ${sixHours}`,
    ]);
    expectNoZeroAmount(text);
  });

  it('reads the same through get_weather_summary', async () => {
    const text = await render(
      { last1: mm(0), last3: ABSENT, last6: ABSENT },
      'imperial',
      handleGetWeatherSummary,
      { include: ['current'] }
    );
    expect(text.split('\n')).toContain('**Last Hour:** trace');
    expectNoZeroAmount(text);
  });
});

describe('an amount that is not usable has no line', () => {
  const UNUSABLE: Array<[string, unknown]> = [
    ['null', mm(null)],
    ['an absent quantity', ABSENT],
    ['an absent value', { unitCode: 'wmoUnit:mm' }],
    ['NaN', mm(NaN)],
    ['Infinity', mm(Infinity)],
    ['a string', mm('5')],
    ['-1', mm(-1)],
    // Prints as 0, but it is no trace: no station measured it.
    ['-0.001', mm(-0.001)],
    ['a number with no unit', { value: 5 }],
  ];

  for (const [units, threeHours] of [['imperial', '0.20 in'], ['metric', '5.0 mm']] as Array<[Units, string]>) {
    it.each(UNUSABLE)(`${units}: %s in the last hour leaves the 3-hour line alone`, async (_shape, last1) => {
      const text = await render({ last1, last3: mm(5), last6: ABSENT }, units);
      expect(precipitationSection(text)).toEqual([HEADING, `**Last 3 Hours:** ${threeHours}`]);
    });

    it.each([
      ['NaN', NaN],
      ['Infinity', Infinity],
      ['-1', -1],
      ['-0.001', -0.001],
      ['null', null],
    ])(`${units}: prints no heading when all three are %s`, async (_shape, value) => {
      const text = await render({ last1: mm(value), last3: mm(value), last6: mm(value) }, units);
      // The report itself was read, so the missing section is not a missing answer.
      expect(text).toContain(units === 'imperial' ? '**Temperature:** 59°F' : '**Temperature:** 15°C');
      expect(text).not.toContain(HEADING);
    });

    it(`${units}: -0 is 0, so it is a trace`, async () => {
      const text = await render({ last1: mm(-0), last3: ABSENT, last6: ABSENT }, units);
      expect(precipitationSection(text)).toEqual([HEADING, '**Last Hour:** trace']);
    });
  }
});
