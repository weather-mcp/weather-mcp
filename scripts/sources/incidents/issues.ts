import { createHash } from 'crypto';
import { fieldsOf, incidentIdReader, integerFrom, listOf, oneOf, orNull, outcomeOf, refuse, refuseRepeats, time, where } from '../history/schema.js';
import type { ProductAliases, ReadOutcome, Reader } from '../history/schema.js';
import { INCIDENT_ENDINGS } from './facts.js';
import type { IssueText } from './render.js';

/** The issues that exist, as the planner sees them: the types, the strict reader, and what an action does. Pure. */

export const ISSUES_FORMAT = 'weather-source-practice-issues';
export const ISSUES_VERSION = 1;

export const ISSUE_ENDINGS = [...INCIDENT_ENDINGS, 'duplicate'] as const;
export type IssueEnding = (typeof ISSUE_ENDINGS)[number];

/** What this tool knows of an issue, beside its text. */
export interface IssueRecord {
  readonly incident: string;
  /** The incidents that the same issue reported before, old to new. */
  readonly earlier: readonly string[];
  /** How the tool closed it. A closed issue with null here was closed by a person. */
  readonly ended: IssueEnding | null;
  /** The start of the newest run in the history that it was written from. */
  readonly asOf: string;
}

export interface Issue extends IssueRecord {
  readonly number: number;
  readonly state: 'open' | 'closed';
  /**
   * A digest of the title and the text, and not the text: no reader can tell hostile words in a
   * free text from good ones.
   */
  readonly textDigest: string;
}

export type IssueAction =
  | { readonly kind: 'open'; readonly text: IssueText; readonly record: IssueRecord }
  | {
      readonly kind: 'update' | 'close' | 'reopen';
      readonly number: number;
      readonly text: IssueText;
      readonly record: IssueRecord;
    };

export const digestOf = ({ title, body }: IssueText): string =>
  createHash('sha256').update(`${title}\n\n${body}`).digest('hex');

/** The issues after the actions. A new issue gets the highest number so far plus 1. */
export function applyActions(issues: readonly Issue[], actions: readonly IssueAction[]): readonly Issue[] {
  let next = [...issues];
  for (const action of actions) {
    const textDigest = digestOf(action.text);
    if (action.kind === 'open') {
      const number = Math.max(0, ...next.map(issue => issue.number)) + 1;
      next.push({ number, state: 'open', textDigest, ...action.record });
    } else {
      const state = action.kind === 'close' ? 'closed' : 'open';
      next = next.map(issue =>
        issue.number === action.number ? { number: issue.number, state, textDigest, ...action.record } : issue
      );
    }
  }
  return next;
}

const digest = where(
  (value): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value),
  'is not a SHA-256 digest'
);

function issuesReader(aliases: ProductAliases): Reader<readonly Issue[]> {
  const incident = incidentIdReader(aliases);
  const issue = fieldsOf<Issue>(
    {
      number: integerFrom(1),
      state: oneOf(['open', 'closed']),
      textDigest: digest,
      incident,
      earlier: listOf(incident),
      ended: orNull(oneOf(ISSUE_ENDINGS)),
      asOf: time,
    },
    'refuse'
  );
  return (value, at) => {
    const issues = listOf(issue)(value, at);
    issues.forEach((one, index) => {
      const here = `${at}[${index}]`;
      const before = issues[index - 1];
      if (before !== undefined && before.number >= one.number) refuse(here, 'does not have a higher number than the one before it');
      refuseRepeats([...one.earlier, one.incident], id => id, `${here}.earlier`, 'is in the issue twice');
    });
    return issues;
  };
}

/** Reads a practice file, and refuses a field that it does not know. A refusal never quotes a value. */
export const readIssues = (value: unknown, aliases: ProductAliases): ReadOutcome<readonly Issue[]> =>
  outcomeOf(
    () =>
      fieldsOf<{ format: string; fileVersion: number; issues: readonly Issue[] }>(
        { format: oneOf([ISSUES_FORMAT]), fileVersion: oneOf([ISSUES_VERSION]), issues: issuesReader(aliases) },
        'refuse'
      )(value, '').issues
  );

export const issuesText = (issues: readonly Issue[]): string =>
  `${JSON.stringify({ format: ISSUES_FORMAT, fileVersion: ISSUES_VERSION, issues }, null, 2)}\n`;
