/** What a history says about its incidents, and what an incident and a second check mean together. */

import { describe, it, expect } from 'vitest';
import { MAX_APART_MS, compareChecks, notComparable } from '../../scripts/sources/incidents/compare.js';
import type { Network, SecondCheck } from '../../scripts/sources/incidents/compare.js';
import { endingOf, openIncidents, recordedStarts } from '../../scripts/sources/incidents/facts.js';
import type { OpenIncident } from '../../scripts/sources/incidents/facts.js';
import type { HistoryState } from '../../scripts/sources/history/schema.js';
import { COMMIT, OTHER_COMMIT, at, historyOf, outage, reportOf } from '../helpers/sourceHistories.js';
import type { Step } from '../helpers/sourceHistories.js';

const ID = `pegelonline@${at(0)}`;

function only(state: HistoryState): OpenIncident {
  const incidents = openIncidents(state);
  expect(incidents).toHaveLength(1);
  return incidents[0] as OpenIncident;
}

const second = (step: Partial<Step> = {}, network: Network = 'unknown'): SecondCheck => ({
  report: reportOf({ hours: 25, checks: { pegelonline: 'ok' }, ...step }),
  network,
});

const compare = (check: SecondCheck | null, state = historyOf(outage())): unknown =>
  compareChecks(only(state), check, recordedStarts(state));

describe('openIncidents', () => {
  it('gives the facts of an open incident', () => {
    const state = historyOf([{ hours: -6, checks: { pegelonline: 'ok' } }, ...outage()]);
    expect(openIncidents(state)).toEqual([
      {
        product: 'pegelonline',
        id: ID,
        class: 'unreachable',
        since: at(0),
        openedAt: at(24),
        problemChecks: 3,
        lastHealthyAt: at(-6),
        previous: null,
        scope: 'point',
        probeVersion: 1,
        last: { at: at(24), reason: 'server-error', probe: 'pegelonline-gauge', revision: COMMIT },
        openedTogether: [],
      },
    ]);
  });

  it('a healthy check or one with no evidence after the last failure does not hide it', () => {
    for (const reason of ['ok', 'rate-limited', 'run-limit'] as const) {
      expect(only(historyOf([...outage(), { hours: 30, checks: { pegelonline: reason } }])).last?.at).toBe(at(24));
    }
  });

  it('a problem held back by a widespread failure is never the last failure', () => {
    const wide = { pegelonline: 'timeout', 'eccc-swob': 'timeout', 'open-meteo-forecast': 'ok' } as const;
    const state = historyOf([...outage(), { hours: 30, checks: wide }]);
    expect(state.series.find(one => one.product === 'pegelonline')?.results.at(-1)).toMatchObject({ at: at(30), held: true });
    expect(only(state).last?.at).toBe(at(24));
  });

  it('has no commit for a run with none, and for a run that was cut', () => {
    expect(only(historyOf(outage().map(step => ({ ...step, revision: null })))).last?.revision).toBeNull();
    const state = historyOf(outage());
    expect(only({ ...state, runs: state.runs.slice(0, -1) }).last).toMatchObject({ at: at(24), revision: null });
  });

  it('incidents of one opened transition name each other, and others do not', () => {
    const both = [0, 12, 24].map(hours => ({ hours, checks: { 'nea-rain': 'timeout', 'nea-wbgt': 'timeout' } }) as const);
    expect(openIncidents(historyOf(both)).map(one => [one.product, one.openedTogether])).toEqual([
      ['nea-rain', [`nea-wbgt@${at(0)}`]],
      ['nea-wbgt', [`nea-rain@${at(0)}`]],
    ]);
    const apart = [
      { hours: 0, checks: { 'nea-rain': 'timeout' } },
      { hours: 12, checks: { 'nea-rain': 'timeout', 'nea-wbgt': 'timeout' } },
      { hours: 24, checks: { 'nea-rain': 'timeout', 'nea-wbgt': 'timeout' } },
      { hours: 36, checks: { 'nea-rain': 'timeout', 'nea-wbgt': 'timeout' } },
    ] as const;
    expect(openIncidents(historyOf(apart)).map(one => one.openedTogether)).toEqual([[], []]);
  });
});

describe('endingOf', () => {
  it('names how an incident ended, and its last failure before that', () => {
    const state = historyOf([...outage(), ...[30, 36].map(hours => ({ hours, checks: { pegelonline: 'ok' } }) as const)]);
    expect(openIncidents(state)).toEqual([]);
    expect(endingOf(state, ID)).toMatchObject({ how: 'recovered', at: at(36), lastFailureAt: at(24) });
    expect(endingOf(state, `pegelonline@${at(1)}`)).toBeNull();
  });

  it('a failure after the end is not the last failure of the incident', () => {
    const later = [30, 36].map(hours => ({ hours, checks: { pegelonline: 'ok' } }) as const);
    const state = historyOf([...outage(), ...later, { hours: 42, checks: { pegelonline: 'timeout' } }]);
    expect(endingOf(state, ID)?.lastFailureAt).toBe(at(24));
  });

  it('an open incident has no ending', () => {
    expect(endingOf(historyOf(outage()), ID)).toBeNull();
  });
});

