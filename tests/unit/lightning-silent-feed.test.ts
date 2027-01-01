/**
 * The lightning answer when the feed shows no sign of life: 30 minutes watched, and no usable strike of
 * the last 30 minutes from any watched area. An open connection cannot tell a quiet sky from a feed that
 * has stopped, so the answer is not SAFE.
 *
 * The real service and handlers run over the shared fake client, from one module registry (G21). The fake
 * client passes on every message it is given. Fake timers go on before the import (G133), and
 * `setImmediate` stays real. `vi.setSystemTime` moves the clock and fires no timer, so no area is pruned.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { encode } from '../../src/vendor/ngeohash.js';
import { createFakeMqttClient } from '../helpers/fakeMqttClient.js';
import { monotonicWithDate } from '../helpers/monotonicClock.js';
import type { CoverageStartBound } from '../../src/services/blitzortung.js';

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const NEW_YORK = { lat: 40.7128, lon: -74.006 };
const MINUTE = 60_000;
const T0 = Date.parse('2026-06-15T18:00:00.000Z');

async function arrange() {
  const client = createFakeMqttClient();
  vi.resetModules();
  vi.doMock('mqtt', () => ({ default: { connect: vi.fn(() => client) } }));
  const { blitzortungService: service, FEED_SILENCE_MS } = await import('../../src/services/blitzortung.js');
  const lightning = await import('../../src/handlers/lightningHandler.js');
  const { handleGetWeatherSummary } = await import('../../src/handlers/weatherSummaryHandler.js');
  const { logger } = await import('../../src/utils/logger.js');
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }

  /** Ask so that the answer is written `at` this moment: the query collects for 10 s first. */
  const answerAt = async <T>(at: number, start: () => Promise<T>): Promise<T> => {
    vi.setSystemTime(at - 10_000);
    const pending = start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(Date.now()).toBe(at);
    return pending;
  };
  const report = async (at: number, request: { radius?: number; timeWindow?: number } = {}, place = SEATTLE) =>
    (await answerAt(at, () => lightning.handleGetLightningActivity(
      { ...place, ...request }, {} as never, {} as never
    ))).content[0].text;
  const summary = (at: number) => answerAt(at, () => handleGetWeatherSummary(
    { ...SEATTLE, include: ['lightning'] }, {} as never, {} as never, {} as never, {} as never, {} as never
  ));
  const send = (payload: unknown): void => {
    client.emit('message', 'topic', Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload)));
  };
  /** What the service says about Seattle now, with no query. */
  const bound = (): { start: number | undefined; bound: CoverageStartBound } => {
    const out: CoverageStartBound = {};
    const start = service.getCoverageStart(SEATTLE.latitude, SEATTLE.longitude, 100, out);
    return { start: start?.getTime(), bound: out };
  };

  // Seattle is watched from T0
  await report(T0 + 10_000);
  return { client, service, lightning, logger, FEED_SILENCE_MS, answerAt, report, summary, send, bound };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(T0);
  monotonicWithDate();
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('mqtt');
  vi.restoreAllMocks();
});

/** One message for each reason that the parser gives. */
const REFUSED: Array<[string, () => unknown]> = [
  ['oversize', () => 'x'.repeat(5_000)],
  ['not_json', () => '{'],
  ['not_object', () => [1]],
  ['bad_coordinate', () => ({ latitude: 47, longitude: -122, time: Date.now() })],
  ['bad_time', () => NEW_YORK],
  ['future', () => ({ ...NEW_YORK, time: Date.now() + 6 * MINUTE })]
];

