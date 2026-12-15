import { describe, it, expect } from 'vitest';
import {
  FAILURE_CLASSES,
  HISTORY_FORMAT,
  HISTORY_STATE_VERSION,
  MAX_RESULTS_PER_SERIES,
  MAX_RUNS,
  MAX_TRANSITIONS,
  REPORT_MAX_BYTES,
  RETENTION_MS,
  RUN_DIAGNOSES,
  STORE_MAX_BYTES,
  TRANSITION_TYPES,
  emptyState,
  incidentId,
  isRunName,
  readReport,
  readState,
} from '../../scripts/sources/history/schema.js';
import type { HistoryState, ProductAliases, ReadOutcome } from '../../scripts/sources/history/schema.js';
import type { ProbeReport } from '../../scripts/sources/probe/report.js';

const T0 = '2026-12-14T06:00:00.000Z';
const T1 = '2026-12-14T12:00:00.000Z';
const T2 = '2026-12-15T12:00:00.000Z';
const REVISION = '0123456789abcdef0123456789abcdef01234567';

const REPORT: ProbeReport = {
  reportVersion: 1,
  revision: REVISION,
  startedAt: T0,
  elapsedMs: 15000,
  results: [
    {
      product: 'eccc-swob',
      probe: 'eccc-swob-station',
      probeVersion: 1,
      scope: 'sample',
      outcome: 'healthy',
      reason: 'ok',
      httpStatus: 200,
      retryAfterSeconds: null,
      requests: 3,
      elapsedMs: 4210,
      checkedAt: '2026-12-14T06:00:04.000Z',
      sample: { asked: 3, usable: 2 },
      dataAgeMinutes: 8,
    },
    {
      product: 'pegelonline',
      probe: 'pegelonline-gauge',
      probeVersion: 2,
      scope: 'point',
      outcome: 'failed',
      reason: 'server-error',
      httpStatus: 500,
      retryAfterSeconds: null,
      requests: 1,
      elapsedMs: 0,
      checkedAt: '2026-12-14T06:00:05.000Z',
      sample: null,
      dataAgeMinutes: null,
    },
  ],
};

const READ_REPORT = {
  revision: REVISION,
  startedAt: T0,
  elapsedMs: 15000,
  results: [
    {
      product: 'eccc-swob',
      probe: 'eccc-swob-station',
      probeVersion: 1,
      scope: 'sample',
      reason: 'ok',
      elapsedMs: 4210,
    },
    {
      product: 'pegelonline',
      probe: 'pegelonline-gauge',
      probeVersion: 2,
      scope: 'point',
      reason: 'server-error',
      elapsedMs: 0,
    },
  ],
};

const PEGEL_ID = `pegelonline@${T0}`;
const PEGEL_CHANGE = { product: 'pegelonline', id: PEGEL_ID, class: 'unreachable', since: T0, previous: null } as const;

