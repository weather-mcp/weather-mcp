/** What the planner does with a history and the issues that exist, one state against the other. */

import { describe, it, expect } from 'vitest';
import { emptyState, readState } from '../../scripts/sources/history/schema.js';
import type { HistoryState } from '../../scripts/sources/history/schema.js';
import type { SecondCheck } from '../../scripts/sources/incidents/compare.js';
import { applyActions } from '../../scripts/sources/incidents/issues.js';
import type { Issue } from '../../scripts/sources/incidents/issues.js';
import { planReports } from '../../scripts/sources/incidents/plan.js';
import type { ReportPlan } from '../../scripts/sources/incidents/plan.js';
import { TEXT_FACTS, at, historyOf, outage, reportOf, snapshots } from '../helpers/sourceHistories.js';
import type { Step } from '../helpers/sourceHistories.js';

type Planned = Extract<ReportPlan, { kind: 'planned' }>;

function plan(history: HistoryState, issues: readonly Issue[] = [], second: SecondCheck | null = null): Planned {
  const outcome = planReports(history, issues, second, TEXT_FACTS);
  if (outcome.kind !== 'planned') throw new Error('refused');
  return outcome;
}

/** Such as `open`, or `close 3 recovered`. */
const brief = ({ actions }: Planned): string[] =>
  actions.map(action =>
    [action.kind, 'number' in action ? action.number : null, action.record.ended].filter(part => part !== null).join(' ')
  );

/** Applies the plan. A second plan on the result must be empty. */
function settle(history: HistoryState, issues: readonly Issue[] = [], second: SecondCheck | null = null): readonly Issue[] {
  const next = applyActions(issues, plan(history, issues, second).actions);
  expect(plan(history, next, second).actions).toEqual([]);
  return next;
}

/** Each snapshot in turn, over one list of issues. */
const play = (states: readonly HistoryState[], issues: readonly Issue[] = []): readonly Issue[] =>
  states.reduce<readonly Issue[]>((now, state) => settle(state, now), issues);

const good = (...hours: number[]): Step[] => hours.map(hour => ({ hours: hour, checks: { pegelonline: 'ok' } }));
const bad = (...hours: number[]): Step[] => hours.map(hour => ({ hours: hour, checks: { pegelonline: 'timeout' } }));

const A = `pegelonline@${at(0)}`;
const B = `pegelonline@${at(42)}`;
const FIRST = outage();
const ENDED = [...FIRST, ...good(30, 36)];
/** It fails again soon after, so the second incident follows the first. */
const RELAPSE = [...ENDED, ...bad(42, 54, 66)];

