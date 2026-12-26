import { describe, it, expect } from 'vitest';
import { advance } from '../../scripts/sources/history/advance.js';
import type { ProductFacts } from '../../scripts/sources/history/advance.js';
import {
  formatAge,
  formatTime,
  renderJson,
  renderMarkdown,
  renderTransition,
  viewOf,
} from '../../scripts/sources/history/render.js';
import { SILENCE_MS } from '../../scripts/sources/history/policy.js';
import { emptyState } from '../../scripts/sources/history/schema.js';
import type {
  CheckedReport,
  FailureClass,
  HistoryState,
  TransitionIncident,
} from '../../scripts/sources/history/schema.js';
import type { ProbeReason, ProbeScope } from '../../scripts/sources/probe/report.js';
import type { ProbeId, SourceProductId } from '../../src/sources/schema.js';

const HOUR = 3600000;
const DAY = 86400000;
const BASE_MS = Date.parse('2026-12-01T00:00:00.000Z');
const at = (offsetMs: number): string => new Date(BASE_MS + offsetMs).toISOString();

const PRODUCT_IDS: readonly SourceProductId[] = [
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

const PROBE_OF: Readonly<Record<SourceProductId, ProbeId>> = {
  'eccc-swob': 'eccc-swob-station',
  'nea-wbgt': 'nea-station-file',
  'nea-rain': 'nea-station-file',
  'nea-air-temperature': 'nea-station-file',
  'nea-humidity': 'nea-station-file',
  pegelonline: 'pegelonline-gauge',
  'open-meteo-forecast': 'open-meteo-forecast',
  'smn-argentina-cap': 'national-cap-index',
  'tci-emergency-alerts-cap': 'national-cap-index',
  'nve-avalanche': 'nve-avalanche-regions',
  'nve-landslide': 'nve-landslide-feed',
};

const SCOPE_OF: Readonly<Record<SourceProductId, ProbeScope>> = {
  'eccc-swob': 'sample',
  'nea-wbgt': 'file',
  'nea-rain': 'file',
  'nea-air-temperature': 'file',
  'nea-humidity': 'file',
  pegelonline: 'point',
  'open-meteo-forecast': 'point',
  'smn-argentina-cap': 'index-only',
  'tci-emergency-alerts-cap': 'index-only',
  'nve-avalanche': 'file',
  'nve-landslide': 'index-only',
};

const FACTS: ReadonlyMap<SourceProductId, ProductFacts> = new Map<SourceProductId, ProductFacts>([
  ['eccc-swob', { host: 'host-a', isWarning: false }],
  ['nea-wbgt', { host: 'host-b', isWarning: false }],
  ['nea-rain', { host: 'host-b', isWarning: false }],
  ['nea-air-temperature', { host: 'host-b', isWarning: false }],
  ['nea-humidity', { host: 'host-b', isWarning: false }],
  ['pegelonline', { host: 'host-c', isWarning: false }],
  ['open-meteo-forecast', { host: 'host-d', isWarning: false }],
  ['smn-argentina-cap', { host: 'host-e', isWarning: true }],
  ['tci-emergency-alerts-cap', { host: 'host-f', isWarning: true }],
]);

type Checks = Partial<Record<SourceProductId, ProbeReason>>;

function reportOf(t: number, checks: Checks): CheckedReport {
  return {
    revision: null,
    startedAt: at(t),
    elapsedMs: 15000,
    results: Object.entries(checks).map(([key, reason]) => {
      const product = key as SourceProductId;
      return {
        product,
        probe: PROBE_OF[product],
        probeVersion: 1,
        scope: SCOPE_OF[product],
        reason: reason as ProbeReason,
        elapsedMs: 40,
      };
    }),
  };
}

interface Step {
  readonly t: number;
  readonly checks: Checks;
}

function build(steps: readonly Step[]): HistoryState {
  let state = emptyState(at(-DAY));
  steps.forEach((step, index) => {
    const out = advance(
      state,
      reportOf(step.t, step.checks),
      { id: `run-${index + 1}`, runner: 'ci', products: FACTS },
      BASE_MS + step.t
    );
    if (out.kind !== 'advanced') throw new Error(`Step ${index} was not advanced`);
    state = out.state;
  });
  return state;
}

const NEA_DOWN: Checks = {
  'nea-wbgt': 'timeout',
  'nea-rain': 'timeout',
  'nea-air-temperature': 'timeout',
  'nea-humidity': 'timeout',
};
const NEA_UP: Checks = { 'nea-wbgt': 'ok', 'nea-rain': 'ok', 'nea-air-temperature': 'ok', 'nea-humidity': 'ok' };
const OTHERS_UP: Checks = { 'eccc-swob': 'ok', 'open-meteo-forecast': 'ok', 'smn-argentina-cap': 'ok' };

/** A bad month, told in hours from the base. See the test below for what each part must show. */
const BAD_STEPS: readonly Step[] = [
  {
    t: 0,
    checks: { ...OTHERS_UP, ...NEA_DOWN, pegelonline: 'http-refused', 'tci-emergency-alerts-cap': 'rate-limited' },
  },
  {
    t: 12 * HOUR,
    checks: { ...OTHERS_UP, ...NEA_DOWN, pegelonline: 'http-refused', 'tci-emergency-alerts-cap': 'rate-limited' },
  },
  {
    t: 24 * HOUR,
    checks: { ...OTHERS_UP, ...NEA_DOWN, pegelonline: 'http-refused', 'tci-emergency-alerts-cap': 'rate-limited' },
  },
  { t: 36 * HOUR, checks: { ...OTHERS_UP, ...NEA_UP, 'tci-emergency-alerts-cap': 'rate-limited' } },
  { t: 48 * HOUR, checks: { ...OTHERS_UP, ...NEA_UP, 'tci-emergency-alerts-cap': 'rate-limited' } },
  { t: 60 * HOUR, checks: { ...NEA_UP, 'nea-rain': 'stale-data' } },
  { t: 72 * HOUR, checks: { 'nea-rain': 'stale-data' } },
  { t: 76 * HOUR, checks: { 'open-meteo-forecast': 'partial-answer' } },
  { t: 84 * HOUR, checks: { 'nea-rain': 'stale-data' } },
  { t: 88 * HOUR, checks: { 'open-meteo-forecast': 'partial-answer', 'eccc-swob': 'ok' } },
  {
    t: 100 * HOUR,
    checks: { 'eccc-swob': 'timeout', 'nea-rain': 'timeout', 'nea-wbgt': 'ok', 'smn-argentina-cap': 'ok' },
  },
];
const BAD_NOW = BASE_MS + 104 * HOUR;

const lines = (...rows: string[]): string => `${rows.join('\n')}\n`;

const BAD_MARKDOWN =
  [
    '# Weather source history',
    '',
    'Generated 2026-12-05 08:00 UTC. The history starts on 2026-11-30 00:00 UTC. Times are UTC.',
    '',
    '## Widespread failure',
    '',
    'Most hosts checked have had a problem since 2026-12-05 04:00 UTC. Problem checks in these runs are not counted. Healthy checks still count.',
    '',
    'Products with a problem: `eccc-swob`, `nea-rain`.',
    '',
    '## Open incidents',
    '',
    '- `nea-rain`: no usable value. Problem since 2026-12-03 12:00 UTC. Opened 2026-12-04 12:00 UTC. Last check with evidence: 2026-12-04 12:00 UTC. Follows `nea-rain@2026-12-01T00:00:00.000Z`.',
    '- `pegelonline`: refused the request. Problem since 2026-12-01 00:00 UTC. Opened 2026-12-02 00:00 UTC. Last check with evidence: 2026-12-02 00:00 UTC. Nobody has checked it for 3 days.',
    '',
    '## Problems that are not yet incidents',
    '',
    '- `open-meteo-forecast`: partly usable. 2 problem checks since 2026-12-04 04:00 UTC.',
    '',
    '## No recent evidence',
    '',
    '- `nea-air-temperature`: last evidence 2026-12-03 12:00 UTC, 44 hours ago.',
    '- `nea-humidity`: last evidence 2026-12-03 12:00 UTC, 44 hours ago.',
    '- `pegelonline`: last evidence 2026-12-02 00:00 UTC, 3 days ago.',
    '- `tci-emergency-alerts-cap`: no check has given evidence.',
    '',
    '## All products',
    '',
    '| Product | Last healthy check | Note |',
    '| --- | --- | --- |',
    '| `eccc-swob` | 2026-12-04 16:00 UTC | - |',
    '| `nea-air-temperature` | 2026-12-03 12:00 UTC | - |',
    '| `nea-humidity` | 2026-12-03 12:00 UTC | - |',
    '| `nea-rain` | 2026-12-03 00:00 UTC | open incident |',
    '| `nea-wbgt` | 2026-12-05 04:00 UTC | - |',
    '| `open-meteo-forecast` | 2026-12-03 00:00 UTC | problem, not yet an incident |',
    '| `pegelonline` | not known since the history starts on 2026-12-01 00:00 UTC | open incident |',
    '| `smn-argentina-cap` | 2026-12-05 04:00 UTC | - |',
    '| `tci-emergency-alerts-cap` | not known since the history starts on 2026-12-01 00:00 UTC | - |',
    '',
    '## Changes in the last 7 days',
    '',
    '- Proposed: mark a widespread failure. Most hosts checked had a problem. Products with a problem: `eccc-swob`, `nea-rain` (run `run-11`, 2026-12-05 04:00 UTC).',
    '- Proposed: open an incident (no usable value): `nea-rain@2026-12-03T12:00:00.000Z` (follows `nea-rain@2026-12-01T00:00:00.000Z`) (run `run-9`, 2026-12-04 12:00 UTC).',
    '- Proposed: close an incident as recovered: `nea-air-temperature@2026-12-01T00:00:00.000Z` (run `run-5`, 2026-12-03 00:00 UTC).',
    '- Proposed: close an incident as recovered: `nea-humidity@2026-12-01T00:00:00.000Z` (run `run-5`, 2026-12-03 00:00 UTC).',
    '- Proposed: close an incident as recovered: `nea-rain@2026-12-01T00:00:00.000Z` (run `run-5`, 2026-12-03 00:00 UTC).',
    '- Proposed: close an incident as recovered: `nea-wbgt@2026-12-01T00:00:00.000Z` (run `run-5`, 2026-12-03 00:00 UTC).',
    '- Proposed: open 4 incidents (no answer): `nea-air-temperature@2026-12-01T00:00:00.000Z`, `nea-humidity@2026-12-01T00:00:00.000Z`, `nea-rain@2026-12-01T00:00:00.000Z`, `nea-wbgt@2026-12-01T00:00:00.000Z` (run `run-3`, 2026-12-02 00:00 UTC).',
    '- Proposed: open an incident (refused the request): `pegelonline@2026-12-01T00:00:00.000Z` (run `run-3`, 2026-12-02 00:00 UTC).',
  ].join('\n') + '\n';

const BAD_VIEW: unknown = {
  viewVersion: 1,
  generatedAt: '2026-12-05T08:00:00.000Z',
  historyCreatedAt: '2026-11-30T00:00:00.000Z',
  runnerFault: null,
  widespread: { since: '2026-12-05T04:00:00.000Z', products: ['eccc-swob', 'nea-rain'] },
  openIncidents: [
    {
      product: 'nea-rain',
      id: 'nea-rain@2026-12-03T12:00:00.000Z',
      class: 'no-data',
      since: '2026-12-03T12:00:00.000Z',
      openedAt: '2026-12-04T12:00:00.000Z',
      lastEvidenceAt: '2026-12-04T12:00:00.000Z',
      previous: 'nea-rain@2026-12-01T00:00:00.000Z',
      unchecked: null,
    },
    {
      product: 'pegelonline',
      id: 'pegelonline@2026-12-01T00:00:00.000Z',
      class: 'refused',
      since: '2026-12-01T00:00:00.000Z',
      openedAt: '2026-12-02T00:00:00.000Z',
      lastEvidenceAt: '2026-12-02T00:00:00.000Z',
      previous: null,
      unchecked: { ms: 288000000 },
    },
  ],
  problems: [
    {
      product: 'open-meteo-forecast',
      class: 'partial',
      since: '2026-12-04T04:00:00.000Z',
      checks: 2,
      lastEvidenceAt: '2026-12-04T16:00:00.000Z',
    },
  ],
  noRecentEvidence: [
    { product: 'nea-air-temperature', lastEvidenceAt: '2026-12-03T12:00:00.000Z' },
    { product: 'nea-humidity', lastEvidenceAt: '2026-12-03T12:00:00.000Z' },
    { product: 'pegelonline', lastEvidenceAt: '2026-12-02T00:00:00.000Z' },
    { product: 'tci-emergency-alerts-cap', lastEvidenceAt: null },
  ],
  products: [
    {
      product: 'eccc-swob',
      checked: true,
      lastHealthyAt: '2026-12-04T16:00:00.000Z',
      seriesSince: '2026-12-01T00:00:00.000Z',
      status: 'none',
    },
    {
      product: 'nea-air-temperature',
      checked: true,
      lastHealthyAt: '2026-12-03T12:00:00.000Z',
      seriesSince: '2026-12-01T00:00:00.000Z',
      status: 'none',
    },
    {
      product: 'nea-humidity',
      checked: true,
      lastHealthyAt: '2026-12-03T12:00:00.000Z',
      seriesSince: '2026-12-01T00:00:00.000Z',
      status: 'none',
    },
    {
      product: 'nea-rain',
      checked: true,
      lastHealthyAt: '2026-12-03T00:00:00.000Z',
      seriesSince: '2026-12-01T00:00:00.000Z',
      status: 'incident',
    },
    {
      product: 'nea-wbgt',
      checked: true,
      lastHealthyAt: '2026-12-05T04:00:00.000Z',
      seriesSince: '2026-12-01T00:00:00.000Z',
      status: 'none',
    },
    {
      product: 'open-meteo-forecast',
      checked: true,
      lastHealthyAt: '2026-12-03T00:00:00.000Z',
      seriesSince: '2026-12-01T00:00:00.000Z',
      status: 'problem',
    },
    {
      product: 'pegelonline',
      checked: true,
      lastHealthyAt: null,
      seriesSince: '2026-12-01T00:00:00.000Z',
      status: 'incident',
    },
    {
      product: 'smn-argentina-cap',
      checked: true,
      lastHealthyAt: '2026-12-05T04:00:00.000Z',
      seriesSince: '2026-12-01T00:00:00.000Z',
      status: 'none',
    },
    {
      product: 'tci-emergency-alerts-cap',
      checked: true,
      lastHealthyAt: null,
      seriesSince: '2026-12-01T00:00:00.000Z',
      status: 'none',
    },
  ],
  changes: [
    {
      type: 'widespread-started',
      at: '2026-12-05T04:00:00.000Z',
      runId: 'run-11',
      products: ['eccc-swob', 'nea-rain'],
    },
    {
      type: 'opened',
      at: '2026-12-04T12:00:00.000Z',
      runId: 'run-9',
      incidents: [
        {
          product: 'nea-rain',
          id: 'nea-rain@2026-12-03T12:00:00.000Z',
          class: 'no-data',
          since: '2026-12-03T12:00:00.000Z',
          previous: 'nea-rain@2026-12-01T00:00:00.000Z',
        },
      ],
    },
    {
      type: 'recovered',
      at: '2026-12-03T00:00:00.000Z',
      runId: 'run-5',
      incidents: [
        {
          product: 'nea-air-temperature',
          id: 'nea-air-temperature@2026-12-01T00:00:00.000Z',
          class: 'unreachable',
          since: '2026-12-01T00:00:00.000Z',
          previous: null,
        },
      ],
    },
    {
      type: 'recovered',
      at: '2026-12-03T00:00:00.000Z',
      runId: 'run-5',
      incidents: [
        {
          product: 'nea-humidity',
          id: 'nea-humidity@2026-12-01T00:00:00.000Z',
          class: 'unreachable',
          since: '2026-12-01T00:00:00.000Z',
          previous: null,
        },
      ],
    },
    {
      type: 'recovered',
      at: '2026-12-03T00:00:00.000Z',
      runId: 'run-5',
      incidents: [
        {
          product: 'nea-rain',
          id: 'nea-rain@2026-12-01T00:00:00.000Z',
          class: 'unreachable',
          since: '2026-12-01T00:00:00.000Z',
          previous: null,
        },
      ],
    },
    {
      type: 'recovered',
      at: '2026-12-03T00:00:00.000Z',
      runId: 'run-5',
      incidents: [
        {
          product: 'nea-wbgt',
          id: 'nea-wbgt@2026-12-01T00:00:00.000Z',
          class: 'unreachable',
          since: '2026-12-01T00:00:00.000Z',
          previous: null,
        },
      ],
    },
    {
      type: 'opened',
      at: '2026-12-02T00:00:00.000Z',
      runId: 'run-3',
      incidents: [
        {
          product: 'nea-air-temperature',
          id: 'nea-air-temperature@2026-12-01T00:00:00.000Z',
          class: 'unreachable',
          since: '2026-12-01T00:00:00.000Z',
          previous: null,
        },
        {
          product: 'nea-humidity',
          id: 'nea-humidity@2026-12-01T00:00:00.000Z',
          class: 'unreachable',
          since: '2026-12-01T00:00:00.000Z',
          previous: null,
        },
        {
          product: 'nea-rain',
          id: 'nea-rain@2026-12-01T00:00:00.000Z',
          class: 'unreachable',
          since: '2026-12-01T00:00:00.000Z',
          previous: null,
        },
        {
          product: 'nea-wbgt',
          id: 'nea-wbgt@2026-12-01T00:00:00.000Z',
          class: 'unreachable',
          since: '2026-12-01T00:00:00.000Z',
          previous: null,
        },
      ],
    },
    {
      type: 'opened',
      at: '2026-12-02T00:00:00.000Z',
      runId: 'run-3',
      incidents: [
        {
          product: 'pegelonline',
          id: 'pegelonline@2026-12-01T00:00:00.000Z',
          class: 'refused',
          since: '2026-12-01T00:00:00.000Z',
          previous: null,
        },
      ],
    },
  ],
};

describe('the Markdown of a bad history', () => {
  const state = build(BAD_STEPS);
  const view = viewOf(state, PRODUCT_IDS, BAD_NOW);

  // Holds a widespread state; a pending problem; a relapse that follows the incident before it; a grouped open of four
  // products on one host; an incident that nobody has checked for 3 days; two products with no healthy check.
  it('is exactly this text', () => {
    expect(renderMarkdown(view)).toBe(BAD_MARKDOWN);
  });

  it('has the same facts in the JSON', () => {
    expect(JSON.parse(renderJson(view))).toEqual(BAD_VIEW);
    expect(renderJson(view).endsWith('}\n')).toBe(true);
  });

  it('names the start of the series and not of the history for a product with no healthy check', () => {
    // The history was made a day before its first run, so the two dates differ.
    expect(renderMarkdown(view)).toContain(
      '| `pegelonline` | not known since the history starts on 2026-12-01 00:00 UTC | open incident |'
    );
    expect(renderMarkdown(view)).not.toContain('not known since the history starts on 2026-11-30');
  });

  it('shows the start of the problem and the time it opened, apart', () => {
    expect(renderMarkdown(view)).toContain('Problem since 2026-12-03 12:00 UTC. Opened 2026-12-04 12:00 UTC.');
  });

  it('says how long nobody has checked an incident', () => {
    expect(renderMarkdown(view)).toContain('Nobody has checked it for 3 days.');
    expect(view.openIncidents.map(one => one.unchecked !== null)).toEqual([false, true]);
  });

  it('never prints "down" for a product that has no healthy check', () => {
    expect(renderMarkdown(view)).not.toMatch(/\bdown\b/i);
  });
});

const CALM_STEPS: readonly Step[] = [0, 12, 24].map(hours => ({
  t: hours * HOUR,
  checks: {
    ...OTHERS_UP,
    ...NEA_UP,
    'eccc-swob': 'ok',
    pegelonline: 'ok',
    'tci-emergency-alerts-cap': 'quiet-index',
  } as Checks,
}));

describe('the Markdown of a calm history', () => {
  it('is exactly this text', () => {
    const view = viewOf(build(CALM_STEPS), PRODUCT_IDS, BASE_MS + 26 * HOUR);
    expect(renderMarkdown(view)).toBe(
      lines(
        '# Weather source history',
        '',
        'Generated 2026-12-02 02:00 UTC. The history starts on 2026-11-30 00:00 UTC. Times are UTC.',
        '',
        '## Open incidents',
        '',
        'None.',
        '',
        '## Problems that are not yet incidents',
        '',
        'None.',
        '',
        '## No recent evidence',
        '',
        'None.',
        '',
        '## All products',
        '',
        '| Product | Last healthy check | Note |',
        '| --- | --- | --- |',
        '| `eccc-swob` | 2026-12-02 00:00 UTC | - |',
        '| `nea-air-temperature` | 2026-12-02 00:00 UTC | - |',
        '| `nea-humidity` | 2026-12-02 00:00 UTC | - |',
        '| `nea-rain` | 2026-12-02 00:00 UTC | - |',
        '| `nea-wbgt` | 2026-12-02 00:00 UTC | - |',
        '| `open-meteo-forecast` | 2026-12-02 00:00 UTC | - |',
        '| `pegelonline` | 2026-12-02 00:00 UTC | - |',
        '| `smn-argentina-cap` | 2026-12-02 00:00 UTC | - |',
        '| `tci-emergency-alerts-cap` | 2026-12-02 00:00 UTC | - |',
        '',
        '## Changes in the last 7 days',
        '',
        'None.'
      )
    );
  });
});

describe('an empty history', () => {
  it('lists every product as not checked yet', () => {
    const view = viewOf(emptyState(at(0)), ['pegelonline', 'eccc-swob'], BASE_MS + HOUR);
    expect(renderMarkdown(view)).toBe(
      lines(
        '# Weather source history',
        '',
        'Generated 2026-12-01 01:00 UTC. The history starts on 2026-12-01 00:00 UTC. Times are UTC.',
        '',
        '## Open incidents',
        '',
        'None.',
        '',
        '## Problems that are not yet incidents',
        '',
        'None.',
        '',
        '## No recent evidence',
        '',
        'None.',
        '',
        '## All products',
        '',
        '| Product | Last healthy check | Note |',
        '| --- | --- | --- |',
        '| `eccc-swob` | not checked yet | - |',
        '| `pegelonline` | not checked yet | - |',
        '',
        '## Changes in the last 7 days',
        '',
        'None.'
      )
    );
    expect(view.products.map(one => one.checked)).toEqual([false, false]);
  });
});

describe('a runner fault', () => {
  const state = build([
    { t: 0, checks: { ...OTHERS_UP, ...NEA_UP } },
    {
      t: 6 * HOUR,
      checks: { 'eccc-swob': 'run-limit', 'nea-rain': 'host-rate-limited', 'open-meteo-forecast': 'no-host-answered' },
    },
  ]);
  const view = viewOf(state, PRODUCT_IDS, BASE_MS + 7 * HOUR);

  it('comes first, and says that the sources are not to blame', () => {
    expect(view.runnerFault).toEqual({ runId: 'run-2', runner: 'ci', at: at(6 * HOUR) });
    expect(renderMarkdown(view)).toContain(
      lines(
        '# Weather source history',
        '',
        'Generated 2026-12-01 07:00 UTC. The history starts on 2026-11-30 00:00 UTC. Times are UTC.',
        '',
        '## Runner fault',
        '',
        'The newest run (`run-2`, runner `ci`, 2026-12-01 06:00 UTC) gave no evidence about any source. It says nothing about the sources.',
        '',
        '## Open incidents'
      ).trimEnd()
    );
  });

  it('is gone from the next run that has evidence', () => {
    const next = build([
      { t: 0, checks: { 'eccc-swob': 'run-limit' } },
      { t: 6 * HOUR, checks: { 'eccc-swob': 'ok' } },
    ]);
    const after = viewOf(next, PRODUCT_IDS, BASE_MS + 7 * HOUR);
    expect(after.runnerFault).toBeNull();
    expect(renderMarkdown(after)).not.toContain('Runner fault');
  });
});

describe('each kind of change, as one line', () => {
  const incident = (
    product: SourceProductId,
    cls: FailureClass,
    previous: string | null = null
  ): TransitionIncident => ({
    product,
    id: `${product}@2026-12-01T00:00:00.000Z`,
    class: cls,
    since: '2026-12-01T00:00:00.000Z',
    previous,
  });
  const base = { at: '2026-12-04T06:30:00.000Z', runId: 'run-7' };

  it('widespread-started', () => {
    expect(renderTransition({ ...base, type: 'widespread-started', products: ['eccc-swob', 'nea-rain'] })).toBe(
      'Proposed: mark a widespread failure. Most hosts checked had a problem. Products with a problem: `eccc-swob`, `nea-rain` (run `run-7`, 2026-12-04 06:30 UTC).'
    );
  });

  it('widespread-ended', () => {
    expect(renderTransition({ ...base, type: 'widespread-ended', products: ['eccc-swob'] })).toBe(
      'Proposed: end the widespread failure mark. Products that had a problem: `eccc-swob` (run `run-7`, 2026-12-04 06:30 UTC).'
    );
  });

  it('opened, for one incident and for a relapse', () => {
    expect(renderTransition({ ...base, type: 'opened', incidents: [incident('pegelonline', 'refused')] })).toBe(
      'Proposed: open an incident (refused the request): `pegelonline@2026-12-01T00:00:00.000Z` (run `run-7`, 2026-12-04 06:30 UTC).'
    );
    expect(
      renderTransition({
        ...base,
        type: 'opened',
        incidents: [incident('pegelonline', 'unreachable', 'pegelonline@2026-11-20T00:00:00.000Z')],
      })
    ).toBe(
      'Proposed: open an incident (no answer): `pegelonline@2026-12-01T00:00:00.000Z` (follows `pegelonline@2026-11-20T00:00:00.000Z`) (run `run-7`, 2026-12-04 06:30 UTC).'
    );
  });

  it('opened, for a group', () => {
    expect(
      renderTransition({
        ...base,
        type: 'opened',
        incidents: [incident('nea-humidity', 'unreachable'), incident('nea-rain', 'unreachable')],
      })
    ).toBe(
      'Proposed: open 2 incidents (no answer): `nea-humidity@2026-12-01T00:00:00.000Z`, `nea-rain@2026-12-01T00:00:00.000Z` (run `run-7`, 2026-12-04 06:30 UTC).'
    );
  });

  it('class-changed', () => {
    expect(
      renderTransition({
        ...base,
        type: 'class-changed',
        formerClass: 'unreachable',
        incidents: [incident('pegelonline', 'refused')],
      })
    ).toBe(
      'Proposed: update `pegelonline@2026-12-01T00:00:00.000Z`. Was: no answer. Now: refused the request (run `run-7`, 2026-12-04 06:30 UTC).'
    );
  });

  it('recovered, superseded and expired', () => {
    const one = [incident('pegelonline', 'refused')];
    expect(renderTransition({ ...base, type: 'recovered', incidents: one })).toBe(
      'Proposed: close an incident as recovered: `pegelonline@2026-12-01T00:00:00.000Z` (run `run-7`, 2026-12-04 06:30 UTC).'
    );
    expect(renderTransition({ ...base, type: 'superseded', incidents: one })).toBe(
      'Proposed: close an incident as superseded, because the probe changed. This is not a recovery: `pegelonline@2026-12-01T00:00:00.000Z` (run `run-7`, 2026-12-04 06:30 UTC).'
    );
    expect(
      renderTransition({ ...base, type: 'expired', incidents: [...one, incident('eccc-swob', 'unreachable')] })
    ).toBe(
      'Proposed: close 2 incidents as expired, because no run checked the product for 90 days: `pegelonline@2026-12-01T00:00:00.000Z`, `eccc-swob@2026-12-01T00:00:00.000Z` (run `run-7`, 2026-12-04 06:30 UTC).'
    );
  });
});

describe('the class words', () => {
  it('print one phrase for each class, in the lists of an open incident', () => {
    const words: readonly [string, Checks, string][] = [
      ['unreachable', { pegelonline: 'timeout' }, 'no answer'],
      ['refused', { pegelonline: 'http-refused' }, 'refused the request'],
      ['contract', { pegelonline: 'unusable-body' }, 'answer in a form the server cannot read'],
      ['no-data', { pegelonline: 'no-usable-reading' }, 'no usable value'],
      ['partial', { pegelonline: 'partial-answer' }, 'partly usable'],
      ['check-fault', { pegelonline: 'internal-error' }, 'fault in the check itself'],
    ];
    for (const [, checks, phrase] of words) {
      const view = viewOf(build([{ t: 0, checks }]), PRODUCT_IDS, BASE_MS + HOUR);
      expect(renderMarkdown(view)).toContain(
        `- \`pegelonline\`: ${phrase}. 1 problem check since 2026-12-01 00:00 UTC.`
      );
    }
  });
});

describe('every change line', () => {
  it('starts with Proposed:, in the Markdown list and in the line that record prints', () => {
    const view = viewOf(build(BAD_STEPS), PRODUCT_IDS, BAD_NOW);
    expect(view.changes.length).toBe(8);
    for (const change of view.changes) expect(renderTransition(change).startsWith('Proposed: ')).toBe(true);
    const listed = renderMarkdown(view).split('## Changes in the last 7 days\n\n')[1]?.trimEnd().split('\n') ?? [];
    expect(listed.length).toBe(8);
    expect(listed.every(line => line.startsWith('- Proposed: '))).toBe(true);
  });

  it('is newest first, and one run keeps its own order', () => {
    const view = viewOf(build(BAD_STEPS), PRODUCT_IDS, BAD_NOW);
    expect(view.changes.map(change => `${change.runId} ${change.type}`)).toEqual([
      'run-11 widespread-started',
      'run-9 opened',
      'run-5 recovered',
      'run-5 recovered',
      'run-5 recovered',
      'run-5 recovered',
      'run-3 opened',
      'run-3 opened',
    ]);
  });
});

describe('the window of the changes', () => {
  const state = build([0, 12, 24].map(hours => ({ t: hours * HOUR, checks: { pegelonline: 'timeout' } as Checks })));
  const openedAt = BASE_MS + 24 * HOUR;

  it('shows a change that is exactly 7 days old and drops one that is 1 ms older', () => {
    expect(viewOf(state, PRODUCT_IDS, openedAt + 7 * DAY).changes.length).toBe(1);
    expect(viewOf(state, PRODUCT_IDS, openedAt + 7 * DAY + 1).changes.length).toBe(0);
    expect(renderMarkdown(viewOf(state, PRODUCT_IDS, openedAt + 7 * DAY + 1))).toContain(
      '## Changes in the last 7 days\n\nNone.\n'
    );
  });

  it('says that nobody has checked an incident only after more than 36 hours', () => {
    const exactly = viewOf(state, PRODUCT_IDS, openedAt + 36 * HOUR);
    const past = viewOf(state, PRODUCT_IDS, openedAt + 36 * HOUR + 1);
    expect(exactly.openIncidents[0]?.unchecked).toBeNull();
    expect(exactly.noRecentEvidence).toEqual([]);
    expect(past.openIncidents[0]?.unchecked).toEqual({ ms: 129600001 });
    expect(past.noRecentEvidence.map(one => one.product)).toEqual(['pegelonline']);
    expect(SILENCE_MS).toBe(129600000);
  });
});

describe('times and ages', () => {
  it('cuts a time from the ISO string', () => {
    expect(formatTime('2026-12-14T06:05:59.999Z')).toBe('2026-12-14 06:05 UTC');
  });

  it('counts whole hours below 48 and whole days from 48, rounded down, never below 0', () => {
    expect(formatAge(-5 * HOUR)).toBe('0 hours');
    expect(formatAge(0)).toBe('0 hours');
    expect(formatAge(HOUR - 1)).toBe('0 hours');
    expect(formatAge(HOUR)).toBe('1 hour');
    expect(formatAge(47 * HOUR)).toBe('47 hours');
    expect(formatAge(48 * HOUR - 1)).toBe('47 hours');
    expect(formatAge(48 * HOUR)).toBe('2 days');
    expect(formatAge(72 * HOUR - 1)).toBe('2 days');
    expect(formatAge(3 * DAY)).toBe('3 days');
  });
});

describe('the zone of the process', () => {
  it('does not change a byte', () => {
    const view = viewOf(build(BAD_STEPS), PRODUCT_IDS, BAD_NOW);
    const original = process.env.TZ;
    const render = (zone: string): { markdown: string; json: string; sentinel: number } => {
      process.env.TZ = zone;
      return {
        markdown: renderMarkdown(view),
        json: renderJson(view),
        sentinel: new Date('2024-03-05T12:00:00Z').getDate(),
      };
    };
    try {
      const utc = render('UTC');
      const kiritimati = render('Pacific/Kiritimati');
      // The zone switch must have taken: it is already 6 March there.
      expect(utc.sentinel).toBe(5);
      expect(kiritimati.sentinel).toBe(6);
      expect(kiritimati.markdown).toBe(utc.markdown);
      expect(kiritimati.json).toBe(utc.json);
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });
});
