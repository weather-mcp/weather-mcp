import { describe, it, expect } from 'vitest';
import { advance } from '../../scripts/sources/history/advance.js';
import type { ProductFacts } from '../../scripts/sources/history/advance.js';
import { emptyState } from '../../scripts/sources/history/schema.js';
import type {
  CheckedReport,
  HistoryResult,
  HistorySeries,
  HistoryState,
} from '../../scripts/sources/history/schema.js';
import type { ProbeReason } from '../../scripts/sources/probe/report.js';
import {
  CHECK_INTERVAL_MS,
  DUE_SLACK_MS,
  INTERVAL_OVERRIDES,
  MISSED_GRACE_MS,
  MISSED_SHOWN_MAX,
  MISSED_SHOWN_MS,
  dueProducts,
  intervalFor,
  missedWindows,
  renderMissed,
} from '../../scripts/sources/schedule/due.js';
import type { MissedWindow } from '../../scripts/sources/schedule/due.js';
import type { SourceProductId } from '../../src/sources/schema.js';

// Every limit here is a literal, so a changed constant turns a row red.
const MINUTE = 60000;
const HOUR = 3600000;
const DAY = 86400000;

const BASE_MS = Date.parse('2026-12-01T00:00:00.000Z');
const at = (offsetMs: number): string => new Date(BASE_MS + offsetMs).toISOString();

const ALL: readonly SourceProductId[] = [
  'eccc-swob',
  'nea-wbgt',
  'nea-rain',
  'nea-air-temperature',
  'nea-humidity',
  'pegelonline',
  'open-meteo-forecast',
  'smn-argentina-cap',
  'tci-emergency-alerts-cap',
];

function series(product: SourceProductId, times: readonly number[], probeVersion = 1): HistorySeries {
  const results: HistoryResult[] = times.map(offset => ({
    at: at(offset),
    reason: 'ok',
    held: false,
    probe: 'pegelonline-gauge',
    elapsedMs: 10,
  }));
  return {
    product,
    scope: 'point',
    probeVersion,
    startedAt: at(times[0] ?? 0),
    lastRunAt: at(times[times.length - 1] ?? 0),
    lastEvidenceAt: null,
    lastHealthyAt: null,
    problem: null,
    incident: null,
    lastEnded: null,
    results,
  };
}

const stateOf = (...all: HistorySeries[]): HistoryState => ({
  ...emptyState(at(0)),
  series: all,
});

describe('the constants', () => {
  it('are the settled values', () => {
    expect(CHECK_INTERVAL_MS).toBe(21600000);
    expect(DUE_SLACK_MS).toBe(1800000);
    expect(MISSED_GRACE_MS).toBe(3600000);
    expect(MISSED_SHOWN_MS).toBe(1209600000);
    expect(MISSED_SHOWN_MAX).toBe(50);
    expect(Object.keys(INTERVAL_OVERRIDES)).toEqual([]);
  });
});

describe('intervalFor', () => {
  it('reads an override by own key only', () => {
    expect(intervalFor('pegelonline', {})).toBe(21600000);
    expect(intervalFor('pegelonline', { pegelonline: 3600000 })).toBe(3600000);
    const inherited = Object.create({ pegelonline: 1 }) as Partial<Record<SourceProductId, number>>;
    expect(intervalFor('pegelonline', inherited)).toBe(21600000);
  });
});

