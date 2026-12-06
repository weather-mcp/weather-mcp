/**
 * A failed Environment Agency typical-range lookup is stated on its gauge.
 *
 * When `getStationDetail` **rejects** for a gauge in the detail fan-out, and
 * that gauge's level would have been compared (it has a reading and its
 * measure is `Stage`), the gauge block carries, in the band's slot:
 *
 *   - **Against typical range:** not checked — the Environment Agency's typical
 *     range for this gauge could not be retrieved
 *
 * A `null` answer (none published), a non-Stage measure and a gauge with no
 * reading stay as today. The fan-out bound, the gauge count and `isError` do
 * not move. Assertions are anchored on the gauge block (G62), never on bare
 * vocabulary.
 *
 * Exercises the real handleGetRiverConditions with plain fake services, the
 * harness shape of tests/unit/river-conditions-ea.test.ts (copied, not
 * imported, so that lock file stays unedited). Every absent field is built
 * explicitly (G95). See src/handlers/riverConditionsHandler.ts
 * (formatEARiverConditions).
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { EAMeasure, EAStation } from '../../src/types/environmentAgency.js';

/** The exact line under test (written out, not imported from the handler). */
const NOT_RETRIEVED_LINE =
  "- **Against typical range:** not checked — the Environment Agency's typical range for this gauge could not be retrieved";

/** London — inside the GB routing box; `source: "ea"` is forced in every call anyway. */
const LONDON = { latitude: 51.5074, longitude: -0.1278 };

const DETAIL_ERROR = 'Environment Agency flood-monitoring request timed out';

// ---------------------------------------------------------------------------
// Harness (copied from river-conditions-ea.test.ts)
// ---------------------------------------------------------------------------

function buildEaFake() {
  return {
    getStationsNear: vi.fn(),
    getLatestLevelReadings: vi.fn(),
    getStationDetail: vi.fn()
  };
}

function buildFakes() {
  return {
    noaa: {
      getNWPSGaugesInBoundingBox: vi.fn().mockResolvedValue([]),
      getNWPSGauge: vi.fn(),
      getNWPSStageFlow: vi.fn()
    },
    openMeteo: { getRiverDischarge: vi.fn().mockResolvedValue([]) },
    locationStore: {},
    geocoding: {},
    ea: buildEaFake()
  };
}

type Fakes = ReturnType<typeof buildFakes>;

function callRiverConditions(args: Record<string, unknown>, fakes: Fakes) {
  return handleGetRiverConditions(
    args,
    fakes.noaa as unknown as NOAAService,
    fakes.locationStore as unknown as LocationStore,
    fakes.geocoding as unknown as GeocodingService,
    fakes.openMeteo as unknown as OpenMeteoService,
    undefined,
    fakes.ea as unknown as EnvironmentAgencyService
  );
}

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  return result.content.map(b => b.text).join('\n');
}

function freshIso(minutesAgo: number): string {
  return new Date(Date.now() - minutesAgo * 60_000).toISOString();
}

/** Qualifier and unit are required at every call site (G95: no default to hide an absent case). */
function makeMeasure(id: string, qualifier: string, unitName: string): EAMeasure {
  return {
    '@id': id,
    qualifier,
    unitName,
    parameter: 'level',
    parameterName: 'Water Level',
    period: 900,
    latestReading: `${id}/reading-latest`
  };
}

function makeStation(
  ref: string,
  riverName: string,
  measures: EAMeasure[],
  coords: { latitude: number; longitude: number }
): EAStation {
  return {
    notation: ref,
    stationReference: ref,
    riverName,
    label: riverName,
    lat: coords.latitude,
    long: coords.longitude,
    measures
  };
}

function measureId(ref: string, kind: string): string {
  return `https://environment.data.gov.uk/flood-monitoring/id/measures/${ref}-${kind}-m`;
}

/** Point `index` steps north of LONDON, so distance order equals index order. */
function nthPoint(index: number) {
  return { latitude: LONDON.latitude + index * 0.05, longitude: LONDON.longitude };
}

/**
 * The block for the gauge whose heading is `### <riverName>`: from that
 * heading to the next `### ` heading or the `---` rule, whichever comes first.
 */
function gaugeBlock(text: string, riverName: string): string {
  const heading = `### ${riverName}\n`;
  const start = text.indexOf(heading);
  expect(start, `no block for ${riverName}`).toBeGreaterThanOrEqual(0);
  const rest = text.slice(start + heading.length);
  const ends = [rest.indexOf('\n### '), rest.indexOf('\n---')].filter(i => i >= 0);
  const end = ends.length > 0 ? Math.min(...ends) : rest.length;
  return heading + rest.slice(0, end);
}

