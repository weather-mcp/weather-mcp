import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock the axios instance used by AcisService so no real network calls are made.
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

import { AcisService, dayOfYearIndex } from '../../src/services/acis.js';
import { getRecordsLine } from '../../src/utils/records.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import type { AcisSmryEntry } from '../../src/types/acis.js';

const SEATTLE_STATION = {
  name: 'SEATTLE TACOMA AIRPORT, WA US',
  sids: ['USW00024233 6', 'SEAthr 9'],
  ll: [-122.3088, 47.4502] as [number, number],
  valid_daterange: [
    ['1945-01-01', '2026-08-01'],
    ['1945-01-01', '2026-08-01']
  ] as [string, string][]
};

/** 366 default "M" (missing) entries for a smry table, with optional index overrides. */
function buildSmryTable(overrides: Record<number, AcisSmryEntry> = {}): AcisSmryEntry[] {
  const table: AcisSmryEntry[] = [];
  for (let i = 0; i < 366; i++) {
    table.push(overrides[i] ?? ['M', '1900-01-01']);
  }
  return table;
}

const AUG_12_INDEX = 224;

/**
 * Configure the mocked client for a healthy StnMeta + StnData round trip.
 * Optional overrides let individual tests simulate missing/malformed data.
 */
function setupHappyPath(opts: {
  stations?: unknown[];
  highEntry?: AcisSmryEntry;
  lowEntry?: AcisSmryEntry;
  malformed?: boolean;
} = {}) {
  const {
    stations = [SEATTLE_STATION],
    highEntry = ['96', '1977-08-12'],
    lowEntry = ['49', '1953-08-12'],
    malformed = false
  } = opts;

  mockPost.mockImplementation((url: string, body?: Record<string, unknown>) => {
    if (url === '/StnMeta') {
      return Promise.resolve({ data: { meta: stations } });
    }
    if (url === '/StnData') {
      if (malformed) {
        return Promise.resolve({ data: {} });
      }
      const highTable = buildSmryTable({ [AUG_12_INDEX]: highEntry });
      const lowTable = buildSmryTable({ [AUG_12_INDEX]: lowEntry });
      return Promise.resolve({ data: { smry: [highTable, lowTable] } });
    }
    return Promise.reject(new Error(`Unexpected URL in test: ${url} ${JSON.stringify(body)}`));
  });
}

describe('dayOfYearIndex', () => {
  it('should index Aug 12 at 224 (0-based, leap calendar)', () => {
    expect(dayOfYearIndex(8, 12)).toBe(224);
  });

  it('should index Jan 1 at 0', () => {
    expect(dayOfYearIndex(1, 1)).toBe(0);
  });

  it('should index Dec 31 at 365 (last of 366 slots)', () => {
    expect(dayOfYearIndex(12, 31)).toBe(365);
  });

  it('should give Feb 29 a real slot (index 59)', () => {
    expect(dayOfYearIndex(2, 29)).toBe(59);
  });

  it('should not shift post-February dates for common-year callers', () => {
    // Mar 1 always lands at the same index, whether or not the *current*
    // year is a leap year — the ACIS table is always the fixed 366-slot
    // leap calendar.
    expect(dayOfYearIndex(3, 1)).toBe(60);
  });

  it('should reject an invalid month', () => {
    expect(() => dayOfYearIndex(13, 1)).toThrow(RangeError);
    expect(() => dayOfYearIndex(0, 1)).toThrow(RangeError);
  });

  it('should reject an invalid day', () => {
    expect(() => dayOfYearIndex(1, 32)).toThrow(RangeError);
    expect(() => dayOfYearIndex(1, 0)).toThrow(RangeError);
  });
});