describe('compareChecks', () => {
  it.each([
    ['a healthy second check', 'ok', { word: 'mixed', at: at(25), network: 'unknown' }],
    ['the same failure', 'server-error', { word: 'corroborated', at: at(25), network: 'unknown' }],
    ['another reason of the same class', 'timeout', { word: 'corroborated', at: at(25), network: 'unknown' }],
    ['another failure', 'unusable-body', { word: 'different', at: at(25), network: 'unknown', class: 'contract' }],
    ['a second check that reached nobody', 'no-host-answered', { word: 'unverified', reason: 'no-evidence', at: at(25) }],
    ['a second check that was limited', 'rate-limited', { word: 'unverified', reason: 'no-evidence', at: at(25) }],
  ] as const)('%s', (_case, reason, expected) => {
    expect(compare(second({ checks: { pegelonline: reason } }))).toEqual(expected);
  });

  it('the network is kept beside the word and never changes it', () => {
    for (const network of ['shared', 'separate', 'unknown'] as const) {
      expect(compare(second({ checks: { pegelonline: 'timeout' } }, network))).toEqual({
        word: 'corroborated',
        at: at(25),
        network,
      });
    }
  });

  it('no report, or a report without this product, is no second check', () => {
    const none = { word: 'unverified', reason: 'no-second-check' };
    expect(compare(null)).toEqual(none);
    expect(compare(second({ checks: { 'eccc-swob': 'timeout' } }))).toEqual(none);
  });

  it('a report that the history holds is not a second check, also when its run was cut', () => {
    const none = { word: 'unverified', reason: 'no-second-check' };
    const state = historyOf([0, 12, 18, 24].map(hours => ({ hours, checks: { pegelonline: 'timeout' } }) as const));
    const own = second({ hours: 18, checks: { pegelonline: 'timeout' } });
    expect(compare(own, state)).toEqual(none);
    const cut = { ...state, runs: state.runs.filter(run => run.startedAt !== at(18)) };
    expect(cut.runs).toHaveLength(3);
    expect(compare(own, cut)).toEqual(none);
    expect(compare(second({ hours: 19, checks: { pegelonline: 'timeout' } }), cut)).toMatchObject({ word: 'corroborated' });
  });

  it.each([
    ['another scope', { scope: 'file' }, 'other-probe'],
    ['another probe version', { probeVersion: 2 }, 'other-probe'],
    ['another commit', { revision: OTHER_COMMIT }, 'other-revision'],
    ['no commit', { revision: null }, 'other-revision'],
    ['more than 12 hours later', { hours: 36.001 }, 'too-far-apart'],
    ['another version and another commit: the first reason wins', { probeVersion: 2, revision: null }, 'other-probe'],
    ['another commit, too late: the first reason wins', { revision: null, hours: 99 }, 'other-revision'],
  ] as const)('%s', (_case, step, reason) => {
    expect(compare(second(step))).toMatchObject({ word: 'unverified', reason });
    expect(compare(second({ ...step, checks: { pegelonline: 'no-host-answered' } }))).toMatchObject({ reason: 'no-evidence' });
  });

  it('another probe ID is another probe', () => {
    const incident = only(historyOf(outage()));
    const setup = { probe: 'pegelonline-gauge', probeVersion: 1, scope: 'point', revision: COMMIT, at: at(25) } as const;
    expect(notComparable(incident, setup)).toBeNull();
    expect(notComparable(incident, { ...setup, probe: 'open-meteo-forecast' })).toBe('other-probe');
  });

  it('no commit on record for the last failure', () => {
    const state = historyOf(outage().map(step => ({ ...step, revision: null })));
    expect(compare(second({ revision: null }), state)).toMatchObject({ reason: 'other-revision' });
  });

  it('no failure on record is too far apart', () => {
    const state = historyOf(outage());
    const bare = { ...state, series: state.series.map(one => ({ ...one, results: [] })) };
    expect(compare(second(), bare)).toMatchObject({ reason: 'too-far-apart' });
  });

  it('exactly 12 hours is compared and 1 ms more is not, on both sides', () => {
    expect(MAX_APART_MS).toBe(43_200_000);
    const incident = only(historyOf(outage()));
    const setup = { probe: 'pegelonline-gauge', probeVersion: 1, scope: 'point', revision: COMMIT } as const;
    expect(notComparable(incident, { ...setup, at: at(24, 43_200_000) })).toBeNull();
    expect(notComparable(incident, { ...setup, at: at(24, 43_200_001) })).toBe('too-far-apart');
    expect(notComparable(incident, { ...setup, at: at(24, -43_200_000) })).toBeNull();
    expect(notComparable(incident, { ...setup, at: at(24, -43_200_001) })).toBe('too-far-apart');
  });
});
