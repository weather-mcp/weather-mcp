/** get_forecast, NOAA daily: the hours after midnight of the last night listed have no day below it to hold their line. */
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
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
async function render(days: number, windChill: (hour: number) => number, humidity?: number, periods = PERIODS): Promise<string> {
  const series = (unit: string, value: (hour: number) => number) => ({
    uom: `wmoUnit:${unit}`,
    values: Array.from({ length: 60 }, (_, i) => ({
      validTime: `${new Date(MIDNIGHT + i * 3_600_000).toISOString().replace('.000', '')}/PT1H`, value: value(i)
    }))
  });
  const noaa = {
    getPointData: () => Promise.resolve({ properties: { gridId: 'FGF', gridX: 1, gridY: 1, timeZone: 'America/Chicago' } }),
    getForecast: () => Promise.resolve({ properties: { periods } }),
    getGridpointData: () => Promise.resolve({
      properties: {
        temperature: series('degC', hour => windChill(hour) + 8), windChill: series('degC', windChill), windSpeed: series('km_h-1', () => 20),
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

it('says nothing of an hour after the last night', async () => {
  expect(await render(1, coldAt(34))).not.toContain('Frostbite');
});

it('gives the night no heat line of the next morning', async () => {
  const warm = PERIODS.map(entry => ({ ...entry, temperature: 85 }));
  const text = await render(1, hour => (hour >= 24 ? 22 : 10), 80, warm);
  expect(text).not.toContain('Heat stress');
});
