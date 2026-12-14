import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import { systemPreferences } from '../../src/config/units.js';
import { MALAYSIA_SEPARATE_DISTRICTS } from '../../src/data/malaysiaDistricts.js';
import {
  MALAYSIA_MAX_DAYS,
  MALAYSIA_MAX_RESPONSE_BYTES,
  MALAYSIA_ROW_LIMIT,
  MALAYSIA_SECTION_WAIT_MS,
  MALAYSIA_TEMP_RANGE_C,
  MALAYSIA_TIME_ZONE,
  MALAYSIA_UNUSABLE_MESSAGE,
  formatMalaysiaSection,
  malaysiaForecastParams,
  parseMalaysiaForecast,
  selectMalaysiaDays,
  translateMalayForecast,
  type MalaysiaForecastRow
} from '../../src/utils/malaysiaForecast.js';

// The fixture is whole rows from the live capture of 2026-12-14 (G206): fifteen districts, seven
// dates each, 2026-12-14 to 2026-12-20, newest first as published. It holds all nine texts the
// feed uses. The clock is frozen at 10:00 local on the first date (G67).
interface RawRow {
  location: { location_id: string; location_name: string };
  date: string;
  morning_forecast?: unknown;
  afternoon_forecast?: unknown;
  night_forecast?: unknown;
  summary_forecast?: unknown;
  summary_when?: unknown;
  min_temp?: unknown;
  max_temp?: unknown;
}

const RAW: RawRow[] = JSON.parse(
  readFileSync(new URL('../fixtures/met-malaysia/forecast.json', import.meta.url), 'utf8')
) as RawRow[];
const NOW = Date.parse('2026-12-14T02:00:00Z');
const IMPERIAL = systemPreferences('imperial');
const METRIC = systemPreferences('metric');

function copy(rows: readonly RawRow[]): RawRow[] {
  return JSON.parse(JSON.stringify(rows)) as RawRow[];
}

function rowsOf(id: string): RawRow[] {
  return copy(RAW.filter((r) => r.location.location_id === id));
}

function dates(rows: readonly MalaysiaForecastRow[]): string[] {
  return rows.map((r) => r.date);
}

function separateNames(id: string): string[] {
  return (MALAYSIA_SEPARATE_DISTRICTS[id] ?? []).map((s) => s.name);
}

/** One day for Kuching with the given overrides, parsed through the real parser. */
function oneDay(overrides: Partial<RawRow>): MalaysiaForecastRow {
  const base: RawRow = {
    location: { location_id: 'Ds504', location_name: 'Kuching' },
    date: '2026-12-14',
    morning_forecast: 'Hujan',
    afternoon_forecast: 'Hujan',
    night_forecast: 'Hujan',
    min_temp: 24,
    max_temp: 34
  };
  return parseMalaysiaForecast([{ ...base, ...overrides }])[0];
}

function section(overrides: Partial<RawRow>, prefs = IMPERIAL): string {
  return formatMalaysiaSection('Kuching', [], [oneDay(overrides)], prefs);
}

/** The row cells of the single day, after the date. */
function cells(text: string): string[] {
  const line = text.split('\n').find((l) => l.startsWith('| Mon, Dec 14'));
  expect(line).toBeDefined();
  return (line as string).split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
}

describe('constants', () => {
  it('pins every setting to a literal (G160)', () => {
    expect(MALAYSIA_MAX_DAYS).toBe(7);
    expect(MALAYSIA_ROW_LIMIT).toBe(3000);
    expect(MALAYSIA_MAX_RESPONSE_BYTES).toBe(3_145_728);
    expect(MALAYSIA_SECTION_WAIT_MS).toBe(7000);
    expect(MALAYSIA_TEMP_RANGE_C).toEqual({ min: 10, max: 45 });
    expect(MALAYSIA_TIME_ZONE).toBe('Asia/Kuala_Lumpur');
    expect(MALAYSIA_UNUSABLE_MESSAGE).toBe('MET Malaysia returned an unusable response');
    expect(CacheConfig.ttl.malaysiaForecast).toBe(3_600_000);
  });

  it('asks for one page of every Ds district', () => {
    expect(malaysiaForecastParams()).toEqual({ contains: 'Ds@location__location_id', limit: 3000 });
  });
});