describe('dueProducts', () => {
  it('takes every product of a new history, in the given order', () => {
    expect(dueProducts(emptyState(at(0)), ALL, BASE_MS)).toEqual(ALL);
    const reversed = [...ALL].reverse();
    expect(dueProducts(emptyState(at(0)), reversed, BASE_MS)).toEqual(reversed);
  });

  it('is due at exactly 5 h 30 min, and not 1 ms before', () => {
    const state = stateOf(series('pegelonline', [0]));
    expect(dueProducts(state, ['pegelonline'], BASE_MS + 19800000)).toEqual(['pegelonline']);
    expect(dueProducts(state, ['pegelonline'], BASE_MS + 19800000 - 1)).toEqual([]);
  });

  it('follows an override', () => {
    const state = stateOf(series('pegelonline', [0]));
    const overrides = { pegelonline: 2 * HOUR };
    expect(dueProducts(state, ['pegelonline'], BASE_MS + 90 * MINUTE, overrides)).toEqual(['pegelonline']);
    expect(dueProducts(state, ['pegelonline'], BASE_MS + 90 * MINUTE - 1, overrides)).toEqual([]);
  });

  it('takes a product never checked beside ones that are not due', () => {
    const state = stateOf(series('eccc-swob', [0]), series('pegelonline', [0]));
    expect(dueProducts(state, ['eccc-swob', 'nea-wbgt', 'pegelonline'], BASE_MS + HOUR)).toEqual(['nea-wbgt']);
  });

  it('gives nothing when nothing is due', () => {
    const state = stateOf(...ALL.map(product => series(product, [0])));
    expect(dueProducts(state, ALL, BASE_MS + HOUR)).toEqual([]);
  });

  it('is not due for a last run after now', () => {
    const state = stateOf(series('pegelonline', [DAY]));
    expect(dueProducts(state, ['pegelonline'], BASE_MS)).toEqual([]);
    // An interval shorter than the slack would otherwise take a run 1 minute ahead as due.
    const ahead = stateOf(series('pegelonline', [MINUTE]));
    expect(dueProducts(ahead, ['pegelonline'], BASE_MS, { pegelonline: 1 })).toEqual([]);
    expect(dueProducts(ahead, ['pegelonline'], BASE_MS + MINUTE, { pegelonline: 1 })).toEqual(['pegelonline']);
  });

  it('reads the newest of every series of the product', () => {
    // A new probe version started a series; the old one is stale.
    const state = stateOf(series('pegelonline', [0], 1), series('pegelonline', [6 * HOUR], 2));
    expect(dueProducts(state, ['pegelonline'], BASE_MS + 7 * HOUR)).toEqual([]);
    const reversed = stateOf(series('pegelonline', [6 * HOUR], 2), series('pegelonline', [0], 1));
    expect(dueProducts(reversed, ['pegelonline'], BASE_MS + 7 * HOUR)).toEqual([]);
    expect(dueProducts(state, ['pegelonline'], BASE_MS + 6 * HOUR + 19800000)).toEqual(['pegelonline']);
  });
});

describe('dueProducts after a recorded run', () => {
  const FACTS = new Map<SourceProductId, ProductFacts>(
    ALL.map(product => [product, { host: `host-${product}`, isWarning: false }])
  );
  const report = (startMs: number, reasons: Partial<Record<SourceProductId, ProbeReason>>): CheckedReport => ({
    revision: null,
    startedAt: at(startMs),
    elapsedMs: 1000,
    results: Object.entries(reasons).map(([product, reason]) => ({
      product: product as SourceProductId,
      probe: 'pegelonline-gauge',
      probeVersion: 1,
      scope: 'point',
      reason: reason as ProbeReason,
      elapsedMs: 10,
    })),
  });
  const record = (
    state: HistoryState,
    startMs: number,
    reasons: Partial<Record<SourceProductId, ProbeReason>>,
    id: string
  ) => {
    const outcome = advance(
      state,
      report(startMs, reasons),
      { id, runner: 'test', products: FACTS },
      BASE_MS + startMs
    );
    if (outcome.kind !== 'advanced') throw new Error(outcome.kind);
    return outcome.state;
  };

  it('is not due for a rate-limited or unverified result in a mixed run, until the interval', () => {
    const state = record(
      emptyState(at(0)),
      0,
      {
        'eccc-swob': 'ok',
        pegelonline: 'rate-limited',
        'nea-wbgt': 'host-rate-limited',
      },
      'run-1'
    );
    const three: SourceProductId[] = ['eccc-swob', 'nea-wbgt', 'pegelonline'];
    expect(dueProducts(state, three, BASE_MS + HOUR)).toEqual([]);
    expect(dueProducts(state, three, BASE_MS + 19800000 - 1)).toEqual([]);
    expect(dueProducts(state, three, BASE_MS + 19800000)).toEqual(three);
  });

  it('leaves every due product due after a run that gave no evidence', () => {
    const first = record(emptyState(at(0)), 0, { 'eccc-swob': 'ok', pegelonline: 'ok' }, 'run-1');
    const due = dueProducts(first, ALL, BASE_MS + 6 * HOUR);
    expect(due).toEqual(ALL);
    const after = record(
      first,
      6 * HOUR,
      {
        'eccc-swob': 'run-limit',
        pegelonline: 'no-host-answered',
        'nea-wbgt': 'host-rate-limited',
      },
      'run-2'
    );
    expect(dueProducts(after, ALL, BASE_MS + 7 * HOUR)).toEqual(due);
  });
});

