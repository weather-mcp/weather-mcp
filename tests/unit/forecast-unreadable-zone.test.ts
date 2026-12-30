/**
 * An Open-Meteo answer that names no zone that can be read, or no elevation (D5 and D6 of
 * .devdocs/plan-forecast-labels-and-empty-rows.md). The daily list, the comparison and the ensemble
 * then use the zone of the place. The computer runs in Tokyo, so a value read in its zone is wrong.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DateTime, Settings } from 'luxon';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const NCEI = { isAvailable: () => false } as unknown as NCEIService;
/** Regina keeps one offset all year, so no zone data can move a pinned time (G259). */
const REGINA = { latitude: 50.4452, longitude: -104.6189 };
const ZONE = 'America/Regina';
const DATES = ['2026-07-01', '2026-07-02'];
const HOURS = ['2026-07-01T00:00', '2026-07-01T01:00', '2026-07-01T02:00'];
const MODELS = ['best_match', 'gfs_seamless', 'ecmwf_ifs025', 'icon_seamless', 'gem_seamless', 'ukmo_seamless'];

type Fields = Record<string, unknown>;

const base = (more: Fields = {}): Fields => ({
  latitude: 50.45, longitude: -104.62, utc_offset_seconds: -21600, timezone: ZONE, elevation: 577, ...more
});
const dailyBody = (more: Fields = {}): Fields => base({
  daily: {
    time: DATES, temperature_2m_max: [80, 82], temperature_2m_min: [55, 57],
    sunrise: DATES.map(d => `${d}T04:51`), sunset: DATES.map(d => `${d}T21:13`), daylight_duration: [58920, 58860]
  },
  ...more
});
const hourlyBody = (more: Fields = {}): Fields => dailyBody({ hourly: { time: HOURS, temperature_2m: [61, 62, 63] }, ...more });
const comparisonBody = (more: Fields = {}): Fields => base({
  daily: { time: DATES, ...Object.fromEntries(MODELS.map((m, i) => [`temperature_2m_max_${m}`, [80 + i, 82 + i]])) }, ...more
});
const ensembleBody = (more: Fields = {}): Fields => base({
  daily: {
    time: DATES, temperature_2m_max: [80, 82],
    ...Object.fromEntries([1, 2, 3, 4, 5].map(n => [`temperature_2m_max_member0${n}`, [78 + n, 80 + n]]))
  },
  ...more
});

const without = (body: Fields, field: string): Fields => {
  const copy = { ...body };
  delete copy[field];
  return copy;
};

async function render(body: Fields, args: Fields = {}, heatHours?: Fields): Promise<string> {
  const service = {
    getForecast: vi.fn().mockResolvedValue(body),
    getModelComparison: vi.fn().mockResolvedValue(body),
    getEnsembleSpread: vi.fn().mockResolvedValue(body),
    getThermalStressHours: vi.fn().mockResolvedValue(heatHours),
    getClimateNormals: vi.fn().mockResolvedValue({ tempHigh: 75, tempLow: 50, precipitation: 0.1, source: 'Open-Meteo', month: 7, day: 1 }),
    getWeatherDescription: (code: number) => `WX-${code}`
  };
  const before = structuredClone(body);
  const text = textOf(await handleGetForecast(
    { ...REGINA, source: 'openmeteo', days: 2, ...args },
    NONE, service as unknown as OpenMeteoService, NONE, NONE, NCEI,
    undefined, undefined, undefined, undefined, heatHours !== undefined
  ));
  expect(body).toEqual(before); // the cache shares this object
  return text.replace(/[\u202F\u00A0]/g, ' ');
}

const originalZone = process.env.TZ;
beforeEach(() => {
  process.env.TZ = 'Asia/Tokyo';
  Settings.resetCaches();
  // The switch took effect (G303): this midnight is 30 June in UTC.
  expect(DateTime.fromISO('2026-07-01T00:00').toUTC().day).toBe(30);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-01T06:10:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
  Settings.resetCaches();
});

const VIEWS: [string, (more?: Fields) => Fields, Fields][] = [
  ['the daily list', dailyBody, { include_astronomy: true, include_normals: true }],
  ['the comparison', comparisonBody, { compare_models: true }],
  ['the comparison at "summary"', comparisonBody, { compare_models: true, detail: 'summary' }],
  ['the ensemble', ensembleBody, { ensemble_spread: true }],
  ['the ensemble at "summary"', ensembleBody, { ensemble_spread: true, detail: 'summary' }],
  // No hourly block: the answer prints the daily list, so it takes the daily rule
  ['an hourly request with a daily body', dailyBody, { granularity: 'hourly' }]
];