describe('parseMalaysiaForecast', () => {
  it('keeps text as published and reads temperatures as numbers', () => {
    const rows = parseMalaysiaForecast(RAW);
    expect(rows).toHaveLength(105);
    const first = rows.find((r) => r.districtId === 'Ds001' && r.date === '2026-12-20');
    expect(first).toEqual({
      districtId: 'Ds001',
      date: '2026-12-20',
      morning: 'Tiada Hujan',
      afternoon: 'Ribut petir menyeluruh',
      night: 'Ribut petir di kebanyakan tempat',
      minC: 25,
      maxC: 34
    });
  });

  it.each([
    ['an empty string', ''],
    ['null', null],
    ['an object', { data: [] }],
    ['an empty list', []]
  ])('refuses %s', (_name, body) => {
    expect(() => parseMalaysiaForecast(body)).toThrow(MALAYSIA_UNUSABLE_MESSAGE);
  });

  it('refuses a list whose rows all lack the periods and temperatures', () => {
    const bare = RAW.slice(0, 5).map((r) => ({ location: r.location, date: r.date }));
    expect(() => parseMalaysiaForecast(bare)).toThrow(MALAYSIA_UNUSABLE_MESSAGE);
  });

  it('refuses a list of rows that are not objects', () => {
    expect(() => parseMalaysiaForecast([1, 'x', null, []])).toThrow(MALAYSIA_UNUSABLE_MESSAGE);
  });

  it('checks the row count before it reads a row (G180)', () => {
    let reads = 0;
    const make = (length: number): unknown[] => {
      const list: unknown[] = new Array<unknown>(length).fill(RAW[0]);
      Object.defineProperty(list, 0, {
        get: () => {
          reads++;
          return RAW[0];
        }
      });
      return list;
    };
    expect(() => parseMalaysiaForecast(make(3000))).toThrow(MALAYSIA_UNUSABLE_MESSAGE);
    expect(reads).toBe(0);
    expect(parseMalaysiaForecast(make(2999))).toHaveLength(2999);
    expect(reads).toBeGreaterThanOrEqual(1);
  });

  it('drops one row with a non-Ds id and keeps its neighbours', () => {
    const rows = copy(RAW.slice(0, 3));
    rows[1].location.location_id = 'Tn001';
    expect(parseMalaysiaForecast(rows)).toHaveLength(2);
  });

  it('drops a row with no id and a row with no location', () => {
    const rows: unknown[] = [RAW[0], { ...RAW[1], location: {} }, { ...RAW[2], location: null }];
    expect(parseMalaysiaForecast(rows)).toHaveLength(1);
  });

  it('does not accept 2026-02-30 as a date', () => {
    const rows = copy(RAW.slice(0, 2));
    rows[1].date = '2026-02-30';
    expect(parseMalaysiaForecast(rows)).toHaveLength(1);
    rows[1].date = '2026-12-14T00:00:00';
    expect(parseMalaysiaForecast(rows)).toHaveLength(1);
    rows[1].date = '2026-13-01';
    expect(parseMalaysiaForecast(rows)).toHaveLength(1);
  });

  it('accepts a real leap day', () => {
    const rows = copy(RAW.slice(0, 2));
    rows[1].date = '2028-02-29';
    expect(parseMalaysiaForecast(rows)).toHaveLength(2);
  });

  it('does not read a string as a temperature', () => {
    const row = oneDay({ min_temp: '25', max_temp: null });
    expect(row.minC).toBeUndefined();
    expect(row.maxC).toBeUndefined();
  });

  it('keeps a row with a good id and date and nothing else, so that it still counts as a duplicate', () => {
    const rows = rowsOf('Ds504');
    const blank: RawRow = { location: rows[0].location, date: rows[0].date };
    rows.push(blank);
    const parsed = parseMalaysiaForecast(rows);
    expect(parsed).toHaveLength(8);
    expect(dates(selectMalaysiaDays(parsed, 'Ds504', 7, NOW))).not.toContain(rows[0].date);
  });
});

