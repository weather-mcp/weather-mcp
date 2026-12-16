/** The text of an issue, whole. */

import { describe, it, expect } from 'vitest';
import { comparisonSentence, duplicateIssueText, endedIssueText, openIssueText } from '../../scripts/sources/incidents/render.js';
import type { ProductText } from '../../scripts/sources/incidents/render.js';
import type { EndedIncidentFacts, OpenIncident } from '../../scripts/sources/incidents/facts.js';
import { COMMIT, at } from '../helpers/sourceHistories.js';

const FACTS: ProductText = { title: 'River gauges', producer: 'The producer', tool: 'get_river_conditions', indexOnly: false };
const ID = `pegelonline@${at(0)}`;

const INCIDENT: OpenIncident = {
  product: 'pegelonline',
  id: ID,
  class: 'unreachable',
  since: at(0),
  openedAt: at(24),
  problemChecks: 3,
  lastHealthyAt: null,
  previous: null,
  scope: 'point',
  probeVersion: 1,
  last: { at: at(24), reason: 'timeout', probe: 'pegelonline-gauge', revision: COMMIT },
  openedTogether: [],
};
const NONE = { word: 'unverified', reason: 'no-second-check' } as const;

describe('openIssueText', () => {
  it('an incident with no conditional line', () => {
    expect(openIssueText(INCIDENT, [], NONE, FACTS)).toEqual({
      title: 'Weather source problem: pegelonline',
      body: `Repeated checks of this weather source found a problem. A check asks the source one small question. It says nothing about the weather itself.

- Product: \`pegelonline\` (River gauges)
- Producer: The producer
- Used by: \`get_river_conditions\`
- Problem: no answer
- First failure: 2026-12-01 00:00 UTC
- Last failure: 2026-12-02 00:00 UTC
- Last healthy check: none on record
- Problem checks: 3
- Incident: \`pegelonline@2026-12-01T00:00:00.000Z\`

Second check: **unverified**. No second check of this product is on hand.

To check it again, use a clean checkout of commit \`${COMMIT}\`, then run:

    npm run --silent sources:incidents -- replay --store history.json --incident pegelonline@2026-12-01T00:00:00.000Z
`,
    });
  });

  it('a warning index with every conditional line', () => {
    const incident: OpenIncident = {
      ...INCIDENT,
      lastHealthyAt: at(-6),
      previous: `pegelonline@${at(-99)}`,
      openedTogether: [`nea-rain@${at(0)}`, `nea-wbgt@${at(0)}`],
    };
    const earlier = [`pegelonline@${at(-400)}`, `pegelonline@${at(-200)}`];
    const mixed = { word: 'mixed', at: at(25), network: 'separate' } as const;
    expect(openIssueText(incident, earlier, mixed, { ...FACTS, indexOnly: true }).body).toBe(
      `Repeated checks of this weather source found a problem. A check asks the source one small question. It says nothing about the weather itself.
Only the list of warnings was read. No warning document was opened.

- Product: \`pegelonline\` (River gauges)
- Producer: The producer
- Used by: \`get_river_conditions\`
- Problem: no answer
- First failure: 2026-12-01 00:00 UTC
- Last failure: 2026-12-02 00:00 UTC
- Last healthy check: 2026-11-30 18:00 UTC
- Problem checks: 3
- Incident: \`${ID}\`
- Follows: \`pegelonline@${at(-99)}\`
- Earlier in this issue: \`pegelonline@${at(-400)}\`, \`pegelonline@${at(-200)}\`
- Opened in the same run, on the same host: \`nea-rain@${at(0)}\`, \`nea-wbgt@${at(0)}\`

Second check: **mixed**. A second check at 2026-12-02 01:00 UTC found the source healthy. The incident stays open until the checks in the history are healthy again. The person who ran it says that the two networks were separate.

To check it again, use a clean checkout of commit \`${COMMIT}\`, then run:

    npm run --silent sources:incidents -- replay --store history.json --incident ${ID}
`
    );
  });

  it('a previous incident that the issue reported already is named once', () => {
    const previous = `pegelonline@${at(-99)}`;
    const { body } = openIssueText({ ...INCIDENT, previous }, [previous], NONE, FACTS);
    expect(body).not.toContain('Follows');
    expect(body).toContain(`- Earlier in this issue: \`${previous}\``);
  });

  it.each([
    ['no commit', { ...INCIDENT.last, revision: null }, '2026-12-02 00:00 UTC'],
    ['no failure', null, 'not on record'],
  ])('%s on record: no command to repeat', (_case, last, shown) => {
    const { body } = openIssueText({ ...INCIDENT, last } as OpenIncident, [], NONE, FACTS);
    expect(body).toContain(`- Last failure: ${shown}\n`);
    expect(body).not.toContain('npm run');
    expect(
      body.endsWith(
        '\n\nThe commit of the last failure is not on record, so nobody can repeat the check in the same way.\n'
      )
    ).toBe(true);
  });
});

