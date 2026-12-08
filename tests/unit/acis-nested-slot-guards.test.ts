/**
 * ACIS parse-boundary guards (plan-acis-nested-slot-guards). A 200 passes the axios interceptor
 * untouched, so every nested slot reaches the parsers as `unknown`. A bad slot is skipped, never
 * thrown as a native TypeError: a bad smry entry blanks only its own side of its own day, a bad
 * station or date-range pair is skipped, and a non-array `meta` is one fixed throw.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockPost, mockUse } = vi.hoisted(() => ({
  mockPost: vi.fn(),
  mockUse: vi.fn()
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      post: mockPost,
      defaults: { headers: { common: {} as Record<string, string> } },
      interceptors: { response: { use: mockUse } }
    }))
  }
}));

import { AcisService } from '../../src/services/acis.js';
import { getRecordsLine } from '../../src/utils/records.js';
import { logger } from '../../src/utils/logger.js';

const AUG_12_INDEX = 224;
const NEIGHBOUR_INDEX = 223;

const GOOD_STATION = {
  name: 'GOOD STATION',
  sids: ['GOOD 6'],
  valid_daterange: [['1990-01-01', '2026-08-01'], ['1990-01-01', '2026-08-01']]
};

/** The fixed message set every ACIS failure must stay inside. */
const FIXED_MESSAGES = new Set([
  'Malformed ACIS StnData response',
  'Malformed ACIS StnMeta response',
  'No ACIS station with a usable period of record found near this location'
]);

function smryTable(overrides: Record<number, unknown> = {}): unknown[] {
  const table: unknown[] = [];
  for (let i = 0; i < 366; i++) {
    table.push(i in overrides ? overrides[i] : ['M', '1900-01-01']);
  }
  return table;
}

function answer(meta: unknown, smry?: unknown): void {
  mockPost.mockImplementation((url: string) => {
    if (url === '/StnMeta') {
      return Promise.resolve({ data: meta === undefined ? {} : { meta } });
    }
    if (url === '/StnData') {
      return Promise.resolve({ data: { smry } });
    }
    return Promise.reject(new Error(`Unexpected URL in test: ${url}`));
  });
}

async function rejection(call: () => Promise<unknown>): Promise<Error> {
  try {
    await call();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(TypeError);
    return error as Error;
  }
  throw new Error('the call must reject');
}

describe('ACIS StnMeta guards', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockUse.mockClear();
  });

  it.each([
    ['null entry', [null]],
    ['number entry', [5]],
    ['array entry', [['x']]],
    ['string sids', [{ name: 'S', sids: 'BADthr', valid_daterange: GOOD_STATION.valid_daterange }]],
    ['non-array range list', [{ name: 'S', sids: ['S 1'], valid_daterange: 7 }]],
    ['non-array range pair', [{ name: 'S', sids: ['S 1'], valid_daterange: [5, null] }]],
    ['numeric range items', [{ name: 'S', sids: ['S 1'], valid_daterange: [[1990, 2020]] }]]
  ])('skips a bad station (%s) and selects the good neighbour', async (_label, bad) => {
    answer([...bad, GOOD_STATION]);
    const station = await new AcisService().findRecordsStation(40.1, -100.1);
    expect(station).toEqual({ id: 'GOOD 6', name: 'GOOD STATION', porStartYear: 1990, porEndYear: 2026 });
  });

  it('keeps non-string sids out and falls back to "" for a non-string name', async () => {
    answer([{ name: 42, sids: [7, null, 'KEEP 1'], valid_daterange: GOOD_STATION.valid_daterange }]);
    const station = await new AcisService().findRecordsStation(40.1, -100.1);
    expect(station).toEqual({ id: 'KEEP 1', name: '', porStartYear: 1990, porEndYear: 2026 });
  });

  it('never dates a station from an epoch built out of a null range start', async () => {
    // `new Date(null)` is 1970-01-01: unguarded, this station would out-rank the good one.
    const epochBait = {
      name: 'BAIT',
      sids: ['BAIT 1'],
      valid_daterange: [[null, '2026-08-01'], ['2000-01-01', '2026-08-01']]
    };
    answer([epochBait, GOOD_STATION]);
    const station = await new AcisService().findRecordsStation(40.1, -100.1);
    expect(station.id).toBe('GOOD 6');
    expect(station.porStartYear).toBe(1990);
  });

  it('dates a station by its good pair when another pair is bad', async () => {
    answer([{ name: 'ONE', sids: ['ONE 1'], valid_daterange: [[null, null], ['1950-06-01', '2026-08-01']] }]);
    const station = await new AcisService().findRecordsStation(40.1, -100.1);
    expect(station.porStartYear).toBe(1950);
  });

  it.each([
    ['object', {}],
    ['string', 'abc'],
    ['number', 3],
    ['true', true]
  ])('throws the fixed StnMeta message for a %s meta', async (_label, meta) => {
    answer(meta);
    const error = await rejection(() => new AcisService().findRecordsStation(40.1, -100.1));
    expect(error.message).toBe('Malformed ACIS StnMeta response');
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['missing', undefined],
    ['null', null]
  ])('treats a %s meta as no stations: widens once, then the fixed no-station message', async (_label, meta) => {
    mockPost.mockResolvedValue({ data: meta === undefined ? {} : { meta } });
    const error = await rejection(() => new AcisService().findRecordsStation(40.1, -100.1));
    expect(error.message).toBe('No ACIS station with a usable period of record found near this location');
    expect(mockPost).toHaveBeenCalledTimes(2);
  });
});

