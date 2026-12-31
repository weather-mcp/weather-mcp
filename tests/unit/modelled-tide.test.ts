import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  MODELLED_SECTION_HEADING,
  SEA_LEVEL_FORECAST_HOURS,
  SEA_LEVEL_MAX_SAMPLES,
  SEA_LEVEL_PAST_HOURS,
  SMALL_TIDE_RANGE_M,
  TIDE_PROMINENCE_FLOOR_M,
  findTideExtrema,
  formatModelledSection,
  parseSeaLevelResponse,
  type SeaLevelSeries,
} from '../../src/utils/modelledTide.js';

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 3, 12, 0);

function fixture(name: string): { open_meteo: unknown } {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/open-meteo-sea-level/${name}`, import.meta.url), 'utf8')
  ) as { open_meteo: unknown };
}

/** The raw-honolulu-with-sst.json fixture is a RAW combined Open-Meteo response (G206): the
 *  provider body itself, not the capture wrapper. The capture-*.json files wrap it in `open_meteo`. */
function rawFixture(name: string): unknown {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/open-meteo-sea-level/${name}`, import.meta.url), 'utf8')
  ) as unknown;
}

function series(heights: (number | null)[], start = T0): SeaLevelSeries {
  return { stamps: heights.map((_, i) => start + i * HOUR), heights };
}

/** Zero baseline with a single bump at `k`. */
function bump(length: number, k: number, height = 1): (number | null)[] {
  const h: (number | null)[] = new Array<number | null>(length).fill(0);
  h[k] = height;
  return h;
}

function body(times: unknown, heights: unknown, sst?: unknown): unknown {
  return {
    current: { time: '2026-12-03T12:00', sea_surface_temperature: sst },
    hourly: { time: times, sea_level_height_msl: heights },
  };
}

function stampsFor(n: number): string[] {
  return Array.from({ length: n }, (_, i) => new Date(T0 + i * HOUR).toISOString().slice(0, 16));
}

function lines(text: string, prefix: string): string[] {
  return text.split('\n').filter((l) => l.startsWith(prefix));
}

describe('constants (pinned to literals, G160)', () => {
  it('holds the planned values', () => {
    expect(SEA_LEVEL_PAST_HOURS).toBe(1);
    expect(SEA_LEVEL_FORECAST_HOURS).toBe(54);
    expect(SEA_LEVEL_MAX_SAMPLES).toBe(120);
    expect(TIDE_PROMINENCE_FLOOR_M).toBe(0.08);
    expect(SMALL_TIDE_RANGE_M).toBe(0.2);
    expect(MODELLED_SECTION_HEADING).toBe('## 🌊 Modelled Tide and Sea Temperature');
  });
});

describe('parseSeaLevelResponse', () => {
  it('parses a good body by field name', () => {
    const r = parseSeaLevelResponse(body(stampsFor(3), [0.1, null, 0.3], 25.7));
    expect(r.sstC).toBe(25.7);
    expect(r.trimmed).toBe(false);
    expect(r.series?.stamps).toEqual([T0, T0 + HOUR, T0 + 2 * HOUR]);
    expect(r.series?.heights).toEqual([0.1, null, 0.3]);
  });

  it.each([
    ['null', null],
    ['empty string', ''],
    ['array', []],
    ['empty object', {}],
  ])('returns nothing usable for %s', (_n, b) => {
    expect(parseSeaLevelResponse(b)).toEqual({ trimmed: false });
  });

  it('refuses a series whose time is not an array', () => {
    expect(parseSeaLevelResponse(body('x', [1])).series).toBeUndefined();
  });

  it('refuses a stamp with impossible clock or calendar fields, keeping SST (codex-M4)', () => {
    for (const bad of ['2026-12-03T25:00', '2026-02-30T00:00', '2026-12-03T12:60', '2026-13-01T00:00']) {
      const r = parseSeaLevelResponse(body([bad], [0.1], 25.7));
      expect(r.series).toBeUndefined();
      expect(r.sstC).toBe(25.7);
    }
  });

  it('refuses a length mismatch', () => {
    expect(parseSeaLevelResponse(body(stampsFor(3), [1, 2])).series).toBeUndefined();
  });

  it.each(['2026-12-03 12:00', '2026-12-03T12:00:00Z', '2026-12-03T12', 12, null])(
    'refuses a bad stamp shape %s',
    (bad) => {
      expect(parseSeaLevelResponse(body([bad, '2026-12-03T13:00'], [1, 2])).series).toBeUndefined();
    }
  );

  it('refuses a series that is not hourly', () => {
    expect(
      parseSeaLevelResponse(body(['2026-12-03T12:00', '2026-12-03T14:00'], [1, 2])).series
    ).toBeUndefined();
  });

  it('never turns a non-number sample or SST into 0', () => {
    const r = parseSeaLevelResponse(body(stampsFor(3), ['1', null, 2], '25'));
    expect(r.sstC).toBeUndefined();
    expect(r.series?.heights).toEqual([null, null, 2]);
    expect(parseSeaLevelResponse(body(stampsFor(2), [1, 2], null)).sstC).toBeUndefined();
  });

  it('keeps a real SST of 0', () => {
    expect(parseSeaLevelResponse(body(stampsFor(2), [1, 2], 0)).sstC).toBe(0);
  });

  it('parses 120 samples and trims 121 with no series (G8)', () => {
    const ok = parseSeaLevelResponse(body(stampsFor(120), new Array<number>(120).fill(1)));
    expect(ok.trimmed).toBe(false);
    expect(ok.series?.heights).toHaveLength(120);
    const over = parseSeaLevelResponse(body(stampsFor(121), new Array<number>(121).fill(1), 20));
    expect(over.trimmed).toBe(true);
    expect(over.series).toBeUndefined();
    expect(over.sstC).toBe(20);
  });

  it('parses the Honolulu raw body with SST', () => {
    const r = parseSeaLevelResponse(rawFixture('raw-honolulu-with-sst.json'));
    expect(r.sstC).toBe(25.7);
    expect(r.series).toBeDefined();
  });
});

