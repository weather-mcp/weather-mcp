/**
 * A dry bed that floods (O1 of the observed-data review). The mean of the past 31 days chose the cell, so a wadi with
 * 300 m³/s today was called minor local drainage, or a wetter trickle beside it was shown and the flood was nowhere.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { MINOR_DRAINAGE_LABEL, buildProbeGrid, pickChannelCell, readRiverGrid } from '../../src/utils/riverDischarge.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoFloodResponse } from '../../src/types/openmeteo.js';
import { textOf } from '../helpers/toolResult.js';

const WADI = { latitude: 24.5, longitude: 56.6 };
const NOW = new Date('2026-12-30T09:00:00Z');
const CENTER = 4;
const SOUTH_WEST = 0;
const EAST = 5;

type Values = Array<number | null>;

interface Bed {
  past: number | Values;
  /** From today on, 7 days. */
  ahead: Values;
  p75?: Values;
  median?: Values;
  p25?: Values;
  /** Fields to take out of the answer. */
  without?: Array<'river_discharge' | 'river_discharge_median' | 'river_discharge_p75'>;
}

const flat = (value: number): Bed => ({ past: value, ahead: Array(7).fill(value) });
const FLOOD: Values = [300, 450, 80, 10, 1, 0.5, 0.2];
const TOMORROW: Values = [0.05, 450, 80, 10, 1, 0.5, 0.2];

function cells(beds: Record<number, Bed>, rest: Bed): OpenMeteoFloodResponse[] {
  const time = Array.from({ length: 38 }, (_, i) => new Date(NOW.getTime() + (i - 31) * 86400000).toISOString().slice(0, 10));
  const pad = (values: Values): Values => [...Array(31).fill(null), ...values];
  return buildProbeGrid(WADI.latitude, WADI.longitude).map((point, i) => {
    const bed = beds[i] ?? rest;
    const past: Values = typeof bed.past === 'number' ? Array(31).fill(bed.past) : bed.past;
    const cell: OpenMeteoFloodResponse = {
      ...point,
      generationtime_ms: 0.1,
      utc_offset_seconds: 0,
      timezone: 'UTC',
      timezone_abbreviation: 'UTC',
      daily: {
        time,
        river_discharge: [...past, ...bed.ahead],
        river_discharge_median: pad(bed.median ?? bed.ahead),
        river_discharge_p25: pad(bed.p25 ?? bed.ahead),
        river_discharge_p75: pad(bed.p75 ?? bed.ahead),
      },
    };
    for (const field of bed.without ?? []) delete cell.daily?.[field];
    return cell;
  });
}

