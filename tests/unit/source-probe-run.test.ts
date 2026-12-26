/**
 * The rules of a whole run, with invented services and a clock that only a request or a wait moves.
 */
import { channel } from 'node:diagnostics_channel';
import { describe, expect, it } from 'vitest';
import type { ProbeServices } from '../../scripts/sources/probe/probes.js';
import type { ProbeReport } from '../../scripts/sources/probe/report.js';
import { defaultDeps, hasProbe, runProbes, selectProducts } from '../../scripts/sources/probe/run.js';
import type { ProbedProduct } from '../../scripts/sources/probe/run.js';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { SOURCE_PRODUCT_IDS } from '../../src/sources/schema.js';
import type { SourceProduct, SourceProductId } from '../../src/sources/schema.js';
import { remainingToolBudgetMs } from '../../src/utils/toolBudget.js';

const NOW = Date.UTC(2026, 11, 14, 10, 0, 0);
const ECCC = 'api.weather.gc.ca';
const NEA = 'api-open.data.gov.sg';
const PEGEL = 'www.pegelonline.wsv.de';
const OPEN_METEO = 'api.open-meteo.com';

/** A body with no daily values, so the judge refuses it. */
const NO_FORECAST = {
  latitude: 52.52,
  longitude: 13.41,
  generationtime_ms: 0,
  utc_offset_seconds: 0,
  timezone: 'GMT',
  timezone_abbreviation: 'GMT',
  elevation: 0,
};

function productOf(id: SourceProductId): ProbedProduct {
  const product = SOURCE_REGISTRY.products.find(candidate => candidate.id === id);
  if (product === undefined || !hasProbe(product)) throw new Error(`no probe for ${id}`);
  return product;
}

interface Script {
  /** How long each request takes. */
  readonly takesMs?: (host: string) => number;
  /** Null is a request that times out. */
  readonly status?: (host: string) => number | null;
  readonly services?: Partial<ProbeServices>;
  /** Where the request at `index` really goes. */
  readonly sentTo?: (host: string, index: number) => string;
  /** What a wait of `ms` does to the clock. */
  readonly waited?: (ms: number) => number;
}

interface Played {
  readonly report: ProbeReport;
  /** Each request, with the clock at its start. */
  readonly asks: (readonly [host: string, startedMs: number])[];
  readonly waits: number[];
  /** What was left of the probe's time at each request. */
  readonly budgets: (number | undefined)[];
}

async function play(ids: readonly (SourceProductId | ProbedProduct)[], script: Script = {}): Promise<Played> {
  let clock = 0;
  const asks: [string, number][] = [];
  const waits: number[] = [];
  const budgets: (number | undefined)[] = [];

  /** Publishes what Node publishes for a request, and sends nothing. */
  const ask = async <T>(expected: string, answer: T): Promise<T> => {
    const host = script.sentTo?.(expected, asks.length) ?? expected;
    asks.push([host, clock]);
    budgets.push(remainingToolBudgetMs());
    const request = { host, protocol: 'https:', socket: { encrypted: true } };
    channel('http.client.request.start').publish({ request });
    clock += script.takesMs?.(host) ?? 500;
    const statusCode = script.status === undefined ? 200 : script.status(host);
    if (statusCode === null) throw new Error('PEGELONLINE request timed out');
    channel('http.client.response.finish').publish({ request, response: { statusCode, statusMessage: '', headers: {} } });
    return answer;
  };
  const nea = () => ask(NEA, { observedAtMs: NOW, stations: [] });

  const report = await runProbes(
    ids.map(id => (typeof id === 'string' ? productOf(id) : id)),
    'a'.repeat(40),
    {
      now: () => NOW + clock,
      monotonicNow: () => clock,
      wait: async ms => {
        waits.push(ms);
        clock += script.waited?.(ms) ?? ms;
      },
      services: {
        swob: () => ({ getReadingsNear: () => ask(ECCC, []) }),
        nea: () => ({ getWbgt: nea, getRainfall: nea, getTemperature: nea, getHumidity: nea }),
        pegel: () => ({ getStationsNear: () => ask(PEGEL, []) }),
        openMeteo: () => ({ getForecast: () => ask(OPEN_METEO, NO_FORECAST) }),
        cap: () => ({ getIndex: () => ask('ssl.smn.gob.ar', { entries: [], trimmed: false, dropped: 0 }) }),
        nve: () => ({ getRegions: () => ask('api01.nve.no', { regions: [], whole: false, trimmed: false }) }),
        landslide: () => ({ getFeed: () => ask('api01.nve.no', { items: [], overLimit: [] }) }),
        ...script.services,
      },
    }
  );
  return { report, asks, waits, budgets };
}