describe('getCoverageStart says when no recent strike has come in', () => {
  it('uses 30 minutes', async () => {
    expect((await arrange()).FEED_SILENCE_MS).toBe(1_800_000);
  });

  it('says silent when nothing came, and leaves the start and its reason as they were', async () => {
    const { bound } = await arrange();
    vi.setSystemTime(T0 + 40 * MINUTE);
    expect(bound()).toEqual({ start: T0, bound: { boundedBy: 'subscription', noRecentStrike: 'silent' } });
  });

  it.each(REFUSED)('says refused after a message refused as %s', async (reason, message) => {
    const { bound, send, logger } = await arrange();
    vi.setSystemTime(T0 + 20 * MINUTE);
    send(message());
    expect(logger.warn).toHaveBeenCalledWith(
      'Lightning feed messages rejected', { rejected: { [reason]: 1 }, securityEvent: true }
    );
    vi.setSystemTime(T0 + 20 * MINUTE + 1_800_000);
    expect(bound().bound.noRecentStrike).toBe('refused');
    vi.setSystemTime(T0 + 20 * MINUTE + 1_800_001);
    expect(bound().bound.noRecentStrike).toBe('silent');
  });

  it('remembers a refusal apart from the counts that a warning clears', async () => {
    const { bound, send, logger } = await arrange();
    vi.mocked(logger.warn).mockClear();
    send('{');
    vi.setSystemTime(T0 + 2 * MINUTE);
    send('{');
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(bound().bound.noRecentStrike).toBe('refused');
  });

  it('takes the last refusal, also one that no warning named', async () => {
    const { bound, send, logger } = await arrange();
    vi.mocked(logger.warn).mockClear();
    vi.setSystemTime(T0 + MINUTE);
    send('{');
    vi.setSystemTime(T0 + 1.5 * MINUTE);
    send('{');
    expect(logger.warn).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + 31.25 * MINUTE);
    expect(bound().bound.noRecentStrike).toBe('refused');
  });

  it('counts a strike of exactly 30 minutes ago, and not one a millisecond older', async () => {
    const { bound, send } = await arrange();
    const struckAt = T0 + 20 * MINUTE;
    vi.setSystemTime(struckAt);
    send({ ...NEW_YORK, time: struckAt });
    vi.setSystemTime(struckAt + 1_800_000);
    expect(bound().bound).toEqual({ boundedBy: 'subscription' });
    vi.setSystemTime(struckAt + 1_800_001);
    expect(bound().bound.noRecentStrike).toBe('silent');
  });

  it('goes by the time of the strike, not by its arrival', async () => {
    const { bound, send } = await arrange();
    vi.setSystemTime(T0 + 50 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() - 40 * MINUTE });
    expect(bound().bound.noRecentStrike).toBe('silent');
  });

  it('keeps the newest strike when an older one comes later', async () => {
    const { bound, send } = await arrange();
    vi.setSystemTime(T0 + 50 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() });
    send({ ...NEW_YORK, time: Date.now() - 40 * MINUTE });
    expect(bound().bound.noRecentStrike).toBeUndefined();
  });

  it('counts a strike dated 4 minutes ahead from its arrival', async () => {
    const { bound, send } = await arrange();
    const arrivedAt = T0 + 10 * MINUTE;
    vi.setSystemTime(arrivedAt);
    send({ ...NEW_YORK, time: arrivedAt + 4 * MINUTE });
    expect(bound().bound.noRecentStrike).toBeUndefined();
    vi.setSystemTime(arrivedAt + 31 * MINUTE);
    expect(bound().bound.noRecentStrike).toBe('silent');
  });

  it('trusts no mark ahead of a clock that was set back, and replaces it at the next strike', async () => {
    const { bound, send } = await arrange();
    vi.setSystemTime(T0 + 180 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() });
    vi.setSystemTime(T0 + 60 * MINUTE);
    expect(bound()).toMatchObject({ start: T0 + 60 * MINUTE, bound: { boundedBy: 'clock', noRecentStrike: 'silent' } });
    send({ ...NEW_YORK, time: Date.now() });
    expect(bound().bound.noRecentStrike).toBeUndefined();
  });

  it('keeps a strike from before a reconnect as a sign of life', async () => {
    const { client, bound, send } = await arrange();
    vi.setSystemTime(T0 + 20 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() });
    vi.setSystemTime(T0 + 40 * MINUTE);
    client.emit('close');
    client.emit('connect');
    vi.setSystemTime(T0 + 49 * MINUTE);
    expect(bound()).toEqual({ start: T0 + 40 * MINUTE, bound: { boundedBy: 'connection', silenceFrom: new Date(T0) } });
  });

  it('keeps a recent strike when a message is refused after it', async () => {
    const { bound, send } = await arrange();
    const struckAt = T0 + 10 * MINUTE;
    vi.setSystemTime(struckAt);
    send({ ...NEW_YORK, time: struckAt });
    vi.setSystemTime(struckAt + 5 * MINUTE);
    send('{');
    expect(bound().bound).toEqual({ boundedBy: 'subscription' });
    vi.setSystemTime(struckAt + 1_800_001);
    expect(bound().bound.noRecentStrike).toBe('refused');
  });

  it('writes nothing for an area with no coverage start', async () => {
    const { client, service, bound } = await arrange();
    vi.setSystemTime(T0 + 40 * MINUTE);
    const elsewhere: CoverageStartBound = {};
    expect(service.getCoverageStart(-33.9, 151.2, 100, elsewhere)).toBeNull();
    expect(elsewhere).toEqual({});
    client.emit('close');
    expect(bound()).toEqual({ start: undefined, bound: {} });
  });
});

// ---- The reports ----

/** The heading that waits for a decision: the one place in this file that names it. */
const NO_RECENT_DATA = '## ⚪ Safety Status: UNKNOWN (NO RECENT DATA)';
const LIMITED = '## 🟢 Safety Status: SAFE (LIMITED DATA)';
const SAFE = '## 🟢 Safety Status: SAFE';
const JUST_STARTED = '## ⚪ Safety Status: UNKNOWN (JUST STARTED WATCHING)';