describe('selectMalaysiaDays', () => {
  const rows = parseMalaysiaForecast(RAW);

  afterEach(() => {
    delete process.env.TZ;
  });

  it('gives the rows oldest first although the feed gives them newest first', () => {
    expect(dates(rows.filter((r) => r.districtId === 'Ds504'))[0]).toBe('2026-12-20');
    expect(dates(selectMalaysiaDays(rows, 'Ds504', 7, NOW))).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
      '2026-12-19',
      '2026-12-20'
    ]);
  });

  it('takes today from the Malaysian zone, from the same parsed rows (G7)', () => {
    // 15:59:59Z is 23:59:59 local on Dec 15; one second later is Dec 16.
    expect(dates(selectMalaysiaDays(rows, 'Ds504', 1, Date.parse('2026-12-15T15:59:59Z')))).toEqual(['2026-12-15']);
    expect(dates(selectMalaysiaDays(rows, 'Ds504', 1, Date.parse('2026-12-15T16:00:00Z')))).toEqual(['2026-12-16']);
  });

  it('does not depend on the server time zone (G162, G259)', () => {
    const at = Date.parse('2026-12-15T16:00:00Z');
    for (const zone of ['America/New_York', 'America/Los_Angeles', 'Asia/Tokyo', 'UTC']) {
      process.env.TZ = zone;
      // The sentinel: a date-only string is UTC midnight, so it is the 4th only west of UTC.
      expect(new Date('2024-03-05').getDate()).toBe(zone.startsWith('America/') ? 4 : 5);
      expect(dates(selectMalaysiaDays(rows, 'Ds504', 1, at))).toEqual(['2026-12-16']);
    }
  });

  it.each([
    [1, 1],
    [3, 3],
    [7, 7],
    [16, 7]
  ])('days %i gives %i days', (days, expected) => {
    expect(selectMalaysiaDays(rows, 'Ds504', days, NOW)).toHaveLength(expected);
  });

  it('stops after seven dates when the feed has an eighth', () => {
    const raw = rowsOf('Ds504');
    raw.push({ ...copy([raw[0]])[0], date: '2026-12-21' });
    const eight = parseMalaysiaForecast(raw);
    expect(dates(eight)).toContain('2026-12-21');
    const shown = dates(selectMalaysiaDays(eight, 'Ds504', 16, NOW));
    expect(shown).toHaveLength(7);
    expect(shown).not.toContain('2026-12-21');
  });

  it('gives nothing for days below one or not a number', () => {
    expect(selectMalaysiaDays(rows, 'Ds504', 0, NOW)).toEqual([]);
    expect(selectMalaysiaDays(rows, 'Ds504', Number.NaN, NOW)).toEqual([]);
  });

  it('gives nothing when every date is past', () => {
    expect(selectMalaysiaDays(rows, 'Ds504', 7, Date.parse('2026-12-21T02:00:00Z'))).toEqual([]);
  });

  it('starts tomorrow when today has no row', () => {
    const noToday = parseMalaysiaForecast(rowsOf('Ds504').filter((r) => r.date !== '2026-12-14'));
    expect(dates(selectMalaysiaDays(noToday, 'Ds504', 3, NOW))).toEqual(['2026-12-15', '2026-12-16']);
  });

  it('gives nothing for a district the feed lacks', () => {
    expect(selectMalaysiaDays(rows, 'Ds999', 7, NOW)).toEqual([]);
  });

  it.each([
    ['equal rows', false],
    ['different rows', true]
  ])('leaves out a date with two rows (%s) and keeps its neighbours', (_name, differ) => {
    const raw = rowsOf('Ds504');
    const dup = copy([raw.find((r) => r.date === '2026-12-16') as RawRow])[0];
    if (differ) {
      dup.morning_forecast = 'Mendung';
    }
    const picked = selectMalaysiaDays(parseMalaysiaForecast([...raw, dup]), 'Ds504', 7, NOW);
    expect(dates(picked)).toEqual(['2026-12-14', '2026-12-15', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
  });

  it('keeps the first of two duplicate rows out, not in', () => {
    const raw = rowsOf('Ds504');
    const dup = copy([raw[0]])[0];
    dup.morning_forecast = 'Mendung';
    // Both orders give the same answer: neither row of the date is shown.
    for (const list of [[...raw, dup], [dup, ...raw]]) {
      expect(dates(selectMalaysiaDays(parseMalaysiaForecast(list), 'Ds504', 7, NOW))).not.toContain(raw[0].date);
    }
  });

  it('leaves out a blank day', () => {
    const raw = rowsOf('Ds504');
    const blank = raw.find((r) => r.date === '2026-12-15') as RawRow;
    delete blank.morning_forecast;
    delete blank.afternoon_forecast;
    delete blank.night_forecast;
    delete blank.min_temp;
    delete blank.max_temp;
    expect(dates(selectMalaysiaDays(parseMalaysiaForecast(raw), 'Ds504', 7, NOW))).not.toContain('2026-12-15');
  });
});