function countOf(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** Eight Stage gauges, G0 nearest; every detail rejects. Shared by cases e and g. */
function eightGaugesAllRejecting(): Fakes {
  const stations: EAStation[] = [];
  const entries: Array<[string, { value: number; dateTime: string }]> = [];
  for (let i = 0; i < 8; i++) {
    const id = measureId(`G${i}`, 'stage');
    stations.push(makeStation(`G${i}`, `River Gauge ${i}`, [makeMeasure(id, 'Stage', 'm')], nthPoint(i)));
    entries.push([id, { value: 1.0, dateTime: freshIso(5) }]);
  }
  const fakes = buildFakes();
  fakes.ea.getStationsNear.mockResolvedValue({ stations, truncated: false });
  fakes.ea.getLatestLevelReadings.mockResolvedValue({ readings: new Map(entries), truncated: false });
  fakes.ea.getStationDetail.mockRejectedValue(new Error(DETAIL_ERROR));
  return fakes;
}

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

describe('EA river path — a rejected typical-range lookup is stated on its gauge', () => {
  it('a. states the failure on the gauge whose fetch rejected; the other gauge renders its range and band as today', async () => {
    const nearId = measureId('NEAR', 'stage');
    const farId = measureId('FAR', 'stage');
    const fakes = buildFakes();
    fakes.ea.getStationsNear.mockResolvedValue({
      stations: [
        makeStation('NEAR', 'River Near', [makeMeasure(nearId, 'Stage', 'm')], nthPoint(0)),
        makeStation('FAR', 'River Far', [makeMeasure(farId, 'Stage', 'm')], nthPoint(1))
      ],
      truncated: false
    });
    fakes.ea.getLatestLevelReadings.mockResolvedValue({
      readings: new Map([
        [nearId, { value: 1.5, dateTime: freshIso(5) }],
        [farId, { value: 1.2, dateTime: freshIso(5) }]
      ]),
      truncated: false
    });
    fakes.ea.getStationDetail.mockImplementation(async (ref: string) => {
      if (ref === 'NEAR') {
        throw new Error(DETAIL_ERROR);
      }
      return { typicalRangeLow: 0.4, typicalRangeHigh: 2.0 };
    });

    const result = await callRiverConditions({ ...LONDON, source: 'ea', units: 'metric' }, fakes);
    const text = textOf(result);

    const near = gaugeBlock(text, 'River Near');
    expect(near).toContain('- **Level:** 1.50 m');
    expect(near).toContain(NOT_RETRIEVED_LINE + '\n');
    expect(near).not.toContain('**Typical range:**');
    // The line sits in the band's slot: directly after the Observed line.
    expect(near).toMatch(/- \*\*Observed:\*\* [^\n]+\n- \*\*Against typical range:\*\* not checked/);

    const far = gaugeBlock(text, 'River Far');
    expect(far).toContain('- **Typical range:** 0.40 m to 2.00 m\n');
    expect(far).toMatch(/- \*\*Against typical range:\*\* [^\n]+\n/);
    expect(far).not.toContain('not checked');
    expect(far).not.toContain('could not be retrieved');

    expect(countOf(text, NOT_RETRIEVED_LINE)).toBe(1);
    expect(result.isError).toBeUndefined();
  });

  it('b. a null detail (no range published) renders as today: no not-retrieved line, no range', async () => {
    const id = measureId('NONE', 'stage');
    const fakes = buildFakes();
    fakes.ea.getStationsNear.mockResolvedValue({
      stations: [makeStation('NONE', 'River None', [makeMeasure(id, 'Stage', 'm')], nthPoint(0))],
      truncated: false
    });
    fakes.ea.getLatestLevelReadings.mockResolvedValue({
      readings: new Map([[id, { value: 1.5, dateTime: freshIso(5) }]]),
      truncated: false
    });
    fakes.ea.getStationDetail.mockResolvedValue(null);

    const result = await callRiverConditions({ ...LONDON, source: 'ea', units: 'metric' }, fakes);
    const block = gaugeBlock(textOf(result), 'River None');

    expect(block).toContain('- **Level:** 1.50 m');
    expect(block).not.toContain('**Against typical range:**');
    expect(block).not.toContain('**Typical range:**');
    expect(fakes.ea.getStationDetail).toHaveBeenCalledTimes(1);
  });

  it('c. a non-Stage measure whose detail rejects carries no not-retrieved line', async () => {
    const id = measureId('BERWICK', 'tidal');
    const fakes = buildFakes();
    fakes.ea.getStationsNear.mockResolvedValue({
      stations: [makeStation('BERWICK', 'River Tweed', [makeMeasure(id, 'Tidal Level', 'm')], nthPoint(0))],
      truncated: false
    });
    fakes.ea.getLatestLevelReadings.mockResolvedValue({
      readings: new Map([[id, { value: 3.1, dateTime: freshIso(5) }]]),
      truncated: false
    });
    fakes.ea.getStationDetail.mockRejectedValue(new Error(DETAIL_ERROR));

    const result = await callRiverConditions({ ...LONDON, source: 'ea', units: 'metric' }, fakes);
    const block = gaugeBlock(textOf(result), 'River Tweed');

    expect(block).toContain('- **Level:** 3.10 m');
    expect(block).not.toContain('**Against typical range:**');
    expect(block).not.toContain('**Typical range:**');
    expect(fakes.ea.getStationDetail).toHaveBeenCalledTimes(1);
  });

  it('d. a gauge with no current reading whose detail rejects says only "not currently reported"', async () => {
    const readId = measureId('READ', 'stage');
    const unreadId = measureId('UNREAD', 'stage');
    const fakes = buildFakes();
    fakes.ea.getStationsNear.mockResolvedValue({
      stations: [
        makeStation('UNREAD', 'River Unread', [makeMeasure(unreadId, 'Stage', 'm')], nthPoint(0)),
        // A second gauge with a reading, so the answer reaches the gauge list.
        makeStation('READ', 'River Read', [makeMeasure(readId, 'Stage', 'm')], nthPoint(1))
      ],
      truncated: false
    });
    // UNREAD's measure is deliberately absent from the readings map.
    fakes.ea.getLatestLevelReadings.mockResolvedValue({
      readings: new Map([[readId, { value: 1.0, dateTime: freshIso(5) }]]),
      truncated: false
    });
    fakes.ea.getStationDetail.mockRejectedValue(new Error(DETAIL_ERROR));

    const result = await callRiverConditions({ ...LONDON, source: 'ea', units: 'metric' }, fakes);
    const text = textOf(result);
    const block = gaugeBlock(text, 'River Unread');

    expect(block).toContain('- **Level:** not currently reported by this gauge\n');
    expect(block).not.toContain('**Against typical range:**');
    expect(block).not.toContain('**Observed:**');
    // The read gauge whose fetch also rejected does carry the line.
    expect(gaugeBlock(text, 'River Read')).toContain(NOT_RETRIEVED_LINE + '\n');
  });

  it('e. eight gauges, every detail rejects: five lines on the nearest five, nothing else moves', async () => {
    const fakes = eightGaugesAllRejecting();

    const result = await callRiverConditions({ ...LONDON, source: 'ea', units: 'metric', detail: 'full' }, fakes);
    const text = textOf(result);

    expect(countOf(text, NOT_RETRIEVED_LINE)).toBe(5);
    for (let i = 0; i < 5; i++) {
      expect(gaugeBlock(text, `River Gauge ${i}`)).toContain(NOT_RETRIEVED_LINE + '\n');
    }
    for (let i = 5; i < 8; i++) {
      const block = gaugeBlock(text, `River Gauge ${i}`);
      expect(block).toContain('- **Level:** 1.00 m');
      expect(block).not.toContain('**Against typical range:**');
    }
    expect(fakes.ea.getStationDetail).toHaveBeenCalledTimes(5);
    expect(text).toContain('📊 **Found 8 river gauges**\n');
    expect(text).toContain(
      '*Note: typical ranges were fetched for the nearest 5 gauges only; the other 3 are listed without one.*\n'
    );
    expect(countOf(text, '**Level:**')).toBe(8);
    // No summary line beyond the per-gauge lines: the phrase appears only on them.
    expect(countOf(text, 'could not be retrieved')).toBe(5);
    expect(result.isError).toBeUndefined();
  });

  it('f. the line reads the same in imperial and metric', async () => {
    const lines: string[][] = [];
    for (const units of ['imperial', 'metric']) {
      const fakes = eightGaugesAllRejecting();
      const text = textOf(await callRiverConditions({ ...LONDON, source: 'ea', units, detail: 'full' }, fakes));
      lines.push(text.split('\n').filter(l => l.startsWith('- **Against typical range:**')));
    }
    expect(lines[0]).toHaveLength(5);
    expect(lines[1]).toEqual(lines[0]);
    for (const line of lines[0]) {
      expect(line).toBe(NOT_RETRIEVED_LINE);
    }
  });

  it('g. the handler adds no log call, and no log argument carries a station reference or a fine coordinate', async () => {
    const calls: unknown[][] = [];
    for (const method of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(logger, method).mockImplementation((...args: unknown[]) => {
        calls.push(args);
      });
    }

    const fakes = eightGaugesAllRejecting();
    await callRiverConditions({ ...LONDON, source: 'ea', units: 'metric', detail: 'full' }, fakes);

    const serialized = calls.map(args => JSON.stringify(args));
    for (const entry of serialized) {
      for (let i = 0; i < 8; i++) {
        expect(entry).not.toContain(`G${i}`);
      }
      expect(entry).not.toMatch(/\d+\.\d{3,}/);
      expect(entry).not.toContain('could not be retrieved');
    }
    // The fake service logs nothing; any log call here would be the handler's.
    expect(calls).toEqual([]);
  });

  it('h. the rendered line says "could not be retrieved" and contains neither "within" nor "normal"', async () => {
    const fakes = eightGaugesAllRejecting();
    const text = textOf(await callRiverConditions({ ...LONDON, source: 'ea', units: 'metric', detail: 'full' }, fakes));
    const rendered = text.split('\n').filter(l => l.startsWith('- **Against typical range:**'));
    expect(rendered).toHaveLength(5);
    for (const line of rendered) {
      expect(line).toContain('could not be retrieved');
      expect(line).not.toMatch(/within/i);
      expect(line).not.toMatch(/normal/i);
    }
  });
});