/** One of everything that a history can hold. */
const STATE: HistoryState = {
  format: 'weather-source-history',
  stateVersion: 1,
  createdAt: T0,
  widespread: { since: T2, products: ['nea-rain', 'pegelonline'] },
  series: [
    {
      product: 'nea-rain',
      scope: 'file',
      probeVersion: 1,
      startedAt: T0,
      lastRunAt: T0,
      lastEvidenceAt: null,
      lastHealthyAt: null,
      problem: null,
      incident: null,
      lastEnded: null,
      results: [{ at: T0, reason: 'run-limit', held: false, probe: 'nea-station-file', elapsedMs: 0 }],
    },
    {
      product: 'pegelonline',
      scope: 'point',
      probeVersion: 1,
      startedAt: T0,
      lastRunAt: T2,
      lastEvidenceAt: T2,
      lastHealthyAt: T1,
      problem: { since: T0, count: 3, class: 'refused', classSince: T2, classCount: 1 },
      incident: {
        id: PEGEL_ID,
        openedAt: T1,
        class: 'refused',
        healthyChecks: 1,
        previous: 'pegelonline@2026-12-10T06:00:00.000Z',
      },
      lastEnded: { id: 'pegelonline@2026-12-10T06:00:00.000Z', at: '2026-12-12T06:00:00.000Z' },
      results: [],
    },
  ],
  runs: [
    { id: 'a', runner: 'home', revision: null, startedAt: T0, elapsedMs: 0, diagnosis: 'runner' },
    { id: 'b', runner: 'home', revision: REVISION, startedAt: T1, elapsedMs: 9, diagnosis: null },
    { id: 'c', runner: 'home', revision: null, startedAt: T2, elapsedMs: 9, diagnosis: 'widespread' },
  ],
  transitions: [
    { type: 'opened', at: T1, runId: 'b', incidents: [PEGEL_CHANGE] },
    { type: 'recovered', at: T1, runId: 'b', incidents: [PEGEL_CHANGE] },
    { type: 'superseded', at: T1, runId: 'b', incidents: [PEGEL_CHANGE] },
    { type: 'expired', at: T1, runId: 'b', incidents: [PEGEL_CHANGE] },
    { type: 'class-changed', at: T2, runId: 'c', formerClass: 'unreachable', incidents: [PEGEL_CHANGE] },
    { type: 'widespread-started', at: T2, runId: 'c', products: ['pegelonline'] },
    { type: 'widespread-ended', at: T2, runId: 'c', products: ['pegelonline'] },
  ],
};

const NO_ALIASES: ProductAliases = new Map();
const OLD_PEGEL: ProductAliases = new Map([['old-pegel', 'pegelonline']]);

const ABSENT = Symbol('absent');

/** A deep JSON copy with one field set or taken away. */
function changed(source: unknown, path: readonly (string | number)[], value: unknown): unknown {
  const copy: unknown = JSON.parse(JSON.stringify(source));
  const last = path.length - 1;
  const parent = path.slice(0, last).reduce((node, key) => (node as Record<string, unknown>)[key], copy);
  if (value === ABSENT) delete (parent as Record<string, unknown>)[path[last]];
  else (parent as Record<string, unknown>)[path[last]] = value;
  return copy;
}

const problemOf = (outcome: ReadOutcome<unknown>): string => {
  if (outcome.ok) throw new Error('The reader accepted it');
  return outcome.problem;
};

const valueOf = <T>(outcome: ReadOutcome<T>): T => {
  if (!outcome.ok) throw new Error(outcome.problem);
  return outcome.value;
};

const PRODUCT = 'is missing or is not a known product';
const WORD = 'is missing or is not a known word';
const TIME = 'is not a UTC time with milliseconds';
const COUNT = 'is not a whole number of 0 or more';
const VERSION = 'is not a whole number of 1 or more';
const NAME = 'is not 1 to 64 letters, digits, dots, underscores or hyphens';
const COMMIT = 'is not null or a git commit of 40 characters';
const INCIDENT = 'is not an incident ID';

/** Each would pass a looser reader of times. */
const BAD_TIMES = [
  '2026-12-14',
  '2026-12-14T06:00:00Z',
  '2026-12-14T06:00:00.000',
  '2026-12-14T06:00:00.000+00:00',
  '2026-02-30T06:00:00.000Z',
  '2026-12-14T06:00:00.000Z\n',
  '+012026-12-14T06:00:00.000Z',
  'noon',
  1765692000000,
  null,
  ABSENT,
];

describe('source history constants', () => {
  it('keeps the settled words and bounds', () => {
    expect(HISTORY_FORMAT).toBe('weather-source-history');
    expect(HISTORY_STATE_VERSION).toBe(1);
    expect(FAILURE_CLASSES).toEqual(['unreachable', 'refused', 'contract', 'no-data', 'partial', 'check-fault']);
    expect(RUN_DIAGNOSES).toEqual(['runner', 'widespread']);
    expect([...TRANSITION_TYPES].sort()).toEqual([
      'class-changed',
      'expired',
      'opened',
      'recovered',
      'superseded',
      'widespread-ended',
      'widespread-started',
    ]);
    expect(REPORT_MAX_BYTES).toBe(1048576);
    expect(STORE_MAX_BYTES).toBe(8388608);
    expect(RETENTION_MS).toBe(7776000000);
    expect(MAX_RUNS).toBe(1000);
    expect(MAX_RESULTS_PER_SERIES).toBe(1000);
    expect(MAX_TRANSITIONS).toBe(500);
  });

  it('makes an incident ID from the product and the start', () => {
    expect(incidentId('nea-rain', T0)).toBe('nea-rain@2026-12-14T06:00:00.000Z');
  });
});

