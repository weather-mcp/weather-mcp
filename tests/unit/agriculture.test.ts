/**
 * Pure agriculture module. Derived numbers were computed in node before they
 * were written down (G36); clamp rows use literals, never the module's own
 * constants (G160); every rendered section is pinned whole (G65). Synthetic
 * bodies are built here; the Iowa, Atlantic and Sao Paulo rows read the live
 * captures beside tests/fixtures/open-meteo-agriculture/.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  AgricultureShapeError,
  AgricultureUnitError,
  classifySoilMoisture,
  classifySoilTemperature,
  fahrenheitToCelsius,
  formatAgriculturalReport,
  gddDays,
  parseAgriculturalForecast,
  previousDate,
  resolveGddRule,
  seasonDaysFromArchive,
  soilDailyMeans,
  type AgriculturalForecast,
  type AgriculturalReportInput,
  type Crop,
  type SeasonOutcome
} from '../../src/utils/agriculture.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';

type Json = Record<string, unknown>;

const SOIL_T = ['0cm', '6cm', '18cm', '54cm'];
const SOIL_M = ['0_to_1cm', '1_to_3cm', '3_to_9cm', '9_to_27cm', '27_to_81cm'];
const DATES = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];

function hourlyStamps(dates: string[] = DATES): string[] {
  const out: string[] = [];
  for (const d of dates) {
    for (let h = 0; h < 24; h++) {
      out.push(`${d}T${String(h).padStart(2, '0')}:00`);
    }
  }
  return out;
}

/** Constant series: tMax 20, tMin 10, ET0 1 mm, precipitation 2 mm, soil 5-8 degC, moisture 0.30-0.34. */
function body(): Json {
  const time = hourlyStamps();
  const hourly: Json = { time };
  const hourlyUnits: Json = { time: 'iso8601' };
  SOIL_T.forEach((d, i) => {
    hourly[`soil_temperature_${d}`] = time.map(() => 5 + i);
    hourlyUnits[`soil_temperature_${d}`] = '°C';
  });
  SOIL_M.forEach((l, i) => {
    hourly[`soil_moisture_${l}`] = time.map(() => 0.3 + i * 0.01);
    hourlyUnits[`soil_moisture_${l}`] = 'm³/m³';
  });
  return {
    timezone_abbreviation: 'GMT-6',
    daily_units: {
      time: 'iso8601',
      temperature_2m_max: '°C',
      temperature_2m_min: '°C',
      et0_fao_evapotranspiration: 'mm',
      precipitation_sum: 'mm'
    },
    daily: {
      time: [...DATES],
      temperature_2m_max: DATES.map(() => 20),
      temperature_2m_min: DATES.map(() => 10),
      et0_fao_evapotranspiration: DATES.map(() => 1),
      precipitation_sum: DATES.map(() => 2)
    },
    hourly_units: hourlyUnits,
    hourly
  };
}

