/**
 * What a NOAA forecast period prints when a field is missing or unreadable, and its wind in the
 * caller's unit (T3 of .devdocs/plan-noaa-forecast-gaps-impl.md; D3, D4 and D5 of the design).
 *
 * Driven through `handleGetForecast` and `handleGetWeatherSummary` with a fake NOAA service.
 * The US and SI fixtures are separate, as NWS sends them: F with mph, C with km/h, the prose too.
 * The `BASE` texts are the output of the commit before this change (e70ea339).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DateTime, Settings } from 'luxon';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { logger } from '../../src/utils/logger.js';
import { withReadableTimes } from '../../src/utils/noaaForecastPeriod.js';
import { textOf } from '../helpers/toolResult.js';

const PHOENIX = { latitude: 33.45, longitude: -112.07 };
const METRIC = { units: 'metric' };
const KNOTS = { wind_speed_unit: 'kn' };

type Fields = Record<string, unknown>;

/** One 12-hour daily period; `index` 0 is the day of 15 July 2026 in Phoenix. */
const span = (index: number, hours: number): Fields => {
  const at = (n: number): string =>
    `${new Date(Date.UTC(2026, 6, 15, 6) + n * hours * 3_600_000).toISOString().slice(0, 19)}-07:00`;
  return { number: index + 1, startTime: at(index), endTime: at(index + 1) };
};
const percent = (value: unknown): Fields => ({ unitCode: 'wmoUnit:percent', value });

const DAY_US: Fields = {
  ...span(0, 12), name: 'Wednesday', isDaytime: true, temperature: 101, temperatureUnit: 'F',
  temperatureTrend: 'falling', probabilityOfPrecipitation: percent(30), windSpeed: '7 to 16 mph',
  windDirection: 'W', shortForecast: 'Sunny', detailedForecast: 'Sunny. West wind 7 to 16 mph, with gusts as high as 26 mph.',
};
const NIGHT_US: Fields = {
  ...span(1, 12), name: 'Wednesday Night', isDaytime: false, temperature: 58, temperatureUnit: 'F',
  temperatureTrend: null, probabilityOfPrecipitation: percent(0), windSpeed: '5 mph',
  windDirection: '', shortForecast: 'Clear', detailedForecast: 'Clear. Light wind around 5 mph.',
};
const DAY_SI: Fields = {
  ...DAY_US, temperature: 38, temperatureUnit: 'C', windSpeed: '11 to 26 km/h',
  detailedForecast: 'Sunny. West wind 11 to 26 km/h, with gusts as high as 42 km/h.',
};
const NIGHT_SI: Fields = {
  ...NIGHT_US, temperature: 14, temperatureUnit: 'C', windSpeed: '8 km/h',
  detailedForecast: 'Clear. Light wind around 8 km/h.',
};
const hourOf = (period: Fields, index: number): Fields => ({
  ...period, ...span(index, 1), name: '', detailedForecast: '', temperatureTrend: null, relativeHumidity: percent(20 + index),
});

/** 5 mm of rain in the first 12 hours, 10 mm in the next. */
const RAIN = {
  uom: 'wmoUnit:mm',
  values: [
    { validTime: '2026-07-15T13:00:00+00:00/PT12H', value: 5 },
    { validTime: '2026-07-16T01:00:00+00:00/PT12H', value: 10 },
  ],
};

function fakeNoaa(periods: unknown[], rain = false) {
  const response = {
    properties: {
      units: 'us',
      updateTime: '2026-07-15T00:00:00-07:00',
      elevation: { unitCode: 'wmoUnit:m', value: 330 },
      periods,
    },
  };
  return {
    getPointData: vi.fn().mockResolvedValue({ properties: { gridId: 'PSR', gridX: 159, gridY: 57, timeZone: 'America/Phoenix' } }),
    getForecast: vi.fn().mockResolvedValue(response),
    getHourlyForecast: vi.fn().mockResolvedValue(response),
    getGridpointData: vi.fn().mockResolvedValue({ properties: rain ? { quantitativePrecipitation: RAIN } : {} }),
  };
}

const OPEN_METEO = {
  getForecast: vi.fn().mockRejectedValue(new Error('Open-Meteo must not be called')),
  // Normals are stored in °F and inches.
  getClimateNormals: vi.fn().mockResolvedValue({ tempHigh: 95, tempLow: 50, precipitation: 0.1, source: 'Open-Meteo', month: 7, day: 15 }),
} as unknown as OpenMeteoService;
const NCEI = { isAvailable: () => false } as unknown as NCEIService;

/** U+202F and U+00A0 before AM / PM become plain spaces (G75, G259). */
const plain = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');

async function render(periods: unknown[], args: Fields = {}, rain = false): Promise<string> {
  const result = await handleGetForecast(
    { ...PHOENIX, source: 'noaa', days: 1, ...args },
    fakeNoaa(periods, rain) as unknown as NOAAService,
    OPEN_METEO,
    {} as LocationStore,
    {} as GeocodingService,
    NCEI,
    undefined, undefined, undefined, undefined, undefined, undefined,
    rain
  );
  return plain(textOf(result));
}

