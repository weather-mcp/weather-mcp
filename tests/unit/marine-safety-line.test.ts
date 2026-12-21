/**
 * The marine `**Safety:**` line speaks only about waves (run-order row 382).
 *
 * The line is chosen from the wave height alone, so no text of it may permit an activity, and it
 * names what it leaves out whenever there is a wave height. Every expected text is a literal here:
 * nothing is read from the table or from the module's constant, because an expected value taken
 * from the subject moves with the mistake (G45, G160). Lines are taken out of the handler's own
 * answer, never matched against the whole report (G96).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { SEA_STATE_SCALE, SEA_STATE_TIERS } from '../../src/utils/marine.js';

const getMarineMock = vi.fn();
const getStationsMock = vi.fn();
const getGridpointDataMock = vi.fn();

const noaaService = {
  getStations: getStationsMock,
  getGridpointDataByCoordinates: getGridpointDataMock
} as never;
const openMeteoService = { getMarine: getMarineMock } as never;

// Outside every Great Lakes and coastal-bay box: straight to Open-Meteo.
const OCEAN = { latitude: 30.0, longitude: -60.0 };
// Lake Michigan: the NOAA path.
const LAKE = { latitude: 43.0, longitude: -86.0 };

beforeEach(() => {
  vi.clearAllMocks();
  getStationsMock.mockRejectedValue(new Error('no station coverage'));
});

async function render(args: Record<string, unknown>): Promise<string> {
  const result = await handleGetMarineConditions(args, noaaService, openMeteoService, {} as never, {} as never);
  return result.content[0].text;
}

/** The NOAA answer. The series holds a second, different value, so a 0 is a reading and not a fill value (G163). */
async function renderNoaa(waveHeight: number): Promise<string> {
  const hour = 3_600_000;
  const at = (offset: number): string => new Date(Date.now() + offset).toISOString();
  getGridpointDataMock.mockResolvedValue({
    properties: {
      updateTime: '2026-07-16T10:00:00Z',
      waveHeight: {
        uom: 'wmoUnit:m',
        values: [
          { validTime: `${at(-25 * hour)}/PT24H`, value: waveHeight + 1 },
          { validTime: `${at(-hour)}/P1D`, value: waveHeight }
        ]
      }
    }
  });
  const text = await render(LAKE);
  expect(getMarineMock).not.toHaveBeenCalled();
  expect(text).toContain('*Data source: NOAA National Weather Service*');
  return text;
}

/** The Open-Meteo answer. `undefined` leaves the `wave_height` key out. */
async function renderOpenMeteo(waveHeight: number | null | undefined): Promise<string> {
  getMarineMock.mockResolvedValue({
    ...OCEAN,
    timezone: 'Atlantic/Bermuda',
    current: {
      time: '2026-07-16T11:00',
      interval: 3600,
      ...(waveHeight !== undefined ? { wave_height: waveHeight } : {}),
      wave_direction: 200,
      wave_period: 9.0
    }
  });
  const text = await render(OCEAN);
  expect(getMarineMock).toHaveBeenCalledTimes(1);
  expect(getGridpointDataMock).not.toHaveBeenCalled();
  return text;
}

const linesWith = (text: string, start: string): string[] => text.split('\n').filter((line) => line.startsWith(start));

/** The safety line with the lines beside it: the text is one line, and a blank line follows it. */
function safetyLine(text: string): string {
  expect(linesWith(text, '**Safety:**')).toHaveLength(1);
  const lines = text.split('\n');
  const index = lines.findIndex((line) => line.startsWith('**Safety:**'));
  expect(lines[index - 1].startsWith('**Sea state:** ')).toBe(true);
  expect(lines[index + 1]).toBe('');
  expect(lines[index + 2].startsWith('**')).toBe(false);
  return lines[index];
}