describe('findTideExtrema', () => {
  it('finds a high and a low with both neighbours', () => {
    const e = findTideExtrema(series([0, 1, 0.2, 1.1, 0.1, 0.9]), { prune: false });
    expect(e.map((x) => x.kind)).toEqual(['high', 'low', 'high', 'low']);
  });

  it('never makes an extremum of the first or last sample', () => {
    expect(findTideExtrema(series([0, 1, 2, 3]), { prune: false })).toEqual([]);
    expect(findTideExtrema(series([3, 1, 0, 0]), { prune: false })).toEqual([]);
  });

  it('makes none beside a null', () => {
    expect(findTideExtrema(series([0, null, 1, 0]), { prune: false })).toEqual([]);
    expect(findTideExtrema(series([0, 1, null, 0]), { prune: false })).toEqual([]);
  });

  it('renders no tide part for an all-null series, never 0.00 m', () => {
    const text = formatModelledSection(
      { tide: series(new Array<number | null>(10).fill(null)), suppressTideList: false },
      T0 + HOUR,
      'UTC'
    );
    expect(text).toBe('');
  });

  it('makes one extremum of a two-sample plateau spanning both stamps', () => {
    const e = findTideExtrema(series([0, 0.5, 1, 1, 0.5, 0]), { prune: false });
    const highs = e.filter((x) => x.kind === 'high');
    expect(highs).toHaveLength(1);
    expect(highs[0]?.startMs).toBe(T0 + 2 * HOUR);
    expect(highs[0]?.endMs).toBe(T0 + 3 * HOUR);
  });

  it('makes one extremum of a three-sample plateau', () => {
    const e = findTideExtrema(series([0, 0.5, 1, 1, 1, 0.5, 0]), { prune: false });
    expect(e).toHaveLength(1);
    expect(e[0]?.startMs).toBe(T0 + 2 * HOUR);
    expect(e[0]?.endMs).toBe(T0 + 4 * HOUR);
  });

  it('prunes an adjacent pair and keeps the more extreme same-kind neighbour', () => {
    const e = findTideExtrema(series([0, 1.0, 0.95, 1.2, 0]));
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({ kind: 'high', height: 1.2 });
  });

  it('keeps the more extreme of two same-kind neighbours across a null gap', () => {
    const e = findTideExtrema(series([0, 1.0, null, 0.5, 1.03, 0.5, 0]));
    expect(e.filter((x) => x.kind === 'high').map((x) => x.height)).toContain(1.03);
  });

  // Display differences against a 1.0 high: 0.92 -> 0.08 kept, 0.93 -> 0.07 pruned.
  it.each([
    [0.919, 3],
    [0.92, 3],
    [0.921, 3],
    [0.929, 1],
    [0.931, 1],
  ])('prominence floor seam: low %s leaves %i extrema', (low, count) => {
    expect(findTideExtrema(series([0, 1.0, low, 1.5, 0]))).toHaveLength(count);
  });

  it('prunes the earliest of equal differences first', () => {
    // Pairs (1.0, 0.95) and (0.95, 1.0) tie at 0.05; the earliest pair goes.
    const e = findTideExtrema(series([0, 1.0, 0.95, 1.0, 0.2, 0.9, 0.3]));
    expect(e.map((x) => x.height)).toEqual([1.0, 0.2, 0.9]);
  });
});