describe('ACIS StnData slot guards', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockUse.mockClear();
  });

  it.each([
    ['number', 5],
    ['null', null],
    ['object', {}],
    ['numeric value', [96, '1977-08-12']],
    ['numeric date', ['96', 1977]],
    ['empty array', []],
    ['string', '96']
  ])('a %s high slot blanks the high side of that day only', async (_label, bad) => {
    const high = smryTable({ [AUG_12_INDEX]: bad, [NEIGHBOUR_INDEX]: ['90', '1980-08-11'] });
    const low = smryTable({ [AUG_12_INDEX]: ['49', '1953-08-12'] });
    answer([GOOD_STATION], [high, low]);
    const records = await new AcisService().getDailyRecords('GOOD 6', 'GOOD STATION', 1990);
    expect(records.days[AUG_12_INDEX]).toEqual({ high: undefined, low: { value: 49, year: 1953 } });
    expect(records.days[NEIGHBOUR_INDEX].high).toEqual({ value: 90, year: 1980 });
  });
});

function spyWarn() {
  return vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
}

describe('getRecordsLine over bad nested slots', () => {
  let warn: ReturnType<typeof spyWarn>;

  beforeEach(() => {
    mockPost.mockReset();
    mockUse.mockClear();
    warn = spyWarn();
  });

  afterEach(() => {
    warn.mockRestore();
    vi.useRealTimers();
  });

  function loggedErrors(): string[] {
    return warn.mock.calls
      .map((call) => call[1] as Record<string, unknown> | undefined)
      .filter((fields): fields is Record<string, unknown> => fields !== undefined && 'error' in fields)
      .map((fields) => String(fields.error));
  }

  it.each([
    ['meta [null]', [null], undefined],
    ['object meta', {}, undefined],
    ['all stations bad', [{ sids: 'x' }, { valid_daterange: 1 }], undefined],
    ['numeric smry value', [GOOD_STATION], [smryTable({ [AUG_12_INDEX]: [96, '1977-08-12'] }), smryTable()]],
    ['null smry entry', [GOOD_STATION], [smryTable({ [AUG_12_INDEX]: null }), smryTable({ [AUG_12_INDEX]: 3 })]]
  ])('%s: no TypeError text reaches the warn', async (_label, meta, smry) => {
    answer(meta, smry);
    const line = await getRecordsLine(new AcisService(), 40.1, -100.1, 8, 12);
    expect(line).toBeUndefined();
    for (const message of loggedErrors()) {
      expect(FIXED_MESSAGES.has(message)).toBe(true);
    }
    const all = JSON.stringify(warn.mock.calls);
    expect(all).not.toContain('is not a function');
    expect(all).not.toContain('is not iterable');
    expect(all).not.toContain('Cannot read properties');
  });

  it('renders the surviving side when only one side of the day is bad', async () => {
    // GOOD_STATION ends 2026-08-01: pin the clock so the period clause stays "since" (G67).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-12T18:00:00Z'));
    answer([GOOD_STATION], [
      smryTable({ [AUG_12_INDEX]: { value: '96' } }),
      smryTable({ [AUG_12_INDEX]: ['49', '1953-08-12'] })
    ]);
    const line = await getRecordsLine(new AcisService(), 40.1, -100.1, 8, 12);
    expect(line).toContain('**Records for Aug 12:** Low 49°F (1953) — records since 1990');
    expect(line).not.toContain('High');
    expect(loggedErrors()).toEqual([]);
  });
});
