/**
 * Parity: the offline route selector (`src/sources/routing.ts`) against the two pilot sections it
 * describes, `buildSwobSection` (ECCC SWOB) and `buildSingaporeSection` (the four NEA products).
 * Nothing here copies a gate: the sections run for real, with plain fakes for their service and for
 * `NominatimService.reverseCountry`, and the selector runs on the real registry and context.
 *
 * Every expected decision below is a literal (G160). Each row makes two comparisons: the selector
 * against the literal, and the section against what the literal means:
 *
 *   outside-filter, other-country    0 requests, 0 lookups, no section
 *   needs-country, a reading exists  1 request per product, 1 lookup, a section only when the lookup
 *                                    answers the pilot's own code
 *   needs-country, no reading        1 request per product, 0 lookups, no section
 *   eligible                         1 request per product, 0 lookups, a section
 *
 * One known difference, and only one: the four NEA products inside the Singapore box with a known
 * code that is not `sg`. See KNOWN_DIFFERENCE.
 *
 * Lookup and reading states are read by the sections only after a request, so they run only at
 * points inside the pilot's box with no code (G52). The pilot's own code runs at points outside the
 * box too (G99). A box is a request filter, never a coverage claim (G53).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { buildSwobSection, type SwobReadingsSource } from '../../src/handlers/swobSection.js';
import { buildSingaporeSection, type SingaporeReadingsSource } from '../../src/handlers/singaporeSection.js';
import type { UnitPreferences } from '../../src/config/units.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { PREDICATES, REGISTRY_CONTEXT } from '../../src/sources/references.js';
import { selectRoutes, type RouteDecision, type RoutingContext } from '../../src/sources/routing.js';
import type { SwobRow } from '../../src/utils/swobReadings.js';
import type { NeaFeed } from '../../src/utils/singaporeReadings.js';
import { logger } from '../../src/utils/logger.js';

// A pinned instant. The fakes stamp their rows from this literal, not from the clock.
const NOW = Date.parse('2026-12-15T12:00:00.000Z');
const TEN_MINUTES_MS = 600_000;

const METRIC: UnitPreferences = {
  temperature: 'C',
  windSpeed: 'kmh',
  precipitation: 'mm',
  pressure: 'hPa',
  distance: 'km',
  timeFormat: '12h',
};

// ---------------------------------------------------------------------------
// Pilots
// ---------------------------------------------------------------------------

type PilotId = 'swob' | 'nea';

type SwobMethod = 'getReadingsNear';
type NeaMethod = 'getWbgt' | 'getRainfall' | 'getTemperature' | 'getHumidity';

interface Pilot {
  readonly id: PilotId;
  /** The pilot's own country code, lower case. */
  readonly home: string;
  readonly heading: string;
  /** Product ID -> the service method that product's request goes through. */
  readonly products: readonly { readonly id: string; readonly method: SwobMethod | NeaMethod }[];
}

const SWOB: Pilot = {
  id: 'swob',
  home: 'ca',
  heading: '## Measured nearby (Environment Canada)',
  products: [{ id: 'eccc-swob', method: 'getReadingsNear' }],
};

const NEA: Pilot = {
  id: 'nea',
  home: 'sg',
  heading: '## Measured in Singapore (NEA)',
  products: [
    { id: 'nea-wbgt', method: 'getWbgt' },
    { id: 'nea-rain', method: 'getRainfall' },
    { id: 'nea-air-temperature', method: 'getTemperature' },
    { id: 'nea-humidity', method: 'getHumidity' },
  ],
};

const PILOTS: readonly Pilot[] = [SWOB, NEA];

// ---------------------------------------------------------------------------
// Points: the 13 points of the plan's recon table, with literal expected decisions
// ---------------------------------------------------------------------------

/** In order: no code, '', the pilot's code in lower case, in upper case, the foreign code. */
type Decisions = readonly [RouteDecision, RouteDecision, RouteDecision, RouteDecision, RouteDecision];