describe('formatModelledSection window and small range', () => {
  function tideText(heights: (number | null)[], nowMs: number, tz = 'UTC'): string {
    return formatModelledSection({ tide: series(heights), suppressTideList: false }, nowMs, tz);
  }

  it('includes an extremum whose window ends one ms after now, excludes at the boundary', () => {
    const k = 5;
    const stamp = T0 + k * HOUR;
    expect(lines(tideText(bump(60, k), stamp + HOUR - 1), '- High')).toHaveLength(1);
    expect(lines(tideText(bump(60, k), stamp + HOUR), '- High')).toHaveLength(0);
  });

  it('includes now + 48 h and excludes one ms past it', () => {
    const k = 52;
    const stamp = T0 + k * HOUR;
    expect(lines(tideText(bump(60, k), stamp - 48 * HOUR), '- High')).toHaveLength(1);
    expect(lines(tideText(bump(60, k), stamp - 48 * HOUR - 1), '- High')).toHaveLength(0);
  });

  it('renders no tide part when the series ends before or starts after now', () => {
    expect(tideText(bump(10, 4), T0 + 10 * HOUR)).toBe('');
    expect(tideText(bump(10, 4), T0 - 1)).toBe('');
  });

  it('lists an extremum at H+49 on a near-expiry cached read (right neighbour present)', () => {
    // 1 past hour + 54 forecast hours + the current hour = 56 samples, starting at H-1.
    const hour = T0;
    const start = hour - 1 * HOUR;
    const n = 1 + 54 + 1;
    const heights = bump(n, 50);
    const text = formatModelledSection(
      { tide: series(heights, start), suppressTideList: false },
      hour + 118 * 60_000,
      'UTC'
    );
    expect(lines(text, '- High')).toHaveLength(1);
  });

  it.each([
    [0.194, true],
    [0.196, false],
    [0.204, false],
  ])('small range seam: range %s small=%s', (range, small) => {
    const text = tideText([0, 0, range, ...new Array<number>(49).fill(0)], T0 + HOUR);
    if (small) {
      expect(text).toContain('is small, 0.19 m (0.6 ft), so highs and lows are not listed.');
      expect(lines(text, '- ')).toHaveLength(0);
    } else {
      expect(text).not.toContain('is small');
      expect(lines(text, '- High')).toHaveLength(1);
    }
  });

  it('a window with a null sample makes no range claim and lists what it can (codex-B2)', () => {
    // One finite sample, the rest null: the old rule printed "small, 0.00 m".
    const sparse: (number | null)[] = new Array<number | null>(52).fill(null);
    sparse[1] = 0.3;
    expect(tideText(sparse, T0 + HOUR)).not.toContain('is small');
    // A small range with one null inside the window: no claim either.
    const gapped: (number | null)[] = [0, 0, 0.13, ...new Array<number | null>(49).fill(0)];
    gapped[30] = null;
    expect(tideText(gapped, T0 + HOUR)).not.toContain('is small');
  });

  it('a series that ends before the window does makes no range claim (codex-B2)', () => {
    // 20 hours of flat water: the window runs 48 h, so its whole range is unknown.
    expect(tideText([0, 0, 0.13, ...new Array<number>(17).fill(0)], T0 + HOUR)).not.toContain('is small');
  });

  it('renders the small-range copy exactly', () => {
    const text = tideText([0, 0, 0.13, ...new Array<number>(49).fill(0)], T0 + HOUR);
    expect(text).toContain(
      'The modelled tidal range here over the next 48 hours is small, 0.13 m (0.4 ft), so highs and lows are not listed.'
    );
    expect(text).not.toContain('### Modelled high and low tide');
  });

  it('suppresses the tide part but keeps SST', () => {
    const text = formatModelledSection(
      { sstC: 25.7, tide: series(bump(10, 4)), suppressTideList: true },
      T0 + HOUR,
      'UTC'
    );
    expect(text).toContain('**Sea surface temperature (modelled):** ');
    expect(text).not.toContain('### Modelled high and low tide');
  });

  it('returns an empty string with neither part', () => {
    expect(formatModelledSection({ suppressTideList: false }, T0, 'UTC')).toBe('');
    expect(formatModelledSection({ sstC: Number.NaN, suppressTideList: false }, T0, 'UTC')).toBe('');
  });
});

