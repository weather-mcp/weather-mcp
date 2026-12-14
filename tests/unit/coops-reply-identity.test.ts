/**
 * A CO-OPS datagetter reply is checked against what was asked for before it is cached (G208):
 * the other product's array, or both arrays, is refused; a `metadata.id` that names another
 * station is refused. Both checks come after the `error` branch and before either list is read.
 * The real service and the real observed section take part in the service and section cases.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({ get: (...args: unknown[]) => mockGet(...args) })),
  },
}));

import { CoopsService } from '../../src/services/coops.js';
import {
  fetchObservedWaterData,
  renderObservedSection,
  type ObservedNdbcSource,
} from '../../src/handlers/observedWaterSection.js';
import {
  OBSERVED_SECTION_HEADING,
  OBSERVED_SECTION_INTRO,
  PART_FAILURE_LINES,
  PART_HEADINGS,
  PREDICTIONS_MAX,
  WATER_LEVEL_MAX_ROWS,
  classifyCoopsBody,
  type CoopsExpectedReply,
} from '../../src/utils/tides.js';
import { logger } from '../../src/utils/logger.js';

function fixture(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as Record<string, unknown>;
}

const TIDE_INDEX = fixture('coops-stations-tidepredictions.json');
const WL_INDEX = fixture('coops-stations-waterlevels.json');
const BOSTON_PRED = fixture('coops-predictions-boston-hilo.json');
const BOSTON_WL = fixture('coops-water-level-boston-mllw.json');
const BUFFALO_WL = fixture('coops-water-level-buffalo-lwd.json');

const BOSTON_ID = '8443970';
const BUFFALO_ID = '9063020';
const PRED_ASK: CoopsExpectedReply = { product: 'predictions', stationId: BOSTON_ID };
const WL_ASK: CoopsExpectedReply = { product: 'water_level', stationId: BOSTON_ID };

const NO_DATA = { error: { message: 'No data was found. This product may not be offered at this station at the requested time.' } };
const DATUM_ENVELOPE = { error: { message: 'The supported Datum values are: MSL, NAVD' } };
const DATUM_TEXT = ' The supported Datum values are: MSL, NAVD';
const OTHER_ERROR = { error: { message: 'Something else went wrong' } };

const WL_ROW = BOSTON_WL.data as unknown[];
const PRED_ROW = BOSTON_PRED.predictions as unknown[];

function waterLevelWith(metadata: unknown, rows: unknown[] = WL_ROW): Record<string, unknown> {
  return { ...(metadata === undefined ? {} : { metadata }), data: rows };
}
function reasonOf(body: unknown, expected?: CoopsExpectedReply): string | undefined {
  const out = classifyCoopsBody(body, expected);
  return out.kind === 'unusable' ? out.reason : undefined;
}

describe('classifyCoopsBody: product', () => {
  it('a water-level body for a predictions request is refused as product', () => {
    expect(reasonOf(BOSTON_WL, PRED_ASK)).toBe('product');
  });

  it('a predictions body for a water-level request is refused as product', () => {
    expect(reasonOf(BOSTON_PRED, WL_ASK)).toBe('product');
  });

  it('a body with both arrays is refused as product for each request', () => {
    const both = { predictions: PRED_ROW, data: WL_ROW };
    expect(reasonOf(both, PRED_ASK)).toBe('product');
    expect(reasonOf(both, WL_ASK)).toBe('product');
  });

  it('an empty array of the other product is refused too', () => {
    expect(reasonOf({ predictions: PRED_ROW, data: [] }, PRED_ASK)).toBe('product');
    expect(reasonOf({ predictions: [], data: WL_ROW }, WL_ASK)).toBe('product');
  });

  it('an over-cap list of the other product is product, not trimmed', () => {
    const longData = { data: new Array(WATER_LEVEL_MAX_ROWS + 1).fill(WL_ROW[0]) };
    const longPred = { predictions: new Array(PREDICTIONS_MAX + 1).fill(PRED_ROW[0]) };
    expect(reasonOf(longData, PRED_ASK)).toBe('product');
    expect(reasonOf(longPred, WL_ASK)).toBe('product');
    // Without the second argument the same bodies are still trimmed.
    expect(reasonOf(longData)).toBe('trimmed');
  });

  it('the matching product still reads as data', () => {
    expect(classifyCoopsBody(BOSTON_PRED, PRED_ASK).kind).toBe('data');
    expect(classifyCoopsBody(BOSTON_WL, WL_ASK).kind).toBe('data');
  });
});

describe('classifyCoopsBody: station', () => {
  it('another metadata.id is refused as station for both products', () => {
    expect(reasonOf(BUFFALO_WL, WL_ASK)).toBe('station');
    const pred = { metadata: { id: BUFFALO_ID }, predictions: PRED_ROW };
    expect(reasonOf(pred, PRED_ASK)).toBe('station');
  });

  it('an over-cap list under another id is station', () => {
    const long = waterLevelWith({ id: BUFFALO_ID }, new Array(WATER_LEVEL_MAX_ROWS + 1).fill(WL_ROW[0]));
    expect(reasonOf(long, WL_ASK)).toBe('station');
  });

  it('a body with neither array is envelope, unless its metadata names another station', () => {
    expect(reasonOf({ metadata: { id: BOSTON_ID } }, WL_ASK)).toBe('envelope');
    expect(reasonOf({}, WL_ASK)).toBe('envelope');
    expect(reasonOf({ metadata: { id: BUFFALO_ID } }, WL_ASK)).toBe('station');
  });

  it.each([
    ['matching id', { id: BOSTON_ID }],
    ['no metadata', undefined],
    ['metadata without id', { name: 'Boston' }],
    ['id as a number', { id: 8443970 }],
    ["another station's id as a number", { id: 9063020 }],
    ['id null', { id: null }],
    ['metadata null', null],
    ['metadata an array', [{ id: BUFFALO_ID }]],
  ])('water level reads as data: %s', (_name, metadata) => {
    const out = classifyCoopsBody(waterLevelWith(metadata), WL_ASK);
    expect(out.kind).toBe('data');
  });
});

describe('classifyCoopsBody: a refused list is not read', () => {
  function counted(row: unknown): { list: unknown[]; reads: () => number } {
    let reads = 0;
    const list: unknown[] = [];
    Object.defineProperty(list, 0, {
      enumerable: true,
      configurable: true,
      get: () => {
        reads += 1;
        return row;
      },
    });
    return { list, reads: () => reads };
  }

  it.each([
    ['predictions', PRED_ASK, 'data', WL_ROW[0]],
    ['water level', WL_ASK, 'predictions', PRED_ROW[0]],
  ] as const)('%s request, the other product', (_name, ask, key, row) => {
    const { list, reads } = counted(row);
    expect(reasonOf({ [key]: list }, ask)).toBe('product');
    expect(reads()).toBe(0);
  });

  it.each([
    ['predictions', PRED_ASK, 'predictions', PRED_ROW[0]],
    ['water level', WL_ASK, 'data', WL_ROW[0]],
  ] as const)('%s request, another station; the same list is read when the station matches', (_name, ask, key, row) => {
    const { list, reads } = counted(row);
    expect(reasonOf({ metadata: { id: BUFFALO_ID }, [key]: list }, ask)).toBe('station');
    expect(reads()).toBe(0);
    expect(classifyCoopsBody({ metadata: { id: BOSTON_ID }, [key]: list }, ask).kind).toBe('data');
    expect(reads()).toBeGreaterThan(0);
  });
});

describe('classifyCoopsBody: order and no second argument', () => {
  const wrongStationAndProduct = { metadata: { id: BUFFALO_ID }, predictions: PRED_ROW };

  it.each([
    ['no-data envelope', { ...NO_DATA, ...wrongStationAndProduct }, 'no-data'],
    ['datum envelope', { ...DATUM_ENVELOPE, ...wrongStationAndProduct }, 'datum-unavailable'],
    ['other error', { ...OTHER_ERROR, ...wrongStationAndProduct }, 'error'],
  ])('%s is read first', (_name, body, kind) => {
    expect(classifyCoopsBody(body, WL_ASK).kind).toBe(kind);
  });

  it('plain-text datum refusal is read first', () => {
    expect(classifyCoopsBody(DATUM_TEXT, WL_ASK).kind).toBe('datum-unavailable');
  });

  it('with no second argument the Buffalo body and a wrong-product body classify as before', () => {
    expect(classifyCoopsBody(BUFFALO_WL).kind).toBe('data');
    expect(classifyCoopsBody(BOSTON_WL).kind).toBe('data');
    expect(classifyCoopsBody(BOSTON_PRED).kind).toBe('data');
    expect(classifyCoopsBody({ predictions: PRED_ROW, data: WL_ROW }).kind).toBe('data');
  });
});

// ---------------------------------------------------------------------------
// The real service
// ---------------------------------------------------------------------------

const NOW = Date.UTC(2026, 10, 29, 5, 37);
const REFUSAL_TEXT = 'CO-OPS answer was not in the expected shape';

function dataCacheSize(s: CoopsService): number {
  return (s as unknown as { dataCache: { getStats(): { size: number } } }).dataCache.getStats().size;
}
function warnCalls(): unknown[][] {
  return (logger.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
}

beforeEach(() => {
  mockGet.mockReset();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

type Call = (s: CoopsService) => Promise<unknown>;
const tideCall: Call = (s) => s.getTidePredictions(BOSTON_ID, NOW);
const levelCall: Call = (s) => s.getLatestWaterLevel(BOSTON_ID, 'MLLW');

const REFUSED_CASES: Array<{ name: string; call: Call; wrong: unknown; right: unknown; reason: string }> = [
  { name: 'predictions, wrong product', call: tideCall, wrong: BOSTON_WL, right: BOSTON_PRED, reason: 'product' },
  { name: 'water level, wrong product', call: levelCall, wrong: BOSTON_PRED, right: BOSTON_WL, reason: 'product' },
  { name: 'predictions, empty list of the wrong product', call: tideCall, wrong: { data: [] }, right: BOSTON_PRED, reason: 'product' },
  { name: 'water level, empty list of the wrong product', call: levelCall, wrong: { predictions: [] }, right: BOSTON_WL, reason: 'product' },
  // CO-OPS names no station with predictions today; this holds the rule if it starts to.
  {
    name: 'predictions, wrong station',
    call: tideCall,
    wrong: { ...BOSTON_PRED, metadata: { id: BUFFALO_ID } },
    right: { ...BOSTON_PRED, metadata: { id: BOSTON_ID } },
    reason: 'station',
  },
  { name: 'water level, wrong station', call: levelCall, wrong: BUFFALO_WL, right: BOSTON_WL, reason: 'station' },
];

describe('CoopsService refuses a reply for another product or station', () => {
  for (const c of REFUSED_CASES) {
    it(`${c.name}: rejects, caches nothing, warns once with the reason, and the next call asks again`, async () => {
      mockGet.mockResolvedValueOnce({ status: 200, data: c.wrong });
      const s = new CoopsService();
      await expect(c.call(s)).rejects.toThrow(REFUSAL_TEXT);
      expect(dataCacheSize(s)).toBe(0);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(warnCalls()).toHaveLength(1);
      expect(warnCalls()[0]?.[1]).toEqual({ service: 'CO-OPS', reason: c.reason });
      const logged = JSON.stringify(warnCalls());
      expect(logged).not.toContain(BOSTON_ID);
      expect(logged).not.toContain(BUFFALO_ID);

      mockGet.mockResolvedValueOnce({ status: 200, data: c.right });
      const again = await c.call(s);
      expect(mockGet).toHaveBeenCalledTimes(2);
      expect(again).toMatchObject({ kind: 'data' });
    });
  }

  it('no-data and datum-unavailable bodies that name another station are cached', async () => {
    for (const body of [{ ...NO_DATA, metadata: { id: BUFFALO_ID } }, { ...DATUM_ENVELOPE, metadata: { id: BUFFALO_ID } }]) {
      mockGet.mockReset();
      mockGet.mockResolvedValue({ status: 200, data: body });
      const s = new CoopsService();
      const first = await levelCall(s);
      const second = await levelCall(s);
      expect(first).toEqual(second);
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(dataCacheSize(s)).toBe(1);
    }
  });
});

// ---------------------------------------------------------------------------
// The observed section through the real service
// ---------------------------------------------------------------------------

const BOSTON = { latitude: 42.3584, longitude: -71.0598 };
const NOW_FIX = Date.UTC(2026, 10, 29, 5, 30);
const EMPTY_NDBC: ObservedNdbcSource = { getLatestObservations: async () => ({ rows: [], trimmed: false }) };

function serviceWith(routes: Record<string, unknown>): CoopsService {
  const service = new CoopsService();
  const get = vi.fn(async (_path: string, cfg: { params: Record<string, string> }) => {
    const key = cfg.params.type ?? cfg.params.product ?? '';
    const body = routes[key];
    if (body === undefined) throw new Error(`unrouted ${key}`);
    return { data: body };
  });
  (service as unknown as { client: { get: typeof get } }).client = { get };
  return service;
}

function partBlock(section: string, heading: string): string {
  const lines = section.split('\n');
  if (lines[0] !== OBSERVED_SECTION_HEADING || lines[1] !== OBSERVED_SECTION_INTRO || lines[2] !== '') {
    throw new Error(`not an observed section:\n${section}`);
  }
  const blocks = section.split('\n\n').filter((b) => b.startsWith(`${heading}\n`));
  if (blocks.length !== 1) throw new Error(`expected one '${heading}' block, found ${blocks.length}`);
  return blocks[0] ?? '';
}

async function sectionFor(routes: Record<string, unknown>): Promise<string> {
  const data = await fetchObservedWaterData(
    BOSTON.latitude,
    BOSTON.longitude,
    serviceWith({ tidepredictions: TIDE_INDEX, waterlevels: WL_INDEX, ...routes }),
    EMPTY_NDBC,
    NOW_FIX
  );
  return renderObservedSection(data, 'America/New_York');
}

describe('the observed section never shows a wrong reply as a value', () => {
  it('positive control: the correct bodies render both blocks with their values', async () => {
    const section = await sectionFor({ predictions: BOSTON_PRED, water_level: BOSTON_WL });
    expect(partBlock(section, PART_HEADINGS.waterLevel)).toContain('7.8 ft');
    const tide = partBlock(section, PART_HEADINGS.tide);
    expect(tide).toContain('**Station:** BOSTON (8443970)');
    expect(tide).toContain('9.6 ft (2.94 m)');
  });

  it("Buffalo's body for Boston's water level gives the failure line and no Buffalo height", async () => {
    const section = await sectionFor({ predictions: BOSTON_PRED, water_level: BUFFALO_WL });
    const block = partBlock(section, PART_HEADINGS.waterLevel);
    expect(block).toBe(`${PART_HEADINGS.waterLevel}\n${PART_FAILURE_LINES.waterLevel}`);
    expect(block).not.toContain('2.6 ft');
    expect(partBlock(section, PART_HEADINGS.tide)).toContain('**Station:** BOSTON (8443970)');
  });

  it('a water-level body for the predictions request gives the tide failure line only', async () => {
    const section = await sectionFor({ predictions: BOSTON_WL, water_level: BOSTON_WL });
    expect(partBlock(section, PART_HEADINGS.tide)).toBe(`${PART_HEADINGS.tide}\n${PART_FAILURE_LINES.tide}`);
    expect(partBlock(section, PART_HEADINGS.waterLevel)).toContain('7.8 ft');
  });
});
