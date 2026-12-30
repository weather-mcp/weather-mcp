/**
 * A dry bed that floods (O1 of the observed-data review). The mean of the past 31 days chose the cell, so a wadi with
 * 300 m³/s today was called minor local drainage, or a wetter trickle beside it was shown and the flood was nowhere.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { MINOR_DRAINAGE_LABEL, buildProbeGrid, pickChannelCell } from '../../src/utils/riverDischarge.js';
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
    return {
      ...point,
      generationtime_ms: 0.1,
      utc_offset_seconds: 0,
      timezone: 'UTC',
      timezone_abbreviation: 'UTC',
      daily: {
        time,
        river_discharge: [...past, ...bed.ahead],
        river_discharge_median: pad(bed.ahead),
        river_discharge_p25: pad(bed.ahead),
        river_discharge_p75: pad(bed.p75 ?? bed.ahead),
      },
    };
  });
}

async function render(grid: OpenMeteoFloodResponse[], point = WADI): Promise<string> {
  const openMeteo = { getRiverDischarge: vi.fn().mockResolvedValue(grid) };
  return textOf(await handleGetRiverConditions(
    { ...point, source: 'openmeteo', units: 'metric' },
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
      '⚠️ **The model has less than 0.10 m³/s here on average over the past 31 days, but its values from today on reach ' +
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
    const fromPoint = pickChannelCell(grid, CENTER, NOW, { latitude: 24.525, longitude: 56.601 });
    const fromCell = pickChannelCell(grid, CENTER, NOW);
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
    }
    expect(await render(grid)).not.toContain('vs. recent history');
  });
});