describe('the heading of the section fits what follows', () => {
  const headingOf = (input: Parameters<typeof formatModelledSection>[0]): string | undefined =>
    formatModelledSection(input, T0 + HOUR, 'UTC').split('\n')[0];
  const tide = series(bump(10, 4));

  it.each<[string, Parameters<typeof formatModelledSection>[0], string]>([
    ['a temperature and a list', { sstC: 25.7, tide, suppressTideList: false }, '## 🌊 Modelled Tide and Sea Temperature'],
    ['a temperature only', { sstC: 25.7, suppressTideList: false }, '## 🌊 Modelled Sea Temperature'],
    ['a temperature beside official predictions', { sstC: 25.7, tide, suppressTideList: true }, '## 🌊 Modelled Sea Temperature'],
    ['a temperature, and a series with no value', { sstC: 25.7, tide: series(Array<null>(60).fill(null)), suppressTideList: false }, '## 🌊 Modelled Sea Temperature'],
    ['a list only', { tide, suppressTideList: false }, '## 🌊 Modelled Tide'],
    ['the line on a small range only', { tide: series(Array<number>(60).fill(0.05)), suppressTideList: false }, '## 🌊 Modelled Tide']
  ])('%s', (_name, input, heading) => {
    expect(headingOf(input)).toBe(heading);
  });
});

describe('formatModelledSection copy and zones', () => {
  const TZ = process.env['TZ'];
  afterEach(() => {
    if (TZ === undefined) delete process.env['TZ'];
    else process.env['TZ'] = TZ;
  });

  it('renders heading, attribution, SST, tide heading, notes in order', () => {
    const text = formatModelledSection(
      { sstC: 25.7, tide: series(bump(10, 4)), suppressTideList: false },
      T0 + HOUR,
      'Pacific/Honolulu'
    );
    const l = text.split('\n');
    expect(l[0]).toBe('## 🌊 Modelled Tide and Sea Temperature');
    expect(l[1]).toBe(
      '*Modelled by Open-Meteo Marine from Copernicus Marine Service ocean models (about 8 km grid), not observed. Not for navigation.*'
    );
    expect(l[2]).toBe('');
    expect(l[3]).toMatch(/^\*\*Sea surface temperature \(modelled\):\*\* 78\.3°F \(25\.7°C\)$/);
    expect(l[4]).toBe('');
    expect(l[5]).toBe('### Modelled high and low tide');
    expect(l[6]).toBe(
      'Hour windows over the next 48 hours. On open coasts the official high or low can fall up to about two hours outside its window. Heights are against global mean sea level, not chart datum; local mean sea level can differ from it by about half a metre.'
    );
    expect(l[l.length - 1]).toBe(
      '*In straits, sounds, estuaries and behind islands these times can be wrong by several hours.*'
    );
    expect(text).not.toMatch(/surge|predicts|checks/i);
  });

  it('renders a Honolulu window under a New York process zone', () => {
    process.env['TZ'] = 'America/New_York';
    // Bump at 14:00Z = 4:00 AM HST.
    const text = formatModelledSection(
      { tide: series(bump(10, 2, 0.45)), suppressTideList: false },
      T0 + HOUR,
      'Pacific/Honolulu'
    );
    const high = lines(text, '- High')[0] ?? '';
    expect(high).toMatch(/^- High: Thu Dec 3, between 4:00\sAM and 5:00\sAM HST, \+0\.45 m \(\+1\.5 ft\)$/);
  });

  it('renders a half-hour zone with its minutes under a New York process zone', () => {
    process.env['TZ'] = 'America/New_York';
    // Bump at 14:00Z = 7:30 PM IST.
    const text = formatModelledSection(
      { tide: series(bump(10, 2)), suppressTideList: false },
      T0 + HOUR,
      'Asia/Kolkata'
    );
    const high = lines(text, '- High')[0] ?? '';
    expect(high).toMatch(/between 7:30\sPM and 8:30\sPM /);
    expect(high).toContain('Thu Dec 3');
  });

  it('spans a plateau from its first stamp to its last stamp plus one hour', () => {
    const text = formatModelledSection(
      { tide: series([0, 0.5, 1, 1, 0.5, 0, 0]), suppressTideList: false },
      T0 + HOUR,
      'UTC'
    );
    expect(lines(text, '- High')[0]).toMatch(/between 2:00\sPM and 4:00\sPM UTC/);
  });

  it('signs heights and never prints -0', () => {
    const text = formatModelledSection(
      { tide: series([0.5, 0, 0.5, 0.0004, 0.5, -0.5, 0.5, 0.0, 0.5]), suppressTideList: false },
      T0 + HOUR,
      'UTC'
    );
    const all = lines(text, '- ').join('\n');
    expect(all).not.toMatch(/-0\.00/);
    expect(all).toMatch(/Low: .*, 0\.00 m \(0\.0 ft\)/);
    expect(all).toMatch(/-0\.50 m \(-1\.6 ft\)/);
  });

  it('falls back to UTC for an invalid zone rather than throwing', () => {
    const text = formatModelledSection(
      { tide: series(bump(10, 4)), suppressTideList: false },
      T0 + HOUR,
      'Not/AZone'
    );
    expect(lines(text, '- High')).toHaveLength(1);
  });
});