const reasonsOf = ({ report }: Played): unknown[] => report.results.map(({ product, reason }) => [product, reason]);

describe('spacing', () => {
  it('leaves 2 s between two starts on one host, and nothing between two hosts', async () => {
    const { asks, waits } = await play(['eccc-swob', 'pegelonline', 'nea-wbgt', 'open-meteo-forecast', 'nea-rain']);
    expect(asks).toEqual([
      [ECCC, 0],
      [ECCC, 2_000],
      [ECCC, 4_000],
      [PEGEL, 4_500],
      [NEA, 5_000],
      [OPEN_METEO, 5_500],
      [NEA, 7_000],
    ]);
    expect(waits).toEqual([1_500, 1_500, 1_000]);
  });

  it.each([
    [1_999, [1]],
    [2_000, []],
    [3_000, []],
  ])('after a request of %i ms it waits %j', async (tookMs, expected) => {
    const { waits } = await play(['nea-wbgt', 'nea-rain'], { takesMs: () => tookMs });
    expect(waits).toEqual(expected);
  });

  it('waits again when a timer fires early', async () => {
    const { asks, waits } = await play(['nea-wbgt', 'nea-rain'], { waited: ms => (ms > 1 ? ms - 1 : ms) });
    expect(waits).toEqual([1_500, 1]);
    expect(asks).toEqual([[NEA, 0], [NEA, 2_000]]);
  });

  it('does not spin when a wait does not move the clock', async () => {
    const { asks, waits } = await play(['nea-wbgt', 'nea-rain'], { waited: () => 0 });
    expect(waits).toEqual([1_500]);
    expect(asks).toEqual([[NEA, 0], [NEA, 500]]);
  });
});

it('each probe has 20 s of its own, and the spacing waits use it', async () => {
  const { budgets } = await play(['eccc-swob', 'pegelonline']);
  expect(budgets).toEqual([20_000, 18_000, 16_000, 20_000]);
});

describe('the run limit', () => {
  it.each([
    [179_999, 'unusable-body', 2],
    [180_000, 'run-limit', 1],
  ])('at %i ms the next probe gives %s', async (tookMs, reason, requests) => {
    const played = await play(['pegelonline', 'open-meteo-forecast'], { takesMs: () => tookMs });
    expect(reasonsOf(played)).toEqual([
      ['pegelonline', 'no-usable-reading'],
      ['open-meteo-forecast', reason],
    ]);
    expect(played.asks).toHaveLength(requests);
  });

  it('every later product has a result, with no request', async () => {
    const { report } = await play(['pegelonline', 'eccc-swob', 'nea-wbgt'], { takesMs: () => 200_000 });
    expect(report.results.slice(1)).toEqual(
      (['eccc-swob', 'nea-wbgt'] as const).map(id => ({
        product: id,
        probe: productOf(id).probe.id,
        probeVersion: 1,
        scope: id === 'eccc-swob' ? 'sample' : 'file',
        outcome: 'unverified',
        reason: 'run-limit',
        httpStatus: null,
        retryAfterSeconds: null,
        dataAgeMinutes: null,
        sample: null,
        requests: 0,
        elapsedMs: 0,
        checkedAt: '2026-12-14T10:03:20.000Z',
      }))
    );
  });
});

describe('a 429', () => {
  const script: Script = { status: host => (host === NEA ? 429 : 200) };
  const products = ['nea-wbgt', 'pegelonline', 'nea-rain', 'nea-humidity'] as const;

  it('stops the later products on its host, and no other', async () => {
    const played = await play(products, script);
    expect(reasonsOf(played)).toEqual([
      ['nea-wbgt', 'rate-limited'],
      ['pegelonline', 'no-usable-reading'],
      ['nea-rain', 'host-rate-limited'],
      ['nea-humidity', 'host-rate-limited'],
    ]);
    expect(played.report.results[2]).toMatchObject({ outcome: 'unverified', httpStatus: null, requests: 0 });
    expect(played.asks).toEqual([[NEA, 0], [PEGEL, 500]]);
  });

  it('stops the host that sent it, when the request went to another host', async () => {
    const played = await play(['nea-wbgt', 'nea-rain', 'pegelonline'], {
      status: host => (host === PEGEL ? 429 : 200),
      sentTo: (host, index) => (index === 0 ? PEGEL : host),
    });
    expect(played.asks.map(([host]) => host)).toEqual([PEGEL, NEA]);
    expect(reasonsOf(played)).toEqual([
      ['nea-wbgt', 'rate-limited'],
      ['nea-rain', 'no-usable-reading'],
      ['pegelonline', 'host-rate-limited'],
    ]);
  });

  it('from another host still ends the sample', async () => {
    const played = await play(['eccc-swob'], { status: () => 429, sentTo: () => PEGEL });
    expect(played.asks).toHaveLength(1);
  });

  it('is forgotten in the next run', async () => {
    await play(products, script);
    expect((await play(products, script)).asks).toEqual([[NEA, 0], [PEGEL, 500]]);
  });
});

