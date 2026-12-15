/**
 * Text for `npm run sources:routes`. Pure: no I/O, no clock. The one caller owns the clock and
 * passes the timing in, so the same input gives the same bytes.
 */
import { byCodeUnit } from '../../../src/sources/indexes.js';
import {
  selectRoutes,
  type RouteDecision,
  type RoutableRegistry,
  type RoutingContext,
} from '../../../src/sources/routing.js';
import type { SelectorTiming } from './scale.js';

export interface RoutePoint {
  readonly name: string;
  readonly latitude: number;
  readonly longitude: number;
  /** The place's real country code, lower case, or null offshore. */
  readonly country: string | null;
}

/** The 13 points of the plan's recon table. */
export const ROUTE_POINTS: readonly RoutePoint[] = [
  { name: 'Banff', latitude: 51.18, longitude: -115.57, country: 'ca' },
  { name: 'Windsor', latitude: 42.3, longitude: -83.02, country: 'ca' },
  { name: 'Detroit', latitude: 42.33, longitude: -83.05, country: 'us' },
  { name: 'Sable Island', latitude: 43.93, longitude: -60.01, country: 'ca' },
  { name: 'Gulf of St. Lawrence', latitude: 48.5, longitude: -62.0, country: null },
  { name: 'Singapore', latitude: 1.2897, longitude: 103.8501, country: 'sg' },
  { name: 'Johor Bahru, south', latitude: 1.4627, longitude: 103.764, country: 'my' },
  { name: 'Johor Bahru, centre', latitude: 1.4927, longitude: 103.7414, country: 'my' },
  { name: 'Batam', latitude: 1.13, longitude: 104.05, country: 'id' },
  { name: 'Singapore Strait', latitude: 1.2, longitude: 103.9, country: null },
  { name: 'Cologne', latitude: 50.94, longitude: 6.96, country: 'de' },
  { name: 'Denver', latitude: 39.74, longitude: -104.99, country: 'us' },
  { name: 'Tristan da Cunha', latitude: -37.07, longitude: -12.31, country: 'sh' },
];

/** The order of `RouteDecision`. */
export const DECISION_ORDER: readonly RouteDecision[] = [
  'global',
  'outside-filter',
  'other-country',
  'needs-country',
  'eligible',
];

export const ROUTES_USAGE = 'Usage: npm run --silent sources:routes';

export interface RouteRow {
  readonly point: string;
  readonly product: string;
  readonly noCountry: RouteDecision;
  /** Null when the point has no country. */
  readonly knownCountry: RouteDecision | null;
}

/** `{}` for no argument, `{ error }` (the usage text) otherwise. */
export function parseRoutesArguments(argv: readonly string[]): { error?: string } {
  return argv.length === 0 ? {} : { error: ROUTES_USAGE };
}

export function routeRows(registry: RoutableRegistry, context: RoutingContext): RouteRow[] {
  // `warnings` is left out: get_alerts resolves the country before it asks a feed (F1).
  const seen = new Set<string>();
  const queries: { capability: (typeof registry.products)[number]['capability']; tool: (typeof registry.products)[number]['tool'] }[] = [];
  for (const product of registry.products) {
    const key = `${product.capability}\u0000${product.tool}`;
    if (product.approval.state !== 'approved' || product.capability === 'warnings' || seen.has(key)) {
      continue;
    }
    seen.add(key);
    queries.push({ capability: product.capability, tool: product.tool });
  }
  const rows: RouteRow[] = [];
  for (const point of ROUTE_POINTS) {
    const { latitude, longitude } = point;
    const found = new Map<string, { noCountry: RouteDecision; knownCountry: RouteDecision | null }>();
    for (const query of queries) {
      const raw = selectRoutes(registry, context, { ...query, latitude, longitude });
      const known =
        point.country === null
          ? null
          : selectRoutes(registry, context, { ...query, latitude, longitude, countryCode: point.country });
      raw.forEach((route, index) => {
        found.set(route.id, { noCountry: route.decision, knownCountry: known?.[index]?.decision ?? null });
      });
    }
    for (const id of [...found.keys()].sort(byCodeUnit)) {
      const entry = found.get(id);
      if (entry !== undefined) {
        rows.push({ point: point.name, product: id, ...entry });
      }
    }
  }
  return rows;
}

function totals(title: string, decisions: readonly RouteDecision[]): string[] {
  const widest = Math.max(...DECISION_ORDER.map(name => name.length));
  return [
    title,
    ...DECISION_ORDER.map(
      name => `  ${name.padEnd(widest)}  ${decisions.filter(decision => decision === name).length}`
    ),
  ];
}

const milliseconds = (value: number): string => value.toFixed(3);

export function routesOutput(rows: readonly RouteRow[], timing: SelectorTiming): string {
  const widest = (pick: (row: RouteRow) => string): number => Math.max(0, ...rows.map(row => pick(row).length));
  const pointWidth = widest(row => row.point);
  const productWidth = widest(row => row.product);
  const noCountryWidth = Math.max('no country'.length, widest(row => row.noCountry));
  const table =
    rows.length === 0
      ? ['  none']
      : rows.map(
          row =>
            `  ${row.point.padEnd(pointWidth)}  ${row.product.padEnd(productWidth)}  ` +
            `${row.noCountry.padEnd(noCountryWidth)}  ${row.knownCountry ?? '-'}`
        );
  const known: RouteDecision[] = [];
  for (const row of rows) {
    if (row.knownCountry !== null) {
      known.push(row.knownCountry);
    }
  }
  return `${[
    'Weather source routes',
    'The server does not use these decisions.',
    'A decision says whether a request would start. It does not say that a source covers the point.',
    'Warnings are not listed, because get_alerts resolves the country first.',
    '',
    'Decisions by point and product',
    `  ${'point'.padEnd(pointWidth)}  ${'product'.padEnd(productWidth)}  ${'no country'.padEnd(noCountryWidth)}  known country`,
    ...table,
    '',
    ...totals('Totals, no country', rows.map(row => row.noCountry)),
    '',
    ...totals('Totals, known country', known),
    '',
    `Selector time for 1000 synthetic products: cold ${milliseconds(timing.coldMs)} ms, warm (median of 100) ${milliseconds(timing.warmMs)} ms`,
  ].join('\n')}\n`;
}