const SILENT_MESSAGE =
  'The live lightning feed is connected, but it has sent no strike of the last 30 minutes from any area this ' +
  'server watches, so there is no data to judge by. This is not an all-clear.';
const REFUSED_MESSAGE =
  'Messages arrived from the live lightning feed, but none was a usable strike of the last 30 minutes, so there ' +
  'is no data to judge by. This is not an all-clear.';
const WHY = {
  silent:
    '*Why: the feed sends a message only when a strike is detected, and this server listens only around the places ' +
    'it was asked about or that are saved. Without a recent strike from any of them it cannot tell a quiet sky ' +
    'from a silent feed.*',
  refused:
    '*Why: messages arrived from the feed, but what arrived could not be used, so it says nothing about strikes here.*'
};
const ADVICE =
  '- No recent lightning data for this area — consult official weather services (the NWS or your national ' +
  'authority) before making safety decisions.';
const DISCLAIMER =
  '⚠️ **DISCLAIMER:** Lightning data from Blitzortung.org community network. Data may have 5-15 minute delay. ' +
  'For life-safety decisions, consult official weather services and local emergency management. When thunder ' +
  'roars, go indoors!';

/**
 * What v1.127.0 says when only a part of the look-back is covered, for each cause: every one of these
 * cautions stays beside the text for the silence.
 */
type Cause = 'first' | 'reconnect' | 'buffer' | 'clock';
const NOTHING_SEEN =
  'No lightning strikes observed during the limited monitoring period. This does NOT confirm the absence of ' +
  'lightning activity.';
const ABSENCE = 'An absence of strikes in this report does not confirm an absence of lightning. ';
const REASON: Record<Exclude<Cause, 'clock'>, string> = {
  first:
    'lightning is monitored via a live feed that only begins buffering strikes once an area is first queried, so a ' +
    'location’s first lookup starts near zero coverage and builds over the following minutes. Saved locations are ' +
    'pre-warmed at startup. Historical strikes cannot be backfilled.',
  reconnect:
    'the connection to the live Blitzortung.org lightning feed dropped and was re-established. Strikes during the ' +
    'gap were not received and cannot be backfilled, so coverage of this area restarts at 2026-06-15T18:40:00.000Z, ' +
    'when the feed accepted the area again, and builds over the following minutes.',
  buffer:
    'the server keeps at most 10,000 strikes for all the areas it watches. That limit was reached, and the oldest ' +
    'strikes were removed, so coverage of this area starts after the newest strike that was removed.'
};
const reasonOf = (cause: Cause, since: string): string => cause !== 'clock' ? REASON[cause]
  : 'the computer that runs this server slept, or its clock was changed. Strikes of that time may be missing, so ' +
    `coverage of this area restarts at ${since}, when the server noticed it, and builds over the following minutes.`;
const upperLimit = (cause: Cause): string =>
  'The nearest-strike distance below is therefore an upper limit — a closer strike ' + (cause === 'buffer'
    ? 'may be among those that were removed. '
    : 'could have occurred during the minutes that were not monitored. ');
const nearestMessage = (cause: Cause | undefined, km: string): string =>
  cause === undefined ? `The nearest strike in this report is ${km} km away.`
    : cause === 'buffer'
    ? `The nearest strike still in the buffer is ${km} km away. A closer strike may have been removed.`
    : `The nearest strike in this report is ${km} km away. A closer strike may have been missed.`;

/** `covered` is as printed, for example "40.0 of the requested 60". */
function paragraph(
  form: 'silent' | 'refused', covered: string, since = '2026-06-15T18:00:00.000Z', caveat = '', storm = false
): string {
  return `⚠️ **No recent data:** The server has listened to this area for ${covered} minutes (since ${since}). ` +
    caveat +
    (form === 'silent'
      ? 'No strike of the last 30 minutes, by the times the strikes carry and this computer\'s clock, came in from ' +
        'any area it watches. ' + (storm
        ? 'A storm that ended and a feed that stopped look the same. '
        : 'That is usual when there are no storms in the region, but a feed that has stopped looks the same. ')
      : 'What the feed sent in the last 30 minutes could not be used, so a strike here can be missing. ') +
    'Consult official weather services before making safety decisions.';
}