describe('isRunName', () => {
  it.each(['a', 'a'.repeat(64), 'github-123.4_5', '__proto__'])('accepts %j', name => {
    expect(isRunName(name)).toBe(true);
  });

  it.each(['', 'a'.repeat(65), 'a\n', 'a b', 'https://example.org/1', 'é', 7, null, undefined])('refuses %j', name => {
    expect(isRunName(name)).toBe(false);
  });
});

describe('readReport', () => {
  it('reads a report, and takes only what the history uses', () => {
    expect(readReport(REPORT)).toEqual({ ok: true, value: READ_REPORT });
  });

  it('accepts a report from outside a git checkout', () => {
    expect(valueOf(readReport({ ...REPORT, revision: null })).revision).toBeNull();
  });

  it('drops fields that it does not know, at every level', () => {
    const text = JSON.stringify(REPORT)
      .replace('{"reportVersion"', '{"__proto__":{"elapsedMs":1},"note":"https://example.org/secret","reportVersion"')
      .replace('{"product"', '{"__proto__":{"reason":"ok"},"place":"Springfield","product"')
      .replace('{"asked"', '{"url":"https://example.org/secret","asked"');
    expect(text.match(/__proto__|Springfield|secret/g)).toHaveLength(5);
    const value = valueOf(readReport(JSON.parse(text)));
    expect(JSON.stringify(value)).toBe(JSON.stringify(valueOf(readReport(REPORT))));
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(value.results[0])).toBe(Object.prototype);
  });

  it('takes no field from a prototype', () => {
    expect(problemOf(readReport(Object.create(REPORT)))).toBe(`reportVersion ${WORD}.`);
  });

  const rows: [path: (string | number)[], values: unknown[], problem: string][] = [
    [['reportVersion'], [2, '1', ABSENT], WORD],
    [['revision'], [REVISION.slice(1), `${REVISION}0`, REVISION.toUpperCase(), `${REVISION}\n`, 7, ABSENT], COMMIT],
    [['startedAt'], BAD_TIMES, TIME],
    [['elapsedMs'], [-1, 1.5, '5', null, 2 ** 53, ABSENT], COUNT],
    [['results'], [{}, 'x', null, ABSENT], 'is not a list'],
    [['results'], [[]], 'is empty'],
    [['results', 1], ['x', null, []], 'is not an object'],
    [['results', 1, 'product'], ['old-pegel', 'PEGELONLINE', '', 7, ABSENT], WORD],
    [['results', 1, 'probe'], ['pegelonline', ABSENT], WORD],
    [['results', 1, 'probeVersion'], [0, -1, 1.5, '1', 2 ** 53, ABSENT], VERSION],
    [['results', 1, 'scope'], ['everything', ABSENT], WORD],
    [['results', 1, 'outcome'], ['broken', ABSENT], WORD],
    [['results', 1, 'reason'], ['https://example.org/secret', ABSENT], WORD],
    [['results', 1, 'elapsedMs'], [-1, 0.5, null, ABSENT], COUNT],
    [['results', 1, 'checkedAt'], BAD_TIMES, TIME],
  ];
  const cases = rows.flatMap(([path, values, problem]) => values.map(value => ({ path, value, problem })));

  it.each(cases)('refuses $path = $value', ({ path, value, problem }) => {
    const place = path.map(key => (typeof key === 'number' ? `[${key}]` : `.${key}`)).join('');
    expect(problemOf(readReport(changed(REPORT, path, value)))).toBe(`${place.slice(1)} ${problem}.`);
  });

  it.each([null, undefined, [], 'x', 7])('refuses %j as a report', value => {
    expect(problemOf(readReport(value))).toBe('The top level is not an object.');
  });

  it.each(['__proto__', 'constructor', 'toString'])('refuses %s as any word', word => {
    for (const [field, current] of [
      ['product', 'eccc-swob'],
      ['probe', 'eccc-swob-station'],
      ['scope', 'sample'],
      ['outcome', 'healthy'],
      ['reason', 'ok'],
    ]) {
      const text = JSON.stringify(REPORT).replace(`"${field}":"${current}"`, `"${field}":"${word}"`);
      expect(text).toContain(`"${field}":"${word}"`);
      expect(problemOf(readReport(JSON.parse(text)))).toBe(`results[0].${field} ${WORD}.`);
    }
  });

  it('refuses an outcome that does not match its reason', () => {
    for (const outcome of ['healthy', 'degraded', 'unverified']) {
      expect(problemOf(readReport(changed(REPORT, ['results', 1, 'outcome'], outcome)))).toBe(
        'results[1].outcome does not match the reason.'
      );
    }
  });

  it('refuses a product that is listed twice, also with another scope and version', () => {
    const again = { ...REPORT.results[0], scope: 'file', probeVersion: 9 };
    expect(problemOf(readReport({ ...REPORT, results: [...REPORT.results, again] }))).toBe(
      'results[2] is a second result for one product.'
    );
  });
});

