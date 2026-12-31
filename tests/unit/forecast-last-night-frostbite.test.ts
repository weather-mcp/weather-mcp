/** get_forecast, NOAA daily: the hours after midnight of the last night listed have no day below it to hold their line. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const MIDNIGHT = Date.parse('2027-01-10T06:00:00Z'); // 10 January 00:00 in Fargo
const FROST = '🥶 **Frostbite risk (High):** wind chill -33°F around 5:00 AM';

const period = (name: string, start: string, end: string, temperature: number, isDaytime: boolean) => ({
  name, startTime: `2027-01-${start}:00:00-06:00`, endTime: `2027-01-${end}:00:00-06:00`, temperature, temperatureUnit: 'F', isDaytime,
  windSpeed: '15 mph', windDirection: 'NW', shortForecast: 'Clear', detailedForecast: ''
});
const PERIODS = [
  period('Today', '10T06', '10T18', 5, true), period('Tonight', '10T18', '11T06', -20, false),
  period('Monday', '11T06', '11T18', -2, true), period('Monday Night', '11T18', '12T06', 10, false)
];

/** Hourly wind chill in °C from 10 January 00:00; the air is 8 °C warmer. */
async function render(
  days: number, windChill: (hour: number) => number, humidity?: number, periods = PERIODS,
  { missing = -1, isPublished = true } = {}
): Promise<string> {
  const series = (unit: string, value: (hour: number) => number) => ({
    uom: `wmoUnit:${unit}`,
    values: Array.from({ length: 60 }, (_, i) => ({
      validTime: `${new Date(MIDNIGHT + i * 3_600_000).toISOString().replace('.000', '')}/PT1H`, value: i === missing ? null : value(i)
    }))
  });
  const noaa = {
    getPointData: () => Promise.resolve({ properties: { gridId: 'FGF', gridX: 1, gridY: 1, timeZone: 'America/Chicago' } }),
    getForecast: () => Promise.resolve({ properties: { periods } }),
    getGridpointData: () => Promise.resolve({
      properties: {
        temperature: series('degC', hour => windChill(hour) + 8), ...(isPublished ? { windChill: series('degC', windChill) } : {}), windSpeed: series('km_h-1', () => 20),
        ...(humidity === undefined ? {} : { relativeHumidity: series('percent', () => humidity) })
      }
    })
  };
  return textOf(await handleGetForecast(
    { latitude: 46.9, longitude: -96.8, source: 'noaa', days }, noaa as unknown as NOAAService,
    NONE, NONE, NONE, undefined, undefined, undefined, undefined, undefined, true));
}
const under = (text: string, heading: string): string => text.split(`## ${heading}\n`)[1]?.split(/\n(?:## |---)/)[0] ?? '';

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-10T15:00:00Z') }); });
afterEach(() => { vi.useRealTimers(); });

const coldAt = (coldest: number) => (hour: number): number => (hour === coldest ? -36 : -20);

it('stands under the last night when the next day is not listed', async () => {
  const text = await render(1, coldAt(29));
  expect(under(text, 'Tonight')).toContain(FROST);
  expect(text.match(/Frostbite risk/g)).toHaveLength(1);
});

it('stands under the next day when that is listed, as before', async () => {
  const text = await render(2, coldAt(29));
  expect(under(text, 'Monday')).toContain(FROST);
  expect(text.match(/Frostbite risk/g)).toHaveLength(1);
});

it.each([30, 34])('says nothing of hour %i, after the last night', async (hour) => {
  const text = await render(1, coldAt(hour));
  expect(text).toContain('## Tonight');
  expect(text).not.toContain('Frostbite');
});

it('keeps to the night when the wind chill is worked out here', async () => {
  const inside = await render(1, coldAt(29), undefined, PERIODS, { isPublished: false });
  expect(under(inside, 'Tonight')).toContain('🥶 **Frostbite risk (Very High):** wind chill -41°F around 5:00 AM');
  const after = await render(1, coldAt(34), undefined, PERIODS, { isPublished: false });
  expect(after).toContain('## Tonight');
  expect(after).not.toContain('Frostbite');
});

describe('after midnight, with the first of two equal lows over', () => {
  const lows = (hour: number): number => (hour === 25 || hour === 28 ? -36 : -20);
  const MISSING = 'Hours of this day are missing from the data';
  beforeEach(() => { vi.setSystemTime(new Date('2027-01-11T08:30:00Z')); });

  it('does not call the hours after the night missing', async () => {
    const text = await render(1, lows, undefined, PERIODS.slice(0, 2));
    expect(under(text, 'Tonight')).toContain('wind chill -33°F around 4:00 AM');
    expect(text).not.toContain(MISSING);
  });

  it('still names a gap inside the night', async () => {
    const text = await render(1, lows, undefined, PERIODS.slice(0, 2), { missing: 29 });
    expect(under(text, 'Tonight')).toContain('wind chill -33°F around 4:00 AM');
    expect(under(text, 'Tonight')).toContain(MISSING);
  });
});

describe.each(['UTC', 'America/Los_Angeles', 'Asia/Tokyo'])('a night with a doubtful time, on a computer in %s', (zone) => {
  beforeEach(() => { vi.stubEnv('TZ', zone); });
  afterEach(() => { vi.unstubAllEnvs(); });
  const night = (change: object) => [PERIODS[0], { ...PERIODS[1], ...change }];

  it.each([
    ['an end without an offset', { endTime: '2027-01-11T06:00:00' }],
    ['a start without an offset', { startTime: '2027-01-10T18:00:00' }],
    ['an end before its start', { startTime: '2027-01-12T18:00:00-06:00' }],
  ])('%s gives no extra line', async (_name, change) => {
    // The zone of the process did change, so a text without an offset would be read in it.
    expect(new Date(2027, 0, 11, 6).getTimezoneOffset()).toBe({ UTC: 0, 'America/Los_Angeles': 480, 'Asia/Tokyo': -540 }[zone]);
    for (const hour of [29, 31]) {
      const text = await render(1, coldAt(hour), undefined, night(change));
      expect(text).toContain('## Tonight');
      expect(text).not.toContain('Frostbite');
    }
  });
});

it('gives the night no heat line of the next morning', async () => {
  const warm = PERIODS.map(entry => ({ ...entry, temperature: 85 }));
  const text = await render(1, hour => (hour >= 24 ? 22 : 10), 80, warm);
  expect(text).not.toContain('Heat stress');
});
