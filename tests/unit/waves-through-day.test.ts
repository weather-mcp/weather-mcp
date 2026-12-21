/**
 * `wavesThroughDay` and `formatWaveHeightRange`: the lowest and highest modelled
 * wave height for each 6 hours of a local date. Expected text is written as
 * literals; the labels use ordinary spaces and an en dash.
 */
import { describe, it, expect } from 'vitest';
import {
  formatWaveHeightRange,
  wavesThroughDay,
  WAVES_THROUGH_DAY_CAVEAT,
  WAVES_THROUGH_DAY_DAYS
} from '../../src/utils/marine.js';
import { dropPastDates } from '../../src/utils/pastDays.js';
import type { OpenMeteoMarineHourlyData } from '../../src/types/openmeteo.js';

type Heights = (number | null)[];
const D1 = '2026-12-21';
const D2 = '2026-12-22';
const stamp = (date: string, hour: number): string => `${date}T${String(hour).padStart(2, '0')}:00`;

function hourlyOf(times: string[], wave_height: Heights | undefined): OpenMeteoMarineHourlyData {
  return { time: times, ...(wave_height ? { wave_height } : {}) } as unknown as OpenMeteoMarineHourlyData;
}

/** One date, 24 hours, each value from `f(hour)`. */
function dayOf(date: string, f: (hour: number) => number | null): { times: string[]; values: Heights } {
  const hours = Array.from({ length: 24 }, (_, h) => h);
  return { times: hours.map((h) => stamp(date, h)), values: hours.map(f) };
}

const HEAD = '  \u2022 Wave height through the day:\n';
const NOT_KNOWN = 'not known (hours missing)';
const LABELS = [
  '   - 12 AM \u2013 5 AM: ',
  '   - 6 AM \u2013 11 AM: ',
  '   - 12 PM \u2013 5 PM: ',
  '   - 6 PM \u2013 11 PM: '
];
// Block k holds the constant k+1 metres (4 is 4.0), so a block read from the wrong hours shows.
const FLAT = ['1.0m (3.3ft)', '2.0m (6.6ft)', '3.0m (9.8ft)', '4.0m (13.1ft)'];
const flat = (hour: number): number => Math.floor(hour / 6) + 1;

function listOf(ranges: string[]): string {
  return HEAD + ranges.map((r, k) => `${LABELS[k]}${r}\n`).join('');
}
function flatWith(unknown: number): string {
  return listOf(FLAT.map((r, k) => (k === unknown ? NOT_KNOWN : r)));
}

