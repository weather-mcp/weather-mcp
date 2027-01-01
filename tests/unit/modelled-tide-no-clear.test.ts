/** The modelled tide list where the model has more highs and lows than a tide can have. */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MAX_TIDE_TURNS,
  findTideExtrema,
  formatModelledSection,
  parseSeaLevelResponse,
  tideWindowBounds,
  type SeaLevelSeries,
} from '../../src/utils/modelledTide.js';
import { statedBandCheck } from '../helpers/modelledTideGuard.js';

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 3, 12, 0);
const FIXTURES = new URL('../fixtures/open-meteo-sea-level/', import.meta.url);
const NOISY = 'raw-no-clear-tide.json';

function read(name: string): SeaLevelSeries {
  const body = JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8')) as { open_meteo?: unknown };
  const { series } = parseSeaLevelResponse(body.open_meteo ?? body);
  if (series === undefined) throw new Error(`${name} has no series`);
  return series;
}
const render = (tide: SeaLevelSeries, nowMs: number, sstC?: number): string =>
  formatModelledSection({ tide, suppressTideList: false, ...(sstC === undefined ? {} : { sstC }) }, nowMs, 'UTC');
const listed = (text: string): number => text.split('\n').filter(l => /^- (?:High|Low): /.test(l)).length;
const turnsAt = (tide: SeaLevelSeries, nowMs: number): number =>
  findTideExtrema(tide).filter(e => {
    const bounds = tideWindowBounds(e);
    return bounds.endMs > nowMs && bounds.startMs <= nowMs + 48 * HOUR;
  }).length;

/** Exactly `turns` turns in the window: a zigzag of 1 m, then a rise that never turns. */
function zigzag(turns: number): SeaLevelSeries {
  const heights = Array.from({ length: 56 }, (_, i) => (i <= turns + 1 ? i % 2 : ((turns + 1) % 2) + (turns % 2 === 0 ? 1 : -1) * (i - turns - 1)));
  return { stamps: heights.map((_, i) => T0 + i * HOUR), heights };
}

describe('a model series with no clear tide', () => {
  it('a real one off Stavanger: one line in place of 21 highs and lows', () => {
    const tide = read(NOISY);
    const text = render(tide, (tide.stamps[0] ?? 0) + HOUR, 6.2);
    expect(text).toContain('**Sea surface temperature (modelled):** ');
    expect(text.split('\n')).toContain('The model shows no clear tide here: it gives 21 highs and lows for the next 48 hours, more than a tide has, so they are not listed. For tide times, use an official tide table.');
    expect(render(tide, (tide.stamps[0] ?? 0) + 2 * HOUR)).toContain('it gives 22 highs and lows');
    expect(listed(text)).toBe(0);
    expect(text).not.toContain('### Modelled high and low tide');
  });

  it('the limit itself is listed, one more is not', () => {
    expect(MAX_TIDE_TURNS).toBe(17);
    expect(listed(render(zigzag(17), T0 + HOUR))).toBe(17);
    expect(render(zigzag(17), T0 + HOUR)).not.toContain('no clear tide');
    expect(listed(render(zigzag(18), T0 + HOUR))).toBe(0);
    expect(render(zigzag(18), T0 + HOUR)).toContain('it gives 18 highs and lows');
  });

  it('counts the turns of the window, not those of the whole series', () => {
    // 18 turns, and the hour of the first one ends at T0 + 2 h.
    const tide = zigzag(18);
    const ends = T0 + 2 * HOUR;
    expect(render(tide, ends - 1)).toContain('it gives 18 highs and lows');
    expect(statedBandCheck(tide, [], ends - 1).windows).toEqual([]);
    for (const now of [ends, ends + 1]) {
      expect(findTideExtrema(tide)).toHaveLength(18);
      expect(listed(render(tide, now))).toBe(17);
      expect(statedBandCheck(tide, [], now).windows).toHaveLength(17);
    }
  });

  it('the live guard lists no row either', () => {
    expect(statedBandCheck(zigzag(18), [], T0 + HOUR).windows).toEqual([]);
    expect(statedBandCheck(zigzag(17), [], T0 + HOUR).windows).toHaveLength(17);
  });
});

describe('a clear tide never loses its list', () => {
  it('every saved series, at each half hour of its window', () => {
    const names = readdirSync(FIXTURES).filter(name => name !== NOISY);
    expect(names.length).toBeGreaterThanOrEqual(5);
    for (const name of names) {
      const tide = read(name);
      const last = tide.stamps[tide.stamps.length - 1] ?? 0;
      for (let now = tide.stamps[0] ?? 0; now + 47 * HOUR <= last; now += HOUR / 2) {
        expect(turnsAt(tide, now), name).toBeLessThanOrEqual(9);
        expect(listed(render(tide, now)), name).toBeGreaterThan(0);
      }
    }
  });

  // Degrees per hour of the tidal constituents.
  const SPEED = { M2: 28.9841042, S2: 30, N2: 28.4397295, K1: 15.0410686, O1: 13.9430356, M4: 57.9682084, MS4: 58.9841042, M6: 86.9523127 };
  type Mix = Partial<Record<keyof typeof SPEED, number>>;
  /** The most turns that a mix of constituents gives, over many phases and places in the month. */
  function mostTurns(mix: Mix): number {
    let seed = 7;
    const random = (): number => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    let most = 0;
    for (let run = 0; run < 1500; run++) {
      const start = 700 * random();
      const parts = Object.entries(mix).map(([name, height]) => ({ height, speed: SPEED[name as keyof typeof SPEED], phase: 360 * random() }));
      const heights = Array.from({ length: 55 }, (_, i) =>
        Math.round(100 * parts.reduce((sum, p) => sum + p.height * Math.cos(((i + start) * p.speed + p.phase) * Math.PI / 180), 0)) / 100);
      const tide = { stamps: heights.map((_, i) => T0 + i * HOUR), heights };
      for (const now of [T0 + HOUR, T0 + HOUR + 1, T0 + 2 * HOUR - 1]) most = Math.max(most, turnsAt(tide, now));
    }
    return most;
  }

  it.each<[string, Mix, number]>([
    ['semidiurnal, spring and neap', { M2: 1.5, S2: 0.6, N2: 0.3 }, 9],
    ['a solar tide, the fastest of them', { S2: 1, M2: 0.1 }, 9],
    ['mixed', { M2: 0.5, S2: 0.2, K1: 0.4, O1: 0.3 }, 9],
    ['mainly diurnal', { K1: 0.5, O1: 0.4, M2: 0.15 }, 9],
    ['two high waters in each tide (shallow water)', { M2: 1.4, S2: 0.4, N2: 0.2, M4: 0.5, MS4: 0.2, M6: 0.15 }, 17],
  ])('%s', (_name, mix, most) => {
    expect(mostTurns(mix)).toBeLessThanOrEqual(most);
  });
});
