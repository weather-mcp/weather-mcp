import type { SourceProductId } from '../../../src/sources/schema.js';
import { SILENCE_MS } from './policy.js';
import type {
  FailureClass,
  HistorySeries,
  HistoryState,
  HistoryTransition,
  TransitionIncident,
  WidespreadState,
} from './schema.js';

/** The two views of a history, as one plain object. Pure. */

export const VIEW_VERSION = 1;

const HOUR_MS = 3600000;
const DAY_MS = 24 * HOUR_MS;
const CHANGES_WINDOW_MS = 7 * DAY_MS;

export const CLASS_WORDS: Readonly<Record<FailureClass, string>> = {
  unreachable: 'no answer',
  refused: 'refused the request',
  contract: 'answer in a form the server cannot read',
  'no-data': 'no usable value',
  partial: 'partly usable',
  'check-fault': 'fault in the check itself',
};

export interface IncidentView {
  readonly product: SourceProductId;
  readonly id: string;
  readonly class: FailureClass;
  /** The first problem check. */
  readonly since: string;
  readonly openedAt: string;
  readonly lastEvidenceAt: string | null;
  readonly previous: string | null;
  /** Set when more than 36 hours have passed since the last check that gave evidence. */
  readonly unchecked: { readonly ms: number } | null;
}

export interface ProblemView {
  readonly product: SourceProductId;
  readonly class: FailureClass;
  readonly since: string;
  readonly checks: number;
  readonly lastEvidenceAt: string | null;
}

export interface QuietView {
  readonly product: SourceProductId;
  readonly lastEvidenceAt: string | null;
}

export interface ProductView {
  readonly product: SourceProductId;
  readonly checked: boolean;
  readonly lastHealthyAt: string | null;
  /** The start of the series. Only a product with no healthy check on record reads it. */
  readonly seriesSince: string | null;
  readonly status: 'incident' | 'problem' | 'none';
}

export interface HistoryView {
  readonly viewVersion: typeof VIEW_VERSION;
  readonly generatedAt: string;
  readonly historyCreatedAt: string;
  readonly runnerFault: { readonly runId: string; readonly runner: string; readonly at: string } | null;
  readonly widespread: WidespreadState | null;
  readonly openIncidents: readonly IncidentView[];
  readonly problems: readonly ProblemView[];
  readonly noRecentEvidence: readonly QuietView[];
  readonly products: readonly ProductView[];
  readonly changes: readonly HistoryTransition[];
}

/** `2026-12-14 06:00 UTC`, cut from the ISO string. */
export const formatTime = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;
const incidentCount = (count: number): string => (count === 1 ? 'an incident' : `${count} incidents`);

/** Whole hours below 48, whole days from 48 up, rounded down, never below 0. */
export function formatAge(ms: number): string {
  const hours = Math.max(0, Math.floor(ms / HOUR_MS));
  return hours < 48 ? plural(hours, 'hour') : plural(Math.floor(ms / DAY_MS), 'day');
}

/** The series that a run touched last. */
function currentSeries(state: HistoryState, product: SourceProductId): HistorySeries | undefined {
  let found: HistorySeries | undefined;
  for (const series of state.series) {
    if (series.product === product && (found === undefined || series.lastRunAt > found.lastRunAt)) found = series;
  }
  return found;
}

export function viewOf(state: HistoryState, products: readonly SourceProductId[], nowMs: number): HistoryView {
  const openIncidents: IncidentView[] = [];
  const problems: ProblemView[] = [];
  const noRecentEvidence: QuietView[] = [];
  const productViews: ProductView[] = [];

  for (const product of [...products].sort()) {
    const series = currentSeries(state, product);
    if (series === undefined) {
      productViews.push({ product, checked: false, lastHealthyAt: null, seriesSince: null, status: 'none' });
      continue;
    }
    const { incident, problem } = series;
    const sinceEvidenceMs = series.lastEvidenceAt === null ? null : nowMs - Date.parse(series.lastEvidenceAt);
    if (incident !== null && problem !== null) {
      openIncidents.push({
        product,
        id: incident.id,
        class: incident.class,
        since: problem.since,
        openedAt: incident.openedAt,
        lastEvidenceAt: series.lastEvidenceAt,
        previous: incident.previous,
        unchecked: sinceEvidenceMs !== null && sinceEvidenceMs > SILENCE_MS ? { ms: sinceEvidenceMs } : null,
      });
    } else if (problem !== null) {
      problems.push({
        product,
        class: problem.class,
        since: problem.since,
        checks: problem.count,
        lastEvidenceAt: series.lastEvidenceAt,
      });
    }
    if (sinceEvidenceMs === null || sinceEvidenceMs > SILENCE_MS) {
      noRecentEvidence.push({ product, lastEvidenceAt: series.lastEvidenceAt });
    }
    productViews.push({
      product,
      checked: true,
      lastHealthyAt: series.lastHealthyAt,
      seriesSince: series.startedAt,
      status: incident !== null ? 'incident' : problem !== null ? 'problem' : 'none',
    });
  }

  const newest = state.runs[state.runs.length - 1];
  return {
    viewVersion: VIEW_VERSION,
    generatedAt: new Date(nowMs).toISOString(),
    historyCreatedAt: state.createdAt,
    runnerFault:
      newest !== undefined && newest.diagnosis === 'runner'
        ? { runId: newest.id, runner: newest.runner, at: newest.startedAt }
        : null,
    widespread: state.widespread,
    openIncidents,
    problems,
    noRecentEvidence,
    products: productViews,
    // Something exactly 7 days old is shown.
    // Newest run first. The sort is stable, so one run keeps its own order.
    changes: state.transitions
      .filter(change => nowMs - Date.parse(change.at) <= CHANGES_WINDOW_MS)
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)),
  };
}