/** The whole report for Seattle at 19:01 with an empty list. */
const wholeReport = (form: 'silent' | 'refused'): string => `# ⚡ Lightning Activity Report

**Location:** 47.6062, -122.3321
**Search Radius:** 100 km
**Time Window:** 60 minutes (2026-06-15T18:01:00.000Z to 2026-06-15T19:01:00.000Z)

${NO_RECENT_DATA}

${form === 'silent' ? SILENT_MESSAGE : REFUSED_MESSAGE}

${paragraph(form, '60.0 of the requested 60')}

${WHY[form]}

### Safety Recommendations

${ADVICE}
- Continue to monitor weather conditions.
- Lightning can strike from distant storms, so stay alert to changing conditions.

## 📊 Lightning Statistics

**Total Strikes:** 0
**Monitoring Coverage:** 60.0 of 60 minutes ⚠️

No lightning strikes detected in the search area during the time window.

---

${DISCLAIMER}

---
*Generated: 2026-06-15T19:01:00.000Z*
*Data source: Blitzortung.org*`;

/** Every line of the new state is there, whole, and nothing in the report calls the sky safe. */
function expectNoRecentData(
  text: string,
  { form = 'silent', covered, since, km, cause }: {
    form?: 'silent' | 'refused'; covered: string; since?: string;
    /** The nearest strike, as printed. */
    km?: string;
    /** Why a part of the look-back is not covered. */
    cause?: Cause;
  }
): void {
  const lines = text.split('\n');
  const after = (line: string, steps: number): string => lines[lines.indexOf(line) + steps];
  const message = form === 'silent' ? SILENT_MESSAGE : REFUSED_MESSAGE;
  const lead = km !== undefined ? `${nearestMessage(cause, km)} ` : cause !== undefined ? `${NOTHING_SEEN} ` : '';
  const caveat = cause === undefined ? '' : km === undefined ? ABSENCE : upperLimit(cause);
  expect(lines).toContain(NO_RECENT_DATA);
  expect(after(NO_RECENT_DATA, 2)).toBe(lead + message);
  expect(lines).toContain(paragraph(form, covered, since, caveat, km !== undefined || cause === 'buffer'));
  expect(lines).toContain(WHY[form]);
  expect(after('### Safety Recommendations', 2)).toBe(ADVICE);
  if (cause === undefined) {
    expect(text).not.toContain('*Why the coverage is limited:');
    expect(text).not.toContain('- Live monitoring of this area');
  } else {
    expect(after(WHY[form], 1)).toBe('');
    expect(after(WHY[form], 2)).toBe(`*Why the coverage is limited: ${reasonOf(cause, since ?? '')}*`);
    expect(after('### Safety Recommendations', 3)).toBe(
      `- Live monitoring of this area covers only ${covered} minutes — treat this result as inconclusive and ` +
      (cause === 'buffer' ? 'consult official weather services.' : 're-check shortly.')
    );
  }
  expect(text).toMatch(/^\*\*Monitoring Coverage:\*\* .* ⚠️$/m);
  expect(text).not.toContain('no immediate lightning threat');
  expect(text).not.toContain('No significant lightning activity');
  expect(text).not.toContain('**Limited monitoring coverage:**');
}

const headingOf = (text: string): string | undefined => text.split('\n').find(line => line.includes('Safety Status:'));