const RUNGS: Array<[number, string]> = [
  [0.02, '**Safety:** Almost no waves. Judged on wave height only, not on wind, currents, rip currents or storms.'],
  [0.12, '**Safety:** Very small waves. Judged on wave height only, not on wind, currents, rip currents or storms.'],
  [0.52, '**Safety:** Small waves. Judged on wave height only, not on wind, currents, rip currents or storms.'],
  [1.27, '**Safety:** Waves are challenging for small craft. Judged on wave height only, not on wind, currents, rip currents or storms.'],
  [2.52, '**Safety:** Use caution, especially for small craft. Judged on wave height only, not on wind, currents, rip currents or storms.'],
  [4.02, '**Safety:** Hazardous for small vessels, secure all gear. Judged on wave height only, not on wind, currents, rip currents or storms.'],
  [6.02, '**Safety:** Dangerous conditions, avoid non-essential travel. Judged on wave height only, not on wind, currents, rip currents or storms.'],
  [9.02, '**Safety:** Very dangerous, only experienced vessels should be out. Judged on wave height only, not on wind, currents, rip currents or storms.'],
  [14.02, '**Safety:** Extremely dangerous, all vessels should seek shelter. Judged on wave height only, not on wind, currents, rip currents or storms.']
];

describe('The safety line, one row per rung', () => {
  it.each(RUNGS)('NOAA path, %s m', async (waveHeight, expected) => {
    expect(safetyLine(await renderNoaa(waveHeight))).toBe(expected);
  });

  it.each(RUNGS)('Open-Meteo path, %s m', async (waveHeight, expected) => {
    expect(safetyLine(await renderOpenMeteo(waveHeight))).toBe(expected);
  });

  it('NOAA path, a real 0 m reading is the calm line, with the sentence', async () => {
    expect(safetyLine(await renderNoaa(0))).toBe(
      '**Safety:** Almost no waves. Judged on wave height only, not on wind, currents, rip currents or storms.'
    );
  });
});

describe('No wave height: nothing was judged, so the line does not say what it was judged on', () => {
  it.each([['null', null], ['absent', undefined]] as const)('wave_height %s', async (_label, waveHeight) => {
    const text = await renderOpenMeteo(waveHeight);
    expect(safetyLine(text)).toBe('**Safety:** Consult local marine forecast');
    expect(text).not.toContain('Judged on wave height only');
  });
});

describe('The legend rows', () => {
  const ROWS = [
    '🟢 **Calm / Smooth (wavelets) / Slight** (0–1.25 m): Small waves for most vessels',
    '🟡 **Moderate** (1.25–2.5 m): Challenging for small craft',
    '🟠 **Rough** (2.5–4 m): Hazardous for small vessels',
    '🔴 **Very rough / High** (4–9 m): Dangerous for most vessels',
    '🟣 **Very high / Phenomenal** (≥9 m): Extremely dangerous'
  ];
  const legendRows = (text: string): string[] => text.split('\n').filter((line) => /^(🟢|🟡|🟠|🔴|🟣) \*\*/u.test(line));

  it('NOAA path', async () => {
    expect(legendRows(await renderNoaa(0.52))).toEqual(ROWS);
  });

  it('Open-Meteo path', async () => {
    expect(legendRows(await renderOpenMeteo(0.52))).toEqual(ROWS);
  });
});

describe('No sea-state text permits an activity', () => {
  // On the table's values, not on the answer: the disclaimer and the caveats hold such words by design (G62).
  const PERMISSION = /safe|ideal|excellent|good|activities/i;

  it('no recommendation of the nine rungs', () => {
    const texts = SEA_STATE_SCALE.map((rung) => rung.recommendation);
    expect(texts).toHaveLength(9);
    expect(texts.filter((text) => PERMISSION.test(text))).toEqual([]);
  });

  it('no blurb of the five tiers', () => {
    const texts = Object.values(SEA_STATE_TIERS).map((tier) => tier.blurb);
    expect(texts).toHaveLength(5);
    expect(texts.filter((text) => PERMISSION.test(text))).toEqual([]);
  });
});
