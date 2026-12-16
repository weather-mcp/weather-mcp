import type { SourceProductId } from '../../../src/sources/schema.js';
import type { HistoryState } from '../history/schema.js';
import { compareChecks } from './compare.js';
import type { SecondCheck } from './compare.js';
import { endingOf, openIncidents, recordedStarts } from './facts.js';
import type { OpenIncident } from './facts.js';
import { digestOf } from './issues.js';
import type { Issue, IssueAction, IssueRecord } from './issues.js';
import { duplicateIssueText, endedIssueText, openIssueText } from './render.js';
import type { ProductText } from './render.js';

/**
 * What should change in the issues, so that they say what the history says. Pure.
 *
 * It compares two states and never replays events. So a run that repeats plans nothing, and the next run makes
 * good a run that was lost. One limit follows: an incident that opens and ends between two plans makes no issue.
 */

/** An open issue whose incident is nowhere in the history. Missing is not ended, so a person must look. */
export interface Attention {
  readonly number: number;
  readonly incident: string;
}

export type ReportPlan =
  | { readonly kind: 'planned'; readonly actions: readonly IssueAction[]; readonly attention: readonly Attention[] }
  /** The newest run is older than a run that an issue was written from already. */
  | { readonly kind: 'refused'; readonly reason: 'older-history' };

const idsOf = (issue: Issue): readonly string[] => [...issue.earlier, issue.incident];

/** The oldest issue of each incident, and the others with the number of the one that they repeat. */
function splitDuplicates(issues: readonly Issue[]): {
  kept: readonly Issue[];
  duplicates: readonly { readonly issue: Issue; readonly of: number }[];
} {
  const kept: Issue[] = [];
  const duplicates: { issue: Issue; of: number }[] = [];
  for (const issue of [...issues].sort((a, b) => a.number - b.number)) {
    if (issue.ended === 'duplicate' && issue.state === 'closed') continue;
    const older = kept.find(one => idsOf(one).some(id => idsOf(issue).includes(id)));
    if (older === undefined) kept.push(issue);
    else duplicates.push({ issue, of: older.number });
  }
  return { kept, duplicates };
}

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((item, index) => item === b[index]);

export function planReports(
  history: HistoryState,
  issues: readonly Issue[],
  second: SecondCheck | null,
  facts: ReadonlyMap<SourceProductId, ProductText>
): ReportPlan {
  const asOf = history.runs[history.runs.length - 1]?.startedAt;
  // ISO times of one length sort as text.
  if (issues.some(issue => asOf === undefined || asOf < issue.asOf)) {
    return { kind: 'refused', reason: 'older-history' };
  }
  if (asOf === undefined) return { kind: 'planned', actions: [], attention: [] };

  const textFacts = (product: SourceProductId): ProductText => {
    const known = facts.get(product);
    if (known === undefined) throw new Error('A product has no registry facts.');
    return known;
  };
  const recorded = recordedStarts(history);
  const actions: IssueAction[] = [];
  const attention: Attention[] = [];
  const { kept, duplicates } = splitDuplicates(issues);

  for (const { issue, of } of duplicates) {
    if (issue.state === 'closed') continue;
    actions.push({
      kind: 'close',
      number: issue.number,
      text: duplicateIssueText(issue.incident, of),
      record: { incident: issue.incident, earlier: issue.earlier, ended: 'duplicate', asOf },
    });
  }

  const taken = new Set<number>();
  const reportOpen = (incident: OpenIncident): void => {
    const own = kept.find(issue => idsOf(issue).includes(incident.id));
    const match =
      own ?? kept.find(issue => incident.previous !== null && !taken.has(issue.number) && idsOf(issue).includes(incident.previous));
    if (match !== undefined) {
      if (taken.has(match.number)) return;
      taken.add(match.number);
      // A person closed it. That stands until another incident follows this one.
      if (match.state === 'closed' && match.ended === null && match.incident === incident.id) return;
    }
    const earlier = match === undefined ? [] : idsOf(match).filter(id => id !== incident.id);
    const record: IssueRecord = { incident: incident.id, earlier, ended: null, asOf };
    const comparison = compareChecks(incident, second, recorded);
    const text = openIssueText(incident, earlier, comparison, textFacts(incident.product));
    if (match === undefined) {
      actions.push({ kind: 'open', text, record });
    } else if (match.state === 'closed') {
      actions.push({ kind: 'reopen', number: match.number, text, record });
    } else if (
      match.textDigest !== digestOf(text) ||
      match.incident !== incident.id ||
      match.ended !== null ||
      !sameList(match.earlier, earlier)
    ) {
      actions.push({ kind: 'update', number: match.number, text, record });
    }
  };
  openIncidents(history).forEach(reportOpen);

  for (const issue of kept) {
    if (issue.state === 'closed' || taken.has(issue.number)) continue;
    const ended = endingOf(history, issue.incident);
    if (ended === null) {
      attention.push({ number: issue.number, incident: issue.incident });
      continue;
    }
    actions.push({
      kind: 'close',
      number: issue.number,
      text: endedIssueText(ended, issue.earlier, textFacts(ended.incident.product)),
      record: { incident: issue.incident, earlier: issue.earlier, ended: ended.how, asOf },
    });
  }
  return { kind: 'planned', actions, attention };
}