export const renderJson = (view: HistoryView): string => `${JSON.stringify(view, null, 2)}\n`;

const code = (text: string): string => `\`${text}\``;
const codes = (items: readonly string[]): string => items.map(code).join(', ');

function incidentList(incidents: readonly TransitionIncident[]): string {
  return incidents
    .map(one => (one.previous === null ? code(one.id) : `${code(one.id)} (follows ${code(one.previous)})`))
    .join(', ');
}

/** The line that `record` prints and that the Markdown lists. */
export function renderTransition(change: HistoryTransition): string {
  const where = `(run ${code(change.runId)}, ${formatTime(change.at)})`;
  switch (change.type) {
    case 'widespread-started':
      return `Proposed: mark a widespread failure. Most hosts checked had a problem. Products with a problem: ${codes(change.products)} ${where}.`;
    case 'widespread-ended':
      return `Proposed: end the widespread failure mark. Products that had a problem: ${codes(change.products)} ${where}.`;
    case 'opened': {
      const first = change.incidents[0];
      const words = first === undefined ? '' : ` (${CLASS_WORDS[first.class]})`;
      return `Proposed: open ${incidentCount(change.incidents.length)}${words}: ${incidentList(change.incidents)} ${where}.`;
    }
    case 'class-changed':
      return `Proposed: update ${incidentList(change.incidents)}. Was: ${CLASS_WORDS[change.formerClass]}. Now: ${CLASS_WORDS[change.incidents[0]?.class ?? change.formerClass]} ${where}.`;
    case 'recovered':
      return `Proposed: close ${incidentCount(change.incidents.length)} as recovered: ${incidentList(change.incidents)} ${where}.`;
    case 'superseded':
      return `Proposed: close ${incidentCount(change.incidents.length)} as superseded, because the probe changed. This is not a recovery: ${incidentList(change.incidents)} ${where}.`;
    case 'expired':
      return `Proposed: close ${incidentCount(change.incidents.length)} as expired, because no run checked the product for 90 days: ${incidentList(change.incidents)} ${where}.`;
  }
}

function incidentLine(one: IncidentView, nowMs: number): string {
  const parts = [
    `- ${code(one.product)}: ${CLASS_WORDS[one.class]}.`,
    `Problem since ${formatTime(one.since)}.`,
    `Opened ${formatTime(one.openedAt)}.`,
    one.lastEvidenceAt === null
      ? 'No check has given evidence.'
      : `Last check with evidence: ${formatTime(one.lastEvidenceAt)}.`,
  ];
  if (one.previous !== null) parts.push(`Follows ${code(one.previous)}.`);
  if (one.unchecked !== null)
    parts.push(`Nobody has checked it for ${formatAge(nowMs - Date.parse(one.lastEvidenceAt ?? ''))}.`);
  return parts.join(' ');
}

function productRow(one: ProductView): string {
  if (!one.checked) return `| ${code(one.product)} | not checked yet | - |`;
  const healthy =
    one.lastHealthyAt === null
      ? `not known since the history starts on ${formatTime(one.seriesSince ?? '')}`
      : formatTime(one.lastHealthyAt);
  const note =
    one.status === 'incident' ? 'open incident' : one.status === 'problem' ? 'problem, not yet an incident' : '-';
  return `| ${code(one.product)} | ${healthy} | ${note} |`;
}

const section = (heading: string, lines: readonly string[]): string =>
  `## ${heading}\n\n${lines.length === 0 ? 'None.' : lines.join('\n')}`;

export function renderMarkdown(view: HistoryView): string {
  const nowMs = Date.parse(view.generatedAt);
  const blocks: string[] = [
    '# Weather source history',
    `Generated ${formatTime(view.generatedAt)}. The history starts on ${formatTime(view.historyCreatedAt)}. Times are UTC.`,
  ];
  if (view.widespread !== null) {
    blocks.push(
      `## Widespread failure\n\nMost hosts checked have had a problem since ${formatTime(view.widespread.since)}. Problem checks in these runs are not counted. Healthy checks still count.\n\nProducts with a problem: ${codes(view.widespread.products)}.`
    );
  }
  if (view.runnerFault !== null) {
    const { runId, runner, at } = view.runnerFault;
    blocks.push(
      `## Runner fault\n\nThe newest run (${code(runId)}, runner ${code(runner)}, ${formatTime(at)}) gave no evidence about any source. It says nothing about the sources.`
    );
  }
  blocks.push(
    section(
      'Open incidents',
      view.openIncidents.map(one => incidentLine(one, nowMs))
    ),
    section(
      'Problems that are not yet incidents',
      view.problems.map(
        one =>
          `- ${code(one.product)}: ${CLASS_WORDS[one.class]}. ${plural(one.checks, 'problem check')} since ${formatTime(one.since)}.`
      )
    ),
    section(
      'No recent evidence',
      view.noRecentEvidence.map(one =>
        one.lastEvidenceAt === null
          ? `- ${code(one.product)}: no check has given evidence.`
          : `- ${code(one.product)}: last evidence ${formatTime(one.lastEvidenceAt)}, ${formatAge(nowMs - Date.parse(one.lastEvidenceAt))} ago.`
      )
    ),
    `## All products\n\n| Product | Last healthy check | Note |\n| --- | --- | --- |\n${view.products.map(productRow).join('\n')}`,
    section(
      'Changes in the last 7 days',
      view.changes.map(change => `- ${renderTransition(change)}`)
    )
  );
  return `${blocks.join('\n\n')}\n`;
}