interface PilotExpectation {
  /** The point's own code when it differs from the pilot's code, otherwise `us`. */
  readonly foreign: string;
  readonly expect: Decisions;
}

interface Point {
  readonly name: string;
  readonly latitude: number;
  readonly longitude: number;
  /** The point's real country code, or null offshore. T3 reads the same codes. */
  readonly country: string | null;
  readonly swob: PilotExpectation;
  readonly nea: PilotExpectation;
}

const IN_BOX: Decisions = ['needs-country', 'needs-country', 'eligible', 'eligible', 'other-country'];
const OUT_OF_BOX: Decisions = ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'];

const POINTS: readonly Point[] = [
  {
    name: 'Banff', latitude: 51.18, longitude: -115.57, country: 'ca',
    swob: { foreign: 'us', expect: ['needs-country', 'needs-country', 'eligible', 'eligible', 'other-country'] },
    nea: { foreign: 'ca', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
  },
  {
    name: 'Windsor', latitude: 42.3, longitude: -83.02, country: 'ca',
    swob: { foreign: 'us', expect: ['needs-country', 'needs-country', 'eligible', 'eligible', 'other-country'] },
    nea: { foreign: 'ca', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
  },
  {
    name: 'Detroit', latitude: 42.33, longitude: -83.05, country: 'us',
    swob: { foreign: 'us', expect: ['needs-country', 'needs-country', 'eligible', 'eligible', 'other-country'] },
    nea: { foreign: 'us', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
  },
  {
    name: 'Sable Island', latitude: 43.93, longitude: -60.01, country: 'ca',
    swob: { foreign: 'us', expect: ['needs-country', 'needs-country', 'eligible', 'eligible', 'other-country'] },
    nea: { foreign: 'ca', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
  },
  {
    name: 'Gulf of St. Lawrence', latitude: 48.5, longitude: -62.0, country: null,
    swob: { foreign: 'us', expect: ['needs-country', 'needs-country', 'eligible', 'eligible', 'other-country'] },
    nea: { foreign: 'us', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
  },
  {
    name: 'Singapore', latitude: 1.2897, longitude: 103.8501, country: 'sg',
    swob: { foreign: 'sg', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
    nea: { foreign: 'us', expect: ['needs-country', 'needs-country', 'eligible', 'eligible', 'other-country'] },
  },
  {
    name: 'Johor Bahru, south', latitude: 1.4627, longitude: 103.764, country: 'my',
    swob: { foreign: 'my', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
    nea: { foreign: 'my', expect: ['needs-country', 'needs-country', 'eligible', 'eligible', 'other-country'] },
  },
  {
    name: 'Johor Bahru, centre', latitude: 1.4927, longitude: 103.7414, country: 'my',
    swob: { foreign: 'my', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
    nea: { foreign: 'my', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
  },
  {
    name: 'Batam', latitude: 1.13, longitude: 104.05, country: 'id',
    swob: { foreign: 'id', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
    nea: { foreign: 'id', expect: ['needs-country', 'needs-country', 'eligible', 'eligible', 'other-country'] },
  },
  {
    name: 'Singapore Strait', latitude: 1.2, longitude: 103.9, country: null,
    swob: { foreign: 'us', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
    nea: { foreign: 'us', expect: ['needs-country', 'needs-country', 'eligible', 'eligible', 'other-country'] },
  },
  {
    name: 'Cologne', latitude: 50.94, longitude: 6.96, country: 'de',
    swob: { foreign: 'de', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
    nea: { foreign: 'de', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
  },
  {
    name: 'Denver', latitude: 39.74, longitude: -104.99, country: 'us',
    swob: { foreign: 'us', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
    nea: { foreign: 'us', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
  },
  {
    name: 'Tristan da Cunha', latitude: -37.07, longitude: -12.31, country: 'sh',
    swob: { foreign: 'sh', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
    nea: { foreign: 'sh', expect: ['outside-filter', 'outside-filter', 'outside-filter', 'outside-filter', 'outside-filter'] },
  },
];

// ---------------------------------------------------------------------------
// The one known difference
// ---------------------------------------------------------------------------

/**
 * Inside the Singapore box with a known code that is not `sg`, the selector says `other-country`
 * (no request). `buildSingaporeSection` has no early country refusal: it makes one request per
 * product, then the supplied code short-circuits the lookup, fails the `sg` test, and the section
 * is `''`. This is the saving increment 2 would make; whether to make it is that plan's decision.
 */
const KNOWN_DIFFERENCE = {
  reason:
    'NEA, inside the Singapore box, a known code that is not sg: the selector refuses before the request, ' +
    'the section requests every file and then refuses on the code',
  pilot: 'nea' as PilotId,
  decision: 'other-country' as RouteDecision,
  section: { requests: 1, lookups: 0, renders: false },
  rows: [
    { point: 'Singapore', code: 'us' },
    { point: 'Johor Bahru, south', code: 'my' },
    { point: 'Batam', code: 'id' },
    { point: 'Singapore Strait', code: 'us' },
  ],
  products: ['nea-wbgt', 'nea-rain', 'nea-air-temperature', 'nea-humidity'],
} as const;

// ---------------------------------------------------------------------------
// Rows: point x pilot x country state (x lookup and reading state, inside the box with no code)
// ---------------------------------------------------------------------------

type LookupAnswer = 'home' | 'other' | 'null' | 'rejects';

interface Row {
  readonly point: Point;
  readonly pilot: Pilot;
  /** A readable name for the state, used in every failure string. */
  readonly state: string;
  /** What the caller supplies. `undefined` is a raw coordinate (G95: never a default). */
  readonly code: string | undefined;
  /** The literal decision for this state. */
  readonly decision: RouteDecision;
  /** What `reverseCountry` does if the section calls it. */
  readonly lookup: LookupAnswer;
  /** Whether the service has a usable reading at the point. */
  readonly reading: boolean;
}

function expectationOf(point: Point, pilot: Pilot): PilotExpectation {
  return pilot.id === 'swob' ? point.swob : point.nea;
}

function otherCode(point: Point, pilot: Pilot): string {
  return expectationOf(point, pilot).foreign;
}

function rowsFor(point: Point, pilot: Pilot): Row[] {
  const { foreign, expect: decisions } = expectationOf(point, pilot);
  const base = { point, pilot, lookup: 'home' as LookupAnswer, reading: true };
  const rows: Row[] = [];
  // No code. Inside the box (the literal says needs-country) the lookup and reading states run;
  // elsewhere they are never read, so one row.
  if (decisions[0] === 'needs-country') {
    rows.push({ ...base, state: `raw, lookup ${pilot.home}`, code: undefined, decision: decisions[0], lookup: 'home' });
    rows.push({ ...base, state: `raw, lookup ${otherCode(point, pilot)}`, code: undefined, decision: decisions[0], lookup: 'other' });
    rows.push({ ...base, state: 'raw, lookup null', code: undefined, decision: decisions[0], lookup: 'null' });
    rows.push({ ...base, state: 'raw, lookup rejects', code: undefined, decision: decisions[0], lookup: 'rejects' });
    rows.push({ ...base, state: 'raw, no reading', code: undefined, decision: decisions[0], reading: false });
  } else {
    rows.push({ ...base, state: 'raw', code: undefined, decision: decisions[0] });
  }
  rows.push({ ...base, state: "''", code: '', decision: decisions[1] });
  rows.push({ ...base, state: `'${pilot.home}'`, code: pilot.home, decision: decisions[2] });
  rows.push({ ...base, state: `'${pilot.home.toUpperCase()}'`, code: pilot.home.toUpperCase(), decision: decisions[3] });
  rows.push({ ...base, state: `'${foreign}'`, code: foreign, decision: decisions[4] });
  return rows;
}

const ROWS: readonly Row[] = POINTS.flatMap(point => PILOTS.map(pilot => rowsFor(point, pilot))).flat();

const rowName = (row: Row): string => `${row.point.name} | ${row.pilot.id} | ${row.state}`;

function isKnownDifference(row: Row, productId: string): boolean {
  return (
    row.pilot.id === KNOWN_DIFFERENCE.pilot &&
    (KNOWN_DIFFERENCE.products as readonly string[]).includes(productId) &&
    KNOWN_DIFFERENCE.rows.some(known => known.point === row.point.name && known.code === row.code)
  );
}

// ---------------------------------------------------------------------------
// The selector
// ---------------------------------------------------------------------------

function selectorDecisions(context: RoutingContext, row: Row): Map<string, RouteDecision> {
  const routes = selectRoutes(SOURCE_REGISTRY, context, {
    capability: 'observations',
    tool: 'get_current_conditions',
    latitude: row.point.latitude,
    longitude: row.point.longitude,
    countryCode: row.code,
  });
  expect(routes.map(route => route.id)).toEqual(
    SOURCE_REGISTRY.products
      .filter(p => p.approval.state === 'approved' && p.capability === 'observations' && p.tool === 'get_current_conditions')
      .map(p => p.id)
      .sort()
  );
  const byId = new Map(routes.map(route => [route.id, route.decision] as const));
  const picked = new Map<string, RouteDecision>();
  for (const product of row.pilot.products) {
    const decision = byId.get(product.id);
    if (decision === undefined) throw new Error(`selector returned no route for ${product.id}`);
    picked.set(product.id, decision);
  }
  return picked;
}

// ---------------------------------------------------------------------------
// The section
// ---------------------------------------------------------------------------

interface Observed {
  readonly requests: number;
  readonly lookups: number;
  readonly renders: boolean;
}

interface SectionRun {
  readonly requests: ReadonlyMap<string, number>;
  readonly lookups: number;
  readonly askedPoints: readonly (readonly unknown[])[];
  readonly output: string;
}

function lookupFake(row: Row): { reverseCountry: (latitude: number, longitude: number) => Promise<string | null> } {
  const answer = row.lookup;
  return {
    reverseCountry: vi.fn(async (): Promise<string | null> => {
      if (answer === 'rejects') throw new Error('lookup failed');
      if (answer === 'null') return null;
      return answer === 'home' ? row.pilot.home : otherCode(row.point, row.pilot);
    }),
  };
}

function swobRows(row: Row): SwobRow[] {
  if (!row.reading) return [];
  return [
    {
      stationId: 'TEST1',
      name: 'Test station',
      latitude: row.point.latitude,
      longitude: row.point.longitude,
      elevationM: 100,
      observedAtMs: NOW - TEN_MINUTES_MS,
      temperatureC: 5,
      humidityPct: 70,
    },
  ];
}

function neaFeed(row: Row, value: number): NeaFeed {
  if (!row.reading) return { observedAtMs: NOW - TEN_MINUTES_MS, stations: [] };
  return {
    observedAtMs: NOW - TEN_MINUTES_MS,
    stations: [{ name: 'Test station', latitude: row.point.latitude, longitude: row.point.longitude, value }],
  };
}

/** One fresh service fake and one fresh lookup fake per run. The clock is pinned after they are built (G133). */
async function runSection(row: Row): Promise<SectionRun> {
  const lookup = lookupFake(row);
  const nominatim = lookup as unknown as NominatimService;
  let output: string;
  let requests: Map<string, number>;
  let askedPoints: unknown[][] = [];
  if (row.pilot.id === 'swob') {
    const service = { getReadingsNear: vi.fn(async (): Promise<SwobRow[]> => swobRows(row)) };
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    try {
      output = await buildSwobSection(
        service as unknown as SwobReadingsSource,
        nominatim,
        row.point.latitude,
        row.point.longitude,
        row.code,
        METRIC
      );
    } finally {
      vi.useRealTimers();
    }
    requests = new Map([['eccc-swob', service.getReadingsNear.mock.calls.length]]);
    askedPoints = [...service.getReadingsNear.mock.calls];
  } else {
    const service = {
      getWbgt: vi.fn(async (): Promise<NeaFeed> => neaFeed(row, 28)),
      getRainfall: vi.fn(async (): Promise<NeaFeed> => neaFeed(row, 0.2)),
      getTemperature: vi.fn(async (): Promise<NeaFeed> => neaFeed(row, 29)),
      getHumidity: vi.fn(async (): Promise<NeaFeed> => neaFeed(row, 80)),
    };
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    try {
      output = await buildSingaporeSection(
        service as unknown as SingaporeReadingsSource,
        nominatim,
        row.point.latitude,
        row.point.longitude,
        row.code,
        METRIC
      );
    } finally {
      vi.useRealTimers();
    }
    requests = new Map(NEA.products.map(product => [product.id, service[product.method as NeaMethod].mock.calls.length]));
  }
  const lookupCalls = vi.mocked(lookup.reverseCountry).mock.calls;
  return { requests, lookups: lookupCalls.length, askedPoints: [...askedPoints, ...lookupCalls], output };
}

function observedFor(run: SectionRun, productId: string): Observed {
  return { requests: run.requests.get(productId) ?? -1, lookups: run.lookups, renders: run.output !== '' };
}

/** What a decision means for the section at this row. */
function meaning(decision: RouteDecision, row: Row): Observed {
  switch (decision) {
    case 'outside-filter':
    case 'other-country':
      return { requests: 0, lookups: 0, renders: false };
    case 'eligible':
      return { requests: 1, lookups: 0, renders: true };
    case 'needs-country':
      return row.reading
        ? { requests: 1, lookups: 1, renders: row.lookup === 'home' }
        : { requests: 1, lookups: 0, renders: false };
    case 'global':
      // No pilot product is global; a row that reaches here fails on purpose.
      return { requests: -1, lookups: -1, renders: false };
  }
}

const describeObserved = (o: Observed): string =>
  `${o.requests} request(s), ${o.lookups} lookup(s), ${o.renders ? 'section' : 'no section'}`;

const sameObserved = (a: Observed, b: Observed): boolean =>
  a.requests === b.requests && a.lookups === b.lookups && a.renders === b.renders;

function disagreementText(row: Row, productId: string, decision: RouteDecision, observed: Observed): string {
  return (
    `${rowName(row)} | ${productId}: selector ${decision} (${describeObserved(meaning(decision, row))}), ` +
    `section ${describeObserved(observed)}`
  );
}

/**
 * The one comparison helper: the selector under `context` against the real sections, over every
 * row. Returns one string per disagreement, naming the point, the country state, the product and
 * both answers.
 */
async function disagreements(context: RoutingContext): Promise<string[]> {
  const out: string[] = [];
  for (const row of ROWS) {
    const decisions = selectorDecisions(context, row);
    const run = await runSection(row);
    for (const product of row.pilot.products) {
      const decision = decisions.get(product.id) as RouteDecision;
      const observed = observedFor(run, product.id);
      if (!sameObserved(meaning(decision, row), observed)) {
        out.push(disagreementText(row, product.id, decision, observed));
      }
    }
  }
  return out;
}

/** The strings the helper must return for the real context: the known class, and nothing else. */
function knownDifferenceTexts(): string[] {
  return ROWS.flatMap(row =>
    row.pilot.products
      .filter(product => isKnownDifference(row, product.id))
      .map(product => disagreementText(row, product.id, KNOWN_DIFFERENCE.decision, KNOWN_DIFFERENCE.section))
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the literal table', () => {
  it('has the 13 recon points and the row counts the states give', () => {
    expect(POINTS).toHaveLength(13);
    // Inside a box: 5 raw states + 4 coded; outside: 1 + 4. SWOB is inside at 5 points, NEA at 4.
    expect(ROWS.filter(row => row.pilot.id === 'swob')).toHaveLength(5 * 9 + 8 * 5);
    expect(ROWS.filter(row => row.pilot.id === 'nea')).toHaveLength(4 * 9 + 9 * 5);
  });

  it('uses the shared shapes, so a point is either inside or outside a box for every state', () => {
    for (const point of POINTS) {
      for (const pilot of PILOTS) {
        const decisions = expectationOf(point, pilot).expect;
        expect([IN_BOX, OUT_OF_BOX], `${point.name} | ${pilot.id}`).toContainEqual(decisions);
      }
    }
  });

  it('takes the foreign code from the point only when it differs from the pilot code, else us', () => {
    for (const point of POINTS) {
      for (const pilot of PILOTS) {
        const wanted = point.country !== null && point.country !== pilot.home ? point.country : 'us';
        expect(expectationOf(point, pilot).foreign, `${point.name} | ${pilot.id}`).toBe(wanted);
        expect(expectationOf(point, pilot).foreign).not.toBe(pilot.home);
      }
    }
  });

  it('holds every decision of the meaning table at least once, and a rendering row for each pilot', () => {
    const seen = new Set(ROWS.map(row => row.decision));
    for (const decision of ['outside-filter', 'other-country', 'needs-country', 'eligible'] as const) {
      expect(seen.has(decision), decision).toBe(true);
    }
    for (const pilot of PILOTS) {
      expect(ROWS.some(row => row.pilot === pilot && meaning(row.decision, row).renders), pilot.id).toBe(true);
    }
  });
});

describe('the selector against the literal', () => {
  it.each(ROWS.map(row => [rowName(row), row] as const))('%s', (_name, row) => {
    const decisions = selectorDecisions(REGISTRY_CONTEXT, row);
    for (const product of row.pilot.products) {
      expect(decisions.get(product.id), `${rowName(row)} | ${product.id}`).toBe(row.decision);
    }
  });
});

describe('the section against what the literal means', () => {
  it.each(ROWS.map(row => [rowName(row), row] as const))('%s', async (_name, row) => {
    const run = await runSection(row);
    for (const product of row.pilot.products) {
      const observed = observedFor(run, product.id);
      const wanted = isKnownDifference(row, product.id) ? KNOWN_DIFFERENCE.section : meaning(row.decision, row);
      expect(observed, `${rowName(row)} | ${product.id}`).toEqual(wanted);
    }
    for (const asked of run.askedPoints) {
      expect(asked, rowName(row)).toEqual([row.point.latitude, row.point.longitude]);
    }
    if (run.output !== '') expect(run.output.startsWith(row.pilot.heading), rowName(row)).toBe(true);
  });
});

describe('parity: the selector against the sections', () => {
  it('the known difference has one class of four points and the four NEA products', () => {
    expect(KNOWN_DIFFERENCE.reason).not.toBe('');
    expect(KNOWN_DIFFERENCE.rows).toHaveLength(4);
    // Every known row exists in the matrix, with the literal decision the class names.
    for (const known of KNOWN_DIFFERENCE.rows) {
      const row = ROWS.find(candidate => candidate.pilot === NEA && candidate.point.name === known.point && candidate.code === known.code);
      expect(row, `${known.point} '${known.code}'`).toBeDefined();
      expect(row?.decision).toBe(KNOWN_DIFFERENCE.decision);
    }
    expect(knownDifferenceTexts()).toHaveLength(16);
  });

  it('with the real registry and context, the rows that differ are exactly the known class', async () => {
    expect(await disagreements(REGISTRY_CONTEXT)).toEqual(knownDifferenceTexts());
  });

  it('control: a canada-gauge-box that is always false names Banff and eccc-swob', async () => {
    const context: RoutingContext = { predicates: { ...PREDICATES, 'canada-gauge-box': () => false } };
    const found = await disagreements(context);
    expect(found.some(text => text.startsWith('Banff | swob |') && text.includes('| eccc-swob:'))).toBe(true);
  });

  it('control: a singapore-box that is always true names Denver and nea-wbgt', async () => {
    const context: RoutingContext = { predicates: { ...PREDICATES, 'singapore-box': () => true } };
    const found = await disagreements(context);
    expect(found.some(text => text.startsWith('Denver | nea |') && text.includes('| nea-wbgt:'))).toBe(true);
  });
});