describe('readState', () => {
  it('reads an empty history', () => {
    const empty = emptyState(T0);
    expect(empty).toEqual({
      format: 'weather-source-history',
      stateVersion: 1,
      createdAt: T0,
      widespread: null,
      series: [],
      runs: [],
      transitions: [],
    });
    expect(readState(empty, NO_ALIASES)).toEqual({ ok: true, value: empty });
  });

  it('reads one of everything, with the same bytes after it', () => {
    const value = valueOf(readState(JSON.parse(JSON.stringify(STATE)), NO_ALIASES));
    expect(JSON.stringify(value)).toBe(JSON.stringify(STATE));
  });

  const rows: [path: (string | number)[], values: unknown[], problem: string][] = [
    [['format'], ['another', '__proto__', ABSENT], WORD],
    [['stateVersion'], [0, 2, '1', ABSENT], WORD],
    [['createdAt'], BAD_TIMES, TIME],
    [['widespread'], [[], 'x', ABSENT], 'is not an object'],
    [['widespread', 'since'], ['noon'], TIME],
    [['widespread', 'products'], [[]], 'is empty'],
    [['widespread', 'products', 0], ['old-pegel', '__proto__'], PRODUCT],
    [['series'], [null, {}, ABSENT], 'is not a list'],
    [['series', 1, 'product'], ['old-pegel', '__proto__', 'constructor', ABSENT], PRODUCT],
    [['series', 1, 'scope'], ['constructor', ABSENT], WORD],
    [['series', 1, 'probeVersion'], [0, 1.5, ABSENT], VERSION],
    [['series', 1, 'startedAt'], ['noon', null, ABSENT], TIME],
    [['series', 1, 'lastRunAt'], ['noon', null, ABSENT], TIME],
    [['series', 1, 'lastEvidenceAt'], ['noon', ABSENT], TIME],
    [['series', 1, 'lastHealthyAt'], ['noon', ABSENT], TIME],
    [['series', 1, 'problem'], [ABSENT], 'is not an object'],
    [['series', 1, 'problem', 'since'], ['noon', null], TIME],
    [['series', 1, 'problem', 'count'], [0, '3'], VERSION],
    [['series', 1, 'problem', 'class'], ['down', '__proto__'], WORD],
    [['series', 1, 'problem', 'classSince'], ['noon', ABSENT], TIME],
    [['series', 1, 'problem', 'classCount'], [0, ABSENT], VERSION],
    [['series', 1, 'incident'], [ABSENT], 'is not an object'],
    [
      ['series', 1, 'incident', 'id'],
      [
        'pegelonline',
        'pegelonline@2026-12-14',
        `old-pegel@${T0}`,
        `__proto__@${T0}`,
        `${PEGEL_ID}@${T0}`,
        `${PEGEL_ID}@`,
        null,
        ABSENT,
      ],
      INCIDENT,
    ],
    [['series', 1, 'incident', 'openedAt'], ['noon', ABSENT], TIME],
    [['series', 1, 'incident', 'class'], ['down'], WORD],
    [['series', 1, 'incident', 'healthyChecks'], [-1, 0.5, ABSENT], COUNT],
    [['series', 1, 'incident', 'previous'], ['x', ABSENT], INCIDENT],
    [['series', 1, 'lastEnded'], [ABSENT], 'is not an object'],
    [['series', 1, 'lastEnded', 'id'], ['x', null], INCIDENT],
    [['series', 1, 'lastEnded', 'at'], ['noon', null], TIME],
    [['series', 0, 'results'], [null, ABSENT], 'is not a list'],
    [['series', 0, 'results', 0, 'at'], ['noon'], TIME],
    [['series', 0, 'results', 0, 'reason'], ['__proto__', 'down'], WORD],
    [['series', 0, 'results', 0, 'held'], [0, 'true', null, ABSENT], 'is not true or false'],
    [['series', 0, 'results', 0, 'probe'], ['nea-rain', ABSENT], WORD],
    [['series', 0, 'results', 0, 'elapsedMs'], [-1, 0.5, ABSENT], COUNT],
    [['runs', 1, 'id'], ['', 'a\n', 'a'.repeat(65), 'https://example.org/secret', ABSENT], NAME],
    [['runs', 1, 'runner'], ['', 'a\n', 'a'.repeat(65), 'https://example.org/secret', ABSENT], NAME],
    [['runs', 1, 'revision'], ['main', ABSENT], COMMIT],
    [['runs', 1, 'startedAt'], ['noon'], TIME],
    [['runs', 1, 'elapsedMs'], [-1, ABSENT], COUNT],
    [['runs', 1, 'diagnosis'], ['bad', ABSENT], WORD],
    [['transitions', 0, 'type'], ['closed', '__proto__', ABSENT], WORD],
    [['transitions', 0, 'at'], ['noon'], TIME],
    [['transitions', 0, 'runId'], ['a b', ABSENT], NAME],
    [['transitions', 0, 'incidents'], [ABSENT], 'is not a list'],
    [['transitions', 0, 'incidents'], [[]], 'is empty'],
    [['transitions', 0, 'incidents', 0, 'product'], ['old-pegel'], PRODUCT],
    [['transitions', 0, 'incidents', 0, 'id'], ['x'], INCIDENT],
    [['transitions', 0, 'incidents', 0, 'class'], ['down'], WORD],
    [['transitions', 0, 'incidents', 0, 'since'], ['noon'], TIME],
    [['transitions', 0, 'incidents', 0, 'previous'], ['x', ABSENT], INCIDENT],
    [['transitions', 4, 'formerClass'], ['down', ABSENT], WORD],
    [['transitions', 5, 'products'], [[]], 'is empty'],
  ];
  const cases = rows.flatMap(([path, values, problem]) => values.map(value => ({ path, value, problem })));

  it.each(cases)('refuses $path = $value', ({ path, value, problem }) => {
    const place = path.map(key => (typeof key === 'number' ? `[${key}]` : `.${key}`)).join('');
    expect(problemOf(readState(changed(STATE, path, value), NO_ALIASES))).toBe(`${place.slice(1)} ${problem}.`);
  });

  it.each([
    [[], 'The top level'],
    [['widespread'], 'widespread'],
    [['series', 1], 'series[1]'],
    [['series', 1, 'problem'], 'series[1].problem'],
    [['series', 1, 'incident'], 'series[1].incident'],
    [['series', 1, 'lastEnded'], 'series[1].lastEnded'],
    [['series', 0, 'results', 0], 'series[0].results[0]'],
    [['runs', 0], 'runs[0]'],
    [['transitions', 0], 'transitions[0]'],
    [['transitions', 0, 'incidents', 0], 'transitions[0].incidents[0]'],
    [['transitions', 4], 'transitions[4]'],
    [['transitions', 5], 'transitions[5]'],
  ])('refuses an extra field at %j without naming it', (path, place) => {
    const extra = changed(STATE, [...path, 'springfield'], 'secret');
    expect(problemOf(readState(extra, NO_ALIASES))).toBe(`${place} has a field that is not known.`);
  });

  it('refuses __proto__ as an extra field', () => {
    const text = JSON.stringify(STATE).replace('{"format"', '{"__proto__":{},"format"');
    expect(problemOf(readState(JSON.parse(text), NO_ALIASES))).toBe('The top level has a field that is not known.');
  });

  it('names the version of a later file before any field of it', () => {
    expect(problemOf(readState({ format: 'weather-source-history', stateVersion: 2, later: 1 }, NO_ALIASES))).toBe(
      `stateVersion ${WORD}.`
    );
  });

  it('refuses two series with one key, and accepts another scope or version', () => {
    const pegel = STATE.series[1];
    const withSeries = (extra: object): unknown => ({ ...STATE, series: [...STATE.series, { ...pegel, ...extra }] });
    expect(problemOf(readState(withSeries({}), NO_ALIASES))).toBe(
      'series[2] has the product, scope and probe version of an earlier one.'
    );
    expect(readState(withSeries({ scope: 'file' }), NO_ALIASES).ok).toBe(true);
    expect(readState(withSeries({ probeVersion: 2 }), NO_ALIASES).ok).toBe(true);
  });

  it('refuses an incident with no problem, because its start would be lost', () => {
    expect(problemOf(readState(changed(STATE, ['series', 1, 'problem'], null), NO_ALIASES))).toBe(
      'series[1] has an incident but no problem.'
    );
  });

  it('refuses runs that are out of order or share an ID', () => {
    for (const startedAt of [T0, '2026-12-14T05:59:59.999Z']) {
      expect(problemOf(readState(changed(STATE, ['runs', 1, 'startedAt'], startedAt), NO_ALIASES))).toBe(
        'runs[1] is not later than the one before it.'
      );
    }
    expect(problemOf(readState(changed(STATE, ['runs', 2, 'id'], 'a'), NO_ALIASES))).toBe(
      'runs[2] has the ID of an earlier one.'
    );
  });
});