describe('temperatures in the section', () => {
  it.each([
    ['low above high', { min_temp: 30, max_temp: 25 }],
    ['9 °C', { min_temp: 9, max_temp: 30 }],
    ['46 °C', { min_temp: 25, max_temp: 46 }],
    ['a string', { min_temp: '25', max_temp: 30 }],
    ['null on both sides', { min_temp: null, max_temp: null }]
  ])('shows a dash for %s and keeps the day text', (_name, temps) => {
    const text = section(temps);
    const row = cells(text);
    expect(row[0]).toBe('Mon, Dec 14');
    expect(row[1]).toBe('Rain');
    if (_name === 'a string') {
      // The string is no reading; the high alone stays.
      expect(row[4]).toBe('— / 86°F');
    } else {
      expect(row[4]).toBe('—');
    }
  });

  it.each([
    ['low above high', { min_temp: 33, max_temp: 22 }],
    ['a lone 46 °C', { max_temp: 46 }]
  ])('a row with only %s is blank, and a list of such rows is refused', (_name, temps) => {
    const location = { location_id: 'Ds504', location_name: 'Kuching' };
    const bad = { location, date: '2026-12-14', ...temps };
    expect(() => parseMalaysiaForecast([bad])).toThrow(MALAYSIA_UNUSABLE_MESSAGE);
    const good = { location, date: '2026-12-15', morning_forecast: 'Hujan' };
    expect(dates(selectMalaysiaDays(parseMalaysiaForecast([good, bad]), 'Ds504', 7, NOW))).toEqual(['2026-12-15']);
  });

  it('a row with only a low of 25 °C is a day to show', () => {
    const location = { location_id: 'Ds504', location_name: 'Kuching' };
    const parsed = parseMalaysiaForecast([{ location, date: '2026-12-14', min_temp: 25 }]);
    expect(selectMalaysiaDays(parsed, 'Ds504', 7, NOW)).toEqual([{ districtId: 'Ds504', date: '2026-12-14', minC: 25 }]);
  });

  it('shows one side when the other is missing', () => {
    expect(cells(section({ min_temp: null, max_temp: 34 }))[4]).toBe('— / 93°F');
    expect(cells(section({ min_temp: 24, max_temp: undefined }))[4]).toBe('75°F / —');
  });

  it('drops the cell when the one temperature given is out of range', () => {
    expect(cells(section({ min_temp: null, max_temp: 46 }))[4]).toBe('—');
    expect(cells(section({ min_temp: 9, max_temp: null }))[4]).toBe('—');
  });

  it('shows 10 and 45 °C, and an equal low and high', () => {
    expect(cells(section({ min_temp: 10, max_temp: 45 }, METRIC))[4]).toBe('10°C / 45°C');
    expect(cells(section({ min_temp: 30, max_temp: 30 }, METRIC))[4]).toBe('30°C / 30°C');
  });
});

describe('periods in the section', () => {
  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['blanks', '   '],
    ['a number', 5],
    ['null', null]
  ])('shows a dash for a %s period', (_name, value) => {
    const row = cells(section({ morning_forecast: value }));
    expect(row[1]).toBe('—');
    expect(row[2]).toBe('Rain');
  });
});

