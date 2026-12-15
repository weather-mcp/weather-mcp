import { describe, it, expect, vi, afterEach } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import {
  ROUTE_POINTS,
  parseRoutesArguments,
  routeRows,
  routesOutput,
  type RouteRow,
} from '../../scripts/sources/routes/report.js';
import { measureSelector, syntheticScale } from '../../scripts/sources/routes/scale.js';
import { selectRoutes, type RoutableProduct } from '../../src/sources/routing.js';

vi.mock('../../src/sources/routing.js', async importOriginal => {
  const real = await importOriginal<typeof import('../../src/sources/routing.js')>();
  return { ...real, selectRoutes: vi.fn(real.selectRoutes) };
});

const TIMING = { coldMs: 1.5, warmMs: 0.25 };

const ROWS: readonly RouteRow[] = [
  { point: 'Banff', product: 'eccc-swob', noCountry: 'needs-country', knownCountry: 'eligible' },
  { point: 'Banff', product: 'open-meteo-forecast', noCountry: 'global', knownCountry: 'global' },
  { point: 'Sea', product: 'eccc-swob', noCountry: 'outside-filter', knownCountry: null },
];

describe('routesOutput', () => {
  it('prints the whole text for three invented rows and a fixed timing', () => {
    expect(routesOutput(ROWS, TIMING)).toBe(
      [
        'Weather source routes',
        'The server does not use these decisions.',
        'A decision says whether a request would start. It does not say that a source covers the point.',
        'Warnings are not listed, because get_alerts resolves the country first.',
        '',
        'Decisions by point and product',
        '  point  product              no country      known country',
        '  Banff  eccc-swob            needs-country   eligible',
        '  Banff  open-meteo-forecast  global          global',
        '  Sea    eccc-swob            outside-filter  -',
        '',
        'Totals, no country',
        '  global          1',
        '  outside-filter  1',
        '  other-country   0',
        '  needs-country   1',
        '  eligible        0',
        '',
        'Totals, known country',
        '  global          1',
        '  outside-filter  0',
        '  other-country   0',
        '  needs-country   0',
        '  eligible        1',
        '',
        'Selector time for 1000 synthetic products: cold 1.500 ms, warm (median of 100) 0.250 ms',
        '',
      ].join('\n')
    );
  });

  it('counts a dash as nothing in the known-country column', () => {
    const text = routesOutput([{ point: 'Sea', product: 'a', noCountry: 'global', knownCountry: null }], TIMING);
    expect(text).toContain('Totals, no country\n  global          1\n');
    expect(text).toContain('Totals, known country\n  global          0\n');
  });
});

describe('parseRoutesArguments', () => {
  it('accepts none and refuses any', () => {
    expect(parseRoutesArguments([])).toEqual({});
    expect(parseRoutesArguments(['--format', 'json']).error).toBe('Usage: npm run --silent sources:routes');
  });
});

describe('routeRows', () => {
  const fixture = (id: string, capability: RoutableProduct['capability'], tool: RoutableProduct['tool']): RoutableProduct => ({
    id,
    capability,
    tool,
    approval: { state: 'approved' },
    coverage: { area: 'global', predicate: null },
  });

  it('leaves a warnings product out and keeps the others', () => {
    const rows = routeRows(
      {
        products: [
          fixture('a-forecast', 'forecasts', 'get_forecast'),
          fixture('a-warning', 'warnings', 'get_alerts'),
        ],
      },
      { predicates: {} }
    );
    expect(rows.length).toBe(13);
    expect(rows.every(row => row.product === 'a-forecast')).toBe(true);
  });

  it('has one row per point and product, in point order', () => {
    const rows = routeRows({ products: [fixture('b', 'forecasts', 'get_forecast'), fixture('a', 'forecasts', 'get_forecast')] }, { predicates: {} });
    expect(rows.slice(0, 2).map(row => `${row.point}/${row.product}`)).toEqual(['Banff/a', 'Banff/b']);
    expect(rows.length).toBe(26);
  });
});