// Recorded from v1.127.0, before the change
const QUIET_29 = `# ⚡ Lightning Activity Report

**Location:** 47.6062, -122.3321
**Search Radius:** 100 km
**Time Window:** 60 minutes (2026-06-15T17:29:00.000Z to 2026-06-15T18:29:00.000Z)

## 🟢 Safety Status: SAFE (LIMITED DATA)

No lightning strikes observed during the limited monitoring period. This does NOT confirm the absence of lightning activity.

⚠️ **Limited monitoring coverage:** Live strike collection for this area spans 29.0 of the requested 60 minutes (since 2026-06-15T18:00:00.000Z). An absence of strikes in this report does not confirm an absence of lightning. Re-check in a few minutes or consult official weather services before making safety decisions.

*Why: lightning is monitored via a live feed that only begins buffering strikes once an area is first queried, so a location’s first lookup starts near zero coverage and builds over the following minutes. Saved locations are pre-warmed at startup. Historical strikes cannot be backfilled.*

### Safety Recommendations

- Live monitoring of this area covers only 29.0 of the requested 60 minutes — treat this result as inconclusive and re-check shortly.
- Continue to monitor weather conditions.
- Lightning can strike from distant storms, so stay alert to changing conditions.

## 📊 Lightning Statistics

**Total Strikes:** 0
**Monitoring Coverage:** 29.0 of 60 minutes ⚠️

No lightning strikes detected in the search area during the time window.

---

⚠️ **DISCLAIMER:** Lightning data from Blitzortung.org community network. Data may have 5-15 minute delay. For life-safety decisions, consult official weather services and local emergency management. When thunder roars, go indoors!

---
*Generated: 2026-06-15T18:29:00.000Z*
*Data source: Blitzortung.org*`;
const ELEVATED_61 = `# ⚡ Lightning Activity Report

**Location:** 47.6062, -122.3321
**Search Radius:** 100 km
**Time Window:** 60 minutes (2026-06-15T18:01:00.000Z to 2026-06-15T19:01:00.000Z)

## 🟡 Safety Status: ELEVATED

Lightning detected 20.0 km away. Thunderstorm in the vicinity.

### Safety Recommendations

- Move activities indoors if possible.
- Avoid open areas, tall objects, and bodies of water.
- If outdoors, seek shelter in a substantial building or hard-topped vehicle.
- Monitor conditions closely - storms can move quickly.

## 📊 Lightning Statistics

**Total Strikes:** 1
**Monitoring Coverage:** 60.0 of 60 minutes
**Strike type:** not published by the feed (cloud-to-ground and in-cloud strikes are counted together above)
**Nearest Strike:** 20.0 km away
**Average Distance:** 20.0 km
**Strike Rate:** 0.02 strikes/minute
**Density:** 0.0000 strikes/km²
**Active Thunderstorm:** No

## 🌩️ Recent Strikes

### Strike 1
- **Distance:** 20.0 km
- **Time:** 2026-06-15T18:20:00.000Z (41.0 minutes ago)
- **Location:** 47.7860, -122.3321

---

⚠️ **DISCLAIMER:** Lightning data from Blitzortung.org community network. Data may have 5-15 minute delay. For life-safety decisions, consult official weather services and local emergency management. When thunder roars, go indoors!

---
*Generated: 2026-06-15T19:01:00.000Z*
*Data source: Blitzortung.org*`;
const OUTAGE_61 = `# ⚡ Lightning Activity Report

**Location:** 47.6062, -122.3321
**Search Radius:** 100 km
**Time Window:** 60 minutes (2026-06-15T18:01:00.000Z to 2026-06-15T19:01:00.000Z)

## ⚪ Safety Status: UNKNOWN (LIVE FEED UNAVAILABLE)

The live lightning feed could not be reached, so no strikes could be observed for this area. This is not an all-clear.

⚠️ **Live feed unavailable:** The connection to the lightning detection feed failed for this query, so live strike collection for this area spans 60.0 of the requested 60 minutes (since 2026-06-15T18:00:00.000Z) — from earlier monitoring only, if any. No strikes could be observed; this is not an all-clear. Consult official weather services before making safety decisions.

*Why: strikes come from a live Blitzortung.org feed, and the server could not reach it for this query. It reconnects automatically in the background; a later query may succeed. No strike data is fabricated while the feed is down.*

### Safety Recommendations

- The live lightning feed was unreachable for this query — consult official weather services (the NWS or your national authority) before making safety decisions.
- Continue to monitor weather conditions.
- Lightning can strike from distant storms, so stay alert to changing conditions.

## 📊 Lightning Statistics

**Total Strikes:** 0
**Monitoring Coverage:** 60.0 of 60 minutes ⚠️

No lightning strikes detected in the search area during the time window.

---

⚠️ **DISCLAIMER:** Lightning data from Blitzortung.org community network. Data may have 5-15 minute delay. For life-safety decisions, consult official weather services and local emergency management. When thunder roars, go indoors!

---
*Generated: 2026-06-15T19:01:00.000Z*
*Data source: Blitzortung.org*`;
const FAR_STRIKE_61 = `# ⚡ Lightning Activity Report

**Location:** 47.6062, -122.3321
**Search Radius:** 100 km
**Time Window:** 60 minutes (2026-06-15T18:01:00.000Z to 2026-06-15T19:01:00.000Z)

## 🟢 Safety Status: SAFE

No significant lightning activity detected in the area.

### Safety Recommendations

- Continue to monitor weather conditions.
- Lightning can strike from distant storms, so stay alert to changing conditions.

## 📊 Lightning Statistics

**Total Strikes:** 0
**Monitoring Coverage:** 60.0 of 60 minutes

No lightning strikes detected in the search area during the time window.

---

⚠️ **DISCLAIMER:** Lightning data from Blitzortung.org community network. Data may have 5-15 minute delay. For life-safety decisions, consult official weather services and local emergency management. When thunder roars, go indoors!

---
*Generated: 2026-06-15T19:01:00.000Z*
*Data source: Blitzortung.org*`;