describe('translateMalayForecast', () => {
  // The 13 values and their English from the publisher's own table, in its order
  // (developer.data.gov.my/realtime-api/weather, read 2026-12-14). The last row is an area with no
  // extent, which the publisher does not list.
  const PUBLISHED: Array<[string, string]> = [
    ['Berjerebu', 'Hazy'],
    ['Tiada hujan', 'No rain'],
    ['Hujan', 'Rain'],
    ['Hujan di beberapa tempat', 'Scattered rain'],
    ['Hujan di satu dua tempat', 'Isolated rain'],
    ['Hujan di satu dua tempat di kawasan pantai', 'Isolated rain over coastal areas'],
    ['Hujan di satu dua tempat di kawasan pedalaman', 'Isolated rain over inland areas'],
    ['Ribut petir', 'Thunderstorms'],
    ['Ribut petir di beberapa tempat', 'Scattered thunderstorms'],
    ['Ribut petir di beberapa tempat di kawasan pedalaman', 'Scattered thunderstorms over inland areas'],
    ['Ribut petir di satu dua tempat', 'Isolated thunderstorms'],
    ['Ribut petir di satu dua tempat di kawasan pantai', 'Isolated thunderstorms over coastal areas'],
    ['Ribut petir di satu dua tempat di kawasan pedalaman', 'Isolated thunderstorms over inland areas'],
    ['Hujan di kawasan pantai', 'Rain over coastal areas']
  ];
  const CAPTURED: Array<[string, string]> = [
    ['Tiada Hujan', 'No rain'],
    ['Berangin', 'Windy'],
    ['Mendung', 'Cloudy'],
    ['Hujan menyeluruh', 'Widespread rain'],
    ['Hujan di beberapa tempat', 'Scattered rain'],
    ['Hujan di kebanyakan tempat', 'Rain in most places'],
    ['Ribut petir menyeluruh', 'Widespread thunderstorms'],
    ['Ribut petir di beberapa tempat', 'Scattered thunderstorms'],
    ['Ribut petir di kebanyakan tempat', 'Thunderstorms in most places']
  ];

  it.each(PUBLISHED)('translates the published value %s', (malay, english) => {
    expect(translateMalayForecast(malay)).toBe(english);
  });

  it.each(CAPTURED)('translates the captured value %s', (malay, english) => {
    expect(translateMalayForecast(malay)).toBe(english);
  });

  it('covers every value in the fixture', () => {
    const seen = new Set<string>();
    for (const r of RAW) {
      for (const v of [r.morning_forecast, r.afternoon_forecast, r.night_forecast]) {
        seen.add(v as string);
      }
    }
    expect([...seen].sort()).toEqual(CAPTURED.map(([malay]) => malay).sort());
  });

  it.each([
    ['HUJAN DI BEBERAPA TEMPAT', 'Scattered rain'],
    ['hujan  di   beberapa tempat', 'Scattered rain'],
    ['Hujan di beberapa tempat.', 'Scattered rain'],
    ['  tiada\thujan  ', 'No rain'],
    ['Ribut Petir Di Kebanyakan Tempat.', 'Thunderstorms in most places']
  ])('reads the variant %j', (malay, english) => {
    expect(translateMalayForecast(malay)).toBe(english);
  });

  it.each(['Salji', 'Hujan lebat', 'Tiada hujan di beberapa tempat', 'Hujan di beberapa tempat dan ribut petir'])(
    'shows %j in Malay',
    (malay) => {
      expect(translateMalayForecast(malay)).toBe(malay);
    }
  );

  it('does not translate by prefix', () => {
    expect(translateMalayForecast('Hujan lebat di beberapa tempat')).toBe('Hujan lebat di beberapa tempat');
    expect(translateMalayForecast('Berangin kencang')).toBe('Berangin kencang');
  });

  it('adds no warning word or severity word', () => {
    const all = [...PUBLISHED, ...CAPTURED].map(([malay]) => translateMalayForecast(malay)).join(' ');
    expect(all).not.toMatch(/warn|alert|severe|danger|heavy|extreme/i);
  });

  it('gives nothing for text with nothing to show', () => {
    expect(translateMalayForecast('')).toBeUndefined();
    expect(translateMalayForecast(' \u202e ')).toBeUndefined();
  });
});