describe('wavesThroughDay', () => {
  it('prints the four blocks of the Lake Superior day, extremes in the middle of each block', () => {
    // Each block's lowest and highest sit away from its first and last hour.
    const values = [
      1.93, 1.96, 1.88, 1.9, 1.95, 1.92, // 12 AM - 5 AM: 1.88 / 1.96
      1.6, 1.34, 1.84, 1.7, 1.5, 1.4, // 6 AM - 11 AM: 1.34 / 1.84
      1.0, 0.72, 1.22, 0.9, 1.1, 0.8, // 12 PM - 5 PM: 0.72 / 1.22
      0.5, 0.42, 0.66, 0.6, 0.55, 0.45 // 6 PM - 11 PM: 0.42 / 0.66
    ];
    const times = values.map((_, h) => stamp(D1, h));
    expect(wavesThroughDay(hourlyOf(times, values), D1)).toBe(
      '  \u2022 Wave height through the day:\n' +
        '   - 12 AM \u2013 5 AM: 1.9\u20132.0m (6.2\u20136.4ft)\n' +
        '   - 6 AM \u2013 11 AM: 1.3\u20131.8m (4.4\u20136.0ft)\n' +
        '   - 12 PM \u2013 5 PM: 0.7\u20131.2m (2.4\u20134.0ft)\n' +
        '   - 6 PM \u2013 11 PM: 0.4\u20130.7m (1.4\u20132.2ft)\n'
    );
  });

  it('reads the flat day as four distinct blocks', () => {
    const { times, values } = dayOf(D1, flat);
    expect(wavesThroughDay(hourlyOf(times, values), D1)).toBe(listOf(FLAT));
  });

  describe('collapse and rounding', () => {
    const first = (a: number, b: number, rest: number): string => {
      const { times, values } = dayOf(D1, (h) => (h === 1 ? a : h === 3 ? b : h < 6 ? rest : 2));
      return (wavesThroughDay(hourlyOf(times, values), D1) as string).split('\n')[1];
    };
    it('shows a unit once when both ends print the same', () => {
      expect(first(2.01, 2.04, 2.02)).toBe('   - 12 AM \u2013 5 AM: 2.0m (6.6\u20136.7ft)');
    });
    it('shows the feet once and the metres as a range', () => {
      expect(first(1.049, 1.051, 1.05)).toBe('   - 12 AM \u2013 5 AM: 1.0\u20131.1m (3.4ft)');
    });
    it('shows both once for six equal values', () => {
      expect(first(0.26, 0.26, 0.26)).toBe('   - 12 AM \u2013 5 AM: 0.3m (0.9ft)');
    });
    it('prints zero as a reading, not a gap', () => {
      expect(first(0, 0, 0)).toBe('   - 12 AM \u2013 5 AM: 0.0m (0.0ft)');
    });
    it('rounds with toFixed, not Math.round, at both ends', () => {
      // 1.45 prints 1.4 (binary below the half); Math.round(14.5) would give 1.5.
      expect(first(1.45, 1.45, 1.45)).toBe('   - 12 AM \u2013 5 AM: 1.4m (4.8ft)');
    });
  });

  describe('a block with an unusable hour is not known, and only that block', () => {
    const cases: Array<[string, (block: number) => { times: string[]; values: Heights }]> = [
      ['a null hour', (b) => dayOf(D1, (h) => (h === b * 6 + 2 ? null : flat(h)))],
      [
        'an absent hour',
        (b) => {
          const d = dayOf(D1, flat);
          const at = b * 6 + 2;
          return { times: d.times.filter((_, i) => i !== at), values: d.values.filter((_, i) => i !== at) };
        }
      ],
      ['a NaN', (b) => dayOf(D1, (h) => (h === b * 6 + 2 ? NaN : flat(h)))],
      ['a negative value', (b) => dayOf(D1, (h) => (h === b * 6 + 2 ? -0.1 : flat(h)))],
      [
        'a time that is not a date and hour',
        (b) => {
          const d = dayOf(D1, flat);
          d.times[b * 6 + 2] = 'garbage';
          return d;
        }
      ],
    ];
    for (const [name, make] of cases) {
      for (let block = 0; block < 4; block++) {
        it(`${name} in block ${block}`, () => {
          const { times, values } = make(block);
          const text = wavesThroughDay(hourlyOf(times, values), D1);
          expect(text).toBe(flatWith(block));
        });
      }
    }
    it('a series one value short cuts block 3 only', () => {
      const d = dayOf(D1, flat);
      d.values.length = 23;
      expect(wavesThroughDay(hourlyOf(d.times, d.values), D1)).toBe(flatWith(3));
    });
    it('a series short by seven values cuts blocks 2 and 3', () => {
      const d = dayOf(D1, flat);
      d.values.length = 17;
      expect(wavesThroughDay(hourlyOf(d.times, d.values), D1)).toBe(
        listOf([FLAT[0], FLAT[1], NOT_KNOWN, NOT_KNOWN])
      );
    });
  });

  describe('no list', () => {
    it('is undefined when each of the four blocks has one null', () => {
      const { times, values } = dayOf(D1, (h) => (h % 6 === 0 ? null : flat(h)));
      expect(wavesThroughDay(hourlyOf(times, values), D1)).toBeUndefined();
    });
    it('is undefined with no entry for the date', () => {
      const { times, values } = dayOf(D2, flat);
      expect(wavesThroughDay(hourlyOf(times, values), D1)).toBeUndefined();
    });
    it('is undefined for a body that cannot be read', () => {
      const { times, values } = dayOf(D1, flat);
      const bad: unknown[] = [
        undefined,
        null,
        'text',
        { time: times },
        { wave_height: values },
        { time: null, wave_height: values },
        { time: times, wave_height: null },
        { time: 'abc', wave_height: values },
        { time: times, wave_height: 'abc' },
        { time: times.map(() => 5), wave_height: values },
        { time: times.map(() => null), wave_height: values },
        { time: { 0: stamp(D1, 0), 1: stamp(D1, 1) }, wave_height: values },
        { time: times, wave_height: { 0: 1, 1: 1 } },
        { time: times, wave_height: [] }
      ];
      for (const body of bad) {
        expect(() => wavesThroughDay(body as OpenMeteoMarineHourlyData, D1)).not.toThrow();
        expect(wavesThroughDay(body as OpenMeteoMarineHourlyData, D1)).toBeUndefined();
      }
    });
    it('is undefined for heights as an object with numeric keys, before and after dropPastDates', () => {
      // Two full days, so that only the array check can refuse them: the midnight cut leaves an
      // object uncut, and yesterday's 1 m would print under today.
      const one = dayOf(D1, () => 1);
      const two = dayOf(D2, () => 5);
      const time = [...one.times, ...two.times];
      const heights = [...one.values, ...two.values];
      const read = (wave_height: unknown): { hourly: OpenMeteoMarineHourlyData } =>
        dropPastDates({ daily: { time: [D1, D2] }, hourly: { time: [...time], wave_height } } as never, 1) as never;

      const keyed = { ...heights };
      expect(wavesThroughDay({ time, wave_height: keyed } as unknown as OpenMeteoMarineHourlyData, D1)).toBeUndefined();
      const cut = read(keyed).hourly;
      expect(cut.time?.[0]).toBe(stamp(D2, 0));
      expect(wavesThroughDay(cut, D2)).toBeUndefined();

      const five = '5.0m (16.4ft)';
      expect(wavesThroughDay(read([...heights]).hourly, D2)).toBe(listOf([five, five, five, five]));
    });
  });

  describe('matching by date and hour, not by position', () => {
    it('finds a date after another day, with the other day holding other values', () => {
      const a = dayOf(D1, () => 9);
      const b = dayOf(D2, flat);
      const text = wavesThroughDay(hourlyOf([...a.times, ...b.times], [...a.values, ...b.values]), D2);
      expect(text).toBe(listOf(FLAT));
    });
    it('reads the first of two days from the front too', () => {
      const a = dayOf(D1, flat);
      const b = dayOf(D2, () => 9);
      const text = wavesThroughDay(hourlyOf([...a.times, ...b.times], [...a.values, ...b.values]), D1);
      expect(text).toBe(listOf(FLAT));
    });
    it('starts at 6 AM: the first block is not known, the rest are read', () => {
      const d = dayOf(D1, flat);
      const text = wavesThroughDay(hourlyOf(d.times.slice(6), d.values.slice(6)), D1);
      expect(text).toBe(flatWith(0));
    });
    it('reads a cut body through its dates', () => {
      const a = dayOf(D1, () => 9);
      const b = dayOf(D2, flat);
      const body = {
        daily: { time: [D1, D2] },
        hourly: hourlyOf([...a.times, ...b.times], [...a.values, ...b.values])
      };
      const cut = dropPastDates(body as never, 1) as unknown as { hourly?: OpenMeteoMarineHourlyData };
      expect(wavesThroughDay(cut?.hourly, D2)).toBe(listOf(FLAT));
      expect(wavesThroughDay(cut?.hourly, D1)).toBeUndefined();
    });
  });

  describe('a clock-change day', () => {
    it('uses both values of a repeated 1 AM', () => {
      const d = dayOf(D1, flat);
      d.times.splice(2, 0, stamp(D1, 1));
      d.values.splice(2, 0, 1.5);
      expect(wavesThroughDay(hourlyOf(d.times, d.values), D1)).toBe(
        listOf(['1.0\u20131.5m (3.3\u20134.9ft)', FLAT[1], FLAT[2], FLAT[3]])
      );
    });
    it('does not know a block whose 2 AM is skipped', () => {
      const d = dayOf(D1, flat);
      d.times.splice(2, 1);
      d.values.splice(2, 1);
      expect(wavesThroughDay(hourlyOf(d.times, d.values), D1)).toBe(flatWith(0));
    });
    it('does not count a repeated hour as a skipped one: six entries, five distinct hours', () => {
      const d = dayOf(D1, flat);
      d.times[2] = stamp(D1, 1);
      expect(wavesThroughDay(hourlyOf(d.times, d.values), D1)).toBe(flatWith(0));
    });
  });
});

describe('formatWaveHeightRange', () => {
  it('uses the arithmetic of formatWaveHeight at each end', () => {
    expect(formatWaveHeightRange(1.88, 1.96)).toBe('1.9\u20132.0m (6.2\u20136.4ft)');
    expect(formatWaveHeightRange(2.01, 2.04)).toBe('2.0m (6.6\u20136.7ft)');
    expect(formatWaveHeightRange(0.3, 0.3)).toBe('0.3m (1.0ft)');
  });
});

describe('the constants', () => {
  it('names three days', () => {
    expect(WAVES_THROUGH_DAY_DAYS).toBe(3);
  });
  it('words the caveat as D4 does', () => {
    expect(WAVES_THROUGH_DAY_CAVEAT).toBe(
      '*These ranges are modelled wave height only. They leave out wind, currents, tide and weather, and single waves can be about twice the height shown. The lowest range is the lowest modelled waves, not a statement that the sea is safe.*'
    );
  });
});