describe('AcisService', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockUse.mockClear();
  });

  describe('findRecordsStation', () => {
    it('should resolve the nearest station with a usable period of record', async () => {
      setupHappyPath();
      const service = new AcisService();
      const station = await service.findRecordsStation(47.6062, -122.3321);

      expect(station.name).toBe(SEATTLE_STATION.name);
      expect(station.porStartYear).toBe(1945);
    });

    it('should carry the latest end year across range pairs and the station coordinates', async () => {
      const station = {
        name: 'MIXED END',
        sids: ['MIX 2'],
        ll: [-122.3, 47.6] as [number, number],
        valid_daterange: [
          ['1950-01-01', '2003-05-01'],
          ['1948-01-01', '2011-02-01']
        ] as [string, string][]
      };
      setupHappyPath({ stations: [station] });
      const found = await new AcisService().findRecordsStation(47.6062, -122.3321);
      expect(found.porStartYear).toBe(1948);
      expect(found.porEndYear).toBe(2011);
      expect(found.latitude).toBe(47.6);
      expect(found.longitude).toBe(-122.3);
    });

    it.each([
      ['missing', undefined],
      ['non-array', 'x'],
      ['non-finite', [Number.NaN, 47.6]],
      ['one coordinate non-number', [-122.3, null]]
    ])('should carry no coordinates when ll is %s', async (_label, ll) => {
      const station = {
        name: 'NO LL',
        sids: ['NOLL 2'],
        ll,
        valid_daterange: [['1950-01-01', '2020-01-01']]
      };
      setupHappyPath({ stations: [station] });
      const found = await new AcisService().findRecordsStation(47.6062, -122.3321);
      expect(found.porEndYear).toBe(2020);
      expect(found).not.toHaveProperty('latitude');
      expect(found).not.toHaveProperty('longitude');
    });

    it('should skip a reversed valid_daterange pair beside a good pair', async () => {
      const station = {
        name: 'REVERSED',
        sids: ['REV 2'],
        ll: [-122.3, 47.6] as [number, number],
        valid_daterange: [
          ['2009-01-01', '2003-12-31'],
          ['1960-01-01', '2001-12-31']
        ]
      };
      setupHappyPath({ stations: [station] });
      const found = await new AcisService().findRecordsStation(47.6062, -122.3321);
      expect(found.porStartYear).toBe(1960);
      expect(found.porEndYear).toBe(2001);
    });

    it('should treat an all-reversed valid_daterange list as no usable period', async () => {
      const bad = {
        name: 'ALL REVERSED',
        sids: ['REV 2'],
        ll: [-122.3, 47.6] as [number, number],
        valid_daterange: [['2009-01-01', '2003-12-31']]
      };
      setupHappyPath({ stations: [bad, SEATTLE_STATION] });
      const found = await new AcisService().findRecordsStation(47.6062, -122.3321);
      expect(found.name).toBe(SEATTLE_STATION.name);
    });

    it.each([
      ['latitude over 90', [-79.4, 403.65]],
      ['latitude under -90', [-79.4, -91]],
      ['longitude over 180', [181, 43.6]],
      ['longitude under -180', [-180.5, 43.6]]
    ])('should carry no coordinates when %s', async (_label, ll) => {
      const station = {
        name: 'OUT OF RANGE',
        sids: ['OOR 2'],
        ll,
        valid_daterange: [['1950-01-01', '2020-01-01']]
      };
      setupHappyPath({ stations: [station] });
      const found = await new AcisService().findRecordsStation(47.6062, -122.3321);
      expect(found).not.toHaveProperty('latitude');
      expect(found).not.toHaveProperty('longitude');
    });

    it('should still pick a long closed station over a shorter current one', async () => {
      const closed = {
        name: 'CLOSED',
        sids: ['CLOSED 2'],
        ll: [-122.3, 47.6] as [number, number],
        valid_daterange: [['1900-01-01', '2003-12-31']]
      };
      const current = {
        name: 'CURRENT',
        sids: ['CUR 2'],
        ll: [-122.3, 47.6] as [number, number],
        valid_daterange: [['1990-01-01', '2026-08-01']]
      };
      setupHappyPath({ stations: [current, closed] });
      const found = await new AcisService().findRecordsStation(47.6062, -122.3321);
      expect(found.name).toBe('CLOSED');
      expect(found.porEndYear).toBe(2003);
    });

    it('should prefer a threaded ("thr") station id when picking the query id', async () => {
      setupHappyPath();
      const service = new AcisService();
      const station = await service.findRecordsStation(47.6062, -122.3321);

      expect(station.id).toBe('SEAthr 9');
    });

    it('should pick the station with the longest period of record among candidates', async () => {
      const shortPOR = {
        name: 'SHORT POR STATION',
        sids: ['SHORT 2'],
        ll: [-122.3, 47.6] as [number, number],
        valid_daterange: [
          ['2010-01-01', '2026-08-01'],
          ['2010-01-01', '2026-08-01']
        ] as [string, string][]
      };
      const longPOR = {
        name: 'LONG POR STATION',
        sids: ['LONG 2'],
        ll: [-122.31, 47.61] as [number, number],
        valid_daterange: [
          ['1900-01-01', '2026-08-01'],
          ['1900-01-01', '2026-08-01']
        ] as [string, string][]
      };
      setupHappyPath({ stations: [shortPOR, longPOR] });

      const service = new AcisService();
      const station = await service.findRecordsStation(47.6062, -122.3321);

      expect(station.name).toBe('LONG POR STATION');
      expect(station.porStartYear).toBe(1900);
    });

    it('should prefer the threaded station as a tiebreaker when POR length is equal', async () => {
      const plain = {
        name: 'PLAIN STATION',
        sids: ['PLAIN 2'],
        ll: [-122.3, 47.6] as [number, number],
        valid_daterange: [
          ['1945-01-01', '2026-08-01'],
          ['1945-01-01', '2026-08-01']
        ] as [string, string][]
      };
      const threaded = {
        name: 'THREADED STATION',
        sids: ['THRDthr 9'],
        ll: [-122.31, 47.61] as [number, number],
        valid_daterange: [
          ['1945-01-01', '2026-08-01'],
          ['1945-01-01', '2026-08-01']
        ] as [string, string][]
      };
      setupHappyPath({ stations: [plain, threaded] });

      const service = new AcisService();
      const station = await service.findRecordsStation(47.6062, -122.3321);

      expect(station.name).toBe('THREADED STATION');
    });

    it('should widen the bbox once and retry when the initial search is empty', async () => {
      let call = 0;
      mockPost.mockImplementation((url: string) => {
        if (url === '/StnMeta') {
          call++;
          if (call === 1) {
            return Promise.resolve({ data: { meta: [] } });
          }
          return Promise.resolve({ data: { meta: [SEATTLE_STATION] } });
        }
        return Promise.reject(new Error(`Unexpected URL: ${url}`));
      });

      const service = new AcisService();
      const station = await service.findRecordsStation(47.6062, -122.3321);

      expect(station.name).toBe(SEATTLE_STATION.name);
      expect(mockPost).toHaveBeenCalledTimes(2);

      const firstBbox = mockPost.mock.calls[0][1].bbox as string;
      const secondBbox = mockPost.mock.calls[1][1].bbox as string;
      expect(firstBbox).not.toBe(secondBbox);
      // Wider bbox: west edge of the second call should be further west.
      const firstWest = parseFloat(firstBbox.split(',')[0]);
      const secondWest = parseFloat(secondBbox.split(',')[0]);
      expect(secondWest).toBeLessThan(firstWest);
    });

    it('should throw when no station is found even after widening', async () => {
      setupHappyPath({ stations: [] });
      const service = new AcisService();

      await expect(service.findRecordsStation(40.0, -100.0)).rejects.toThrow(
        /No ACIS station/
      );
      expect(mockPost).toHaveBeenCalledTimes(2); // both extents tried
    });

    it('should send the expected StnMeta request parameters', async () => {
      setupHappyPath();
      const service = new AcisService();
      await service.findRecordsStation(47.6062, -122.3321);

      const [, body] = mockPost.mock.calls[0];
      expect(body.elems).toBe('maxt,mint');
      expect(body.meta).toBe('name,sids,ll,valid_daterange');
      expect(typeof body.bbox).toBe('string');
    });

    it('should cache station results and not re-query on a second identical call', async () => {
      setupHappyPath();
      const service = new AcisService();

      await service.findRecordsStation(47.6062, -122.3321);
      const callsAfterFirst = mockPost.mock.calls.length;
      await service.findRecordsStation(47.6062, -122.3321);

      expect(mockPost.mock.calls.length).toBe(callsAfterFirst);
    });
  });

  describe('getDailyRecords', () => {
    it('should parse the 366-slot table and return the requested-station metadata', async () => {
      setupHappyPath();
      const service = new AcisService();
      const records = await service.getDailyRecords('USW00024233 6', 'SEATTLE TACOMA AIRPORT, WA US', 1945);

      expect(records.stationName).toBe('SEATTLE TACOMA AIRPORT, WA US');
      expect(records.porStartYear).toBe(1945);
      expect(records.days).toHaveLength(366);
      expect(records.days[AUG_12_INDEX]).toEqual({
        high: { value: 96, year: 1977 },
        low: { value: 49, year: 1953 }
      });
    });

    it('should treat "M" (missing) as an absent side', async () => {
      setupHappyPath({ lowEntry: ['M', '1900-01-01'] });
      const service = new AcisService();
      const records = await service.getDailyRecords('id', 'name', 1945);

      expect(records.days[AUG_12_INDEX].high).toEqual({ value: 96, year: 1977 });
      expect(records.days[AUG_12_INDEX].low).toBeUndefined();
    });

    it('should treat "T" (trace) as an absent side for a temperature slot', async () => {
      setupHappyPath({ highEntry: ['T', '1900-01-01'] });
      const service = new AcisService();
      const records = await service.getDailyRecords('id', 'name', 1945);

      expect(records.days[AUG_12_INDEX].high).toBeUndefined();
      expect(records.days[AUG_12_INDEX].low).toEqual({ value: 49, year: 1953 });
    });

    it('should throw on a malformed response body', async () => {
      setupHappyPath({ malformed: true });
      const service = new AcisService();

      await expect(service.getDailyRecords('id', 'name', 1945)).rejects.toThrow(
        /Malformed ACIS/
      );
    });

    it('should cache records and not re-query on a second identical call', async () => {
      setupHappyPath();
      const service = new AcisService();

      await service.getDailyRecords('USW00024233 6', 'name', 1945);
      const callsAfterFirst = mockPost.mock.calls.length;
      await service.getDailyRecords('USW00024233 6', 'name', 1945);

      expect(mockPost.mock.calls.length).toBe(callsAfterFirst);
    });
  });

  describe('Error handling interceptor', () => {
    function getErrorInterceptor() {
      new AcisService();
      const lastCall = mockUse.mock.calls[mockUse.mock.calls.length - 1];
      return lastCall[1] as (error: unknown) => Promise<never>;
    }

    it('should surface a response error with its status', async () => {
      const onRejected = getErrorInterceptor();
      await expect(
        onRejected({ response: { status: 503, data: {} } })
      ).rejects.toThrow(/503/);
    });

    it('should map timeouts to a clear message', async () => {
      const onRejected = getErrorInterceptor();
      await expect(onRejected({ code: 'ETIMEDOUT' })).rejects.toThrow(/timed out/);
    });

    it('should map connection errors to a clear message', async () => {
      const onRejected = getErrorInterceptor();
      await expect(onRejected({ code: 'ENOTFOUND' })).rejects.toThrow(/Unable to connect/);
    });

    it('should fall back to a generic message for unrecognized errors', async () => {
      const onRejected = getErrorInterceptor();
      await expect(onRejected('not an object')).rejects.toThrow(/Unknown error/);
    });
  });
});