describe('a fault in our own code', () => {
  it('is one internal-error result, and the run goes on', async () => {
    const argentina = productOf('smn-argentina-cap');
    const noFeed = { ...argentina, channel: { ...argentina.channel, feedCode: undefined } };
    const played = await play([noFeed, 'pegelonline', 'open-meteo-forecast'], {
      services: {
        pegel: () => {
          throw new Error('boom');
        },
      },
    });
    expect(reasonsOf(played)).toEqual([
      ['smn-argentina-cap', 'internal-error'],
      ['pegelonline', 'internal-error'],
      ['open-meteo-forecast', 'unusable-body'],
    ]);
  });

  it('stays a fault when no host answered', async () => {
    const played = await play(['nea-wbgt', 'pegelonline'], {
      status: () => null,
      services: { nea: () => ({}) as ReturnType<ProbeServices['nea']> },
    });
    expect(reasonsOf(played)).toEqual([
      ['nea-wbgt', 'internal-error'],
      ['pegelonline', 'no-host-answered'],
    ]);
  });
});

it('the report has its version, the commit, the start and the length', async () => {
  const { report } = await play(['pegelonline'], { takesMs: () => 1_234.6 });
  expect(report).toMatchObject({
    reportVersion: 1,
    revision: 'a'.repeat(40),
    startedAt: '2026-12-14T10:00:00.000Z',
    elapsedMs: 1_235,
  });
});

it('the real wait lasts as long as asked, on the real clock', async () => {
  const before = defaultDeps.monotonicNow();
  await defaultDeps.wait(30);
  // This shows that the wait is real: a wait that returns at once measures about 0. It asks for
  // less than 30, because a timer can fire early.
  expect(defaultDeps.monotonicNow() - before).toBeGreaterThanOrEqual(20);
  expect(Math.abs(defaultDeps.now() - Date.now())).toBeLessThan(1_000);
});

describe('selectProducts', () => {
  const select = (ids: readonly string[], changes: Partial<Record<SourceProductId, Partial<SourceProduct>>> = {}) => {
    const products = SOURCE_REGISTRY.products.map(product => ({ ...product, ...changes[product.id] }));
    const selection = selectProducts(ids, { products });
    return 'error' in selection ? selection.error : selection.products.map(product => product.id);
  };
  const inState = (state: 'held' | 'retired'): Partial<SourceProduct> => ({
    approval: { ...productOf('nea-rain').approval, state },
  });
  const approvedIds = SOURCE_REGISTRY.products.map(product => product.id);

  it('no ID gives every approved product, in registry order', () => {
    expect([...approvedIds].sort()).toEqual([...SOURCE_PRODUCT_IDS].sort());
    expect(select([])).toEqual(approvedIds);
    expect(select([], { 'nea-rain': inState('held') })).toEqual(approvedIds.filter(id => id !== 'nea-rain'));
  });

  it('keeps registry order, resolves an alias and drops a repeat', () => {
    const changes = { pegelonline: { aliases: ['old-pegel'] } };
    expect(select(['old-pegel', 'eccc-swob', 'pegelonline', 'eccc-swob'], changes)).toEqual(['eccc-swob', 'pegelonline']);
  });

  it.each(['held', 'retired'] as const)('refuses a %s product by name, also by its alias', state => {
    const changes = { 'nea-rain': { ...inState(state), aliases: ['old-rain'] } };
    const expected = `Product nea-rain is ${state}. Only an approved product is checked.`;
    expect(select(['nea-rain'], changes)).toBe(expected);
    expect(select(['eccc-swob', 'old-rain'], changes)).toBe(expected);
  });

  it.each([[[]], [['nea-rain']]])('refuses an exempt product by name, for %j', ids => {
    const changes = { 'nea-rain': { probe: { exempt: 'no fixed input' } } };
    expect(select(ids, changes)).toBe('Product nea-rain has no probe, so it cannot be checked.');
  });

  it.each(['nope', 'constructor', '__proto__', 'NEA-RAIN'])('names the unknown product %s', id => {
    expect(select([id])).toBe(`Unknown product "${id}". Approved products: ${approvedIds.join(', ')}`);
  });

  it.each(['\u001b[2J', '\u009b2J', 'a\nb', 'nea-rain\n', '‮nope', 'x'.repeat(61)])(
    'does not repeat the unsafe text %j',
    id => {
      expect(select([id])).toBe(`Unknown product. Approved products: ${approvedIds.join(', ')}`);
    }
  );
});