describe('missedWindows', () => {
  const hourly = (from: number, to: number): number[] =>
    Array.from({ length: (to - from) / HOUR + 1 }, (_unused, index) => from + index * HOUR);

  it('finds none for a dropped hour', () => {
    const times = hourly(0, 10 * HOUR).filter(offset => offset !== 5 * HOUR);
    expect(missedWindows(stateOf(series('pegelonline', times)), ['pegelonline'], BASE_MS + 10 * HOUR)).toEqual([]);
  });

  it('finds none for a gap of exactly 7 h, and one for 1 ms more', () => {
    const exact = stateOf(series('pegelonline', [0, 25200000]));
    expect(missedWindows(exact, ['pegelonline'], BASE_MS + 25200000)).toEqual([]);
    const over = stateOf(series('pegelonline', [0, 25200000 + 1]));
    expect(missedWindows(over, ['pegelonline'], BASE_MS + 25200000 + 1)).toEqual([
      { product: 'pegelonline', from: at(0), to: at(25200000 + 1) },
    ]);
  });

  it('adds an open window only past 7 h', () => {
    const state = stateOf(series('pegelonline', [0]));
    expect(missedWindows(state, ['pegelonline'], BASE_MS + 25200000)).toEqual([]);
    expect(missedWindows(state, ['pegelonline'], BASE_MS + 25200000 + 1)).toEqual([
      { product: 'pegelonline', from: at(0), to: null },
    ]);
  });

  it('follows an override', () => {
    const state = stateOf(series('pegelonline', [0, 3 * HOUR + 1]));
    expect(
      missedWindows(state, ['pegelonline'], BASE_MS + 3 * HOUR + 1, {
        pegelonline: 2 * HOUR,
      })
    ).toEqual([{ product: 'pegelonline', from: at(0), to: at(3 * HOUR + 1) }]);
  });

  it('has none for a product with no result', () => {
    expect(missedWindows(emptyState(at(0)), ALL, BASE_MS + 30 * DAY)).toEqual([]);
  });

  it('measures across a superseded series', () => {
    // Old series to 0 h, new one from 4 h: no gap. Each series alone has an 8 h gap from the other's end.
    const state = stateOf(series('pegelonline', [0, 8 * HOUR], 1), series('pegelonline', [4 * HOUR, 12 * HOUR], 2));
    expect(missedWindows(state, ['pegelonline'], BASE_MS + 12 * HOUR)).toEqual([]);
  });

  it('lists products in the given order, each old to new', () => {
    const state = stateOf(series('pegelonline', [0, 8 * HOUR, 16 * HOUR]), series('eccc-swob', [0, 8 * HOUR]));
    expect(missedWindows(state, ['pegelonline', 'eccc-swob'], BASE_MS + 16 * HOUR)).toEqual([
      { product: 'pegelonline', from: at(0), to: at(8 * HOUR) },
      { product: 'pegelonline', from: at(8 * HOUR), to: at(16 * HOUR) },
      { product: 'eccc-swob', from: at(0), to: at(8 * HOUR) },
      { product: 'eccc-swob', from: at(8 * HOUR), to: null },
    ]);
  });
});

describe('renderMissed', () => {
  const NOW = BASE_MS + 30 * DAY;

  it('prints None. when there is no window', () => {
    expect(renderMissed([], NOW)).toBe('## Missed check windows\n\nNone.\n');
  });

  it('prints open and closed windows, newest first', () => {
    const windows: MissedWindow[] = [
      {
        product: 'pegelonline',
        from: at(29 * DAY),
        to: at(29 * DAY + 8 * HOUR),
      },
      { product: 'eccc-swob', from: at(30 * DAY - 9 * HOUR), to: null },
    ];
    expect(renderMissed(windows, NOW)).toBe(
      [
        '## Missed check windows',
        '',
        '- `eccc-swob`: no result since 2026-12-30 15:00 UTC, 9 hours ago.',
        '- `pegelonline`: no result from 2026-12-30 00:00 UTC to 2026-12-30 08:00 UTC (8 hours).',
        '',
      ].join('\n')
    );
  });

  it('shows a window that ended exactly 14 days ago, and not 1 ms older', () => {
    const ended = (endMs: number): MissedWindow => ({
      product: 'pegelonline',
      from: at(0),
      to: new Date(endMs).toISOString(),
    });
    expect(renderMissed([ended(NOW - 1209600000)], NOW)).toContain('`pegelonline`');
    expect(renderMissed([ended(NOW - 1209600000 - 1)], NOW)).toBe('## Missed check windows\n\nNone.\n');
  });

  it('shows 50 of 51 windows and the rest as a count', () => {
    const windows: MissedWindow[] = Array.from({ length: 51 }, (_unused, index) => ({
      product: 'pegelonline',
      from: at(20 * DAY + index * 4 * HOUR),
      to: at(20 * DAY + index * 4 * HOUR + 8 * HOUR),
    }));
    const lines = renderMissed(windows, NOW).trimEnd().split('\n');
    expect(lines).toHaveLength(2 + 50 + 1);
    expect(lines[2]).toBe(
      `- \`pegelonline\`: no result from ${formatOf(20 * DAY + 50 * 4 * HOUR)} to ${formatOf(20 * DAY + 50 * 4 * HOUR + 8 * HOUR)} (8 hours).`
    );
    expect(lines[52]).toBe('- and 1 more');
  });
});

/** `2026-12-14 06:00 UTC` for an offset. */
function formatOf(offsetMs: number): string {
  const iso = at(offsetMs);
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}