async function render(grid: OpenMeteoFloodResponse[], point = WADI, more: Record<string, unknown> = {}): Promise<string> {
  const openMeteo = { getRiverDischarge: vi.fn().mockResolvedValue(grid) };
  return textOf(await handleGetRiverConditions(
    { ...point, source: 'openmeteo', units: 'metric', ...more },
    {} as unknown as NOAAService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    openMeteo as unknown as OpenMeteoService
  ));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('no river near by in the past 31 days', () => {
  it('a flood today at the point is not minor drainage', async () => {
    const text = await render(cells({ [CENTER]: { past: 0.05, ahead: FLOOD } }, flat(0.01)));
    expect(text).toContain(
      '⚠️ **The model\'s 31-day mean here is 0.05 m³/s, but its values from today on reach ' +
      '450 m³/s on 2026-12-31.** Modeled values, the p75 of the ensemble included; not a flood level and not a warning.'
    );
    expect(text).toContain('**Discharge:** 300 m³/s');
    expect(text).not.toContain(MINOR_DRAINAGE_LABEL);
  });

  it('a wetter trickle beside it does not take the place of the flood', async () => {
    const text = await render(cells({ [CENTER]: { past: 0.05, ahead: FLOOD } }, flat(0.06)));
    expect(text).toContain('**Discharge:** 300 m³/s');
    expect(text).not.toContain('of requested point');
    expect(text).not.toContain('steady');
  });

  it('a flood tomorrow in a neighboring cell is chosen, and the quiet days before it are not called steady', async () => {
    const text = await render(cells({ [SOUTH_WEST]: { past: 0.05, ahead: TOMORROW } }, flat(0.06)));
    expect(text).toContain('km SW of requested point');
    expect(text).toContain('reach 450 m³/s on 2026-12-31');
    expect(text).toContain('**Discharge:** 0.05 m³/s\n');
    expect(text).not.toContain('steady');
    expect(text).not.toContain(MINOR_DRAINAGE_LABEL);
  });

  it('the p75 alone is enough: the answer prints it', async () => {
    const bed = { past: 0.02, ahead: Array(7).fill(0.02), p75: [0.02, 0.02, 40, 0.02, 0.02, 0.02, 0.02] };
    const text = await render(cells({ [CENTER]: bed }, flat(0.01)));
    expect(text).toContain('reach 40.0 m³/s on 2027-01-01');
    expect(text).not.toContain(MINOR_DRAINAGE_LABEL);
  });

  it('a cell with no past value and a flood ahead is not "no river data"', async () => {
    const empty: Bed = { past: Array(31).fill(null), ahead: Array(7).fill(null) };
    const text = await render(cells({ [CENTER]: { past: Array(31).fill(null), ahead: FLOOD } }, empty));
    expect(text).not.toContain('No river data');
    expect(text).toContain('The model has no values here for the past 31 days, but its values from today on reach 450 m³/s');
  });

  it('the limit is that of a river: 0.10 decides, 0.09 leaves the label', async () => {
    const at = (peak: number): Promise<string> =>
      render(cells({ [CENTER]: { past: 0.05, ahead: [0.05, peak, 0.05, 0.05, 0.05, 0.05, 0.05] } }, flat(0.01)));
    expect(await at(0.1)).not.toContain(MINOR_DRAINAGE_LABEL);
    const below = await at(0.09);
    expect(below).toContain(`⚠️ **${MINOR_DRAINAGE_LABEL}**`);
    expect(below).toContain('→ steady');
  });
});

describe('a real river near by', () => {
  const river = flat(50);

  it('keeps its choice and names the bed that floods in one line', async () => {
    const text = await render(cells({ [EAST]: river, [CENTER]: { past: 0.05, ahead: TOMORROW } }, flat(0.01)));
    expect(text).toContain('**Discharge:** 50.0 m³/s');
    const lines = text.split('\n').filter(line => line.includes('Another channel nearby'));
    expect(lines).toEqual([
      "⚠️ **Another channel nearby rises sharply in the model:** at the requested point itself, the model's values from " +
      'today on reach 450 m³/s on 2026-12-31. The figures below are for the channel with the highest mean of the past ' +
      '31 days. Modeled values, the p75 of the ensemble included; not a flood level and not a warning.',
    ]);
  });

  it('gives distance and direction of a bed in another cell', async () => {
    const text = await render(cells({ [CENTER]: river, [SOUTH_WEST]: { past: 0, ahead: FLOOD } }, flat(0.01)));
    expect(text).toMatch(/rises sharply in the model:\*\* ~8 km SW of requested point, /);
  });

  it('says nothing about a neighbor below 1 m³/s, below ten times its mean, or below the surge already shown', async () => {
    const quiet: Array<Record<number, Bed>> = [
      { [CENTER]: river, [EAST]: { past: 0.01, ahead: [0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9] } },
      { [CENTER]: river, [EAST]: { past: 40, ahead: [40, 390, 40, 40, 40, 40, 40] } },
      { [CENTER]: { past: 50, ahead: [50, 900, 50, 50, 50, 50, 50] }, [EAST]: { past: 40, ahead: [40, 800, 40, 40, 40, 40, 40] } },
    ];
    for (const beds of quiet) {
      expect(await render(cells(beds, flat(0.01)))).not.toContain('Another channel nearby');
    }
  });
});

describe('the words around the choice', () => {
  it('measures the snap from the requested point, not from the center of its cell', () => {
    const grid = cells({ [EAST]: flat(50) }, flat(0.01));
    // The model answers with the centers of its cells.
    grid.forEach((cell, i) => {
      cell.latitude = 24.525 + (Math.floor(i / 3) - 1) * 0.05;
      cell.longitude = 56.625 + ((i % 3) - 1) * 0.05;
    });
    const fromPoint = pickChannelCell(readRiverGrid(grid).cells, CENTER, NOW, { latitude: 24.525, longitude: 56.601 });
    const fromCell = pickChannelCell(readRiverGrid(grid).cells, CENTER, NOW);
    expect(fromCell?.snapDistanceKm).toBeCloseTo(5.06, 1);
    expect(fromPoint?.snapDistanceKm).toBeCloseTo(7.49, 1);
    expect(fromPoint?.index).toBe(fromCell?.index);
  });

  it('the handler passes that point on', async () => {
    const grid = cells({ [EAST]: flat(50) }, flat(0.01));
    expect(await render(grid, { latitude: 24.5, longitude: 56.57 })).toContain('~8 km E of requested point');
  });

  it('names how many days the mean has when some are missing', async () => {
    const gaps: Values = [...Array(19).fill(null), ...Array(12).fill(50)];
    expect(await render(cells({ [CENTER]: { past: gaps, ahead: Array(7).fill(50) } }, flat(0.01))))
      .toContain('— mean of 12 of the last 31 days 50.0 m³/s');
    expect(await render(cells({ [CENTER]: flat(50) }, flat(0.01)))).toContain('— 31-day mean 50.0 m³/s');
  });

  it('compares with no history when the series starts today', async () => {
    const grid = cells({ [CENTER]: flat(50) }, flat(0.01));
    for (const { daily } of grid) {
      if (!daily) continue;
      daily.time = daily.time?.slice(31);
      daily.river_discharge = daily.river_discharge?.slice(31);
      daily.river_discharge_median = daily.river_discharge;
      delete daily.river_discharge_p25;
      delete daily.river_discharge_p75;
    }
    expect(await render(grid)).not.toContain('vs. recent history');
  });
});

const NONE: Bed = { past: Array(31).fill(null), ahead: Array(7).fill(null) };
const NO_PAST: Values = Array(31).fill(null);
const quiet = (value: number, second: number): Values => [value, second, value, value, value, value, value];
const ANOTHER = 'Another channel nearby';

describe('the peak comes from every series that is there', () => {
  const DRY = Array(7).fill(0.02) as Values;
  const SOLO: Array<[string, Bed]> = [
    ['the daily run', { past: 0.02, ahead: quiet(0.02, 450), median: DRY, p75: DRY }],
    ['the median', { past: 0.02, ahead: DRY, median: quiet(0.02, 450), p75: DRY }],
    ['the p75', { past: 0.02, ahead: DRY, median: DRY, p75: quiet(0.02, 450) }],
    ['the median with no daily run', { past: NO_PAST, ahead: DRY, median: quiet(0.02, 450), p75: DRY, without: ['river_discharge'] }],
    ['the daily run with no ensemble', { past: 0.02, ahead: quiet(0.02, 450), without: ['river_discharge_median', 'river_discharge_p75'] }],
  ];
  it.each(SOLO)('%s alone', async (_name, bed) => {
    const text = await render(cells({ [CENTER]: bed }, NONE));
    expect(text).toContain('but its values from today on reach 450 m³/s on 2026-12-31.**');
    expect(text.includes('p75 of the ensemble included')).toBe(!bed.without?.includes('river_discharge_p75'));
    expect(text).not.toContain(MINOR_DRAINAGE_LABEL);
  });

  it('names the first of two equal days', async () => {
    const twice: Values = [0.02, 450, 0.02, 450, 0.02, 0.02, 0.02];
    expect(await render(cells({ [CENTER]: { past: 0.02, ahead: twice } }, NONE))).toContain('450 m³/s on 2026-12-31');
  });
});

describe('little or no history', () => {
  it('a series that starts today is chosen by its days ahead, and not called a mean', async () => {
    const grid = cells({ [CENTER]: { past: 0, ahead: quiet(250, 250) }, [EAST]: { past: 0, ahead: quiet(0, 450) } }, flat(0));
    for (const { daily } of grid) {
      if (!daily) continue;
      daily.time = daily.time.slice(31);
      for (const field of ['river_discharge', 'river_discharge_median', 'river_discharge_p25', 'river_discharge_p75'] as const) {
        daily[field] = daily[field]?.slice(31);
      }
    }
    const text = await render(grid);
    expect(text).toContain('km E of requested point');
    expect(text).toContain('The model has no values here for the past 31 days, but its values from today on reach 450 m³/s');
    expect(text).not.toMatch(/mean|average/);
  });

  it('small water with no history is shown, and no water is not', async () => {
    const small = await render(cells({ [CENTER]: { past: NO_PAST, ahead: quiet(0.01, 0.09) } }, NONE));
    expect(small).toContain('no values here for the past 31 days, but its values from today on reach 0.09 m³/s on 2026-12-31');
    expect(small).not.toContain(MINOR_DRAINAGE_LABEL);
    expect(await render(cells({ [CENTER]: { past: NO_PAST, ahead: quiet(0, 0) } }, NONE))).toContain('No river data');
    expect(await render(cells({}, NONE))).toContain('No river data');
  });

  it('a neighbor with no history has no "sharp rise"', async () => {
    const text = await render(cells({ [CENTER]: flat(50), [EAST]: { past: NO_PAST, ahead: quiet(10, 10) } }, NONE));
    expect(text).not.toContain(ANOTHER);
    // A history of 0 is a history.
    expect(await render(cells({ [CENTER]: flat(50), [EAST]: { past: 0, ahead: quiet(10, 10) } }, NONE))).toContain(ANOTHER);
  });

  it('says how many days the mean has, for a mean of 0 too', async () => {
    const one: Values = [0, ...(Array(30).fill(null) as Values)];
    expect(await render(cells({ [CENTER]: { past: one, ahead: quiet(0, 450) } }, NONE)))
      .toContain("The model's mean of 1 of the last 31 days here is 0.00 m³/s, but");
  });

  it('never prints two numbers for the mean that contradict each other', async () => {
    const past: Values = [...(Array(30).fill(0.1) as Values), 0.09];
    const text = await render(cells({ [CENTER]: { past, ahead: quiet(0.1, 450) } }, NONE));
    expect(text).toContain("The model's 31-day mean here is 0.10 m³/s, but");
    expect(text).toContain('— 31-day mean 0.10 m³/s');
    expect(text).not.toContain('less than');
  });
});

describe('the limits hold for values that arithmetic moves a little', () => {
  // The sum of twelve 0.1 divided by twelve is 0.09999999999999999.
  const past = (value: number, days: number): Values => [...(Array(31 - days).fill(null) as Values), ...(Array(days).fill(value) as Values)];

  it('a mean of 0.10 keeps the choice at every number of days, 0.09 does not', async () => {
    for (let days = 1; days <= 31; days++) {
      const grid = (mean: number): OpenMeteoFloodResponse[] =>
        cells({ [CENTER]: { past: past(mean, days), ahead: quiet(mean, mean) }, [EAST]: { past: 0, ahead: quiet(0, 450) } }, NONE);
      expect(pickChannelCell(readRiverGrid(grid(0.1)).cells, CENTER, NOW)?.index).toBe(CENTER);
      expect(await render(grid(0.1))).not.toContain(MINOR_DRAINAGE_LABEL);
      expect(pickChannelCell(readRiverGrid(grid(0.09)).cells, CENTER, NOW)?.index).toBe(EAST);
    }
  });

  it.each([
    [0.1, 1, true], [0.1, 0.99, false],
    [0.2, 2, true], [0.2, 1.99, false],
    [0.55, 5.5, true], [0.55, 5.49, false],
    [0, 1, true], [0, 0.99, false],
  ])('a neighbor from %s to %s m³/s is named: %s', async (from, to, isNamed) => {
    const text = await render(cells({ [CENTER]: flat(50), [EAST]: { past: from, ahead: quiet(from, to) } }, NONE));
    expect(text.includes(ANOTHER)).toBe(isNamed);
  });

  it('a mean with one day over a tenth of the peak is not within the tolerance', async () => {
    const more: Values = [...(Array(30).fill(0.2) as Values), 0.21];
    const text = await render(cells({ [CENTER]: flat(50), [EAST]: { past: more, ahead: quiet(0.2, 2) } }, NONE));
    expect(text).not.toContain(ANOTHER);
  });
});

describe('only a rise that this answer prints replaces the line on a neighbor', () => {
  const dry: Bed = { past: 0, ahead: quiet(0, 450) };
  const steady: Values = Array(7).fill(50) as Values;

  it('not a daily run of tomorrow, which no row prints', async () => {
    const hidden: Bed = { past: 50, ahead: quiet(50, 900), median: steady, p25: steady, p75: steady };
    const text = await render(cells({ [CENTER]: hidden, [EAST]: dry }, NONE));
    expect(text).not.toContain('900');
    expect(text).toContain(ANOTHER);
  });

  it('not a day after the last row, but the same day at detail "full"', async () => {
    const grid = cells({ [CENTER]: flat(50), [EAST]: dry }, NONE);
    for (const [i, { daily }] of grid.entries()) {
      daily?.time.push('2027-01-06');
      for (const field of ['river_discharge', 'river_discharge_median', 'river_discharge_p25', 'river_discharge_p75'] as const) {
        daily?.[field]?.push(i === CENTER ? 900 : null);
      }
    }
    expect(await render(grid)).toContain(ANOTHER);
    const full = await render(grid, WADI, { detail: 'full' });
    expect(full).toContain('**Jan 6:** 900');
    expect(full).not.toContain(ANOTHER);
  });

  it('not a p75 whose p25 is missing, which no row prints', async () => {
    const grid = cells({ [CENTER]: { past: 50, ahead: steady, p75: quiet(50, 900) }, [EAST]: dry }, NONE);
    expect(await render(grid)).not.toContain(ANOTHER);
    delete grid[CENTER].daily?.river_discharge_p25;
    expect(await render(grid)).toContain(ANOTHER);
    // A median that is printed counts, with its band or without.
    const median = cells({ [CENTER]: { past: 50, ahead: quiet(50, 900) }, [EAST]: dry }, NONE);
    delete median[CENTER].daily?.river_discharge_p25;
    expect(await render(median)).not.toContain(ANOTHER);
  });

  it.each([
    [891, false], [892, true], [899.99, true], [900, true], [901, true]
  ])('beside a printed 900 a neighbor of %s is named: %s', async (peak, isNamed) => {
    const text = await render(cells({ [CENTER]: { past: 50, ahead: quiet(50, 900) }, [EAST]: { past: 0, ahead: quiet(0, peak) } }, NONE));
    expect(text.includes(ANOTHER)).toBe(isNamed);
  });

  it('an equal dry bed is named with words that fit a choice by the days ahead', async () => {
    const text = await render(cells({ [CENTER]: dry, [EAST]: dry }, NONE));
    expect(text).toContain('The figures below are for another channel.');
    expect(text).not.toContain('highest mean');
  });
});

describe('days, dates and places', () => {
  it('after midnight yesterday is over: no value ahead, and the history has 31 days', async () => {
    const grid = cells({ [CENTER]: { past: 0, ahead: [450, 0] } }, NONE);
    for (const { daily } of grid) daily?.time.splice(33);
    vi.setSystemTime(new Date('2026-12-31T00:05:00Z'));
    const text = await render(grid);
    expect(text).toContain('**Discharge:** 0.00 m³/s');
    expect(text).toContain('31-day mean 14.5 m³/s');
    expect(text).not.toContain('from today on');

    vi.setSystemTime(new Date('2027-01-01T00:05:00Z'));
    const ended = await render(grid);
    expect(ended).toContain('**As of:** 2026-12-31 (most recent modeled day)');
    expect(ended).toContain('No modeled forecast days were returned');
    expect(ended).not.toContain('from today on');
  });

  it('a peak on a day that is no calendar date is named without a day, on one line', async () => {
    for (const label of ['unreadable day\nextra row', '2026-02-30', '']) {
      const grid = cells({ [CENTER]: flat(50), [EAST]: { past: 0, ahead: [0, 450, 20, 0, 0, 0, 0] } }, NONE);
      if (grid[EAST].daily) grid[EAST].daily.time[32] = label;
      const lines = (await render(grid)).split('\n');
      expect(lines.filter(line => line.includes('extra row'))).toEqual([]);
      expect(lines.filter(line => line.includes(ANOTHER))).toEqual([expect.stringContaining('reach 450 m³/s. The figures')]);
    }
  });

  it('a cell less than 1 km away is not the requested point', async () => {
    const grid = cells({ [CENTER]: flat(50), [EAST]: { past: 0, ahead: FLOOD } }, NONE);
    grid[EAST].longitude = WADI.longitude + 0.002;
    const text = await render(grid);
    expect(text).toContain('in the model:** less than 1 km E of requested point, ');
    expect(text).not.toContain('at the requested point itself');
  });
});

describe('the second review', () => {
  const PARTLY = 'A part of the model data for this place could not be read';
  const dry: Bed = { past: 0, ahead: quiet(0, 450) };
  const damage = (grid: OpenMeteoFloodResponse[], index: number, cell: unknown): OpenMeteoFloodResponse[] =>
    grid.map((good, i) => (i === index ? cell as OpenMeteoFloodResponse : good));

  it('a day that ends while a gauge request runs is not "from today on"', async () => {
    vi.setSystemTime(new Date('2026-12-30T23:59:59Z'));
    const grid = cells({ [CENTER]: { past: 0, ahead: [450, 0, 0, 0, 0, 0, 0] } }, NONE).map(cell => ({ ...cell, timezone: 'UTC' }));
    const getStationsNear = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 20)); // the model has long answered
      vi.setSystemTime(new Date('2026-12-31T00:00:01Z'));
      return [];
    });
    const none = {} as never;
    const text = textOf(await handleGetRiverConditions(
      { latitude: 50.94, longitude: 6.96, units: 'metric' }, none, none, none,
      { getRiverDischarge: vi.fn().mockResolvedValue(grid) } as never,
      { reverseCountry: vi.fn().mockResolvedValue('de') } as never, undefined, undefined, { getStationsNear } as never
    ));
    expect(getStationsNear).toHaveBeenCalledTimes(1);
    expect(text).toContain('**Discharge:** 0.00 m³/s');
    expect(text).not.toContain('from today on');
  });

  it.each([null, 'busy', 7, {}])('one cell that is %j costs neither the answer nor the disclosure', async cell => {
    const text = await render(damage(cells({ [CENTER]: dry }, flat(0)), 0, cell));
    expect(text).toContain('450 m³/s on 2026-12-31');
    expect(text.split(PARTLY)).toHaveLength(2);
  });

  it('a damaged grid never says that there is no river', async () => {
    const small = cells({}, flat(0));
    expect(await render(small)).toContain(MINOR_DRAINAGE_LABEL);
    const text = await render(damage(small, EAST, { ...small[EAST], daily: { ...small[EAST].daily, river_discharge: 'bad' } }));
    expect(text).toContain(PARTLY);
    expect(text).not.toContain(MINOR_DRAINAGE_LABEL);

    const sea = cells({}, NONE);
    expect(await render(sea)).not.toContain(PARTLY);
    for (const grid of [damage(sea, CENTER, null), sea.slice(0, 8), []]) {
      const unread = await render(grid);
      expect(unread).toContain(PARTLY);
      expect(unread).not.toContain('No river data');
      expect(unread).not.toContain('no river channel');
    }
  });

  it.each([
    ['text', [...NO_PAST, '450', ...Array(6).fill(null)]],
    ['nothing', []],
    ['too few', [null]],
    ['too many', [...Array(38).fill(null), 450]],
  ])('a series with %s in it is damage, never "no river"', async (_name, series) => {
    const sea = cells({}, NONE);
    const text = await render(damage(sea, CENTER, { ...sea[CENTER], daily: { ...sea[CENTER].daily, river_discharge: series } }));
    expect(text).toContain(PARTLY);
    expect(text).not.toContain('No river data');
  });

  it.each([[-86400, true], [50401, true], [50460, true], [90, true], [50400, false], [-43200, false], [20700, false]])(
    'with no zone an offset of %s seconds is damage: %s', async (offset, isDamage) => {
      const grid = cells({ [CENTER]: flat(50) }, NONE);
      const text = await render(damage(grid, CENTER, { ...grid[CENTER], timezone: 'local', utc_offset_seconds: offset }));
      expect(text.includes(PARTLY)).toBe(isDamage);
      expect(text.includes('**Discharge:** 50.0 m³/s')).toBe(!isDamage);
    }
  );

  it('the table says "no median", not "no values", under a peak from another series', async () => {
    const none = await render(cells({ [CENTER]: { past: NO_PAST, ahead: quiet(0, 450), median: NONE.ahead } }, NONE));
    expect(none).toContain('reach 450 m³/s');
    expect(none).toContain('*The model returned no median for the 7 requested forecast days.*');
    const median: Values = [0, 0, 0, 0, 0, 0, null];
    const last = await render(cells({ [CENTER]: { past: 0, ahead: [0, 0, 0, 0, 0, 0, 450], median } }, NONE));
    expect(last).toContain('reach 450 m³/s');
    expect(last).toContain('*Note: 1 further day returned no median and was omitted*');
  });

  it('names the first day of the table when today has no median', async () => {
    const start = (text: string): string | undefined => /starting .*?\. /.exec(text)?.[0];
    const late: Values = [null, null, 5, 5, 5, 5, 5];
    const text = await render(cells({ [CENTER]: { past: 5, ahead: Array(7).fill(5), median: late } }, NONE));
    expect(start(text)).toBe('starting Jan 1, the first day that has a value. ');
    expect(text.match(/^- \*\*\w{3} \d+:\*\*/gm)?.[0]).toBe('- **Jan 1:**');
    expect(start(await render(cells({ [CENTER]: flat(5) }, NONE)))).toBe('starting today. ');
  });

  it('a peak with no history does not take the place of a neighbor\'s rise', async () => {
    const text = await render(cells({ [CENTER]: { past: NO_PAST, ahead: quiet(0, 900) }, [EAST]: dry }, NONE));
    expect(text).toContain('no values here for the past 31 days, but its values from today on reach 900');
    expect(text).toContain(ANOTHER);
  });

  it.each([[1.04, true], [1.06, false]])('beside a neighbor of 1.00 a printed rise to %s names it: %s', async (peak, isNamed) => {
    const grid = cells({ [CENTER]: { past: 0.1, ahead: quiet(0.1, peak) }, [EAST]: { past: 0, ahead: quiet(0, 1) } }, NONE);
    expect((await render(grid)).includes(ANOTHER)).toBe(isNamed);
  });

  it('one cell of the model at two probe points is one channel', async () => {
    const grid = cells({ [CENTER]: dry, [EAST]: dry }, NONE);
    grid[EAST] = { ...grid[EAST], latitude: grid[CENTER].latitude, longitude: grid[CENTER].longitude };
    expect(await render(grid)).not.toContain(ANOTHER);
    grid[EAST].longitude += 0.001;
    expect(await render(grid)).toContain('less than 1 km E of requested point');
  });

  it('a cell with no place is not named, and the answer says that a part is missing', async () => {
    const text = await render(damage(cells({ [CENTER]: flat(50) }, NONE), EAST, { ...cells({ [EAST]: dry }, NONE)[EAST], latitude: undefined }));
    expect(text).not.toMatch(/NaN|undefined/);
    expect(text).toContain(PARTLY);
  });

  it('no trend stands beside the line on a peak, falling and rising included', async () => {
    const past = (last: number): Values => [...(Array(30).fill(0.05) as Values), last];
    for (const last of [0.09, 0.01]) {
      const text = await render(cells({ [CENTER]: { past: past(last), ahead: quiet(last, 450) } }, NONE));
      expect(text).toContain(`**Discharge:** ${last.toFixed(2)} m³/s\n`);
      expect(text).not.toMatch(/falling|rising|steady/);
    }
  });
});