describe('planReports: each row of the table', () => {
  it('an open incident with no issue: open', () => {
    const history = historyOf(FIRST);
    expect(brief(plan(history))).toEqual(['open']);
    expect(settle(history)).toMatchObject([{ number: 1, state: 'open', incident: A, earlier: [], ended: null, asOf: at(24) }]);
  });

  it('a previous incident that no issue reported: open, and the text names it', () => {
    const { actions } = plan(historyOf(RELAPSE));
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ kind: 'open', record: { incident: B, earlier: [] } });
    expect(actions[0]?.text.body).toContain(`- Follows: \`${A}\``);
  });

  it('a closed issue has the previous incident: reopen it', () => {
    const closed = play([historyOf(FIRST), historyOf(ENDED)]);
    expect(closed).toMatchObject([{ number: 1, state: 'closed', ended: 'recovered' }]);
    expect(brief(plan(historyOf(RELAPSE), closed))).toEqual(['reopen 1']);
    expect(settle(historyOf(RELAPSE), closed)).toMatchObject([
      { number: 1, state: 'open', incident: B, earlier: [A], ended: null },
    ]);
  });

  it('an open issue has the previous incident, because a close was lost: update it', () => {
    const open = settle(historyOf(FIRST));
    expect(brief(plan(historyOf(RELAPSE), open))).toEqual(['update 1']);
    expect(settle(historyOf(RELAPSE), open)).toMatchObject([{ number: 1, state: 'open', incident: B, earlier: [A] }]);
  });

  it('the text would differ: update. The text is the same: nothing, also after a newer run', () => {
    const open = settle(historyOf(FIRST));
    expect(brief(plan(historyOf([...FIRST, ...bad(30)]), open))).toEqual(['update 1']);
    expect(plan(historyOf([...FIRST, { hours: 30, checks: { 'eccc-swob': 'ok' } }]), open).actions).toEqual([]);
  });

  it('a change of class is an update', () => {
    const open = settle(historyOf(FIRST));
    const changed = plan(historyOf([...FIRST, { hours: 30, checks: { pegelonline: 'unusable-body' } }]), open);
    expect(brief(changed)).toEqual(['update 1']);
    expect(changed.actions[0]?.text.body).toContain('- Problem: answer in a form the server cannot read\n');
  });

  it('a person closed it: nothing while it goes on, nothing when it ends, and reopen for one that follows', () => {
    const closed = settle(historyOf(FIRST)).map(issue => ({ ...issue, state: 'closed' as const }));
    expect(plan(historyOf([...FIRST, ...bad(30)]), closed)).toEqual({ kind: 'planned', actions: [], attention: [] });
    expect(plan(historyOf(ENDED), closed)).toEqual({ kind: 'planned', actions: [], attention: [] });
    expect(brief(plan(historyOf(RELAPSE), closed))).toEqual(['reopen 1']);
    settle(historyOf(RELAPSE), closed);
  });

  it('an incident that ended: close, with the ending in words', () => {
    const open = settle(historyOf(FIRST));
    const recovered = historyOf(ENDED);
    expect(brief(plan(recovered, open))).toEqual(['close 1 recovered']);
    settle(recovered, open);
    const superseded = historyOf([...FIRST, { hours: 30, checks: { pegelonline: 'ok' }, scope: 'file' }]);
    expect(brief(plan(superseded, open))).toEqual(['close 1 superseded']);
    const expired = historyOf([...FIRST, { hours: 24 + 91 * 24, checks: { 'eccc-swob': 'ok' } }]);
    expect(brief(plan(expired, open))).toEqual(['close 1 expired']);
    settle(expired, open);
  });

  it('an incident in neither place: no action, and a person is asked to look', () => {
    const open = settle(historyOf(FIRST));
    const cut = { ...historyOf(ENDED), transitions: [] };
    expect(plan(cut, open)).toEqual({ kind: 'planned', actions: [], attention: [{ number: 1, incident: A }] });
  });

  it('two issues hold one incident: the older is kept and the other is closed as a duplicate', () => {
    const [one] = settle(historyOf(FIRST));
    const twice = [one as Issue, { ...(one as Issue), number: 2 }];
    const outcome = plan(historyOf(FIRST), twice);
    expect(brief(outcome)).toEqual(['close 2 duplicate']);
    expect(outcome.actions[0]?.text.body).toContain('the same incident as issue 1,');
    const after = settle(historyOf(FIRST), twice);
    expect(after).toMatchObject([{ number: 1, state: 'open' }, { number: 2, state: 'closed', ended: 'duplicate' }]);
    // It stays closed when the incident ends and when another one follows.
    expect(play([historyOf(ENDED), historyOf(RELAPSE)], after)).toMatchObject([
      { number: 1, state: 'open', incident: B },
      { number: 2, state: 'closed', ended: 'duplicate', incident: A },
    ]);
  });

  it('a duplicate that is closed already gets no action', () => {
    const [one] = settle(historyOf(FIRST));
    const twice = [one as Issue, { ...(one as Issue), number: 2, state: 'closed' as const }];
    expect(plan(historyOf(FIRST), twice).actions).toEqual([]);
  });

  it('a history older than any issue is refused whole, and an equal one is not', () => {
    const issues = settle(historyOf([...FIRST, ...bad(30)]));
    const refused = { kind: 'refused', reason: 'older-history' };
    expect(planReports(historyOf(FIRST), issues, null, TEXT_FACTS)).toEqual(refused);
    expect(planReports(emptyState(at(0)), issues, null, TEXT_FACTS)).toEqual(refused);
    expect(plan(historyOf([...FIRST, ...bad(30)]), issues).actions).toEqual([]);
    expect(plan(emptyState(at(0)))).toEqual({ kind: 'planned', actions: [], attention: [] });
  });
});

describe('planReports: other cases', () => {
  it('the tool closed the issue, and the history says that the incident is open: reopen', () => {
    const closed = play([historyOf(FIRST), historyOf(ENDED)]).map(issue => ({ ...issue, asOf: at(24) }));
    expect(brief(plan(historyOf(FIRST), closed))).toEqual(['reopen 1']);
    settle(historyOf(FIRST), closed);
  });

  it('a person reopened an issue that had ended: it is closed again', () => {
    const issues = play([historyOf(FIRST), historyOf(ENDED)]).map(issue => ({ ...issue, state: 'open' as const }));
    expect(brief(plan(historyOf(ENDED), issues))).toEqual(['close 1 recovered']);
    settle(historyOf(ENDED), issues);
  });

  it('a widespread failure opens nothing', () => {
    const wide = { pegelonline: 'timeout', 'eccc-swob': 'timeout', 'open-meteo-forecast': 'ok' } as const;
    const history = historyOf([0, 12, 24, 36].map(hours => ({ hours, checks: wide })));
    expect(history.widespread).not.toBeNull();
    expect(plan(history)).toEqual({ kind: 'planned', actions: [], attention: [] });
  });

  it('a healthy second check is a line in an issue that stays open', () => {
    const history = historyOf(FIRST);
    const second = { report: reportOf({ hours: 25, checks: { pegelonline: 'ok' } }), network: 'unknown' } as const;
    const outcome = plan(history, settle(history), second);
    expect(brief(outcome)).toEqual(['update 1']);
    expect(outcome.actions[0]?.text.body).toContain('Second check: **mixed**.');
    expect(settle(history, settle(history), second)).toMatchObject([{ state: 'open', ended: null }]);
  });

  it('an issue opens with no second check, and says so', () => {
    expect(plan(historyOf(FIRST)).actions[0]?.text.body).toContain('Second check: **unverified**.');
  });

  it('an open incident in an older series of the product is reported (a stored file can hold one)', () => {
    const history = historyOf(FIRST);
    const [older] = history.series;
    const newer = {
      ...older,
      scope: 'file',
      lastRunAt: at(30),
      lastEvidenceAt: at(30),
      lastHealthyAt: at(30),
      problem: null,
      incident: null,
      results: [],
    };
    const read = readState(JSON.parse(JSON.stringify({ ...history, series: [older, newer] })), new Map());
    if (!read.ok) throw new Error(read.problem);
    expect(plan(read.value).actions).toMatchObject([{ kind: 'open', record: { incident: A } }]);
    settle(read.value);
  });
});

