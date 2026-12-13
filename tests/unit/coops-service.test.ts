import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({ get: (...args: unknown[]) => mockGet(...args) }))
  }
}));

import { CoopsService } from '../../src/services/coops.js';
import { logger } from '../../src/utils/logger.js';
import { COOPS_INDEX_MAX_ROWS, PREDICTIONS_MAX } from '../../src/utils/tides.js';

/** Live captures, 2026-11-29 (indexes trimmed to a few dozen verbatim rows). */
function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
}
const TIDE_INDEX = fixture('coops-stations-tidepredictions.json');
const WL_INDEX = fixture('coops-stations-waterlevels.json');
const BOSTON_PRED = fixture('coops-predictions-boston-hilo.json');
const BOSTON_WL = fixture('coops-water-level-boston-mllw.json');
const BUFFALO_LWD = fixture('coops-water-level-buffalo-lwd.json');
/** Both measured as HTTP 400, content-type application/json. */
const BUFFALO_MLLW_REFUSAL = fixture('coops-error-buffalo-mllw.json');
const CARROLLTON_MLLW_REFUSAL = fixture('coops-error-carrollton-mllw.json');

const NO_DATA = { error: { message: 'No data was found. This product may not be offered at this station at the requested time.' } };

/** 2026-11-29 05:37 UTC; the predictions window starts at 05:00. */
const NOW = Date.UTC(2026, 10, 29, 5, 37);