describe('window ends carry their own zone and date (codex-B1)', () => {
  function line(startMs: number, runHours: number, tz: string): string {
    // 60 samples: a 1.0 m plateau of `runHours` samples starting at `startMs`, zero elsewhere.
    const first = startMs - 10 * HOUR;
    const heights: (number | null)[] = Array.from({ length: 60 }, (_, i) => {
      const s = first + i * HOUR;
      return s >= startMs && s < startMs + runHours * HOUR ? 1 : 0;
    });
    const stamps = heights.map((_, i) => first + i * HOUR);
    const text = formatModelledSection({ tide: { stamps, heights }, suppressTideList: false }, startMs - HOUR, tz);
    const found = lines(text, '- High');
    expect(found).toHaveLength(1);
    return found[0] ?? '';
  }

  it('fall back: 05:00Z Nov 1 2026 is 1:00 AM EDT; the window ends at 1:00 AM EST', () => {
    expect(line(Date.UTC(2026, 10, 1, 5), 1, 'America/New_York')).toBe(
      '- High: Sun Nov 1, between 1:00 AM EDT and 1:00 AM EST, +1.00 m (+3.3 ft)'
    );
  });

  it('spring forward: 06:00Z Mar 8 2026 is 1:00 AM EST; the window ends at 3:00 AM EDT', () => {
    expect(line(Date.UTC(2026, 2, 8, 6), 1, 'America/New_York')).toBe(
      '- High: Sun Mar 8, between 1:00 AM EST and 3:00 AM EDT, +1.00 m (+3.3 ft)'
    );
  });

  it('a window ending at midnight names no second date', () => {
    expect(line(Date.UTC(2026, 11, 4, 23), 1, 'UTC')).toBe(
      '- High: Fri Dec 4, between 11:00 PM and 12:00 AM UTC, +1.00 m (+3.3 ft)'
    );
  });

  it('a plateau across midnight names the end date', () => {
    expect(line(Date.UTC(2026, 11, 4, 23), 2, 'UTC')).toBe(
      '- High: Fri Dec 4, between 11:00 PM and Sat Dec 5, 1:00 AM UTC, +1.00 m (+3.3 ft)'
    );
  });

  it('an ordinary window keeps one zone label', () => {
    expect(line(Date.UTC(2026, 11, 4, 19), 1, 'America/New_York')).toBe(
      '- High: Fri Dec 4, between 2:00 PM and 3:00 PM EST, +1.00 m (+3.3 ft)'
    );
  });
});

describe('captured fixtures (nowMs = first stamp + 1 h, no wall clock, G67)', () => {
  function run(name: string): { text: string; count: number } {
    const parsed = parseSeaLevelResponse(fixture(name).open_meteo);
    const first = parsed.series?.stamps[0] ?? 0;
    const text = formatModelledSection(
      { tide: parsed.series, suppressTideList: false },
      first + HOUR,
      'UTC'
    );
    return { text, count: lines(text, '- ').length };
  }

  it('Baltimore lists no more than its CO-OPS count (7)', () => {
    const { count } = run('capture-8574680.json');
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(7);
  });

  it('Boston lists all 8', () => {
    expect(run('capture-8443970.json').count).toBe(8);
  });

  it('Galveston lists 3 (the floor cost, pinned so a change shows up)', () => {
    expect(run('capture-8771450.json').count).toBe(3);
  });

  it('Honolulu lists extrema', () => {
    expect(run('capture-1612340.json').count).toBeGreaterThan(0);
  });

  it('the raw Honolulu body renders SST and tide parts', () => {
    const parsed = parseSeaLevelResponse(rawFixture('raw-honolulu-with-sst.json'));
    const first = parsed.series?.stamps[0] ?? 0;
    const text = formatModelledSection(
      { sstC: parsed.sstC, tide: parsed.series, suppressTideList: false },
      first + HOUR,
      'Pacific/Honolulu'
    );
    expect(text).toContain('(25.7°C)');
    expect(lines(text, '- ').length).toBeGreaterThan(0);
  });
});
