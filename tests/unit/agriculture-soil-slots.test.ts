/**
 * Distinct-slot rule for soilDailyMeans: a date has a mean only with 24
 * distinct hour stamps that each carry a finite sample and no repeated stamp.
 * Stamps are strings (G162); a sample of 0 is a value (G56).
 */
import { describe, it, expect } from 'vitest';
import {
  formatAgriculturalReport,
  parseAgriculturalForecast,
  resolveGddRule,
  soilDailyMeans
} from '../../src/utils/agriculture.js';
import { IMPERIAL_PREFERENCES } from '../../src/config/units.js';

type Json = Record<string, unknown>;

const SOIL_T = ['0cm', '6cm', '18cm', '54cm'];
const SOIL_M = ['0_to_1cm', '1_to_3cm', '3_to_9cm', '9_to_27cm', '27_to_81cm'];
const DATES = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13'];

function stamps(date: string, count: number): string[] {
  const out: string[] = [];
  for (let h = 0; h < count; h++) {
    out.push(`${date}T${String(h).padStart(2, '0')}:00`);
  }
  return out;
}

function values(count: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (let h = 0; h < count; h++) {
    out.push(h);
  }
  return out;
}

describe('soilDailyMeans distinct slots', () => {
  const D = '2026-03-05';

  it('(a) 23 distinct stamps, one repeated (24 rows) is null', () => {
    const time = [...stamps(D, 23), `${D}T05:00`];
    expect(soilDailyMeans(time, values(24), [D])).toEqual([null]);
  });

  it('(b) 24 distinct stamps plus a repeat (25 rows) is null', () => {
    const time = [...stamps(D, 24), `${D}T05:00`];
    expect(soilDailyMeans(time, values(25), [D])).toEqual([null]);
  });

  it('(b2) same on a fall-back date, 2026-11-01', () => {
    const time = [...stamps('2026-11-01', 24), '2026-11-01T01:00'];
    expect(soilDailyMeans(time, values(25), ['2026-11-01'])).toEqual([null]);
  });

  it('(c) 24 distinct stamps with one null sample is null', () => {
    const v = values(24);
    v[7] = null;
    expect(soilDailyMeans(stamps(D, 24), v, [D])).toEqual([null]);
  });

  it('(d) 24 distinct finite stamps give the mean', () => {
    expect(soilDailyMeans(stamps(D, 24), values(24), [D])).toEqual([11.5]);
  });

  it('(e) 24 distinct finite stamps plus a duplicate row with a null sample is null', () => {
    const time = [...stamps(D, 24), `${D}T05:00`];
    expect(soilDailyMeans(time, [...values(24), null], [D])).toEqual([null]);
  });

  it('a repeat on one date leaves the neighbouring date unchanged', () => {
    const time = [...stamps(D, 24), `${D}T05:00`, ...stamps('2026-03-06', 24)];
    const v = [...values(25), ...values(24)];
    expect(soilDailyMeans(time, v, [D, '2026-03-06'])).toEqual([null, 11.5]);
  });

  it('(g) a day of all-zero samples is complete with mean 0', () => {
    const zeros: (number | null)[] = stamps(D, 24).map(() => 0);
    expect(soilDailyMeans(stamps(D, 24), zeros, [D])).toEqual([0]);
  });
});

describe('soil tables with a repeated hourly stamp', () => {
  function body(repeat: boolean): Json {
    const time: string[] = [];
    for (const d of DATES) {
      time.push(...stamps(d, 24));
    }
    if (repeat) {
      time[31] = time[30]; // Dec 8 06:00 appears twice, 07:00 never
    }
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

  function render(repeat: boolean): string {
    return formatAgriculturalReport({
      forecast: parseAgriculturalForecast(body(repeat)),
      rule: resolveGddRule(undefined, undefined),
      prefs: IMPERIAL_PREFERENCES,
      customBase: undefined,
      season: { kind: 'none' }
    });
  }

  it('prints a dash for that date in both soil tables and numbers elsewhere; no other line changes', () => {
    const clean = render(false).split('\n');
    const dup = render(true).split('\n');
    expect(dup).toHaveLength(clean.length);
    const changed = dup.map((line, i) => (line === clean[i] ? null : line)).filter((l): l is string => l !== null);
    expect(changed).toEqual(['| Tue Dec 8 | — | — | — | — |', '| Tue Dec 8 | — | — | — | — | — |']);
    expect(clean).toContain('| Tue Dec 8 | 41°F | 43°F | 45°F | 46°F |');
    expect(dup).toContain('| Wed Dec 9 | 41°F | 43°F | 45°F | 46°F |');
  });
});
