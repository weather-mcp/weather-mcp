/**
 * National CAP under the shared-pull rule (design plan `plan-shared-pull-budget` §3, contract 8).
 *
 * The refresh runs on a budget of its own and to its own 40 s deadline. A caller whose tool budget
 * ends first receives the refresh's view at that instant: the loaded warnings, every other index
 * entry counted unavailable, linked geometry not yet loaded disclosed; or, before the index is
 * read, the feed's timed-out error. The view is never cached and the refresh cannot change it.
 *
 * axios is mocked down to `default.create`. BMKG's 60/min limiter spaces request starts 1 s apart
 * on the faked `Date`, so time alone holds the refresh open. The budget reads the same clock.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args),
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapResult } from '../../src/types/cap.js';

const BMKG = NATIONAL_CAP_FEEDS.id;
const SACHET = NATIONAL_CAP_FEEDS.in;
const DOC_COUNT = 20;
const FUTURE = '2099-01-01T00:00:00+00:00';
const FULL = 55_000;
const clock = { now: () => Date.now() };

const bmkgDocUrl = (i: number) => `https://www.bmkg.go.id/alerts/nowcast/doc/${i}.xml`;

function bmkgIndex(): string {
  const items = Array.from(
    { length: DOC_COUNT },
    (_, i) => `<item><guid isPermaLink="false">doc-${i}</guid><link>${bmkgDocUrl(i)}</link></item>`
  ).join('');
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>BMKG</title>${items}</channel></rss>`;
}

function bmkgDoc(i: number): string {
  return `<?xml version="1.0" ?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
  <identifier>BMKG-${i}</identifier>
  <sender>cuaca.ekstrem@bmkg.go.id</sender>
  <sent>2026-08-23T00:00:00+07:00</sent>
  <status>Actual</status>
  <msgType>Alert</msgType>
  <scope>Public</scope>
  <info>
    <language>en</language>
    <event>Thunderstorm</event>
    <urgency>Immediate</urgency>
    <severity>Moderate</severity>
    <certainty>Observed</certainty>
    <expires>${FUTURE}</expires>
    <headline>Test BMKG headline ${i}</headline>
    <area>
      <areaDesc>Test Area</areaDesc>
      <polygon>10,10 10,20 20,20 10,10</polygon>
    </area>
  </info>
</alert>`;
}

const sachetDocUrl = 'https://sachet.ndma.gov.in/cap_public_website/doc/1.xml';
const sachetPolyUrl = 'https://sachet.ndma.gov.in/cap_public_website/poly/1.xml';

function sachetIndex(): string {
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>SACHET</title><item><guid isPermaLink="false">s-1</guid><link>${sachetDocUrl}</link></item></channel></rss>`;
}

function sachetDoc(): string {
  return `<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">
<cap:identifier>SACHET-1</cap:identifier>
<cap:sender>Test-SDMA</cap:sender>
<cap:sent>2026-08-23T00:00:00+00:00</cap:sent>
<cap:status>Actual</cap:status>
<cap:msgType>Alert</cap:msgType>
<cap:scope>Public</cap:scope>
<cap:info>
<cap:language>en</cap:language>
<cap:event>Flood Warning</cap:event>
<cap:urgency>Expected</cap:urgency>
<cap:severity>Moderate</cap:severity>
<cap:certainty>Possible</cap:certainty>
<cap:expires>${FUTURE}</cap:expires>
<cap:headline>Test headline</cap:headline>
<cap:parameter><cap:valueName>Polygon URL</cap:valueName><cap:value>${sachetPolyUrl}</cap:value></cap:parameter>
<cap:area>
<cap:areaDesc>Test District</cap:areaDesc>
</cap:area>
</cap:info>
</cap:alert>`;
}

function track<T>(p: Promise<T>) {
  const state: { settled: boolean; value?: T; error?: unknown } = { settled: false };
  p.then(
    value => Object.assign(state, { settled: true, value }),
    (error: unknown) => Object.assign(state, { settled: true, error })
  );
  return state;
}

const calls = (url: string) => mockGet.mock.calls.filter(c => c[0] === url).length;

describe('National CAP under the shared-pull rule', () => {
  let service: NationalCapService;
  /** When set, the index request hangs until released. */
  let holdIndex: Promise<void> | undefined;
  /** When set, the SACHET polygon request hangs until released. */
  let holdPolygon: Promise<void> | undefined;

  beforeEach(() => {
    holdIndex = undefined;
    holdPolygon = undefined;
    mockGet.mockReset();
    mockGet.mockImplementation(async (url: string) => {
      if (url === BMKG.indexUrl) {
        if (holdIndex) await holdIndex;
        return { data: bmkgIndex(), status: 200 };
      }
      const doc = /\/alerts\/nowcast\/doc\/(\d+)\.xml$/.exec(url);
      if (doc) return { data: bmkgDoc(Number(doc[1])), status: 200 };
      if (url === SACHET.indexUrl) return { data: sachetIndex(), status: 200 };
      if (url === sachetDocUrl) return { data: sachetDoc(), status: 200 };
      if (url === sachetPolyUrl) {
        if (holdPolygon) await holdPolygon;
        return { data: '<alert><identifier>p</identifier><polygon>1,1 1,2 2,2 1,1</polygon></alert>', status: 200 };
      }
      throw new Error(`unexpected url: ${url}`);
    });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    // Built before the fake timers (G133).
    service = new NationalCapService({ now: () => new Date(Date.now()), backoffJitter: () => 0.5 });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-23T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function caller(budgetMs: number, code = 'id') {
    return track(runWithToolBudget(budgetMs, () => service.getWarnings(code), clock));
  }

  it('a caller whose budget ends mid-refresh gets the loaded warnings, the rest counted unavailable; a full-budget joiner gets the complete set', async () => {
    const late = caller(8_000);
    const full = caller(FULL);

    await vi.advanceTimersByTimeAsync(8_000);
    expect(late.settled).toBe(true);
    expect(late.error).toBeUndefined();
    const partial = late.value as NationalCapResult;
    expect(partial.warnings.length).toBeGreaterThan(0);
    expect(partial.unavailableCount).toBeGreaterThan(0);
    expect(partial.warnings.length + partial.unavailableCount).toBe(DOC_COUNT);
    expect(full.settled).toBe(false);

    const snapshot = structuredClone(partial);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(full.settled).toBe(true);
    const complete = full.value as NationalCapResult;
    expect(complete.warnings).toHaveLength(DOC_COUNT);
    expect(complete.unavailableCount).toBe(0);

    // One refresh served both callers.
    expect(calls(BMKG.indexUrl)).toBe(1);
    // The view handed to the late caller did not change while the refresh went on.
    expect(partial).toEqual(snapshot);
  });

  it('the refresh a late caller left is cached by the 40 s rule: the next call answers from it', async () => {
    const late = caller(5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(late.settled).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    const callsAfter = mockGet.mock.calls.length;

    const next = await runWithToolBudget(FULL, () => service.getWarnings('id'), clock);
    expect(mockGet.mock.calls.length).toBe(callsAfter);
    expect(next.warnings).toHaveLength(DOC_COUNT);
    expect(next.unavailableCount).toBe(0);
  });

  it('before the index is read, a caller whose budget ends gets the feed timed-out error', async () => {
    let release!: () => void;
    holdIndex = new Promise<void>(resolve => {
      release = resolve;
    });
    const late = caller(1_000);
    const full = caller(FULL);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(late.settled).toBe(true);
    expect((late.error as Error).message).toBe('BMKG alert feed request timed out');
    expect(full.settled).toBe(false);

    release();
    await vi.advanceTimersByTimeAsync(25_000);
    expect((full.value as NationalCapResult).warnings).toHaveLength(DOC_COUNT);
    expect(calls(BMKG.indexUrl)).toBe(1);
  });

  it('a caller whose budget is spent at entry, with no refresh running, gets the timed-out error and starts nothing', async () => {
    await expect(runWithToolBudget(0, () => service.getWarnings('id'), clock)).rejects.toThrow(
      'BMKG alert feed request timed out'
    );
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('a spent caller that finds a refresh past its index gets the view so far', async () => {
    const full = caller(FULL);
    await vi.advanceTimersByTimeAsync(4_000);
    const spent = await runWithToolBudget(0, () => service.getWarnings('id'), clock);
    expect(spent.warnings.length).toBeGreaterThan(0);
    expect(spent.warnings.length + spent.unavailableCount).toBe(DOC_COUNT);
    await vi.advanceTimersByTimeAsync(25_000);
    expect((full.value as NationalCapResult).warnings).toHaveLength(DOC_COUNT);
    expect(calls(BMKG.indexUrl)).toBe(1);
  });

  it('linked geometry not yet loaded is disclosed in the view, and the later polygon does not reach it', async () => {
    let release!: () => void;
    holdPolygon = new Promise<void>(resolve => {
      release = resolve;
    });
    const late = caller(2_000, 'in');
    const full = caller(FULL, 'in');
    await vi.advanceTimersByTimeAsync(2_000);
    const view = late.value as NationalCapResult;
    expect(view.warnings).toHaveLength(1);
    expect(view.warnings[0].polygons).toEqual([]);
    expect(view.warnings[0].polygonUnavailable).toBe(true);
    expect(view.polygonUnavailableCount).toBe(1);

    release();
    await vi.advanceTimersByTimeAsync(1_000);
    const complete = full.value as NationalCapResult;
    expect(complete.warnings[0].polygons.length).toBe(1);
    expect(complete.warnings[0].polygonUnavailable).toBeFalsy();
    // The late caller's copy is untouched.
    expect(view.warnings[0].polygons).toEqual([]);
    expect(view.warnings[0].polygonUnavailable).toBe(true);
  });

  it('outside a tool call nothing changes: the caller waits for the whole refresh', async () => {
    const plain = track(service.getWarnings('id'));
    await vi.advanceTimersByTimeAsync(25_000);
    expect((plain.value as NationalCapResult).warnings).toHaveLength(DOC_COUNT);
    expect(vi.getTimerCount()).toBe(0);
  });
});