function axiosErr(code: string | undefined, opts: { status?: number; message?: string; data?: unknown } = {}) {
  return Object.assign(
    new Error(opts.message ?? 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter?station=8443970 axios text'),
    {
      code,
      response:
        opts.status === undefined ? undefined : { status: opts.status, data: 'data' in opts ? opts.data : 'body-text' }
    }
  );
}

function sizes(s: CoopsService): { index: number; data: number } {
  const c = s as unknown as {
    indexCache: { getStats(): { size: number } };
    dataCache: { getStats(): { size: number } };
  };
  return { index: c.indexCache.getStats().size, data: c.dataCache.getStats().size };
}

function warnCalls(): unknown[][] {
  return (logger.warn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
}

function lastParams(): Record<string, string> {
  const call = mockGet.mock.calls[mockGet.mock.calls.length - 1] as [string, { params: Record<string, string> }];
  return call[1].params;
}

beforeEach(() => {
  mockGet.mockReset();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('CoopsService station indexes', () => {
  it('requests each index by type and caches the parsed rows (identity only)', async () => {
    mockGet.mockImplementation((_p: string, cfg: { params: { type: string } }) =>
      Promise.resolve({ status: 200, data: cfg.params.type === 'waterlevels' ? WL_INDEX : TIDE_INDEX })
    );
    const s = new CoopsService();
    const tide = await s.getTideStations();
    const wl = await s.getWaterLevelStations();
    expect(await s.getTideStations()).toBe(tide);
    expect(await s.getWaterLevelStations()).toBe(wl);
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(mockGet.mock.calls.map((c) => [c[0], (c[1] as { params: unknown }).params])).toEqual([
      ['/mdapi/prod/webapi/stations.json', { type: 'tidepredictions' }],
      ['/mdapi/prod/webapi/stations.json', { type: 'waterlevels' }]
    ]);
    expect(tide.trimmed).toBe(false);
    expect(tide.stations).toHaveLength(30);
    expect(tide.stations.find((r) => r.id === '8443970')).toEqual({
      id: '8443970',
      name: 'BOSTON',
      lat: 42.35388888888889,
      lng: -71.05027777777778,
      greatlakes: false,
      type: 'R'
    });
    expect(wl.stations.find((r) => r.id === '9063020')).toMatchObject({ name: 'Buffalo', greatlakes: true });
    // G7: no reading, no URL, nothing but identity.
    expect(Object.keys(wl.stations[0]).sort()).toEqual(['greatlakes', 'id', 'lat', 'lng', 'name']);
  });

  it('G185: a cold concurrent pair of index reads makes one upstream call', async () => {
    let resolve!: (v: unknown) => void;
    mockGet.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const s = new CoopsService();
    const a = s.getWaterLevelStations();
    const b = s.getWaterLevelStations();
    resolve({ status: 200, data: WL_INDEX });
    const [x, y] = await Promise.all([a, b]);
    expect(x).toBe(y);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('releases the in-flight slot after a failure, so the next call goes upstream', async () => {
    mockGet.mockRejectedValueOnce(axiosErr('ECONNREFUSED')).mockResolvedValueOnce({ status: 200, data: TIDE_INDEX });
    const s = new CoopsService();
    await expect(s.getTideStations()).rejects.toThrow(/^Unable to connect to CO-OPS$/);
    await expect(s.getTideStations()).resolves.toMatchObject({ trimmed: false });
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['empty string (G111)', ''],
    ['null', null],
    ['HTML string', '<html><body>maintenance</body></html>'],
    ['empty object', {}],
    ['stations not an array', { count: 0, stations: '' }]
  ])('refuses a %s index body and does not cache it (G4)', async (_n, data) => {
    mockGet.mockResolvedValue({ status: 200, data });
    const s = new CoopsService();
    await expect(s.getTideStations()).rejects.toThrow(/^CO-OPS station index was not in the expected shape$/);
    expect(sizes(s).index).toBe(0);
    await expect(s.getTideStations()).rejects.toThrow();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('an empty stations array is refused, logged and not cached', async () => {
    // Rewritten on purpose by plan-coops-index-hygiene (T2): an empty list is a failure, not "no station nearby".
    mockGet.mockResolvedValue({ status: 200, data: { count: 0, stations: [] } });
    const s = new CoopsService();
    await expect(s.getTideStations()).rejects.toThrow(/^CO-OPS station index was not in the expected shape$/);
    expect(logger.warn).toHaveBeenCalledWith('CO-OPS station index refused', { service: 'CO-OPS', reason: 'empty' });
    expect(sizes(s).index).toBe(0);
    await expect(s.getTideStations()).rejects.toThrow();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('R1: a trimmed index logs a securityEvent warn, returns trimmed: true, and is not cached (G8)', async () => {
    const row = { id: '8443970', name: 'Boston', lat: 42.35, lng: -71.05 };
    const big = { stations: Array.from({ length: COOPS_INDEX_MAX_ROWS + 1 }, () => row) };
    mockGet.mockResolvedValue({ status: 200, data: big });
    const s = new CoopsService();
    const index = await s.getWaterLevelStations();
    expect(index.trimmed).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith('CO-OPS station index trimmed to the row cap', {
      service: 'CO-OPS',
      maxRows: COOPS_INDEX_MAX_ROWS,
      securityEvent: true
    });
    expect(sizes(s).index).toBe(0);
    await s.getWaterLevelStations();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('an untrimmed index logs nothing', async () => {
    mockGet.mockResolvedValue({ status: 200, data: TIDE_INDEX });
    await new CoopsService().getTideStations();
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('CoopsService transport failures', () => {
  it.each([
    ['oversize', axiosErr('ERR_BAD_RESPONSE', { message: 'maxContentLength size of 16777216 exceeded' }), 'CO-OPS response too large'],
    ['3xx', axiosErr('ERR_BAD_REQUEST', { status: 302 }), 'CO-OPS redirected'],
    ['403', axiosErr('ERR_BAD_REQUEST', { status: 403 }), 'CO-OPS throttled'],
    ['403 carrying an error envelope', axiosErr('ERR_BAD_REQUEST', { status: 403, data: NO_DATA }), 'CO-OPS throttled'],
    ['429 carrying an error envelope', axiosErr('ERR_BAD_REQUEST', { status: 429, data: NO_DATA }), 'CO-OPS is not available'],
    ['500', axiosErr('ERR_BAD_RESPONSE', { status: 500 }), 'CO-OPS is not available'],
    ['500 carrying an error envelope', axiosErr('ERR_BAD_RESPONSE', { status: 500, data: NO_DATA }), 'CO-OPS is not available'],
    ['400 without an envelope', axiosErr('ERR_BAD_REQUEST', { status: 400, data: '<html>bad</html>' }), 'CO-OPS is not available'],
    ['400 with an empty body', axiosErr('ERR_BAD_REQUEST', { status: 400, data: '' }), 'CO-OPS is not available'],
    ['ECONNABORTED', axiosErr('ECONNABORTED'), 'CO-OPS request timed out'],
    ['ETIMEDOUT', axiosErr('ETIMEDOUT'), 'CO-OPS request timed out'],
    ['ERR_CANCELED', axiosErr('ERR_CANCELED'), 'CO-OPS request timed out'],
    ['ECONNREFUSED', axiosErr('ECONNREFUSED'), 'Unable to connect to CO-OPS'],
    ['EHOSTUNREACH', axiosErr('EHOSTUNREACH'), 'Unable to connect to CO-OPS'],
    ['unknown', axiosErr('EWHATEVER'), 'CO-OPS is not available'],
    ['non-object rejection', 'boom', 'CO-OPS is not available']
  ])('maps %s to a fixed text with one request, no cache and no leak', async (_n, err, text) => {
    mockGet.mockRejectedValue(err);
    const s = new CoopsService();
    for (const call of [
      () => s.getTidePredictions('8443970', NOW),
      () => s.getLatestWaterLevel('8443970', 'MLLW'),
      () => s.getTideStations()
    ]) {
      mockGet.mockClear();
      const failure = await call().then(
        () => undefined,
        (e: unknown) => e
      );
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe(text);
      expect(mockGet).toHaveBeenCalledTimes(1);
    }
    expect(sizes(s)).toEqual({ index: 0, data: 0 });
    const logged = JSON.stringify([warnCalls(), (logger.error as unknown as { mock: { calls: unknown[] } }).mock.calls]);
    expect(logged).not.toContain('tidesandcurrents');
    expect(logged).not.toContain('8443970');
    expect(logged).not.toContain('axios text');
    expect(logged).not.toContain('body-text');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('logs service, status and code only, through logger.warn', async () => {
    mockGet.mockRejectedValue(axiosErr('ERR_BAD_RESPONSE', { status: 503 }));
    await expect(new CoopsService().getLatestWaterLevel('8443970', 'MLLW')).rejects.toThrow();
    expect(logger.warn).toHaveBeenCalledWith('CO-OPS request failed', {
      service: 'CO-OPS',
      status: 503,
      code: 'ERR_BAD_RESPONSE'
    });
  });
});

describe('CoopsService tide predictions', () => {
  it('sends the GD5 window and caches the parsed predictions', async () => {
    mockGet.mockResolvedValue({ status: 200, data: BOSTON_PRED });
    const s = new CoopsService();
    const outcome = await s.getTidePredictions('8443970', NOW);
    expect(mockGet.mock.calls[0][0]).toBe('/api/prod/datagetter');
    expect(lastParams()).toEqual({
      product: 'predictions',
      interval: 'hilo',
      begin_date: '20261129 05:00',
      range: '49', // one hour past the 48 h window: begin_date is floored (codex-M1)
      station: '8443970',
      datum: 'MLLW',
      units: 'english',
      time_zone: 'gmt',
      format: 'json',
      application: 'weather-mcp'
    });
    expect(outcome.kind).toBe('data');
    if (outcome.kind !== 'data' || outcome.product !== 'predictions') throw new Error('expected predictions');
    // G47: the positive control beside the no-data row below.
    expect(outcome.predictions).toHaveLength(8);
    expect(outcome.predictions[0]).toEqual({ timeMs: Date.UTC(2026, 10, 29, 7, 26), feet: 9.64, kind: 'H' });

    expect(await s.getTidePredictions('8443970', NOW + 10 * 60 * 1000)).toBe(outcome);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('keys the window by the UTC hour: the next hour goes upstream again', async () => {
    mockGet.mockResolvedValue({ status: 200, data: BOSTON_PRED });
    const s = new CoopsService();
    await s.getTidePredictions('8443970', Date.UTC(2026, 10, 29, 5, 59));
    await s.getTidePredictions('8443970', Date.UTC(2026, 10, 29, 6, 0));
    expect(mockGet).toHaveBeenCalledTimes(2);
    expect(lastParams().begin_date).toBe('20261129 06:00');
  });

  it('pads the begin hour across a month and year boundary', async () => {
    mockGet.mockResolvedValue({ status: 200, data: BOSTON_PRED });
    await new CoopsService().getTidePredictions('8443970', Date.UTC(2027, 0, 3, 9, 15));
    expect(lastParams().begin_date).toBe('20270103 09:00');
  });

  it('a 200 "No Predictions data was found" is no-data and is cached', async () => {
    mockGet.mockResolvedValue({ status: 200, data: { error: { message: 'No Predictions data was found. Please make sure the Datum input is valid.' } } });
    const s = new CoopsService();
    await expect(s.getTidePredictions('8443970', NOW)).resolves.toEqual({ kind: 'no-data' });
    await expect(s.getTidePredictions('8443970', NOW)).resolves.toEqual({ kind: 'no-data' });
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('R1: an over-cap predictions array logs a securityEvent warn, throws and is not cached', async () => {
    const entry = { t: '2026-11-29 07:26', v: '9.64', type: 'H' };
    mockGet.mockResolvedValue({ status: 200, data: { predictions: Array.from({ length: PREDICTIONS_MAX + 1 }, () => entry) } });
    const s = new CoopsService();
    await expect(s.getTidePredictions('8443970', NOW)).rejects.toThrow(/^CO-OPS answer was not in the expected shape$/);
    expect(logger.warn).toHaveBeenCalledWith('CO-OPS data array exceeds the entry cap', {
      service: 'CO-OPS',
      maxEntries: PREDICTIONS_MAX,
      securityEvent: true
    });
    expect(sizes(s).data).toBe(0);
  });

  it('an over-cap predictions array logs the literal 200', async () => {
    const entry = { t: '2026-11-29 07:26', v: '9.64', type: 'H' };
    mockGet.mockResolvedValue({ status: 200, data: { predictions: Array.from({ length: 201 }, () => entry) } });
    await expect(new CoopsService().getTidePredictions('8443970', NOW)).rejects.toThrow();
    expect(logger.warn).toHaveBeenCalledWith('CO-OPS data array exceeds the entry cap', {
      service: 'CO-OPS',
      maxEntries: 200,
      securityEvent: true
    });
  });

  it('a predictions array at the cap is data and logs nothing', async () => {
    const entry = { t: '2026-11-29 07:26', v: '9.64', type: 'H' };
    mockGet.mockResolvedValue({ status: 200, data: { predictions: Array.from({ length: PREDICTIONS_MAX }, () => entry) } });
    await expect(new CoopsService().getTidePredictions('8443970', NOW)).resolves.toMatchObject({ kind: 'data' });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('dedupes concurrent same-window pulls', async () => {
    let resolve!: (v: unknown) => void;
    mockGet.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const s = new CoopsService();
    const a = s.getTidePredictions('8443970', NOW);
    const b = s.getTidePredictions('8443970', NOW);
    resolve({ status: 200, data: BOSTON_PRED });
    await Promise.all([a, b]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});

describe('CoopsService latest water level', () => {
  it('requests date=latest at MLLW and caches the reading', async () => {
    mockGet.mockResolvedValue({ status: 200, data: BOSTON_WL });
    const s = new CoopsService();
    const outcome = await s.getLatestWaterLevel('8443970', 'MLLW');
    expect(lastParams()).toEqual({
      product: 'water_level',
      date: 'latest',
      station: '8443970',
      datum: 'MLLW',
      units: 'english',
      time_zone: 'gmt',
      format: 'json',
      application: 'weather-mcp'
    });
    expect(outcome).toEqual({
      kind: 'data',
      product: 'water_level',
      readings: [{ timeMs: Date.UTC(2026, 10, 29, 5, 18), feet: 7.774, quality: 'p' }]
    });
    expect(await s.getLatestWaterLevel('8443970', 'MLLW')).toBe(outcome);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('a 2001-row water-level answer throws the shape text, is not cached and logs maxEntries 2000', async () => {
    const row = { t: '2026-11-29 05:18', v: '7.774', q: 'p' };
    mockGet.mockResolvedValue({ status: 200, data: { data: Array.from({ length: 2001 }, () => row) } });
    const s = new CoopsService();
    await expect(s.getLatestWaterLevel('8443970', 'MLLW')).rejects.toThrow(/^CO-OPS answer was not in the expected shape$/);
    expect(sizes(s).data).toBe(0);
    expect(logger.warn).toHaveBeenCalledWith('CO-OPS data array exceeds the entry cap', {
      service: 'CO-OPS',
      maxEntries: 2000,
      securityEvent: true
    });
  });

  it('a 2000-row water-level answer is data, is cached and logs nothing', async () => {
    const startMs = Date.UTC(2026, 10, 20, 0, 0);
    const lastMs = startMs + 1999 * 6 * 60000;
    const stamp = (ms: number): string => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
    const rows = Array.from({ length: 2000 }, (_, i) => ({
      t: stamp(startMs + i * 6 * 60000),
      v: i === 1999 ? '9.123' : '2.000',
      q: 'p'
    }));
    mockGet.mockResolvedValue({ status: 200, data: { data: rows } });
    const s = new CoopsService();
    // The second call is answered from the cache: the newest row must survive both ways.
    for (let call = 0; call < 2; call++) {
      const outcome = await s.getLatestWaterLevel('8443970', 'MLLW');
      if (outcome.kind !== 'data' || outcome.product !== 'water_level') throw new Error(`unexpected ${outcome.kind}`);
      expect(outcome.readings).toHaveLength(2000);
      expect(outcome.readings.at(-1)).toEqual({ timeMs: lastMs, feet: 9.123, quality: 'p' });
    }
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(sizes(s).data).toBe(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('sends datum=LWD when asked, under its own key', async () => {
    mockGet.mockResolvedValue({ status: 200, data: BUFFALO_LWD });
    const s = new CoopsService();
    const outcome = await s.getLatestWaterLevel('9063020', 'LWD');
    expect(lastParams()).toMatchObject({ station: '9063020', datum: 'LWD', product: 'water_level' });
    expect(outcome).toMatchObject({ kind: 'data', readings: [{ feet: 2.575 }] });
    await s.getLatestWaterLevel('9063020', 'MLLW');
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['Buffalo at MLLW (no MLLW)', BUFFALO_MLLW_REFUSAL],
    ['Carrollton at MLLW (MSL/NAVD only)', CARROLLTON_MLLW_REFUSAL]
  ])('3a: a measured HTTP 400 datum refusal, %s, is datum-unavailable, cached, unlogged', async (_n, body) => {
    mockGet.mockRejectedValue(axiosErr('ERR_BAD_REQUEST', { status: 400, data: body }));
    const s = new CoopsService();
    await expect(s.getLatestWaterLevel('9063020', 'MLLW')).resolves.toEqual({ kind: 'datum-unavailable' });
    await expect(s.getLatestWaterLevel('9063020', 'MLLW')).resolves.toEqual({ kind: 'datum-unavailable' });
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('3a: a plain-text 400 naming the datum is datum-unavailable', async () => {
    mockGet.mockRejectedValue(axiosErr('ERR_BAD_REQUEST', { status: 400, data: 'There is no MLLW for the station: 9063020' }));
    await expect(new CoopsService().getLatestWaterLevel('9063020', 'MLLW')).resolves.toEqual({ kind: 'datum-unavailable' });
  });

  it('3a: a 400 envelope with any other message is an error: thrown, not cached', async () => {
    mockGet.mockRejectedValue(axiosErr('ERR_BAD_REQUEST', { status: 400, data: { error: { message: 'Wrong Station ID' } } }));
    const s = new CoopsService();
    await expect(s.getLatestWaterLevel('9999999', 'MLLW')).rejects.toThrow(/^CO-OPS answered with an error$/);
    expect(sizes(s).data).toBe(0);
    const logged = JSON.stringify(warnCalls());
    expect(logged).not.toContain('Wrong Station');
    expect(logged).not.toContain('9999999');
  });

  it('a 200 carrying an error object and a data array is never data', async () => {
    mockGet.mockResolvedValue({ status: 200, data: { ...(BOSTON_WL as object), error: { message: 'Something else' } } });
    await expect(new CoopsService().getLatestWaterLevel('8443970', 'MLLW')).rejects.toThrow(/^CO-OPS answered with an error$/);
  });

  it('a 200 "No data was found" is no-data and is cached', async () => {
    mockGet.mockResolvedValue({ status: 200, data: NO_DATA });
    const s = new CoopsService();
    await expect(s.getLatestWaterLevel('8443970', 'MLLW')).resolves.toEqual({ kind: 'no-data' });
    expect(sizes(s).data).toBe(1);
  });

  it.each([
    ["'' (G111)", ''],
    ['null', null],
    ['HTML', '<html>maintenance</html>'],
    ['{}', {}],
    ['data not an array', { metadata: {}, data: '' }],
    ['every entry unusable', { data: [{ t: 'yesterday', v: 'x' }] }]
  ])('a 200 %s throws a fixed text and is not cached', async (_n, data) => {
    mockGet.mockResolvedValue({ status: 200, data });
    const s = new CoopsService();
    await expect(s.getLatestWaterLevel('8443970', 'MLLW')).rejects.toThrow(/^CO-OPS answer was not in the expected shape$/);
    expect(sizes(s).data).toBe(0);
    await expect(s.getLatestWaterLevel('8443970', 'MLLW')).rejects.toThrow();
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it.each(['', '84439 70', '../stations', '8443970&datum=STND', 'x'.repeat(17)])(
    'never sends a malformed station id (%j)',
    async (id) => {
      await expect(new CoopsService().getLatestWaterLevel(id, 'MLLW')).rejects.toThrow(/^CO-OPS station id is not valid$/);
      await expect(new CoopsService().getTidePredictions(id, NOW)).rejects.toThrow(/^CO-OPS station id is not valid$/);
      expect(mockGet).not.toHaveBeenCalled();
    }
  );
});

describe('CoopsService with CACHE_ENABLED=false (G169)', () => {
  it('retains nothing, so a second call goes upstream, but still dedupes in flight', async () => {
    vi.stubEnv('CACHE_ENABLED', 'false');
    vi.resetModules();
    const { CoopsService: Fresh } = await import('../../src/services/coops.js');
    mockGet.mockImplementation((_p: string, cfg: { params: Record<string, string> }) =>
      Promise.resolve({
        status: 200,
        data: cfg.params.type ? TIDE_INDEX : cfg.params.product === 'predictions' ? BOSTON_PRED : BOSTON_WL
      })
    );
    const s = new Fresh();
    await s.getTideStations();
    await s.getTideStations();
    await s.getTidePredictions('8443970', NOW);
    await s.getTidePredictions('8443970', NOW);
    await s.getLatestWaterLevel('8443970', 'MLLW');
    await s.getLatestWaterLevel('8443970', 'MLLW');
    expect(mockGet).toHaveBeenCalledTimes(6);
    expect(sizes(s as unknown as CoopsService)).toEqual({ index: 0, data: 0 });

    mockGet.mockClear();
    await Promise.all([s.getWaterLevelStations(), s.getWaterLevelStations()]);
    await Promise.all([s.getLatestWaterLevel('8443970', 'MLLW'), s.getLatestWaterLevel('8443970', 'MLLW')]);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});