function section(b: Json, key: 'daily' | 'hourly' | 'daily_units' | 'hourly_units'): Json {
  return b[key] as Json;
}

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/open-meteo-agriculture/${name}.json`, import.meta.url), 'utf8'));
}

function forecast(mutate?: (b: Json) => void): AgriculturalForecast {
  const b = body();
  mutate?.(b);
  return parseAgriculturalForecast(b);
}

function report(over: Partial<AgriculturalReportInput> & { crop?: Crop; base?: number }): string {
  return formatAgriculturalReport({
    forecast: over.forecast ?? forecast(),
    rule: over.rule ?? resolveGddRule(over.crop, over.base),
    prefs: over.prefs ?? IMPERIAL_PREFERENCES,
    customBase: over.customBase,
    season: over.season ?? { kind: 'none' }
  });
}

const PROVENANCE = '*Modelled by DWD ICON via Open-Meteo for the grid cell at this point, not measured in the field; next 7 days.*';
const ET0_NOTE = "*ET0 is the FAO-56 reference evapotranspiration of a well-watered grass surface. A crop's water use is ET0 × that crop's coefficient, which is not computed here.*";
const SOURCE = '*Source: Open-Meteo (DWD ICON model)*';
const HEURISTIC = 'Crop bases and caps are project heuristics from common published conventions, not an official rating.';

const DAILY_IMPERIAL = [
  '## Daily',
  '',
  '| Date | GDD (°F-days) | ET0 (in) | Precipitation (in) |',
  '|---|---|---|---|',
  ...DATES.map(d => `| ${label(d)} | 9.0 | 0.04 | 0.08 |`),
  '| **7-day total** | 63 | 0.28 | 0.55 |'
].join('\n');

function label(d: string): string {
  const names: Record<string, string> = {
    '2026-12-07': 'Mon Dec 7', '2026-12-08': 'Tue Dec 8', '2026-12-09': 'Wed Dec 9', '2026-12-10': 'Thu Dec 10',
    '2026-12-11': 'Fri Dec 11', '2026-12-12': 'Sat Dec 12', '2026-12-13': 'Sun Dec 13'
  };
  return names[d];
}

const SOIL_T_IMPERIAL = [
  '## Soil Temperature (daily mean)',
  '',
  '| Date | 0 cm (surface) | 6 cm (2 in) | 18 cm (7 in) | 54 cm (21 in) |',
  '|---|---|---|---|---|',
  ...DATES.map(d => `| ${label(d)} | 41°F | 43°F | 45°F | 46°F |`)
].join('\n');

const SOIL_M_TABLE = [
  '## Soil Moisture (daily mean, % water by volume)',
  '',
  '| Date | 0–1 cm | 1–3 cm | 3–9 cm | 9–27 cm | 27–81 cm |',
  '|---|---|---|---|---|---|',
  ...DATES.map(d => `| ${label(d)} | 30% | 31% | 32% | 33% | 34% |`)
].join('\n');

function whole(...parts: string[]): string {
  return parts.join('\n\n');
}

describe('parseAgriculturalForecast', () => {
  it('parses a valid 7-day body', () => {
    const f = forecast();
    expect(f.dates).toEqual(DATES);
    expect(f.hourlyTime).toHaveLength(168);
    expect(f.tMaxC).toEqual(DATES.map(() => 20));
    expect(f.soilMoisture['27_to_81cm'][0]).toBeCloseTo(0.34, 10);
  });

  it('parses the live Iowa capture: 7 days, 168 hours, no nulls, real moisture', () => {
    const f = parseAgriculturalForecast(fixture('iowa'));
    expect(f.dates).toHaveLength(7);
    expect(f.hourlyTime).toHaveLength(168);
    expect(f.tMaxC.every(v => v !== null)).toBe(true);
    expect(classifySoilMoisture(f)).toBe('data');
    expect(classifySoilTemperature(f)).toBe('data');
  });

  it('parses the live Atlantic capture and classifies it water or ice', () => {
    const f = parseAgriculturalForecast(fixture('atlantic'));
    expect(f.hourlyTime).toHaveLength(168);
    expect(classifySoilMoisture(f)).toBe('water-or-ice');
    expect(classifySoilTemperature(f)).toBe('data');
  });

  it('parses the live Sao Paulo capture', () => {
    const f = parseAgriculturalForecast(fixture('sao-paulo'));
    expect(f.dates).toHaveLength(7);
    expect(classifySoilMoisture(f)).toBe('data');
  });

  it.each([6, 8])('refuses a %i-entry daily axis', n => {
    expect(() => forecast(b => {
      const d = section(b, 'daily');
      const dates = n === 6 ? DATES.slice(0, 6) : [...DATES, '2026-12-14'];
      d['time'] = dates;
      for (const k of ['temperature_2m_max', 'temperature_2m_min', 'et0_fao_evapotranspiration', 'precipitation_sum']) {
        d[k] = dates.map(() => 1);
      }
    })).toThrow(AgricultureShapeError);
  });

  it.each([
    ['a duplicate date', ['2026-12-07', '2026-12-07', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']],
    ['a gap', ['2026-12-07', '2026-12-08', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14']],
    ['a shifted axis', ['2026-12-08', '2026-12-07', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']],
    ['a non-date', ['2026-02-26', '2026-02-27', '2026-02-28', '2026-02-29', '2026-02-30', '2026-03-01', '2026-03-02']],
    ['a non-string', [20261207, '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']]
  ])('refuses %s in the daily axis', (_name, dates) => {
    expect(() => forecast(b => { section(b, 'daily')['time'] = dates; })).toThrow(AgricultureShapeError);
  });

  it('accepts a leap-day crossing and a year crossing', () => {
    const leap = ['2028-02-27', '2028-02-28', '2028-02-29', '2028-03-01', '2028-03-02', '2028-03-03', '2028-03-04'];
    expect(forecast(b => { section(b, 'daily')['time'] = leap; }).dates).toEqual(leap);
    const year = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'];
    expect(forecast(b => { section(b, 'daily')['time'] = year; }).dates).toEqual(year);
  });

  it('keeps 200 hourly samples and refuses 201 (never trims)', () => {
    const make = (n: number) => (b: Json): void => {
      const time = Array.from({ length: n }, (_, i) => `2026-12-${String(7 + Math.floor(i / 24)).padStart(2, '0')}T${String(i % 24).padStart(2, '0')}:00`);
      const h = section(b, 'hourly');
      h['time'] = time;
      for (const k of [...SOIL_T.map(d => `soil_temperature_${d}`), ...SOIL_M.map(l => `soil_moisture_${l}`)]) {
        h[k] = time.map(() => 1);
      }
    };
    expect(forecast(make(200)).hourlyTime).toHaveLength(200);
    expect(() => forecast(make(201))).toThrow(AgricultureShapeError);
  });

  it('refuses an hour stamp whose hour or minute is out of range (diff-review DR-1a)', () => {
    for (const bad of ['2026-12-07T24:00', '2026-12-07T99:99', '2026-12-07T12:60']) {
      expect(() => forecast(b => { (section(b, 'hourly')['time'] as string[])[3] = bad; })).toThrow(AgricultureShapeError);
    }
    expect(forecast(b => { (section(b, 'hourly')['time'] as string[])[3] = '2026-12-07T23:59'; }).hourlyTime[3]).toBe('2026-12-07T23:59');
  });

  it('refuses a series one shorter than its time axis', () => {
    expect(() => forecast(b => { (section(b, 'hourly')['soil_temperature_6cm'] as unknown[]).pop(); })).toThrow(AgricultureShapeError);
    expect(() => forecast(b => { (section(b, 'daily')['precipitation_sum'] as unknown[]).pop(); })).toThrow(AgricultureShapeError);
  });

  it('refuses a string sample, a non-finite sample and a missing series', () => {
    expect(() => forecast(b => { (section(b, 'daily')['temperature_2m_max'] as unknown[])[2] = '20'; })).toThrow(AgricultureShapeError);
    expect(() => forecast(b => { (section(b, 'hourly')['soil_moisture_1_to_3cm'] as unknown[])[5] = Number.NaN; })).toThrow(AgricultureShapeError);
    expect(() => forecast(b => { delete section(b, 'daily')['et0_fao_evapotranspiration']; })).toThrow(AgricultureShapeError);
    expect(() => forecast(b => { delete section(b, 'hourly')['soil_moisture_27_to_81cm']; })).toThrow(AgricultureShapeError);
  });

  it.each([[null], [''], [undefined], [[]], ['text'], [42]])('refuses a non-object body %j (G111)', value => {
    expect(() => parseAgriculturalForecast(value)).toThrow(AgricultureShapeError);
  });

  it('refuses a body with no daily or no hourly object', () => {
    expect(() => forecast(b => { delete b['daily']; })).toThrow(AgricultureShapeError);
    expect(() => forecast(b => { b['hourly'] = 'x'; })).toThrow(AgricultureShapeError);
  });

  it.each([
    ['daily_units', 'temperature_2m_max'],
    ['daily_units', 'temperature_2m_min'],
    ['daily_units', 'et0_fao_evapotranspiration'],
    ['daily_units', 'precipitation_sum'],
    ['hourly_units', 'soil_temperature_0cm'],
    ['hourly_units', 'soil_temperature_54cm'],
    ['hourly_units', 'soil_moisture_0_to_1cm'],
    ['hourly_units', 'soil_moisture_27_to_81cm']
  ] as const)('a wrong or missing %s.%s is an AgricultureUnitError', (block, key) => {
    expect(() => forecast(b => { section(b, block)[key] = '°F'; })).toThrow(AgricultureUnitError);
    expect(() => forecast(b => { delete section(b, block)[key]; })).toThrow(AgricultureUnitError);
  });

  it('a missing units block is a unit error', () => {
    expect(() => forecast(b => { delete b['daily_units']; })).toThrow(AgricultureUnitError);
    expect(() => forecast(b => { delete b['hourly_units']; })).toThrow(AgricultureUnitError);
  });

  it('a junk timezone_abbreviation changes nothing (G130)', () => {
    const plain = forecast();
    const junk = forecast(b => { b['timezone_abbreviation'] = '<script>'; });
    expect(junk).toEqual(plain);
  });

  it('error messages carry no body text', () => {
    const run = (): unknown => forecast(b => { (section(b, 'daily')['temperature_2m_max'] as unknown[])[0] = 'SECRET-TEXT'; });
    expect(run).toThrow(AgricultureShapeError);
    expect(run).not.toThrow(/SECRET-TEXT/);
  });
});

describe('seasonDaysFromArchive', () => {
  function archive(start: string, count: number): Json {
    const time: string[] = [];
    let d = start;
    for (let i = 0; i < count; i++) {
      time.push(d);
      const [y, m, day] = d.split('-').map(Number);
      d = new Date(Date.UTC(y, m - 1, day + 1)).toISOString().slice(0, 10);
    }
    return {
      daily_units: { temperature_2m_max: '°C', temperature_2m_min: '°C' },
      daily: {
        time,
        temperature_2m_max: time.map(() => 20),
        temperature_2m_min: time.map(() => 10)
      }
    };
  }

  it('returns one row per date of the inclusive range', () => {
    const rows = seasonDaysFromArchive(archive('2026-09-07', 3), '2026-09-07', '2026-09-09');
    expect(rows).toEqual([{ max: 20, min: 10 }, { max: 20, min: 10 }, { max: 20, min: 10 }]);
  });

  it('a one-day range works', () => {
    expect(seasonDaysFromArchive(archive('2026-09-07', 1), '2026-09-07', '2026-09-07')).toHaveLength(1);
  });

  it('refuses a short, extra, duplicate and shifted axis', () => {
    expect(() => seasonDaysFromArchive(archive('2026-09-07', 2), '2026-09-07', '2026-09-09')).toThrow(AgricultureShapeError);
    expect(() => seasonDaysFromArchive(archive('2026-09-07', 4), '2026-09-07', '2026-09-09')).toThrow(AgricultureShapeError);
    const dup = archive('2026-09-07', 3);
    (dup['daily'] as Json)['time'] = ['2026-09-07', '2026-09-07', '2026-09-09'];
    expect(() => seasonDaysFromArchive(dup, '2026-09-07', '2026-09-09')).toThrow(AgricultureShapeError);
    expect(() => seasonDaysFromArchive(archive('2026-09-08', 3), '2026-09-07', '2026-09-09')).toThrow(AgricultureShapeError);
  });

  it('keeps a null day counted as a missing day, not a refusal', () => {
    const b = archive('2026-09-07', 3);
    ((b['daily'] as Json)['temperature_2m_max'] as (number | null)[])[1] = null;
    const rows = seasonDaysFromArchive(b, '2026-09-07', '2026-09-09');
    const r = gddDays(rows, resolveGddRule(undefined, undefined));
    expect(r.totalDays).toBe(3);
    expect(r.usedDays).toBe(2);
  });

  it('refuses a wrong unit, a string sample, a bad range and an over-cap range', () => {
    const wrong = archive('2026-09-07', 3);
    (wrong['daily_units'] as Json)['temperature_2m_max'] = '°F';
    expect(() => seasonDaysFromArchive(wrong, '2026-09-07', '2026-09-09')).toThrow(AgricultureUnitError);
    const str = archive('2026-09-07', 3);
    ((str['daily'] as Json)['temperature_2m_min'] as unknown[])[0] = '10';
    expect(() => seasonDaysFromArchive(str, '2026-09-07', '2026-09-09')).toThrow(AgricultureShapeError);
    expect(() => seasonDaysFromArchive(archive('2026-09-07', 3), '2026-09-09', '2026-09-07')).toThrow(AgricultureShapeError);
    expect(seasonDaysFromArchive(archive('2025-09-07', 367), '2025-09-07', '2026-09-08')).toHaveLength(367);
    expect(() => seasonDaysFromArchive(archive('2025-09-07', 368), '2025-09-07', '2026-09-09')).toThrow(AgricultureShapeError);
  });

  it.each([[null], [''], [[]]])('refuses a non-object body %j', value => {
    expect(() => seasonDaysFromArchive(value, '2026-09-07', '2026-09-07')).toThrow(AgricultureShapeError);
  });
});

describe('resolveGddRule and gddDays', () => {
  const corn = resolveGddRule('corn', undefined);

  it('builds the crop table', () => {
    expect(resolveGddRule('corn', undefined)).toEqual({ baseC: 10, capC: 30, crop: 'corn', custom: false });
    expect(resolveGddRule('soybean', undefined)).toEqual({ baseC: 10, capC: 30, crop: 'soybean', custom: false });
    expect(resolveGddRule('wheat', undefined)).toEqual({ baseC: 0, capC: null, crop: 'wheat', custom: false });
    expect(resolveGddRule('cotton', undefined)).toEqual({ baseC: 15.6, capC: null, crop: 'cotton', custom: false });
    expect(resolveGddRule(undefined, undefined)).toEqual({ baseC: 10, capC: null, crop: null, custom: false });
  });

  it('a custom base with a crop given drops the cap (A2)', () => {
    const rule = resolveGddRule('corn', 12);
    expect(rule.capC).toBeNull();
    expect(rule.custom).toBe(true);
    expect(rule.baseC).toBe(12);
    expect(gddDays([{ max: 35, min: 20 }], rule).cooling).toBeCloseTo(15.5, 10);
  });

  it('clamps corn to 10..30', () => {
    expect(gddDays([{ max: 35, min: 20 }], corn).cooling).toBeCloseTo(15, 10);
    expect(gddDays([{ max: 8, min: 2 }], corn).cooling).toBe(0);
    expect(gddDays([{ max: 34, min: 6 }], corn).cooling).toBeCloseTo(10, 10);
  });

  it('wheat uses the simple average on base 0', () => {
    expect(gddDays([{ max: -2, min: 4 }], resolveGddRule('wheat', undefined)).cooling).toBeCloseTo(1, 10);
  });

  it('cotton at 20/10 is 0, not negative', () => {
    expect(gddDays([{ max: 20, min: 10 }], resolveGddRule('cotton', undefined)).cooling).toBe(0);
  });

  it('the default base 10 with no cap takes 35/20 as 17.5', () => {
    expect(gddDays([{ max: 35, min: 20 }], resolveGddRule(undefined, undefined)).cooling).toBeCloseTo(17.5, 10);
  });

  it('excludes a null max or min and counts it', () => {
    const days = [
      { max: 20, min: 10 }, { max: 20, min: 10 }, { max: null, min: 10 },
      { max: 20, min: null }, { max: 20, min: 10 }, { max: 20, min: 10 }, { max: 20, min: 10 }
    ];
    const r = gddDays(days, corn);
    expect(r.usedDays).toBe(5);
    expect(r.totalDays).toBe(7);
    expect(r.cooling).toBeCloseTo(25, 10);
    const six = gddDays([...days.slice(0, 2), ...days.slice(4), { max: undefined, min: undefined }], corn);
    expect(six.usedDays).toBe(5);
  });

  it('a 0 degC day is a real temperature, not missing (G56)', () => {
    const r = gddDays([{ max: 0, min: 0 }], resolveGddRule('wheat', undefined));
    expect(r.usedDays).toBe(1);
    expect(r.cooling).toBe(0);
  });
});

describe('fahrenheitToCelsius', () => {
  it('converts exactly at the fixed points', () => {
    expect(fahrenheitToCelsius(32)).toBe(0);
    expect(fahrenheitToCelsius(212)).toBeCloseTo(100, 10);
    expect(fahrenheitToCelsius(50)).toBeCloseTo(10, 10);
  });
});

describe('soilDailyMeans', () => {
  const time = hourlyStamps(['2026-12-07', '2026-12-08']);

  it('averages a date with 24 finite samples and does not mix in the next date', () => {
    const series = time.map(t => (t.startsWith('2026-12-07') ? 4 : 10));
    expect(soilDailyMeans(time, series, ['2026-12-07', '2026-12-08'])).toEqual([4, 10]);
  });

  it('returns null with 23 finite samples', () => {
    const series: (number | null)[] = time.map(() => 4);
    series[3] = null;
    expect(soilDailyMeans(time, series, ['2026-12-07', '2026-12-08'])).toEqual([null, 4]);
  });

  it('returns null for a date with no samples', () => {
    expect(soilDailyMeans(time, time.map(() => 1), ['2026-12-09'])).toEqual([null]);
  });
});

describe('classifySoilMoisture and classifySoilTemperature', () => {
  const allLayers = (f: (layer: string) => (number | null)[]) => (b: Json): void => {
    for (const l of SOIL_M) {
      section(b, 'hourly')[`soil_moisture_${l}`] = f(l);
    }
  };
  const n = 168;

  it('all five layers all zero is water or ice', () => {
    expect(classifySoilMoisture(forecast(allLayers(() => Array<number>(n).fill(0))))).toBe('water-or-ice');
  });

  it('one layer with one 0.001 is data', () => {
    const f = forecast(allLayers(l => {
      const s = Array<number | null>(n).fill(0);
      if (l === '9_to_27cm') {
        s[40] = 0.001;
      }
      return s;
    }));
    expect(classifySoilMoisture(f)).toBe('data');
  });

  it('zeros mixed with nulls and no non-zero is still water or ice', () => {
    const f = forecast(allLayers(() => Array<number | null>(n).fill(null).map((_, i) => (i % 2 ? 0 : null))));
    expect(classifySoilMoisture(f)).toBe('water-or-ice');
  });

  it('all null is not available, never water', () => {
    expect(classifySoilMoisture(forecast(allLayers(() => Array<null>(n).fill(null))))).toBe('not-available');
  });

  it('soil temperature is not available only when every depth is all null', () => {
    const none = forecast(b => {
      for (const d of SOIL_T) {
        section(b, 'hourly')[`soil_temperature_${d}`] = Array<null>(n).fill(null);
      }
    });
    expect(classifySoilTemperature(none)).toBe('not-available');
    const one = forecast(b => {
      for (const d of SOIL_T) {
        section(b, 'hourly')[`soil_temperature_${d}`] = Array<null>(n).fill(null);
      }
      (section(b, 'hourly')['soil_temperature_18cm'] as (number | null)[])[7] = 3;
    });
    expect(classifySoilTemperature(one)).toBe('data');
  });
});

describe('previousDate', () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = zone;
    }
  });

  it.each([
    ['2026-03-01', '2026-02-28'],
    ['2024-03-01', '2024-02-29'],
    ['2026-01-01', '2025-12-31']
  ])('%s -> %s', (input, expected) => {
    expect(previousDate(input)).toBe(expected);
  });

  it('reads no local zone (G162)', () => {
    for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'UTC']) {
      process.env.TZ = tz;
      expect(previousDate('2026-03-08')).toBe('2026-03-07');
      expect(previousDate('2026-11-01')).toBe('2026-10-31');
    }
  });

  it('refuses a non-date', () => {
    expect(() => previousDate('2026-02-30')).toThrow(AgricultureShapeError);
    expect(() => previousDate('')).toThrow(AgricultureShapeError);
  });
});

describe('°F-days', () => {
  it('is 1.8 times the degC-days with no offset, for a non-integer total', () => {
    const c = gddDays([{ max: 17.3, min: 9.1 }, { max: 21.7, min: 12.4 }], resolveGddRule(undefined, undefined)).cooling;
    expect(c).toBeCloseTo(((17.3 + 9.1) / 2 - 10) + ((21.7 + 12.4) / 2 - 10), 10);
    const f = forecast(b => {
      section(b, 'daily')['temperature_2m_max'] = DATES.map(() => 17.3);
      section(b, 'daily')['temperature_2m_min'] = DATES.map(() => 9.1);
    });
    // 7 x 3.2 = 22.4 degC-days -> 40.32 degF-days -> "40"; metric shows 22
    const imperial = report({ forecast: f });
    const metric = report({ forecast: f, prefs: METRIC_PREFERENCES });
    expect(imperial).toContain('- **Next 7 days:** 40 °F-days (7 of 7 days).');
    expect(metric).toContain('- **Next 7 days:** 22 °C-days (7 of 7 days).');
  });
});

describe('formatAgriculturalReport copy', () => {
  it('imperial corn with an ok season', () => {
    const season: SeasonOutcome = {
      kind: 'ok', startDate: '2026-04-15', endDate: '2026-12-06',
      result: { heating: 0, cooling: 1234.4, usedDays: 235, totalDays: 236 }
    };
    expect(report({ crop: 'corn', season })).toBe(whole(
      '# Agricultural Weather',
      PROVENANCE,
      DAILY_IMPERIAL,
      [
        '## Growing Degree Days',
        '',
        `- **Base:** 50 °F, upper cap 86 °F (corn; modified method: daily high and low held between base and cap). ${HEURISTIC}`,
        '- **Next 7 days:** 63 °F-days (7 of 7 days).',
        '- **Since Apr 15 (through Dec 6, Open-Meteo archive):** 2222 °F-days (235 of 236 days).',
        '- **Projected through Dec 13:** 2285 °F-days.'
      ].join('\n'),
      SOIL_T_IMPERIAL,
      SOIL_M_TABLE,
      ET0_NOTE,
      SOURCE
    ));
  });

  it('metric wheat', () => {
    expect(report({ crop: 'wheat', prefs: METRIC_PREFERENCES })).toBe(whole(
      '# Agricultural Weather',
      PROVENANCE,
      [
        '## Daily',
        '',
        '| Date | GDD (°C-days) | ET0 (mm) | Precipitation (mm) |',
        '|---|---|---|---|',
        ...DATES.map(d => `| ${label(d)} | 15.0 | 1.0 | 2.0 |`),
        '| **7-day total** | 105 | 7.0 | 14.0 |'
      ].join('\n'),
      [
        '## Growing Degree Days',
        '',
        `- **Base:** 0 °C (wheat; simple average). ${HEURISTIC}`,
        '- **Next 7 days:** 105 °C-days (7 of 7 days).'
      ].join('\n'),
      [
        '## Soil Temperature (daily mean)',
        '',
        '| Date | 0 cm (surface) | 6 cm | 18 cm | 54 cm |',
        '|---|---|---|---|---|',
        ...DATES.map(d => `| ${label(d)} | 5°C | 6°C | 7°C | 8°C |`)
      ].join('\n'),
      SOIL_M_TABLE,
      ET0_NOTE,
      SOURCE
    ));
  });

  it('default base, imperial', () => {
    const text = report({});
    expect(text).toContain(
      `## Growing Degree Days\n\n- **Base:** 50 °F (default base; simple average). ${HEURISTIC}\n- **Next 7 days:** 63 °F-days (7 of 7 days).\n\n## Soil Temperature`
    );
  });

  it('cotton prints 60 °F and 15.6 °C', () => {
    expect(report({ crop: 'cotton' })).toContain(`- **Base:** 60 °F (cotton; simple average). ${HEURISTIC}\n`);
    expect(report({ crop: 'cotton', prefs: METRIC_PREFERENCES })).toContain(`- **Base:** 15.6 °C (cotton; simple average). ${HEURISTIC}\n`);
  });

  it('custom base prints as the caller sent it, no disclosure, cap dropped', () => {
    const text = report({ crop: 'corn', base: fahrenheitToCelsius(55), customBase: 55 });
    expect(text).toContain('## Growing Degree Days\n\n- **Base:** 55 °F (custom base; simple average).\n- **Next 7 days:** 28 °F-days (7 of 7 days).\n\n## Soil');
    expect(text).toContain('| Mon Dec 7 | 4.0 | 0.04 | 0.08 |');
    expect(text).toContain('| **7-day total** | 28 | 0.28 | 0.55 |');
    expect(text).not.toContain('upper cap');
    expect(text).not.toContain('project heuristics');
  });

  it('a custom base is rounded to one decimal', () => {
    expect(report({ base: 12.34, customBase: 12.34, prefs: METRIC_PREFERENCES })).toContain('- **Base:** 12.3 °C (custom base; simple average).\n');
  });

  it('a season that starts on a forecast day', () => {
    const text = report({ crop: 'corn', season: { kind: 'forecast-days-only', startDate: '2026-12-10' } });
    expect(text).toContain(
      `- **Next 7 days:** 63 °F-days (7 of 7 days).\n- **Since Dec 10 (forecast days only):** 36 °F-days through Dec 13 (4 of 4 days).\n\n## Soil Temperature`
    );
    expect(text).not.toContain('Projected');
  });

  it('a season that crosses a year names both years', () => {
    const text = report({ crop: 'corn', season: { kind: 'failed', startDate: '2025-12-30' } });
    expect(text).toContain('**Since Dec 30, 2025:** could not be retrieved');
    const ok = report({ crop: 'corn', season: {
      kind: 'ok', startDate: '2025-12-30', endDate: '2026-12-06',
      result: { cooling: 100, usedDays: 342, totalDays: 342 } as Extract<AgriculturalReportInput['season'], { kind: 'ok' }>['result']
    } });
    expect(ok).toContain('**Since Dec 30, 2025 (through Dec 6, 2026, Open-Meteo archive):**');
    expect(ok).toContain('**Projected through Dec 13, 2026:**');
  });

  it.each([
    [[6], 'Dec 12:** 109 °F-days.'],
    [[2, 6], 'Dec 12:** 100 °F-days, without 1 forecast day that has no value.'],
    [[1, 2], 'Dec 13:** 100 °F-days, without 2 forecast days that have no value.']
  ])('the projection ends on the last day used, with the days %j null', (empty, expected) => {
    const nulled = forecast(b => {
      const d = section(b, 'daily');
      for (const i of empty) (d.temperature_2m_max as (number | null)[])[i] = null;
    });
    const text = report({ forecast: nulled, crop: 'corn', season: {
      kind: 'ok', startDate: '2026-11-01', endDate: '2026-12-06', result: { cooling: 100 / 1.8 - 25, usedDays: 36, totalDays: 36 }
    } as AgriculturalReportInput['season'] });
    expect(text).toContain(`**Projected through ${expected}`);
  });

  it('a forecast-only season names its null days and says not available when none is usable (diff-review DR-2)', () => {
    const nulled = forecast(b => {
      const d = section(b, 'daily');
      for (const k of ['temperature_2m_max', 'temperature_2m_min']) {
        const s = d[k] as (number | null)[];
        s[5] = null;
        s[6] = null;
      }
    });
    const partial = report({ forecast: nulled, crop: 'corn', season: { kind: 'forecast-days-only', startDate: '2026-12-10' } });
    expect(partial).toContain('- **Since Dec 10 (forecast days only):** 18 °F-days through Dec 13 (2 of 4 days).\n');
    const none = report({ forecast: nulled, crop: 'corn', season: { kind: 'forecast-days-only', startDate: '2026-12-12' } });
    expect(none).toContain('- **Since Dec 12 (forecast days only):** not available through Dec 13 (0 of 2 days).\n');
  });

  describe('no usable day', () => {
    const noDay = forecast(b => {
      for (const k of ['temperature_2m_max', 'temperature_2m_min', 'precipitation_sum']) section(b, 'daily')[k] = DATES.map(() => null);
    });
    const season = (usedDays: number): SeasonOutcome => ({
      kind: 'ok', startDate: '2026-12-05', endDate: '2026-12-06', result: { heating: 0, cooling: usedDays * 10, usedDays, totalDays: 2 }
    });

    it('in the archive', () => {
      const text = report({ crop: 'corn', season: season(0) });
      expect(text).toContain('- **Since Dec 5 (through Dec 6, Open-Meteo archive):** not available (0 of 2 days).\n\n## Soil');
      expect(text).toContain('- **Next 7 days:** 63 °F-days (7 of 7 days).');
      expect(text).not.toContain('Projected');
    });

    it('in the forecast', () => {
      const text = report({ forecast: noDay, crop: 'corn', season: season(2) });
      expect(text).toContain('- **Next 7 days:** not available (0 of 7 days).\n- **Since Dec 5 (through Dec 6, Open-Meteo archive):** 36 °F-days (2 of 2 days).\n\n## Soil');
      expect(text).toContain('| **7-day total** | — (0 of 7 days) | 0.28 | — (0 of 7 days) |');
      expect(text).not.toContain('Projected');
    });

    it('a failed archive names no total that stands', () => {
      const text = report({ forecast: noDay, crop: 'corn', season: { kind: 'failed', startDate: '2026-04-15' } });
      expect(text).toContain('- **Since Apr 15:** could not be retrieved from the Open-Meteo archive.\n');
    });

    it('days of 0 degree days stay 0', () => {
      const cold = forecast(b => { for (const k of ['temperature_2m_max', 'temperature_2m_min']) section(b, 'daily')[k] = DATES.map(() => 1); });
      expect(report({ forecast: cold, crop: 'corn', season: season(1) })).toContain('- **Next 7 days:** 0 °F-days (7 of 7 days).\n- **Since Dec 5 (through Dec 6, Open-Meteo archive):** 18 °F-days (1 of 2 days).\n- **Projected through Dec 13:** 18 °F-days.');
    });
  });

  it('the season failure line', () => {
    const text = report({ crop: 'corn', season: { kind: 'failed', startDate: '2026-04-15' } });
    expect(text).toContain(
      '- **Next 7 days:** 63 °F-days (7 of 7 days).\n- **Since Apr 15:** could not be retrieved from the Open-Meteo archive; the 7-day total above still stands.\n\n## Soil Temperature'
    );
    expect(text).not.toContain('Projected');
  });

  it('water or ice replaces both soil sections and leaves GDD and ET0', () => {
    const f = forecast(b => {
      for (const l of SOIL_M) {
        section(b, 'hourly')[`soil_moisture_${l}`] = Array<number>(168).fill(0);
      }
    });
    const text = report({ forecast: f });
    expect(text).toContain(
      "## Soil\n\nNo soil data: the model's grid cell at this point is water or ice. Soil temperatures are not shown, because they would be water-surface or ice temperatures.\n\n" + ET0_NOTE
    );
    expect(text).not.toContain('## Soil Temperature');
    expect(text).not.toContain('## Soil Moisture');
    expect(text).toContain('| **7-day total** | 63 | 0.28 | 0.55 |');
  });

  it('the live Atlantic capture renders the water-or-ice section', () => {
    const text = formatAgriculturalReport({
      forecast: parseAgriculturalForecast(fixture('atlantic')),
      rule: resolveGddRule(undefined, undefined),
      prefs: METRIC_PREFERENCES,
      season: { kind: 'none' }
    });
    expect(text).toContain('## Soil\n\nNo soil data:');
    expect(text).not.toContain('Soil Temperature');
  });

  it('a not-available section keeps its heading and never says water', () => {
    const noTemp = forecast(b => {
      for (const d of SOIL_T) {
        section(b, 'hourly')[`soil_temperature_${d}`] = Array<null>(168).fill(null);
      }
    });
    const t = report({ forecast: noTemp });
    expect(t).toContain('## Soil Temperature (daily mean)\n\nNot available from the model at this point.\n\n## Soil Moisture (daily mean, % water by volume)\n\n| Date |');
    expect(t).not.toContain('water or ice');

    const noMoist = forecast(b => {
      for (const l of SOIL_M) {
        section(b, 'hourly')[`soil_moisture_${l}`] = Array<null>(168).fill(null);
      }
    });
    const m = report({ forecast: noMoist });
    expect(m).toContain('## Soil Moisture (daily mean, % water by volume)\n\nNot available from the model at this point.\n\n' + ET0_NOTE);
    expect(m).toContain('## Soil Temperature (daily mean)\n\n| Date |');
    expect(m).not.toContain('water or ice');
  });

  it('a null-tail day prints dashes and the 6 of 7 days note', () => {
    const f = forecast(b => {
      for (const k of ['temperature_2m_max', 'temperature_2m_min', 'et0_fao_evapotranspiration', 'precipitation_sum']) {
        (section(b, 'daily')[k] as (number | null)[])[6] = null;
      }
    });
    const text = report({ forecast: f, crop: 'corn' });
    expect(text).toContain(
      [
        '| Sat Dec 12 | 9.0 | 0.04 | 0.08 |',
        '| Sun Dec 13 | — | — | — |',
        '| **7-day total** | 54 (6 of 7 days) | 0.24 (6 of 7 days) | 0.47 (6 of 7 days) |'
      ].join('\n')
    );
    expect(text).toContain('- **Next 7 days:** 54 °F-days (6 of 7 days).');
  });

  it('a soil date with fewer than 24 samples prints a dash', () => {
    const f = forecast(b => {
      (section(b, 'hourly')['soil_temperature_6cm'] as (number | null)[])[30] = null;
      (section(b, 'hourly')['soil_moisture_0_to_1cm'] as (number | null)[])[30] = null;
    });
    const text = report({ forecast: f });
    expect(text).toContain('| Tue Dec 8 | 41°F | — | 45°F | 46°F |');
    expect(text).toContain('| Tue Dec 8 | — | 31% | 32% | 33% | 34% |');
  });

  it('renders the live Iowa capture with a real soil table and no upstream text', () => {
    const text = formatAgriculturalReport({
      forecast: parseAgriculturalForecast(fixture('iowa')),
      rule: resolveGddRule('soybean', undefined),
      prefs: IMPERIAL_PREFERENCES,
      season: { kind: 'none' }
    });
    expect(text.startsWith('# Agricultural Weather\n\n' + PROVENANCE + '\n\n## Daily')).toBe(true);
    expect(text).toContain('## Soil Moisture (daily mean, % water by volume)');
    expect(text).not.toContain('GMT');
    expect(text).not.toMatch(/\b(NaN|undefined|null)\b/);
  });
});