describe('getRecordsLine', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockUse.mockClear();
    // SEATTLE_STATION's data ends 2026-08-01; the clock is pinned so the open/closed period rule
    // reads it as open whatever year the suite runs in (G67).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-12T18:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should return the records line and attribution for a normal day', async () => {
    setupHappyPath();
    const service = new AcisService();

    const line = await getRecordsLine(service, 47.6062, -122.3321, 8, 12);

    expect(line).toBe(
      '**Records for Aug 12:** High 96°F (1977) · Low 49°F (1953) — records since 1945\n\n' +
      '**Records station:** SEATTLE TACOMA AIRPORT, WA US — 10.8 mi away\n\n' +
      'Records: NOAA Regional Climate Centers (ACIS)'
    );
  });

  it('should convert to metric preferences', async () => {
    setupHappyPath();
    const service = new AcisService();

    const line = await getRecordsLine(service, 47.6062, -122.3321, 8, 12, METRIC_PREFERENCES);

    // 96F -> 36C, 49F -> 9C
    expect(line).toContain('High 36°C (1977)');
    expect(line).toContain('Low 9°C (1953)');
  });

  it('should default to imperial preferences when none are given', async () => {
    setupHappyPath();
    const service = new AcisService();

    const line = await getRecordsLine(service, 47.6062, -122.3321, 8, 12);
    const lineWithExplicitPrefs = await getRecordsLine(
      service,
      47.6062,
      -122.3321,
      8,
      12,
      IMPERIAL_PREFERENCES
    );

    expect(line).toBe(lineWithExplicitPrefs);
  });

  it('should render a one-sided line when only the high is available', async () => {
    setupHappyPath({ lowEntry: ['M', '1900-01-01'] });
    const service = new AcisService();

    const line = await getRecordsLine(service, 47.6062, -122.3321, 8, 12);

    expect(line).toContain('High 96°F (1977)');
    expect(line).not.toContain('Low');
  });

  it('should render a one-sided line when only the low is available', async () => {
    setupHappyPath({ highEntry: ['M', '1900-01-01'] });
    const service = new AcisService();

    const line = await getRecordsLine(service, 47.6062, -122.3321, 8, 12);

    expect(line).toContain('Low 49°F (1953)');
    expect(line).not.toContain('High');
  });

  it('should return undefined when both sides are missing for the date', async () => {
    setupHappyPath({ highEntry: ['M', '1900-01-01'], lowEntry: ['M', '1900-01-01'] });
    const service = new AcisService();

    const line = await getRecordsLine(service, 47.6062, -122.3321, 8, 12);

    expect(line).toBeUndefined();
  });

  it('should return undefined (and not throw) when no station is found', async () => {
    setupHappyPath({ stations: [] });
    const service = new AcisService();

    const line = await getRecordsLine(service, 40.0, -100.0, 8, 12);

    expect(line).toBeUndefined();
  });

  it('should return undefined (and not throw) on a malformed StnData response', async () => {
    setupHappyPath({ malformed: true });
    const service = new AcisService();

    const line = await getRecordsLine(service, 47.6062, -122.3321, 8, 12);

    expect(line).toBeUndefined();
  });

  it('should return undefined (and not throw) on a network error', async () => {
    mockPost.mockImplementation(() => Promise.reject(new Error('network down')));
    const service = new AcisService();

    const line = await getRecordsLine(service, 47.6062, -122.3321, 8, 12);

    expect(line).toBeUndefined();
  });

  it('should serve a second identical call from cache (one ACIS round trip)', async () => {
    setupHappyPath();
    const service = new AcisService();

    await getRecordsLine(service, 47.6062, -122.3321, 8, 12);
    const callsAfterFirst = mockPost.mock.calls.length;
    const second = await getRecordsLine(service, 47.6062, -122.3321, 8, 12);

    expect(second).toBeDefined();
    expect(mockPost.mock.calls.length).toBe(callsAfterFirst);
  });
});