describe('readState with a renamed product', () => {
  const renamed: unknown = JSON.parse(JSON.stringify(STATE).replaceAll('pegelonline', 'old-pegel'));

  it('changes the product everywhere, and keeps every incident ID', () => {
    const value = valueOf(readState(renamed, OLD_PEGEL));
    expect(value.series.map(series => series.product)).toEqual(['nea-rain', 'pegelonline']);
    expect(value.widespread?.products).toEqual(['nea-rain', 'pegelonline']);
    expect(value.series[1].incident?.id).toBe(`old-pegel@${T0}`);
    expect(value.series[1].incident?.previous).toBe('old-pegel@2026-12-10T06:00:00.000Z');
    expect(value.series[1].lastEnded?.id).toBe('old-pegel@2026-12-10T06:00:00.000Z');
    expect(value.transitions[0]).toEqual({
      type: 'opened',
      at: T1,
      runId: 'b',
      incidents: [{ ...PEGEL_CHANGE, id: `old-pegel@${T0}` }],
    });
    expect(value.transitions[5]).toMatchObject({ type: 'widespread-started', products: ['pegelonline'] });
    expect(readState(value, OLD_PEGEL)).toEqual({ ok: true, value });
  });

  it('refuses two series that become one', () => {
    const both = { ...STATE, series: [...STATE.series, { ...STATE.series[1], product: 'old-pegel' }] };
    expect(problemOf(readState(both, OLD_PEGEL))).toBe(
      'series[2] has the product, scope and probe version of an earlier one.'
    );
  });
});