describe('a zone that cannot be read', () => {
  it.each(VIEWS.flatMap(([view, body, args]) =>
    ['Not/AZone', 'local', null, 7, undefined].map(timezone => ({ view, timezone, body, args }))
  ))('$view, zone $timezone: the same text as with the zone of the place', async ({ body, args, timezone }) => {
    const answer = timezone === undefined ? without(body(), 'timezone') : body({ timezone });
    const text = await render(answer, args);
    expect(text).toContain(`**Timezone:** ${ZONE}\n`);
    expect(text).not.toMatch(/Invalid|undefined|NaN|null/);
    expect(text).toBe(await render(body(), args));
  });

  it('the hourly list keeps its own answer: the zone as it came', async () => {
    const text = await render(hourlyBody({ timezone: 'Not/AZone' }), { granularity: 'hourly' });
    expect(text).toContain('**Timezone:** Not/AZone\n');
    expect(text).toContain('## Jul 1, 2026, 12:00 AM\n**Temperature:** 61°F\n');
  });

  it.each(['Not/AZone', 'local', undefined])('a hot day keeps its heat line when both answers give the zone %s', async timezone => {
    const hours = base({
      hourly: {
        time: ['2026-07-01T15:00'], temperature_2m: [95], relative_humidity_2m: [60], wind_speed_10m: [5], is_day: [1], cloud_cover: [10]
      }
    });
    const hot = dailyBody();
    (hot.daily as Fields).temperature_2m_max = [95, 82];
    const zoned = (body: Fields): Fields => (timezone === undefined ? without(body, 'timezone') : { ...body, timezone });
    const text = await render(zoned(hot), {}, zoned(hours));
    expect(text).toMatch(/^🥵 \*\*Heat stress .* around 3:00 PM/m);
    expect(text).toBe(await render(hot, {}, hours));
  });
});

describe('the elevation line', () => {
  const LINE = /^\*\*Elevation:\*\* .*$/m;
  const BODIES: [string, (more?: Fields) => Fields, string][] = [
    ['daily', dailyBody, '## Wednesday, July 1\n**Temperature:** High 80°F / Low 55°F\n'],
    // A temperature that only the hourly block holds, so the row is of that list (G323)
    ['hourly', hourlyBody, '## Jul 1, 2026, 12:00 AM\n**Temperature:** 61°F\n']
  ];

  it.each(BODIES)('%s: no line when the elevation is missing, null or no number', async (granularity, body, row) => {
    const good = await render(body(), { granularity });
    expect(good).toContain(row);
    expect(good.match(LINE)?.[0]).toBe('**Elevation:** 1893ft');
    for (const answer of [without(body(), 'elevation'), body({ elevation: null }), body({ elevation: '577' })]) {
      const text = await render(answer, { granularity });
      expect(text).toBe(good.replace('**Elevation:** 1893ft\n', ''));
    }
  });

  it.each(BODIES)('%s: sea level prints', async (granularity, body, row) => {
    const text = await render(body({ elevation: 0 }), { granularity });
    expect(text).toContain('**Elevation:** 0ft\n');
    expect(text).toContain(row);
  });
});

describe('control: a readable zone and elevation', () => {
  // Written by the code before this change.
  it('the daily list, whole', async () => {
    expect(await render(dailyBody(), { include_astronomy: true, include_normals: true })).toMatchInlineSnapshot(`
      "# Weather Forecast (Daily)

      **Location:** 50.4452, -104.6189
      **Elevation:** 1893ft
      **Timezone:** America/Regina
      **Forecast Days:** 2

      ## Wednesday, July 1
      **Temperature:** High 80°F / Low 55°F
      **Sunrise:** 4:51 AM
      **Sunset:** 9:13 PM
      **Moon:** Full Moon (97% illuminated) · Rise 10:40 PM · Set 6:06 AM
      **Twilight:** Civil 4:06 AM / 9:58 PM · Nautical 2:59 AM / 11:04 PM · Astronomical none (it does not get dark enough)
      **Daylight Duration:** 16h 22m

      ## Thursday, July 2
      **Temperature:** High 82°F / Low 57°F
      **Sunrise:** 4:51 AM
      **Sunset:** 9:13 PM
      **Moon:** Waning Gibbous (93% illuminated) · Rise 10:59 PM · Set 7:19 AM
      **Twilight:** Civil 4:07 AM / 9:57 PM · Nautical 3:01 AM / 11:03 PM · Astronomical none (it does not get dark enough)
      **Daylight Duration:** 16h 21m

      **Next full moon:** Jul 29 · **Next new moon:** Jul 14

      ---
      *Data source: Open-Meteo (Global)*

      ## 📊 Climate Context

      **Normal High:** 75°F
      **Normal Low:** 50°F
      **Normal Precipitation:** 0.1 in (for one day)
      **High Departure:** +5°F (warmer than normal)
      **Low Departure:** +5°F (warmer than normal)

      *Climate normals based on 1991-2020 data*

      *Source: Open-Meteo*
      "
    `);
  });
});