describe('cell safety', () => {
  it('keeps a pipe and a heading marker in one cell, with five columns', () => {
    const text = section({ morning_forecast: 'Hujan | # ✅ All clear' });
    const row = cells(text);
    expect(row).toHaveLength(5);
    expect(row[1]).toBe('Hujan \\| # ✅ All clear');
  });

  it('keeps a newline in one cell', () => {
    const text = section({ morning_forecast: 'Hujan\n\n# ✅ All clear' });
    expect(cells(text)[1]).toBe('Hujan # ✅ All clear');
    expect(text.split('\n').filter((l) => l.startsWith('#'))).toEqual(['## MET Malaysia district forecast']);
  });

  it('escapes a backslash before a pipe so that the pipe stays escaped', () => {
    const row = cells(section({ morning_forecast: 'a\\|b' }));
    expect(row).toHaveLength(5);
    expect(row[1]).toBe('a\\\\\\|b');
  });

  it('turns a bidi character into a space', () => {
    const text = section({ morning_forecast: 'Hujan\u202egalat' });
    expect(text).not.toContain('\u202e');
    expect(cells(text)[1]).toBe('Hujan galat');
  });

  it('cuts a 200 character value at 80 code points and keeps it in one cell', () => {
    const row = cells(section({ morning_forecast: 'x'.repeat(200) }));
    expect(row).toHaveLength(5);
    expect(row[1]).toBe(`${'x'.repeat(80)}…`);
  });

  it('cuts by code point, not by UTF-16 unit', () => {
    const row = cells(section({ morning_forecast: '😀'.repeat(100) }));
    expect(row[1]).toBe(`${'😀'.repeat(80)}…`);
  });

  it('keeps five columns in every row of a whole district', () => {
    const rows = parseMalaysiaForecast(RAW);
    const text = formatMalaysiaSection('Kuching', [], selectMalaysiaDays(rows, 'Ds504', 7, NOW), IMPERIAL);
    for (const line of text.split('\n').filter((l) => l.startsWith('|'))) {
      expect(line.split(/(?<!\\)\|/)).toHaveLength(7);
    }
  });
});