describe('planReports: histories played in order', () => {
  const pair = (hours: number, rain: 'ok' | 'timeout', wbgt: 'ok' | 'timeout'): Step => ({
    hours,
    checks: { 'nea-rain': rain, 'nea-wbgt': wbgt },
  });
  // Every incident here stays open over two snapshots or more, and so does each ending until the last one.
  const STORIES: readonly (readonly [string, readonly Step[]])[] = [
    ['one outage that ends', [...FIRST, ...bad(30), ...good(36, 42, 48)]],
    ['a relapse', [...RELAPSE, ...bad(72)]],
    [
      'two products on one host that recover apart',
      [
        ...[0, 12, 24, 30].map(hours => pair(hours, 'timeout', 'timeout')),
        ...[36, 42, 48].map(hours => pair(hours, 'ok', 'timeout')),
        ...[54, 60, 66].map(hours => pair(hours, 'ok', 'ok')),
      ],
    ],
  ];
  const withoutTime = (issues: readonly Issue[]): unknown => issues.map(issue => ({ ...issue, asOf: '' }));

  it.each(STORIES)('%s: a repeat, a missed preview and a late one change nothing', (_story, steps) => {
    const states = snapshots(steps);
    const clean = play(states);
    expect(clean.length).toBeGreaterThan(0);
    states.forEach((state, index) => {
      expect(withoutTime(play([...states.slice(0, index + 1), state, ...states.slice(index + 1)]))).toEqual(withoutTime(clean));
      if (index < states.length - 1) {
        expect(withoutTime(play(states.filter((_, other) => other !== index)))).toEqual(withoutTime(clean));
      }
    });
    const early = states.slice(0, -1).at(-1) as HistoryState;
    const latest = clean.map(issue => ({ ...issue, asOf: at(steps.at(-1)?.hours ?? 0) }));
    expect(planReports(early, latest, null, TEXT_FACTS)).toEqual({ kind: 'refused', reason: 'older-history' });
  });

  it('two incidents at once are two issues that name each other and end apart', () => {
    const states = snapshots(STORIES[2]?.[1] ?? []);
    const opened = plan(states[2] as HistoryState).actions;
    expect(opened.map(action => action.record.incident)).toEqual([`nea-rain@${at(0)}`, `nea-wbgt@${at(0)}`]);
    expect(opened[0]?.text.body).toContain(`on the same host: \`nea-wbgt@${at(0)}\``);
    expect(opened[1]?.text.body).toContain(`on the same host: \`nea-rain@${at(0)}\``);
    expect(play(states.slice(0, 6))).toMatchObject([{ state: 'closed', ended: 'recovered' }, { state: 'open' }]);
    expect(play(states)).toMatchObject([{ state: 'closed' }, { state: 'closed', ended: 'recovered' }]);
  });

  it('a late start gives the same numbers as the openings did', () => {
    const steps: Step[] = [
      { hours: 0, checks: { pegelonline: 'timeout', 'eccc-swob': 'ok' } },
      ...[12, 24, 36, 42].map((hours): Step => ({ hours, checks: { pegelonline: 'timeout', 'eccc-swob': 'timeout', 'open-meteo-forecast': 'ok', 'nea-rain': 'ok' } })),
    ];
    const states = snapshots(steps);
    const clean = play(states);
    expect(clean.map(issue => issue.incident)).toEqual([A, `eccc-swob@${at(12)}`]);
    expect(withoutTime(play(states.slice(-1)))).toEqual(withoutTime(clean));
  });

  it('an incident that opens and is superseded between two previews makes no issue', () => {
    const states = snapshots([...FIRST, { hours: 30, checks: { pegelonline: 'ok' }, scope: 'file' }]);
    expect(play(states)).toMatchObject([{ state: 'closed', ended: 'superseded' }]);
    expect(play(states.filter((_, index) => index !== 2))).toEqual([]);
  });
});