describe('comparisonSentence', () => {
  const T = '2026-12-02 01:00 UTC';
  const unknown = 'It is not known whether the two networks were separate.';
  it.each([
    [NONE, 'No second check of this product is on hand.'],
    [
      { word: 'unverified', reason: 'no-evidence', at: at(25) },
      `A second check at ${T} gave no evidence. It was limited, or no source answered it.`,
    ],
    [
      { word: 'unverified', reason: 'other-probe', at: at(25) },
      `A second check at ${T} used another version of the check, so the two cannot be compared.`,
    ],
    [
      { word: 'unverified', reason: 'other-revision', at: at(25) },
      `A second check at ${T} did not use the same commit, or a commit is not known, so the two cannot be compared.`,
    ],
    [
      { word: 'unverified', reason: 'too-far-apart', at: at(25) },
      `A second check at ${T} was more than 12 hours from the last failure, so the two cannot be compared.`,
    ],
    [
      { word: 'corroborated', at: at(25), network: 'unknown' },
      `A second check at ${T} found the same kind of problem. ${unknown}`,
    ],
    [
      { word: 'corroborated', at: at(25), network: 'shared' },
      `A second check at ${T} found the same kind of problem. Both checks used the same network, so a fault there can explain a problem in both.`,
    ],
    [
      { word: 'different', at: at(25), network: 'separate', class: 'contract' },
      `A second check at ${T} found another kind of problem: answer in a form the server cannot read. The person who ran it says that the two networks were separate.`,
    ],
    [
      { word: 'mixed', at: at(25), network: 'unknown' },
      `A second check at ${T} found the source healthy. The incident stays open until the checks in the history are healthy again. ${unknown}`,
    ],
  ] as const)('%o', (comparison, sentence) => {
    expect(comparisonSentence(comparison)).toBe(sentence);
  });
});

describe('an issue that ends', () => {
  const ended = (how: EndedIncidentFacts['how'], lastFailureAt: string | null = at(24)): EndedIncidentFacts => ({
    how,
    at: at(36),
    incident: { product: 'pegelonline', id: ID, class: 'unreachable', since: at(0), previous: null },
    lastFailureAt,
  });

  it.each([
    ['recovered', 'This incident ended as recovered, after two healthy checks in a row.'],
    ['superseded', 'This incident ended because the check itself changed. This is not a recovery.'],
    ['expired', 'This incident ended because no run checked the product for 90 days. This is not a recovery.'],
  ] as const)('%s', (how, sentence) => {
    expect(endedIssueText(ended(how), [], FACTS)).toEqual({
      title: 'Weather source problem: pegelonline',
      body: `Repeated checks of this weather source found a problem. A check asks the source one small question. It says nothing about the weather itself.

- Product: \`pegelonline\` (River gauges)
- Producer: The producer
- Used by: \`get_river_conditions\`
- Problem: no answer
- First failure: 2026-12-01 00:00 UTC
- Last failure: 2026-12-02 00:00 UTC
- Ended: 2026-12-02 12:00 UTC
- Incident: \`${ID}\`

${sentence}
`,
    });
  });

  it('with no failure left on record, and with earlier incidents', () => {
    const { body } = endedIssueText(ended('expired', null), [`pegelonline@${at(-99)}`], FACTS);
    expect(body).toContain('- Last failure: not on record\n');
    expect(body).toContain(`- Earlier in this issue: \`pegelonline@${at(-99)}\`\n`);
  });

  it('a duplicate points to the older issue and is not a recovery', () => {
    expect(duplicateIssueText(ID, 3)).toEqual({
      title: 'Weather source problem: pegelonline',
      body: `This issue reports the same incident as issue 3, which is older. Read that one. This is not a recovery.

- Incident: \`${ID}\`
`,
    });
  });
});