/** One period's block, its heading left out: up to the next heading or the footer (G96). */
function block(text: string, heading: string): string {
  const start = text.indexOf(`## ${heading}\n`);
  expect(start, `heading ${heading}`).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + heading.length + 4);
  return rest.slice(0, rest.search(/## |---\n/));
}

const without = (period: Fields, field: string): Fields => {
  const copy = { ...period };
  delete copy[field];
  return copy;
};

function expectClean(text: string): void {
  expect(text).not.toMatch(/undefined|null|\[object|NaN/);
}

const CONVERTED = 'The wind lines are converted to';
const countOf = (text: string, part: string): number => text.split(part).length - 1;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-15T13:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// Whole answers, unchanged
// ---------------------------------------------------------------------------

const BASE = {
  usDaily: [
    '# Weather Forecast (Daily)',
    '',
    '**Location:** 33.4500, -112.0700',
    '**Elevation:** 1083ft',
    '**Timezone:** America/Phoenix',
    '**Updated:** Jul 15, 2026, 12:00 AM',
    '**Showing:** 2 periods',
    '',
    '## Wednesday',
    '**Temperature:** 101°F (falling)',
    '**Precipitation Chance:** 30%',
    '**Wind:** 7 to 16 mph W',
    '**Forecast:** Sunny',
    '',
    'Sunny. West wind 7 to 16 mph, with gusts as high as 26 mph.',
    '',
    '## Wednesday Night',
    '**Temperature:** 58°F',
    '**Precipitation Chance:** 0%',
    '**Wind:** 5 mph ',
    '**Forecast:** Clear',
    '',
    'Clear. Light wind around 5 mph.',
    '',
    '---',
    '*Data source: NOAA National Weather Service (US)*',
    '',
  ],
  siDaily: [
    '# Weather Forecast (Daily)',
    '',
    '**Location:** 33.4500, -112.0700',
    '**Elevation:** 330m',
    '**Timezone:** America/Phoenix',
    '**Updated:** Jul 15, 2026, 00:00',
    '**Showing:** 2 periods',
    '',
    '## Wednesday',
    '**Temperature:** 38°C (falling)',
    '**Precipitation Chance:** 30%',
    '**Wind:** 11 to 26 km/h W',
    '**Forecast:** Sunny',
    '',
    'Sunny. West wind 11 to 26 km/h, with gusts as high as 42 km/h.',
    '',
    '## Wednesday Night',
    '**Temperature:** 14°C',
    '**Precipitation Chance:** 0%',
    '**Wind:** 8 km/h ',
    '**Forecast:** Clear',
    '',
    'Clear. Light wind around 8 km/h.',
    '',
    '---',
    '*Data source: NOAA National Weather Service (US)*',
    '',
  ],
  usHourly: [
    '# Weather Forecast (Hourly)',
    '',
    '**Location:** 33.4500, -112.0700',
    '**Elevation:** 1083ft',
    '**Timezone:** America/Phoenix',
    '**Updated:** Jul 15, 2026, 12:00 AM',
    '**Showing:** 2 hours',
    '',
    '*NOAA\'s hourly forecast is a human-adjusted grid product: its precipitation probability is a chance over the whole grid box, republished on the forecaster\'s cadence rather than the model\'s. For a faster-cadence model view use source: "openmeteo".*',
    '',
    '*NOAA publishes 2 hours (about 0.1 days) of hourly forecast; showing 2 of the 24 hours requested. For a longer horizon use source: "openmeteo".*',
    '',
    '## Jul 15, 2026, 6:00 AM',
    '**Temperature:** 101°F',
    '**Precipitation Chance:** 30%',
    '**Wind:** 7 to 16 mph W',
    '**Humidity:** 20%',
    '**Forecast:** Sunny',
    '',
    '## Jul 15, 2026, 7:00 AM',
    '**Temperature:** 58°F',
    '**Precipitation Chance:** 0%',
    '**Wind:** 5 mph ',
    '**Humidity:** 21%',
    '**Forecast:** Clear',
    '',
    '---',
    '*Data source: NOAA National Weather Service (US)*',
    '',
  ],
  siHourly: [
    '# Weather Forecast (Hourly)',
    '',
    '**Location:** 33.4500, -112.0700',
    '**Elevation:** 330m',
    '**Timezone:** America/Phoenix',
    '**Updated:** Jul 15, 2026, 00:00',
    '**Showing:** 2 hours',
    '',
    '*NOAA\'s hourly forecast is a human-adjusted grid product: its precipitation probability is a chance over the whole grid box, republished on the forecaster\'s cadence rather than the model\'s. For a faster-cadence model view use source: "openmeteo".*',
    '',
    '*NOAA publishes 2 hours (about 0.1 days) of hourly forecast; showing 2 of the 24 hours requested. For a longer horizon use source: "openmeteo".*',
    '',
    '## Jul 15, 2026, 06:00',
    '**Temperature:** 38°C',
    '**Precipitation Chance:** 30%',
    '**Wind:** 11 to 26 km/h W',
    '**Humidity:** 20%',
    '**Forecast:** Sunny',
    '',
    '## Jul 15, 2026, 07:00',
    '**Temperature:** 14°C',
    '**Precipitation Chance:** 0%',
    '**Wind:** 8 km/h ',
    '**Humidity:** 21%',
    '**Forecast:** Clear',
    '',
    '---',
    '*Data source: NOAA National Weather Service (US)*',
    '',
  ],
};

function expectBase(key: keyof typeof BASE, text: string): void {
  expect(text).toBe(BASE[key].join('\n'));
}

describe('a clean NOAA forecast in the units NWS sent is unchanged, byte for byte', () => {
  it('daily, default units (an empty direction keeps its trailing space)', async () => {
    expectBase('usDaily', await render([DAY_US, NIGHT_US]));
  });
  it('daily, plain metric', async () => {
    expectBase('siDaily', await render([DAY_SI, NIGHT_SI], METRIC));
  });
  it('hourly, default units', async () => {
    expectBase('usHourly', await render([hourOf(DAY_US, 0), hourOf(NIGHT_US, 1)], { granularity: 'hourly' }));
  });
  it('hourly, plain metric', async () => {
    expectBase('siHourly', await render([hourOf(DAY_SI, 0), hourOf(NIGHT_SI, 1)], { granularity: 'hourly', ...METRIC }));
  });
});

// ---------------------------------------------------------------------------
// One bad field at a time
// ---------------------------------------------------------------------------

const VALUE_OBJECT = { unitCode: 'wmoUnit:km_h-1', value: 11 };

/** [title, field, the bad value (`undefined` deletes the key), the line that goes, or its replacement] */
const BAD_FIELDS: Array<[string, string, unknown, RegExp, string]> = [
  ['no wind', 'windSpeed', undefined, /\*\*Wind:\*\*.*\n/, ''],
  ['an empty wind', 'windSpeed', '', /\*\*Wind:\*\*.*\n/, ''],
  ['a value object as wind', 'windSpeed', VALUE_OBJECT, /\*\*Wind:\*\*.*\n/, ''],
  ['no direction', 'windDirection', undefined, /(\*\*Wind:\*\* 7 to 16 mph) W\n/, '$1\n'],
  ['a direction that is no string', 'windDirection', { value: 270 }, /(\*\*Wind:\*\* 7 to 16 mph) W\n/, '$1\n'],
  ['a null temperature', 'temperature', null, /\*\*Temperature:\*\*.*\n/, ''],
  ['a value object as temperature', 'temperature', VALUE_OBJECT, /\*\*Temperature:\*\*.*\n/, ''],
  ['no temperature unit', 'temperatureUnit', undefined, /\*\*Temperature:\*\*.*\n/, ''],
  ['an unknown temperature unit', 'temperatureUnit', 'K', /\*\*Temperature:\*\*.*\n/, ''],
  ['no short forecast', 'shortForecast', undefined, /\*\*Forecast:\*\*.*\n/, ''],
  ['a value object as short forecast', 'shortForecast', VALUE_OBJECT, /\*\*Forecast:\*\*.*\n/, ''],
  ['a value object as rain chance', 'probabilityOfPrecipitation', percent(VALUE_OBJECT), /\*\*Precipitation Chance:\*\*.*\n/, ''],
  ['no rain chance', 'probabilityOfPrecipitation', undefined, /\*\*Precipitation Chance:\*\*.*\n/, ''],
];

const bad = (period: Fields, field: string, value: unknown): Fields =>
  value === undefined ? without(period, field) : { ...period, [field]: value };

describe('a field that cannot be read leaves out its own line only', () => {
  it.each(BAD_FIELDS)('daily: %s', async (_title, field, value, line, instead) => {
    const good = await render([DAY_US, NIGHT_US]);
    expect(good).toMatch(line);

    const text = await render([bad(DAY_US, field, value), NIGHT_US]);

    // The first match is in the first period; everything else is as in the good answer.
    expect(text).toBe(good.replace(line, instead));
    expectClean(text);
  });

  it.each([...BAD_FIELDS, ['a value object as humidity', 'relativeHumidity', percent(VALUE_OBJECT), /\*\*Humidity:\*\*.*\n/, ''] as const])(
    'hourly: %s', async (_title, field, value, line, instead) => {
      const hours = [hourOf(DAY_US, 0), hourOf(NIGHT_US, 1)];
      const good = await render(hours, { granularity: 'hourly' });
      expect(good).toMatch(line);

      const text = await render([bad(hours[0], field, value), hours[1]], { granularity: 'hourly' });

      expect(text).toBe(good.replace(line, instead));
      expectClean(text);
      expect(text).toContain('**Precipitation Chance:** 0%');
    }
  );

  it('an object as trend: the temperature stays, without it', async () => {
    const text = await render([{ ...DAY_US, temperatureTrend: VALUE_OBJECT }, NIGHT_US]);
    expect(block(text, 'Wednesday')).toMatch(/^\*\*Temperature:\*\* 101°F\n/);
    expectClean(text);
  });

  it('an object as prose: only the prose goes', async () => {
    const good = await render([DAY_US, NIGHT_US]);
    const text = await render([{ ...DAY_US, detailedForecast: VALUE_OBJECT }, NIGHT_US]);
    expect(text).toBe(good.replace(`${String(DAY_US.detailedForecast)}\n\n`, ''));
    expectClean(text);
  });

  it.each([undefined, '', VALUE_OBJECT])('a daily period with the name %j is headed by its start time', async name => {
    const good = await render([DAY_US, NIGHT_US]);
    const text = await render([bad(DAY_US, 'name', name), NIGHT_US]);
    expect(text).toBe(good.replace('## Wednesday\n', '## Jul 15, 2026, 6:00 AM\n'));
  });

  describe('a period with no name and no readable start time', () => {
    const LEFT_OUT = (n: string): string => `*${n} of NOAA's forecast held nothing that can be read, so it is not shown.*`;
    const untimed = (period: Fields, startTime: unknown): Fields => ({ ...period, name: '', startTime });

    it.each([undefined, '', 'garbage', VALUE_OBJECT])('start time %j: a plain heading over what it holds', async startTime => {
      const good = await render([DAY_US, NIGHT_US]);
      expect(await render([untimed(DAY_US, startTime), NIGHT_US])).toBe(good.replace('## Wednesday\n', '## Time not given\n'));
      const hours = [hourOf(DAY_US, 0), hourOf(NIGHT_US, 1)];
      const goodHours = await render(hours, { granularity: 'hourly' });
      expect(await render([untimed(hours[0], startTime), hours[1]], { granularity: 'hourly' }))
        .toBe(goodHours.replace('## Jul 15, 2026, 6:00 AM\n', '## Time not given\n'));
    });

    it('a name or a time is enough, for the heading and to be kept', async () => {
      expect(await render([{ ...DAY_US, startTime: 'garbage' }, NIGHT_US])).toBe(await render([DAY_US, NIGHT_US]));
      const text = await render([DAY_US, { startTime: NIGHT_US.startTime }]);
      expect(text).toContain('**Showing:** 2 periods');
      expect(text).toContain('## Jul 15, 2026, 6:00 PM\n');
    });

    it.each<[string, unknown]>([['an empty object', {}], ['null', null], ['a temperature with no unit', { temperature: 50 }]])(
      'and no value (%s): left out, and counted once in one line', async (_title, entry) => {
        const text = await render([entry, DAY_US, NIGHT_US], { days: 2 });
        expect(text).toContain('**Showing:** 2 periods\n');
        expect(countOf(text, LEFT_OUT('1 entry'))).toBe(1);
        expect(countOf(text, '\n## ')).toBe(2);
        expect(text).not.toContain('Invalid Date');
      });

    it('several, hourly', async () => {
      const text = await render([{}, hourOf(DAY_US, 0), null, {}], { granularity: 'hourly' });
      expect(text).toContain("*3 entries of NOAA's forecast held nothing that can be read, so they are not shown.*");
      expect(text).toContain('**Showing:** 1 hours');
    });

    describe('the note on the hourly cap', () => {
      const CAP = 'Hourly output capped at';
      const hours = (count: number): Fields[] => Array.from({ length: count }, (_, i) => hourOf(DAY_US, i));

      it.each(['summary', 'standard', 'full'])('an entry left out inside the cap, detail %s: no such note', async detail => {
        const text = await render([{}, ...hours(1)], { granularity: 'hourly', detail });
        expect(text).toContain(LEFT_OUT('1 entry'));
        expect(text).not.toContain(CAP);
      });

      it('a list that the cap does cut: the note names the cap, whatever is left out', async () => {
        const text = await render([{}, ...hours(71)], { granularity: 'hourly', days: 3 });
        expect(text).toContain('**Showing:** 47 hours');
        expect(text).toContain(`*${CAP} 48 hours (detail="standard"). Use detail="full" for the full 3-day hourly forecast.*`);
        expect(text).toContain(LEFT_OUT('1 entry'));
      });

      it('control: exactly the cap', async () => {
        expect(await render(hours(48), { granularity: 'hourly', days: 3 })).not.toContain(CAP);
        expect(await render(hours(49), { granularity: 'hourly', days: 3 })).toContain(`${CAP} 48 hours`);
      });
    });

    it.each(['startTime', 'endTime'])('withReadableTimes: a %s that is no date becomes empty, in a copy', field => {
      const entry = { ...DAY_US, [field]: '2026-02-30T06:00:00-07:00' };
      const before = structuredClone(entry);
      expect(withReadableTimes(entry)).toEqual({ ...DAY_US, [field]: '' });
      expect(entry).toEqual(before);
      expect(withReadableTimes(DAY_US)).toBe(DAY_US);
      expect(withReadableTimes(null)).toBeNull();
    });

    it('each period keeps its own rain beside one that is left out', async () => {
      const text = await render([{}, DAY_US, NIGHT_US], { days: 2 }, true);
      expect(block(text, 'Wednesday')).toContain('**Precipitation:** 0.20 in');
      expect(block(text, 'Wednesday Night')).toContain('**Precipitation:** 0.39 in');
    });

    it('an unreadable entry past the shown range is not counted', async () => {
      expect(await render([DAY_US, NIGHT_US, {}, null])).toBe(await render([DAY_US, NIGHT_US]));
    });
  });

  describe('an entry with no name, no time and only a value that this request does not print', () => {
    const CHANCE: Fields = { name: '', probabilityOfPrecipitation: percent(70) };
    const PROSE: Fields = { name: '', detailedForecast: 'Sunny throughout.' };
    const NO_CHANCE = { include_precipitation_probability: false };
    const ONE = "*1 entry of NOAA's forecast has no name, no time and no value that this request shows, so it is left out.*\n\n";
    const TWO = "*2 entries of NOAA's forecast have no name, no time and no value that this request shows, so they are left out.*\n\n";
    const UNREADABLE = "*1 entry of NOAA's forecast held nothing that can be read, so it is not shown.*\n\n";
    const headings = (text: string): number => countOf(text, '\n## ');

    const HIDDEN: [string, Fields, Fields][] = [
      ['a rain chance that is off', CHANCE, NO_CHANCE],
      ['the long text at "summary"', PROSE, { detail: 'summary' }],
    ];

    it.each(HIDDEN)('%s: left out, with one line of its own', async (_title, entry, args) => {
      const text = await render([entry, DAY_US, NIGHT_US], { days: 2, ...args });
      expect(text).toContain('**Showing:** 2 periods\n');
      expect(countOf(text, ONE)).toBe(1);
      expect(text).not.toContain('Time not given');
      expect(text).not.toContain('held nothing that can be read');
      expect(text.replace(ONE, '')).toBe(await render([DAY_US, NIGHT_US], { days: 2, ...args }));
    });

    it.each(HIDDEN)('%s: a name or a time keeps the heading', async (_title, entry, args) => {
      const named = await render([{ ...entry, name: 'Tonight' }, DAY_US], { days: 2, ...args });
      expect(named).toContain('## Tonight\n');
      const timed = await render([{ ...entry, startTime: DAY_US.startTime }, NIGHT_US], { days: 2, ...args });
      expect(timed).toContain('## Jul 15, 2026, 6:00 AM\n');
      for (const text of [named, timed]) {
        expect(headings(text)).toBe(2);
        expect(text).not.toContain('left out');
      }
    });

    it('two such entries: the plural', async () => {
      const text = await render([CHANCE, DAY_US, CHANCE, NIGHT_US], { days: 2, ...NO_CHANCE });
      expect(countOf(text, TWO)).toBe(1);
      expect(headings(text)).toBe(2);
    });

    it('beside an entry that cannot be read: two lines, each with its own count', async () => {
      const text = await render([{}, CHANCE, CHANCE, DAY_US], { days: 2, ...NO_CHANCE });
      expect(text).toContain(`${UNREADABLE}${TWO}## Wednesday\n`);
    });

    it.each(HIDDEN)('only %s: no NOAA forecast, and another source answers on auto', async (_title, entry, args) => {
      await expect(render([entry, entry], args)).rejects.toThrow(/NOAA returned no forecast periods/);

      const getForecast = vi.fn().mockResolvedValue({
        latitude: 33.45, longitude: -112.07, generationtime_ms: 1, utc_offset_seconds: -25200,
        timezone: 'America/Phoenix', timezone_abbreviation: 'MST', elevation: 330,
        daily: { time: ['2026-07-15'], temperature_2m_max: [103], temperature_2m_min: [80] },
      });
      const result = await handleGetForecast(
        { ...PHOENIX, days: 1, ...args },
        fakeNoaa([entry, entry]) as unknown as NOAAService,
        { getForecast } as unknown as OpenMeteoService,
        {} as LocationStore,
        {} as GeocodingService,
        NCEI
      );
      expect(getForecast).toHaveBeenCalledTimes(1);
      expect(textOf(result)).toContain('**Temperature:** High 103°F / Low 80°F');
    });

    it.each<[string, Fields, Fields, string]>([
      ['a rain chance', CHANCE, {}, '**Precipitation Chance:** 70%'],
      ['the long text', PROSE, {}, 'Sunny throughout.'],
    ])('control: %s that is asked for is shown', async (_title, entry, args, printed) => {
      const text = await render([entry, DAY_US], { days: 2, ...args });
      expect(block(text, 'Time not given')).toContain(printed);
      expect(text).not.toContain('left out');
    });

    it('hourly: the cap note does not offer an hour that no view of this request shows', async () => {
      const hours = Array.from({ length: 48 }, (_, i) => hourOf(DAY_US, i));
      const args = { granularity: 'hourly', days: 3, ...NO_CHANCE };
      expect(await render([...hours, CHANCE], args)).not.toContain('Hourly output capped at');
      expect(await render([...hours, hourOf(DAY_US, 48)], args)).toContain(
        '*Hourly output capped at 48 hours (detail="standard"). Use detail="full" for all 49 hours NOAA published.*'
      );
    });

    it('hourly: the cap note names the hours that "full" shows when it leaves one out', async () => {
      const hours = Array.from({ length: 49 }, (_, i) => hourOf(DAY_US, i));
      const list = [...hours.slice(0, 48), CHANCE, hours[48]];
      const args = { granularity: 'hourly', days: 3, ...NO_CHANCE };
      expect(await render(list, args)).toContain(
        '*Hourly output capped at 48 hours (detail="standard"). Use detail="full" for 49 of the 50 hours NOAA published.*'
      );
      expect(headings(await render(list, { ...args, detail: 'full' }))).toBe(49);
    });
  });

  describe('no wind can be read in any period', () => {
    const WARN = 'NOAA forecast has no readable wind in any period';
    const warns = async (periods: unknown[], args: Fields = {}): Promise<unknown[][]> => {
      const spy = vi.spyOn(logger, 'warn');
      try {
        await render(periods, args);
        return spy.mock.calls.filter(call => call[0] === WARN);
      } finally {
        spy.mockRestore();
      }
    };
    const blown = (period: Fields): Fields => ({ ...period, windSpeed: { value: 'UPSTREAM-SENTINEL' } });

    it.each(['daily', 'hourly'])('%s: one warn, with no upstream text', async granularity => {
      expect(await warns([blown(DAY_US), blown(NIGHT_US)], { granularity })).toEqual([
        [WARN, { service: 'NOAA', product: granularity, periods: 2, securityEvent: true }],
      ]);
    });

    it('one readable wind in any period, the shown range or not: no warn', async () => {
      expect(await warns([blown(DAY_US), blown(NIGHT_US), { ...DAY_US, windSpeed: 'Calm' }])).toEqual([]);
    });
  });

  it('entries that are no object: the others are shown and counted, each with its own rain', async () => {
    const good = await render([DAY_US, NIGHT_US], {}, true);
    expect(block(good, 'Wednesday')).toContain('**Precipitation:** 0.20 in');
    expect(block(good, 'Wednesday Night')).toContain('**Precipitation:** 0.39 in');

    const text = await render([null, DAY_US, 'x', NIGHT_US], {}, true);

    expect(text).toContain('**Showing:** 2 periods');
    const line = "*2 entries of NOAA's forecast held nothing that can be read, so they are not shown.*\n\n";
    expect(countOf(text, line)).toBe(1);
    expect(text.replace(line, '')).toBe(good);
  });

  it('hourly, entries that are no object do not count as published hours', async () => {
    const hours = [hourOf(DAY_US, 0), hourOf(NIGHT_US, 1)];
    const text = await render([null, ...hours], { granularity: 'hourly' });
    expect(text.replace("*1 entry of NOAA's forecast held nothing that can be read, so it is not shown.*\n\n", ''))
      .toBe(await render(hours, { granularity: 'hourly' }));
  });
});

// ---------------------------------------------------------------------------
// The comparison with the climate normals
// ---------------------------------------------------------------------------

describe('include_normals compares only a temperature in the unit of the normals', () => {
  const NORMALS = { include_normals: true };

  it('control: both departures', async () => {
    const text = await render([DAY_US, NIGHT_US], NORMALS);
    expect(text).toContain('**High Departure:** +6°F');
    expect(text).toContain('**Low Departure:** +8°F');
  });

  it.each([null, VALUE_OBJECT])('a day with the temperature %j: no high departure', async temperature => {
    const text = await render([{ ...DAY_US, temperature }, NIGHT_US], NORMALS);
    expect(text).toContain('**Normal High:** 95°F');
    expect(text).not.toContain('**High Departure:**');
    expect(text).toContain('**Low Departure:** +8°F');
    expectClean(text);
  });

  describe('the next day never stands in for the first one', () => {
    const NEXT_DAY: Fields = { ...DAY_US, ...span(2, 12), name: 'Thursday', temperature: 118 };
    const NEXT_NIGHT: Fields = { ...NIGHT_US, ...span(3, 12), name: 'Thursday Night', temperature: 90 };
    const TWO_DAYS = { ...NORMALS, days: 2 };

    it.each<[string, unknown[]]>([
      ['an empty night', [DAY_US, {}, NEXT_DAY, NEXT_NIGHT]],
      ['a null night', [DAY_US, null, NEXT_DAY, NEXT_NIGHT]],
      ['no entry for the night', [DAY_US, NEXT_DAY, NEXT_NIGHT]],
      ['an empty night and an empty day', [DAY_US, {}, {}, NEXT_NIGHT]],
    ])('%s: the high of the first day, and no low', async (_title, periods) => {
      const text = await render(periods, TWO_DAYS);
      expect(text).toContain('**High Departure:** +6°F');
      expect(text).not.toContain('**Low Departure:**');
    });

    it('a first day with no temperature, then no night: no departure at all', async () => {
      const text = await render([{ ...DAY_US, temperature: null }, NEXT_DAY], TWO_DAYS);
      expect(text).toContain('**Normal High:** 95°F');
      expect(text).not.toContain('Departure:**');
    });

    it('control: an empty entry before the first day costs nothing', async () => {
      const text = await render([{}, DAY_US, NIGHT_US], TWO_DAYS);
      expect(text).toContain('**High Departure:** +6°F');
      expect(text).toContain('**Low Departure:** +8°F');
    });

    it('a forecast that starts at night compares the night only', async () => {
      const text = await render([NIGHT_US, NEXT_DAY], NORMALS);
      expect(text).toContain('**Low Departure:** +8°F');
      expect(text).toContain('**Normal High:** 95°F');
      expect(text).not.toContain('**High Departure:**');
    });

    it.each([undefined, null, 'true', 1])('isDaytime %j in every period: no departure', async isDaytime => {
      const text = await render([DAY_US, NIGHT_US, NEXT_DAY, NEXT_NIGHT].map(p => ({ ...p, isDaytime })), TWO_DAYS);
      expect(text).toContain('**Normal High:** 95°F');
      expect(text).toContain('**Normal Low:** 50°F');
      expect(text).not.toContain('Departure:**');
    });

    it('a first day with no temperature: a later day period of the same date does not stand in', async () => {
      const later = { ...DAY_US, name: 'This Afternoon', startTime: '2026-07-15T14:00:00-07:00', temperature: 99 };
      const text = await render([{ ...DAY_US, temperature: null }, later, NIGHT_US], TWO_DAYS);
      expect(text).not.toContain('**High Departure:**');
      expect(text).toContain('**Low Departure:** +8°F');
    });

    it('two empty entries, then the next night: the high only', async () => {
      const night = { ...NEXT_NIGHT, temperature: 80 };
      const text = await render([DAY_US, null, null, night], TWO_DAYS);
      expect(text).toContain('**High Departure:** +6°F');
      expect(text).not.toContain('**Low Departure:**');
    });

    it('a night after midnight and the day after it have one date: both departures, the low of that night', async () => {
      vi.setSystemTime(new Date('2026-07-15T10:00:00Z')); // 03:00 in Phoenix, inside that night
      const overnight = { ...NIGHT_US, name: 'Overnight', startTime: '2026-07-15T02:00:00-07:00', endTime: '2026-07-15T06:00:00-07:00', temperature: 61 };
      const text = await render([overnight, DAY_US, NIGHT_US], TWO_DAYS);
      expect(text).toContain('**High Departure:** +6°F');
      expect(text).toContain('**Low Departure:** +11°F');
    });

    it('a second period with no start time: no low', async () => {
      const text = await render([DAY_US, without(NIGHT_US, 'startTime')], NORMALS);
      expect(text).toContain('**High Departure:** +6°F');
      expect(text).toContain('**Normal Low:** 50°F');
      expect(text).not.toContain('**Low Departure:**');
    });

    it('the date is the one at the place: 18:00 in Phoenix is the next day in UTC', async () => {
      // In UTC the night is of 16 July, as the next day is, and the first day alone is of 15 July.
      const text = await render([DAY_US, NIGHT_US, NEXT_DAY], TWO_DAYS);
      expect(text).toContain('**High Departure:** +6°F');
      expect(text).toContain('**Low Departure:** +8°F');
    });
  });

  describe('NWS names a zone that cannot be read, on a computer in UTC', () => {
    const originalZone = process.env.TZ;
    afterEach(() => {
      if (originalZone === undefined) delete process.env.TZ;
      else process.env.TZ = originalZone;
      Settings.resetCaches();
    });

    it.each(['local', 'Not/AZone', undefined, 7])('%j: the zone of the place, and the night only', async timeZone => {
      process.env.TZ = 'UTC';
      Settings.resetCaches();
      expect(DateTime.fromISO('2026-07-15T18:00:00-07:00').day).toBe(16); // the switch took effect (G303)
      const next = { ...DAY_US, ...span(2, 12), name: 'Thursday', temperature: 118 };
      const noaa = fakeNoaa([NIGHT_US, next]);
      noaa.getPointData.mockResolvedValue({ properties: { gridId: 'PSR', gridX: 159, gridY: 57, timeZone } });
      const text = textOf(await handleGetForecast(
        { ...PHOENIX, source: 'noaa', days: 1, ...NORMALS },
        noaa as unknown as NOAAService, OPEN_METEO, {} as LocationStore, {} as GeocodingService, NCEI
      ));
      expect(text).toContain('**Timezone:** America/Phoenix\n');
      expect(text).toContain('**Low Departure:** +8°F');
      expect(text).not.toContain('**High Departure:**');
    });
  });

  it('a metric request with a low in °F: that departure alone is left out', async () => {
    const text = await render([DAY_SI, { ...NIGHT_SI, temperature: 58, temperatureUnit: 'F' }], { ...NORMALS, ...METRIC });
    expect(block(text, 'Wednesday Night')).toContain('**Temperature:** 58°F');
    expect(text).toContain('**Normal Low:** 10°C');
    expect(text).not.toContain('**Low Departure:**');
    expect(text).toContain('**High Departure:** +3°C');
  });
});

// ---------------------------------------------------------------------------
// The wind in the caller's unit
// ---------------------------------------------------------------------------

describe('the wind line follows wind_speed_unit', () => {
  const KN_LINE = '*The wind lines are converted to kn. The text under each period is as NWS wrote it, in mph.*';

  it.each(['standard', 'full'])('knots, daily, detail %s: converted lines, the prose as sent, one line above', async detail => {
    const text = await render([DAY_US, NIGHT_US], { ...KNOTS, detail });
    expect(block(text, 'Wednesday')).toContain('**Wind:** 6 to 14 kn W\n');
    expect(block(text, 'Wednesday')).toContain(`\n${String(DAY_US.detailedForecast)}\n`);
    expect(block(text, 'Wednesday Night')).toContain('**Wind:** 4 kn \n');
    expect(countOf(text, CONVERTED)).toBe(1);
    expect(text).toContain(`\n\n${KN_LINE}\n\n## Wednesday\n`);
  });

  it('Celsius with mph: the line names km/h, the unit NWS sent', async () => {
    const text = await render([DAY_SI, NIGHT_SI], { temperature_unit: 'C', wind_speed_unit: 'mph' });
    expect(block(text, 'Wednesday')).toContain('**Wind:** 7 to 16 mph W\n');
    expect(text).toContain('*The wind lines are converted to mph. The text under each period is as NWS wrote it, in km/h.*');
  });

  it('two units in one answer: the line names neither', async () => {
    const text = await render([DAY_US, NIGHT_SI], KNOTS);
    expect(text).toContain('*The wind lines are converted to kn. The text under each period is as NWS wrote it, in its own unit.*');
  });

  it('one readable wind is enough for the line, wherever it stands', async () => {
    const text = await render([{ ...DAY_US, windSpeed: 'Calm' }, NIGHT_US], KNOTS);
    expect(block(text, 'Wednesday')).toContain('**Wind:** Calm W\n');
    expect(countOf(text, KN_LINE)).toBe(1);
  });

  it('hourly: converted, and no line, because no prose is shown', async () => {
    const text = await render(
      [{ ...hourOf(DAY_US, 0), detailedForecast: 'West wind 7 to 16 mph.' }], { ...KNOTS, granularity: 'hourly' });
    expect(text).toContain('**Wind:** 6 to 14 kn W\n');
    expect(text).not.toContain(CONVERTED);
  });

  it('detail "summary": converted, and no line', async () => {
    const text = await render([DAY_US, NIGHT_US], { ...KNOTS, detail: 'summary' });
    expect(text).toContain('**Wind:** 6 to 14 kn W\n');
    expect(text).not.toContain(CONVERTED);
  });

  it.each<[string, Fields[], Fields]>([
    ['default units', [DAY_US, NIGHT_US], {}],
    ['plain metric', [DAY_SI, NIGHT_SI], METRIC],
    ['a wind that cannot be read', [{ ...DAY_US, windSpeed: 'Calm' }], KNOTS],
    ['no prose', [{ ...DAY_US, detailedForecast: '' }, without(NIGHT_US, 'detailedForecast')], KNOTS],
  ])('no line: %s', async (_title, periods, args) => {
    const text = await render(periods, args);
    expect(text).toContain('**Wind:** ');
    expect(text).not.toContain(CONVERTED);
  });

  it('only shown periods count: a converted wind past the range gives no line', async () => {
    const calm = { windSpeed: 'Calm' };
    const text = await render([{ ...DAY_US, ...calm }, { ...NIGHT_US, ...calm }, { ...DAY_US, ...span(2, 12) }], KNOTS);
    expect(text).toContain('**Showing:** 2 periods');
    expect(text).not.toContain(CONVERTED);
  });
});

describe('get_weather_summary', () => {
  const summary = async (args: Fields): Promise<string> =>
    textOf(await handleGetWeatherSummary(
      { ...PHOENIX, include: ['forecast'], ...KNOTS, ...args },
      fakeNoaa([DAY_US, NIGHT_US]) as unknown as NOAAService,
      OPEN_METEO, NCEI, {} as LocationStore, {} as GeocodingService
    ));

  it('converts the wind; its default detail is "summary", so no line', async () => {
    const text = await summary({});
    expect(block(text, 'Wednesday')).toContain('**Wind:** 6 to 14 kn W\n');
    expect(text).not.toContain(CONVERTED);
  });

  it('detail "standard" shows the prose, so the line too', async () => {
    const text = await summary({ detail: 'standard' });
    expect(text).toContain(String(DAY_US.detailedForecast));
    expect(countOf(text, CONVERTED)).toBe(1);
  });
});