describe('get_lightning_activity with no sign of life from the feed', () => {
  it('is not SAFE after 61 minutes of silence', async () => {
    const { report } = await arrange();
    expect(await report(T0 + 61 * MINUTE)).toBe(wholeReport('silent'));
  });

  it('says that messages came when none could be used', async () => {
    const { report, send } = await arrange();
    vi.setSystemTime(T0 + 50 * MINUTE);
    send({ latitude: 47, longitude: -122, time: Date.now() });
    expect(await report(T0 + 61 * MINUTE)).toBe(wholeReport('refused'));
    // The refusal is over 30 minutes old
    expectNoRecentData(await report(T0 + 81 * MINUTE), { covered: '60.0 of the requested 60' });
  });

  it.each([
    { timeWindow: 5, minutes: 40, covered: '30.0 of the last 30' },
    { timeWindow: 60, minutes: 40, covered: '40.0 of the requested 60', cause: 'first' as const },
    { timeWindow: 120, minutes: 40, covered: '40.0 of the requested 120', cause: 'first' as const },
    { timeWindow: 5, minutes: 61, covered: '30.0 of the last 30' },
    { timeWindow: 120, minutes: 61, covered: '61.0 of the requested 120', cause: 'first' as const }
  ])('does not depend on the window: $timeWindow after $minutes minutes', async ({ timeWindow, minutes, covered, cause }) => {
    const { report } = await arrange();
    expectNoRecentData(await report(T0 + minutes * MINUTE, { timeWindow }), { covered, cause });
  });

  it('starts at 30 watched minutes, and the report before that is the one of v1.127.0', async () => {
    const { report } = await arrange();
    expect(await report(T0 + 29 * MINUTE)).toBe(QUIET_29);
    expect(headingOf(await report(T0 + 30 * MINUTE - 1))).toBe(LIMITED);
    expectNoRecentData(await report(T0 + 30 * MINUTE), { covered: '30.0 of the requested 60', cause: 'first' });
  });

  it('is the plain SAFE of v1.127.0 with a strike far away 11 minutes ago', async () => {
    const { report, send, lightning, answerAt } = await arrange();
    vi.setSystemTime(T0 + 50 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() });
    expect(await report(T0 + 61 * MINUTE)).toBe(FAR_STRIKE_61);
    const { coverage } = await answerAt(T0 + 61 * MINUTE, () => lightning.getLightningActivity(SEATTLE));
    expect(coverage).toEqual({
      monitoringSince: new Date(T0), coverageMinutes: 60, isComplete: true, feedUnavailable: false
    });
    expect('noRecentStrike' in coverage).toBe(false);
  });

  it('is SAFE at exactly 30 minutes after that strike, and not a minute later', async () => {
    const { report, send } = await arrange();
    vi.setSystemTime(T0 + 60 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() });
    expect(headingOf(await report(T0 + 90 * MINUTE))).toBe(SAFE);
    expectNoRecentData(await report(T0 + 91 * MINUTE), { covered: '60.0 of the requested 60' });
  });

  it('is not SAFE when every strike reads 40 minutes old, as with a fast clock', async () => {
    const { report, send } = await arrange();
    vi.setSystemTime(T0 + 60 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() - 40 * MINUTE });
    expectNoRecentData(await report(T0 + 61 * MINUTE), { covered: '60.0 of the requested 60' });
  });

  it('is not SAFE 31 minutes after a strike dated 4 minutes ahead', async () => {
    const { report, send } = await arrange();
    vi.setSystemTime(T0 + 30 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() + 4 * MINUTE });
    expectNoRecentData(await report(T0 + 61 * MINUTE), { covered: '60.0 of the requested 60' });
  });

  it('is not SAFE after the clock was set back, until the next strike', async () => {
    const { report, send } = await arrange();
    vi.setSystemTime(T0 + 180 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() });
    expect(headingOf(await report(T0 + 60 * MINUTE))).toBe(JUST_STARTED);
    expectNoRecentData(await report(T0 + 76 * MINUTE), {
      covered: '16.2 of the requested 60', since: '2026-06-15T18:59:50.000Z', cause: 'clock'
    });
    send({ ...NEW_YORK, time: Date.now() });
    expect(headingOf(await report(T0 + 77 * MINUTE))).toBe(LIMITED);
    vi.setSystemTime(T0 + 110 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() });
    expect(headingOf(await report(T0 + 120 * MINUTE))).toBe(SAFE);
  });

  // The clock is set back 2 hours one minute after the strike, and comes to the strike's time again later
  it.each([
    { name: 'no strike comes', refused: false },
    { name: 'the strikes that come are refused as future', refused: true }
  ])('is not SAFE when a clock that was set back reaches an old strike again, and $name', async ({ refused }) => {
    const { report, send } = await arrange();
    // The time that really passes: `Date` alone is faked, and a clock that is set back does not move this one
    let elapsed = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => elapsed * MINUTE);
    const form = refused ? 'refused' as const : 'silent' as const;
    elapsed = 180;
    vi.setSystemTime(T0 + 180 * MINUTE);
    send({ ...NEW_YORK, time: Date.now() });
    expect(headingOf(await report(T0 + 180 * MINUTE + 10_000))).toBe(SAFE);

    // From here the clock is 120 minutes behind the time that passed
    for (const minute of [61, 179, 180, 181, 209, 211]) {
      elapsed = minute + 120;
      vi.setSystemTime(T0 + minute * MINUTE - 20_000);
      if (refused) {
        send({ ...NEW_YORK, time: Date.now() + 120 * MINUTE });
      }
      const text = await report(T0 + minute * MINUTE);
      // The changed clock is noticed at minute 61, and the watch starts again there
      if (minute === 61) {
        expect(headingOf(text)).toBe(JUST_STARTED);
        continue;
      }
      expectNoRecentData(text, {
        form, since: '2026-06-15T19:01:00.000Z', covered: '60.0 of the requested 60'
      });
    }

    send({ ...NEW_YORK, time: Date.now() });
    elapsed = 332;
    expect(headingOf(await report(T0 + 212 * MINUTE))).toBe(SAFE);
  });

  it('names a strike 80 km away and 41 minutes ago, and calls nothing safe', async () => {
    const { report, send } = await arrange();
    vi.setSystemTime(T0 + 20 * MINUTE);
    send({ lat: 48.3257, lon: SEATTLE.longitude, time: Date.now() });

    const wide = await report(T0 + 61 * MINUTE, { timeWindow: 60 });
    expectNoRecentData(wide, { covered: '60.0 of the requested 60', km: '80.0' });
    expect(wide).toContain('**Total Strikes:** 1\n');
    expect(wide).toContain('- **Time:** 2026-06-15T18:20:00.000Z (41.0 minutes ago)');

    const short = await report(T0 + 61 * MINUTE, { timeWindow: 5 });
    expectNoRecentData(short, { covered: '30.0 of the last 30' });
    expect(short).toContain('**Total Strikes:** 0\n');
    expect(short).toContain('*The safety level looks at the last 30 minutes, not only 5. The strike count');
    expect(short).not.toContain('80.0 km');
  });

  it('leaves an ELEVATED report as it was, 41 minutes after a strike 20 km away', async () => {
    const { report, send } = await arrange();
    vi.setSystemTime(T0 + 20 * MINUTE);
    send({ lat: 47.786, lon: SEATTLE.longitude, time: Date.now() });
    expect(await report(T0 + 61 * MINUTE)).toBe(ELEVATED_61);
  });

  it.each([
    { km: 12, icon: '🟠', level: 'HIGH' },
    { km: 3, icon: '🔴', level: 'EXTREME' }
  ])('leaves $level as it was', async ({ km, icon, level }) => {
    const { report, send } = await arrange();
    vi.setSystemTime(T0 + 20 * MINUTE);
    send({ lat: SEATTLE.latitude + km / 111.195, lon: SEATTLE.longitude, time: Date.now() });
    const text = await report(T0 + 61 * MINUTE);
    expect(headingOf(text)).toBe(`## ${icon} Safety Status: ${level}`);
    expect(text).toContain('**Monitoring Coverage:** 60.0 of 60 minutes\n');
    expect(text).not.toContain('No recent');
  });

  it('prints an ELEVATED heading even when the field is set', async () => {
    const { lightning, answerAt, send } = await arrange();
    vi.setSystemTime(T0 + 20 * MINUTE);
    send({ lat: 47.786, lon: SEATTLE.longitude, time: Date.now() });
    const response = await answerAt(T0 + 61 * MINUTE, () => lightning.getLightningActivity(SEATTLE));
    const limited = { ...response, coverage: { ...response.coverage, isComplete: false } };
    const marked = { ...limited, coverage: { ...limited.coverage, noRecentStrike: 'silent' as const } };
    const text = lightning.formatLightningActivityResponse(marked);
    expect(headingOf(text)).toBe('## 🟡 Safety Status: ELEVATED');
    expect(text).toBe(lightning.formatLightningActivityResponse(limited));
  });

  it('puts an outage first', async () => {
    const { report, service, lightning, answerAt } = await arrange();
    vi.spyOn(service, 'getFeedFailure').mockReturnValue({ at: new Date(T0), reason: 'connection_error' });
    expect(await report(T0 + 61 * MINUTE)).toBe(OUTAGE_61);
    const { coverage } = await answerAt(T0 + 61 * MINUTE, () => lightning.getLightningActivity(SEATTLE));
    expect('noRecentStrike' in coverage).toBe(false);
  });

  it('comes before a reconnect, once the area was watched for 15 minutes again', async () => {
    const { client, report } = await arrange();
    vi.setSystemTime(T0 + 40 * MINUTE);
    client.emit('close');
    client.emit('connect');
    const soon = await report(T0 + 46 * MINUTE);
    expect(headingOf(soon)).toBe(JUST_STARTED);
    expect(soon).toContain('spans 6.0 of the requested 60 minutes (since 2026-06-15T18:40:00.000Z)');
    expect(soon).toContain('feed dropped and was re-established.');
    // The silence of before the reconnect goes on
    for (const minute of [56, 71]) {
      expectNoRecentData(await report(T0 + minute * MINUTE), {
        covered: `${minute - 40}.0 of the requested 60`, since: '2026-06-15T18:40:00.000Z', cause: 'reconnect'
      });
    }
  });

  it.each(['silent', 'refused'] as const)(
    'keeps the caution about the gap, after a strike 80 km away and a 5 minute outage: %s', async form => {
      const { client, report, send } = await arrange();
      vi.setSystemTime(T0 + 30 * MINUTE);
      send({ lat: 48.3257, lon: SEATTLE.longitude, time: Date.now() });
      vi.setSystemTime(T0 + 35 * MINUTE);
      client.emit('close');
      vi.setSystemTime(T0 + 40 * MINUTE);
      client.emit('connect');
      if (form === 'refused') {
        vi.setSystemTime(T0 + 60 * MINUTE);
        send('{');
      }
      expectNoRecentData(await report(T0 + 71 * MINUTE), {
        form, covered: '31.0 of the requested 60', since: '2026-06-15T18:40:00.000Z', km: '80.0', cause: 'reconnect'
      });
    }
  );

  it('keeps the caution about removed strikes, when 10,050 at 80 km pushed one at 5 km out', async () => {
    const { report, send } = await arrange();
    const time = T0 + 20 * MINUTE;
    vi.setSystemTime(time);
    send({ lat: SEATTLE.latitude + 5 / 111.195, lon: SEATTLE.longitude, time });
    for (let i = 0; i < 10_050; i++) {
      send({ lat: 48.3257, lon: SEATTLE.longitude + i * 1e-6, time });
    }
    const text = await report(T0 + 51 * MINUTE);
    expectNoRecentData(text, {
      covered: '31.0 of the requested 60', since: '2026-06-15T18:20:00.001Z', km: '80.0', cause: 'buffer'
    });
    expect(text).toContain('- Active thunderstorm detected in the region. Conditions may change rapidly.');
    expect(text).toContain('**Active Thunderstorm:** Yes');
  });

  it('comes before a full buffer, once 30 minutes are covered', async () => {
    const { report, send } = await arrange();
    const time = T0 + 20 * MINUTE;
    vi.setSystemTime(time);
    for (let i = 0; i <= 10_000; i++) {
      send({ lat: NEW_YORK.lat, lon: NEW_YORK.lon + i * 1e-6, time });
    }
    const soon = await report(T0 + 45 * MINUTE);
    expect(headingOf(soon)).toBe(LIMITED);
    expect(soon).toContain('the server keeps at most 10,000 strikes');
    const later = await report(T0 + 55 * MINUTE);
    expectNoRecentData(later, {
      covered: '35.0 of the requested 60', since: '2026-06-15T18:20:00.001Z', cause: 'buffer'
    });
  });

  it('takes a strike at one watched place as life for all of them', async () => {
    const { client, report, send } = await arrange();
    const berlin = { latitude: 52.52, longitude: 13.405 };
    const strike = { lat: 53.2394, lon: 13.405 }; // 80 km north of Berlin, outside its 50 km
    await report(T0 + MINUTE, { radius: 50 }, berlin);
    const topic = `blitzortung/1.1/${encode(strike.lat, strike.lon, 12).split('').join('/')}`;
    const [seattleTopics, berlinTopics] = client.subscribe.mock.calls.map(call => call[0]);
    const matches = (topics: string[]) => topics.some(filter => topic.startsWith(filter.slice(0, -1)));
    expect([matches(seattleTopics), matches(berlinTopics)]).toEqual([false, true]);

    expect(headingOf(await report(T0 + 62 * MINUTE))).toBe(NO_RECENT_DATA);
    expect(headingOf(await report(T0 + 62 * MINUTE, { radius: 50 }, berlin))).toBe(NO_RECENT_DATA);
    send({ ...strike, time: Date.now() });
    expect(headingOf(await report(T0 + 63 * MINUTE))).toBe(SAFE);
    expect(headingOf(await report(T0 + 63 * MINUTE, { radius: 50 }, berlin))).toBe(SAFE);
  });

  it.each(['silent', 'refused'] as const)('get_weather_summary has the same section: %s', async form => {
    const { send, summary } = await arrange();
    if (form === 'refused') {
      vi.setSystemTime(T0 + 50 * MINUTE);
      send('{');
    }
    const result = await summary(T0 + 61 * MINUTE);
    expect(result.content[0].text).toContain(`\n${wholeReport(form)}\n`);
    expect('isError' in result).toBe(false);
  });
});