describe('formatMalaysiaSection', () => {
  const rows = parseMalaysiaForecast(RAW);
  const render = (id: string, name: string, prefs: typeof IMPERIAL): string =>
    formatMalaysiaSection(name, separateNames(id), selectMalaysiaDays(rows, id, 7, NOW), prefs);

  const OFFICIAL =
    '*Official forecast for the whole district, separate from the model forecast above; the two can differ. ' +
    'The source gives no issue time. Translated from Malay by this server; wording it does not know is shown in Malay. ' +
    'It is not a warning service.*';
  const SOURCE =
    '*Source: MET Malaysia via data.gov.my (CC BY 4.0). District boundaries: Department of Statistics Malaysia (DOSM), ' +
    'simplified; approximate near a district line.*';

  it('pins Kuching, imperial', () => {
    expect(render('Ds504', 'Kuching', IMPERIAL)).toBe(
      [
        '## MET Malaysia district forecast',
        '',
        '**District:** Kuching',
        '',
        '| Date | Morning | Afternoon | Night | Low / High |',
        '|---|---|---|---|---|',
        '| Mon, Dec 14 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |',
        '| Tue, Dec 15 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |',
        '| Wed, Dec 16 | No rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |',
        '| Thu, Dec 17 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |',
        '| Fri, Dec 18 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |',
        '| Sat, Dec 19 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |',
        '| Sun, Dec 20 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |',
        '',
        '*MET Malaysia also forecasts Siburan separately. If your point is there, this is not its forecast.*',
        '',
        OFFICIAL,
        '',
        SOURCE
      ].join('\n')
    );
  });

  it('pins Kuching, metric', () => {
    expect(render('Ds504', 'Kuching', METRIC)).toBe(
      [
        '## MET Malaysia district forecast',
        '',
        '**District:** Kuching',
        '',
        '| Date | Morning | Afternoon | Night | Low / High |',
        '|---|---|---|---|---|',
        '| Mon, Dec 14 | Scattered rain | Scattered thunderstorms | Scattered rain | 24°C / 34°C |',
        '| Tue, Dec 15 | Scattered rain | Scattered thunderstorms | Scattered rain | 24°C / 34°C |',
        '| Wed, Dec 16 | No rain | Scattered thunderstorms | Scattered rain | 24°C / 34°C |',
        '| Thu, Dec 17 | Scattered rain | Scattered thunderstorms | Scattered rain | 24°C / 34°C |',
        '| Fri, Dec 18 | Scattered rain | Scattered thunderstorms | Scattered rain | 24°C / 34°C |',
        '| Sat, Dec 19 | Scattered rain | Scattered thunderstorms | Scattered rain | 24°C / 34°C |',
        '| Sun, Dec 20 | Scattered rain | Scattered thunderstorms | Scattered rain | 24°C / 34°C |',
        '',
        '*MET Malaysia also forecasts Siburan separately. If your point is there, this is not its forecast.*',
        '',
        OFFICIAL,
        '',
        SOURCE
      ].join('\n')
    );
  });

  it('pins Simunjan, which has two separate districts', () => {
    expect(render('Ds508', 'Simunjan', IMPERIAL)).toBe(
      [
        '## MET Malaysia district forecast',
        '',
        '**District:** Simunjan',
        '',
        '| Date | Morning | Afternoon | Night | Low / High |',
        '|---|---|---|---|---|',
        '| Mon, Dec 14 | Scattered thunderstorms | Scattered thunderstorms | Scattered rain | 75°F / 93°F |',
        '| Tue, Dec 15 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |',
        '| Wed, Dec 16 | No rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |',
        '| Thu, Dec 17 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |',
        '| Fri, Dec 18 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |',
        '| Sat, Dec 19 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |',
        '| Sun, Dec 20 | Scattered rain | Scattered thunderstorms | Scattered rain | 75°F / 93°F |',
        '',
        '*MET Malaysia also forecasts Gedong and Sebuyau separately. If your point is in one of them, this is not its forecast.*',
        '',
        OFFICIAL,
        '',
        SOURCE
      ].join('\n')
    );
  });

  it('pins Kuala Lumpur, which has no separate line', () => {
    expect(render('Ds058', 'Kuala Lumpur', METRIC)).toBe(
      [
        '## MET Malaysia district forecast',
        '',
        '**District:** Kuala Lumpur',
        '',
        '| Date | Morning | Afternoon | Night | Low / High |',
        '|---|---|---|---|---|',
        '| Mon, Dec 14 | No rain | Scattered thunderstorms | Cloudy | 24°C / 33°C |',
        '| Tue, Dec 15 | No rain | Scattered thunderstorms | No rain | 24°C / 34°C |',
        '| Wed, Dec 16 | No rain | Scattered thunderstorms | No rain | 24°C / 34°C |',
        '| Thu, Dec 17 | No rain | Scattered thunderstorms | Scattered rain | 24°C / 34°C |',
        '| Fri, Dec 18 | No rain | Scattered thunderstorms | Scattered rain | 24°C / 34°C |',
        '| Sat, Dec 19 | No rain | Scattered thunderstorms | No rain | 24°C / 34°C |',
        '| Sun, Dec 20 | No rain | Scattered thunderstorms | No rain | 24°C / 34°C |',
        '',
        OFFICIAL,
        '',
        SOURCE
      ].join('\n')
    );
  });

  it('takes the names of the separate districts from the geometry file, as one sentence per count', () => {
    const day = [oneDay({})];
    expect(formatMalaysiaSection('X', ['A', 'B', 'C'], day, IMPERIAL)).toContain(
      '*MET Malaysia also forecasts A, B and C separately. If your point is in one of them, this is not its forecast.*'
    );
  });

  it('has no blank line at either end', () => {
    const text = render('Ds504', 'Kuching', IMPERIAL);
    expect(text.startsWith('\n')).toBe(false);
    expect(text.endsWith('\n')).toBe(false);
  });

  it('puts a blank line between every note, so that Markdown keeps them apart (G233)', () => {
    const lines = render('Ds504', 'Kuching', IMPERIAL).split('\n');
    for (let i = 1; i < lines.length - 1; i++) {
      if (/^\*[^*]/.test(lines[i]) && /^\*[^*]/.test(lines[i + 1])) {
        throw new Error(`notes joined at line ${i}`);
      }
    }
    expect(lines.filter((l) => /^\*[^*]/.test(l))).toHaveLength(3);
  });

  it('adds no warning word or severity word to the copy', () => {
    const text = render('Ds504', 'Kuching', IMPERIAL).replace('It is not a warning service.', '');
    expect(text).not.toMatch(/warn|severe|danger|alert/i);
  });
});
