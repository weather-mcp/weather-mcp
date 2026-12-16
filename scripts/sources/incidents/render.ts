import { CLASS_WORDS, formatTime } from '../history/render.js';
import type { Comparison, Network } from './compare.js';
import type { EndedIncidentFacts, IncidentEnding, OpenIncident } from './facts.js';

/**
 * The title and the text of an issue. Pure. Every value comes from the registry, a closed word list, or a
 * field that the history's reader checked, so no upstream text can be in it.
 */

/** What the registry knows of a product. */
export interface ProductText {
  readonly title: string;
  readonly producer: string;
  readonly tool: string;
  /** The probe reads the list of warnings and opens none. */
  readonly indexOnly: boolean;
}

export interface IssueText {
  readonly title: string;
  readonly body: string;
}

const code = (text: string): string => `\`${text}\``;
const codes = (items: readonly string[]): string => items.map(code).join(', ');

const INTRODUCTION =
  'Repeated checks of this weather source found a problem. A check asks the source one small question. ' +
  'It says nothing about the weather itself.';
const INDEX_ONLY = 'Only the list of warnings was read. No warning document was opened.';

export const issueTitle = (product: string): string => `Weather source problem: ${product}`;

const NETWORK_SENTENCE: Readonly<Record<Network, string>> = {
  separate: 'The person who ran it says that the two networks were separate.',
  shared: 'Both checks used the same network, so a fault there can explain a problem in both.',
  unknown: 'It is not known whether the two networks were separate.',
};

/** What the two checks mean together, in one or two sentences. */
export function comparisonSentence(comparison: Comparison): string {
  if (comparison.word === 'unverified') {
    if (comparison.reason === 'no-second-check') return 'No second check of this product is on hand.';
    const start = `A second check at ${formatTime(comparison.at)}`;
    switch (comparison.reason) {
      case 'no-evidence':
        return `${start} gave no evidence. It was limited, or no source answered it.`;
      case 'other-probe':
        return `${start} used another version of the check, so the two cannot be compared.`;
      case 'other-revision':
        return `${start} did not use the same commit, or a commit is not known, so the two cannot be compared.`;
      case 'too-far-apart':
        return `${start} was more than 12 hours from the last failure, so the two cannot be compared.`;
    }
  }
  const start = `A second check at ${formatTime(comparison.at)}`;
  const network = NETWORK_SENTENCE[comparison.network];
  switch (comparison.word) {
    case 'corroborated':
      return `${start} found the same kind of problem. ${network}`;
    case 'different':
      return `${start} found another kind of problem: ${CLASS_WORDS[comparison.class]}. ${network}`;
    case 'mixed':
      return (
        `${start} found the source healthy. ` +
        `The incident stays open until the checks in the history are healthy again. ${network}`
      );
  }
}

const opening = (facts: ProductText): string =>
  facts.indexOnly ? `${INTRODUCTION}\n${INDEX_ONLY}` : INTRODUCTION;

const productLines = (product: string, facts: ProductText): string[] => [
  `- Product: ${code(product)} (${facts.title})`,
  `- Producer: ${facts.producer}`,
  `- Used by: ${code(facts.tool)}`,
];

const earlierLines = (earlier: readonly string[]): string[] =>
  earlier.length === 0 ? [] : [`- Earlier in this issue: ${codes(earlier)}`];

const bodyOf = (blocks: readonly string[]): string => `${blocks.join('\n\n')}\n`;

export function openIssueText(
  incident: OpenIncident,
  earlier: readonly string[],
  comparison: Comparison,
  facts: ProductText
): IssueText {
  const { last, previous } = incident;
  const list = [
    ...productLines(incident.product, facts),
    `- Problem: ${CLASS_WORDS[incident.class]}`,
    `- First failure: ${formatTime(incident.since)}`,
    `- Last failure: ${last === null ? 'not on record' : formatTime(last.at)}`,
    `- Last healthy check: ${incident.lastHealthyAt === null ? 'none on record' : formatTime(incident.lastHealthyAt)}`,
    `- Problem checks: ${incident.problemChecks}`,
    `- Incident: ${code(incident.id)}`,
    ...(previous === null || earlier.includes(previous) ? [] : [`- Follows: ${code(previous)}`]),
    ...earlierLines(earlier),
    ...(incident.openedTogether.length === 0
      ? []
      : [`- Opened in the same run, on the same host: ${codes(incident.openedTogether)}`]),
  ];
  const revision = last?.revision ?? null;
  const again =
    revision === null
      ? ['The commit of the last failure is not on record, so nobody can repeat the check in the same way.']
      : [
          `To check it again, use a clean checkout of commit ${code(revision)}, then run:`,
          `    npm run --silent sources:incidents -- replay --store history.json --incident ${incident.id}`,
        ];
  return {
    title: issueTitle(incident.product),
    body: bodyOf([
      opening(facts),
      list.join('\n'),
      `Second check: **${comparison.word}**. ${comparisonSentence(comparison)}`,
      ...again,
    ]),
  };
}

const ENDING_SENTENCE: Readonly<Record<IncidentEnding, string>> = {
  recovered: 'This incident ended as recovered, after two healthy checks in a row.',
  superseded: 'This incident ended because the check itself changed. This is not a recovery.',
  expired: 'This incident ended because no run checked the product for 90 days. This is not a recovery.',
};

/** Only facts that belong to the incident, so a close that comes late has the same text. */
export function endedIssueText(ended: EndedIncidentFacts, earlier: readonly string[], facts: ProductText): IssueText {
  const { incident, lastFailureAt } = ended;
  return {
    title: issueTitle(incident.product),
    body: bodyOf([
      opening(facts),
      [
        ...productLines(incident.product, facts),
        `- Problem: ${CLASS_WORDS[incident.class]}`,
        `- First failure: ${formatTime(incident.since)}`,
        `- Last failure: ${lastFailureAt === null ? 'not on record' : formatTime(lastFailureAt)}`,
        `- Ended: ${formatTime(ended.at)}`,
        `- Incident: ${code(incident.id)}`,
        ...earlierLines(earlier),
      ].join('\n'),
      ENDING_SENTENCE[ended.how],
    ]),
  };
}

export const duplicateIssueText = (incidentId: string, olderIssue: number): IssueText => ({
  title: issueTitle(incidentId.split('@')[0] ?? ''),
  body: bodyOf([
    `This issue reports the same incident as issue ${olderIssue}, which is older. Read that one. This is not a recovery.`,
    `- Incident: ${code(incidentId)}`,
  ]),
});