describe('AcisService getDailyRecords reply station check', () => {
  const SID = 'USW00014819';
  const okData = (): Record<string, unknown> => ({
    smry: [buildSmryTable(), buildSmryTable()]
  });
  const reply = (extra: Record<string, unknown>) => ({ data: { ...okData(), ...extra } });
  const run = (sid = SID) => new AcisService().getDailyRecords(sid, 'X', 1945);

  beforeEach(() => {
    mockPost.mockReset();
  });

  it('requests meta sids in the StnData body', async () => {
    mockPost.mockResolvedValue(reply({ meta: { sids: ['14819 1', 'USW00014819 6'] } }));
    await run();
    expect(mockPost.mock.calls[0][0]).toBe('/StnData');
    expect((mockPost.mock.calls[0][1] as Record<string, unknown>).meta).toBe('sids');
  });

  it('accepts a reply that lists the requested station', async () => {
    mockPost.mockResolvedValue(reply({ meta: { sids: ['14819 1', 'USW00014819 6'] } }));
    await expect(run()).resolves.toBeDefined();
  });

  it('accepts a matching id part under a different type suffix', async () => {
    mockPost.mockResolvedValue(reply({ meta: { sids: ['DCAthr 3'] } }));
    await expect(run('DCAthr 9')).resolves.toBeDefined();
  });

  it('rejects a mismatching reply with the fixed text, names no sid, and caches nothing', async () => {
    mockPost.mockResolvedValueOnce(reply({ meta: { sids: ['999999 2'] } }));
    mockPost.mockResolvedValueOnce(reply({ meta: { sids: ['USW00014819 6'] } }));
    const service = new AcisService();
    const err = await service.getDailyRecords(SID, 'X', 1945).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('ACIS station mismatch');
    expect((err as Error).message).not.toContain('14819');
    await expect(service.getDailyRecords(SID, 'X', 1945)).resolves.toBeDefined();
    expect(mockPost).toHaveBeenCalledTimes(2);
  });

  it('checks the station before the smry shape', async () => {
    mockPost.mockResolvedValue({ data: { meta: { sids: ['999999 2'] } } });
    await expect(run()).rejects.toThrow('ACIS station mismatch');
  });

  // assertReplyStation is shared; acis-reply-station.test.ts owns the shape table. 'meta empty' stays here because that table has no such row.
  it.each([
    ['meta empty', { meta: {} }]
  ])('accepts when %s', async (_name, extra) => {
    mockPost.mockResolvedValue(reply(extra));
    await expect(run()).resolves.toBeDefined();
  });
});