describe('ROUTE_POINTS', () => {
  it('equals a literal copy of the 13 points', () => {
    expect(ROUTE_POINTS.map(p => [p.name, p.latitude, p.longitude, p.country])).toEqual([
      ['Banff', 51.18, -115.57, 'ca'],
      ['Windsor', 42.3, -83.02, 'ca'],
      ['Detroit', 42.33, -83.05, 'us'],
      ['Sable Island', 43.93, -60.01, 'ca'],
      ['Gulf of St. Lawrence', 48.5, -62.0, null],
      ['Singapore', 1.2897, 103.8501, 'sg'],
      ['Johor Bahru, south', 1.4627, 103.764, 'my'],
      ['Johor Bahru, centre', 1.4927, 103.7414, 'my'],
      ['Batam', 1.13, 104.05, 'id'],
      ['Singapore Strait', 1.2, 103.9, null],
      ['Cologne', 50.94, 6.96, 'de'],
      ['Denver', 39.74, -104.99, 'us'],
      ['Tristan da Cunha', -37.07, -12.31, 'sh'],
    ]);
  });
});

describe('syntheticScale', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const ask = (capability: 'forecasts' | 'observations', latitude: number, longitude: number) => {
    const { registry, context } = syntheticScale(1000);
    const tool = capability === 'forecasts' ? 'get_forecast' : 'get_current_conditions';
    return selectRoutes(registry, context, { capability, tool, latitude, longitude });
  };
  const active = (routes: readonly { id: string; decision: string }[]) =>
    routes.filter(route => route.decision !== 'outside-filter').map(route => route.id);

  it('holds 1,000 approved products with IDs from synthetic-0001', () => {
    const { registry } = syntheticScale(1000);
    expect(registry.products.length).toBe(1000);
    expect(registry.products[0]?.id).toBe('synthetic-0001');
    expect(registry.products[999]?.id).toBe('synthetic-1000');
    expect(registry.products.every(product => product.approval.state === 'approved')).toBe(true);
  });

  it('returns half of the products to one query, all of its capability and tool', () => {
    const routes = ask('forecasts', 0.5, -177.5);
    expect(routes.map(route => route.id)).toEqual(
      Array.from({ length: 500 }, (_, index) => `synthetic-${String(2 * index + 1).padStart(4, '0')}`)
    );
    const { registry } = syntheticScale(1000);
    const byId = new Map(registry.products.map(product => [product.id, product]));
    for (const route of routes) {
      expect(byId.get(route.id)?.capability).toBe('forecasts');
      expect(byId.get(route.id)?.tool).toBe('get_forecast');
    }
  });

  it('a point inside one box makes exactly that product more than outside-filter', () => {
    expect(active(ask('forecasts', 0.5, -177.5))).toEqual(['synthetic-0003']);
  });

  it('a box is half open: its south edge is in, its north edge is out', () => {
    expect(active(ask('forecasts', 0, -177.5))).toEqual(['synthetic-0003']);
    expect(active(ask('forecasts', 1, -177.5))).toEqual(['synthetic-0363']);
  });

  it('a box is half open in longitude: its west edge is in, its east edge is out', () => {
    expect(active(ask('observations', 0.5, -177))).toEqual(['synthetic-0004']);
    expect(active(ask('observations', 0.5, -176))).toEqual([]);
  });

  it('a point outside every box gives none', () => {
    expect(active(ask('forecasts', -5.5, 0.5))).toEqual([]);
    expect(active(ask('forecasts', 10.5, 0.5))).toEqual([]);
  });

  it('makes no request', () => {
    const httpSpy = vi.spyOn(http, 'request');
    const httpsSpy = vi.spyOn(https, 'request');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    ask('forecasts', 0.5, -177.5);
    measureSelector(() => 0);
    expect(httpSpy).not.toHaveBeenCalled();
    expect(httpsSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('measureSelector', () => {
  it('reports the first call as cold and the median of the next 100 as warm', () => {
    // Cold 7 ms; warm 10 x48, 1 x49, 2, 4 and 9000: median 3, mean 95.35.
    const durations = [7, ...Array<number>(48).fill(10), 9000, 4, ...Array<number>(49).fill(1), 2];
    const before = vi.mocked(selectRoutes).mock.calls.length;
    let calls = 0;
    let tick = 0;
    let reads = 0;
    const now = (): number => {
      reads += 1;
      if (reads % 2 === 1) {
        calls += 1;
        return tick;
      }
      expect(vi.mocked(selectRoutes).mock.calls.length - before).toBe(calls);
      tick += durations[calls - 1] ?? NaN;
      return tick;
    };
    const timing = measureSelector(now);
    expect(timing.coldMs).toBe(7);
    expect(timing.warmMs).toBe(3);
    for (const [registry] of vi.mocked(selectRoutes).mock.calls.slice(before)) expect(registry.products.length).toBe(1000);
    expect(reads).toBe(202);
  });
});
