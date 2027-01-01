/**
 * The lightning answer in the first 15 minutes of watching an area, with no strike within 50 km: UNKNOWN (JUST
 * STARTED WATCHING), never SAFE. Every other state keeps its heading.
 *
 * The real service and handlers run over the shared fake client, from one module registry (G21). Fake timers go
 * on before the import (G133), and `setImmediate` stays real. `vi.setSystemTime` moves the clock and fires no timer.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createFakeMqttClient } from '../helpers/fakeMqttClient.js';
import type { CoverageStartBound } from '../../src/services/blitzortung.js';
import { monotonicWithDate } from '../helpers/monotonicClock.js';

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
const NEW_YORK = { lat: 40.7128, lon: -74.006 };
const north = (km: number) => ({ lat: SEATTLE.latitude + km / 111.195, lon: SEATTLE.longitude });
const MINUTE = 60_000;
const T0 = Date.parse('2026-06-15T18:00:00.000Z');

const JUST_STARTED = '## ⚪ Safety Status: UNKNOWN (JUST STARTED WATCHING)';
const LIMITED = '## 🟢 Safety Status: SAFE (LIMITED DATA)';
const SAFE = '## 🟢 Safety Status: SAFE';
const NO_RECENT_DATA = '## ⚪ Safety Status: UNKNOWN (NO RECENT DATA)';

/** Nothing is watched yet; the first report starts the watch. */
async function arrange() {
  const client = createFakeMqttClient();
  vi.resetModules();
  vi.doMock('mqtt', () => ({ default: { connect: vi.fn(() => client) } }));
  const { blitzortungService: service } = await import('../../src/services/blitzortung.js');
  const { handleGetLightningActivity } = await import('../../src/handlers/lightningHandler.js');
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
  const answer = (at: number, timeWindow = 60) => answerAt(at, () =>
    handleGetLightningActivity({ ...SEATTLE, timeWindow }, {} as never, {} as never));
  const report = async (at: number, timeWindow = 60) => (await answer(at, timeWindow)).content[0].text;
  const summary = (at: number) => answerAt(at, () => handleGetWeatherSummary(
    { ...SEATTLE, include: ['lightning'] }, {} as never, {} as never, {} as never, {} as never, {} as never
  ));
  /** `ahead`: how far the network's time is ahead of this computer's. */
  const send = (place: { lat: number; lon: number }, ahead = 0): void => {
    client.emit('message', 'topic', Buffer.from(JSON.stringify({ ...place, time: Date.now() + ahead })));
  };
  const lose = (at: number): void => {
    vi.setSystemTime(at);
    client.emit('close');
  };
  const reconnect = (at: number): void => {
    vi.setSystemTime(at);
    client.emit('close');
    client.emit('connect');
  };
  /** Push strikes out of the full buffer, all of them in New York. */
  const overflow = (at: number): void => {
    vi.setSystemTime(at);
    for (let i = 0; i <= 10_000; i++) send({ ...NEW_YORK, lon: NEW_YORK.lon + i * 1e-6 });
  };
  return { client, service, answer, handleGetLightningActivity, handleGetWeatherSummary, report, summary, send, lose, reconnect, overflow };
}

const headingOf = (text: string): string | undefined => text.split('\n').find(line => line.includes('Safety Status:'));

let clocks: ReturnType<typeof monotonicWithDate>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(T0);
  clocks = monotonicWithDate();
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('mqtt');
  vi.restoreAllMocks();
});

const COLD_START = `# ⚡ Lightning Activity Report

**Location:** 47.6062, -122.3321
**Search Radius:** 100 km
**Time Window:** 60 minutes (2026-06-15T17:00:10.000Z to 2026-06-15T18:00:10.000Z)

${JUST_STARTED}

No lightning strikes observed during the limited monitoring period. This does NOT confirm the absence of lightning activity. The watch of this area covers only 0.2 minutes, which is too short to judge by. This is not an all-clear.

⚠️ **Limited monitoring coverage:** Live strike collection for this area spans 0.2 of the requested 60 minutes (since 2026-06-15T18:00:00.000Z). An absence of strikes in this report does not confirm an absence of lightning. Re-check in a few minutes or consult official weather services before making safety decisions.

*Why: lightning is monitored via a live feed that only begins buffering strikes once an area is first queried, so a location’s first lookup starts near zero coverage and builds over the following minutes. Saved locations are pre-warmed at startup. Historical strikes cannot be backfilled.*

### Safety Recommendations

- Look at the sky and listen for thunder. If you see lightning or hear thunder, go indoors at once.
- Live monitoring of this area covers only 0.2 of the requested 60 minutes — treat this result as inconclusive and re-check shortly.
- Continue to monitor weather conditions.
- Lightning can strike from distant storms, so stay alert to changing conditions.

## 📊 Lightning Statistics

**Total Strikes:** 0
**Monitoring Coverage:** 0.2 of 60 minutes ⚠️

No lightning strikes detected in the search area during the time window.

---

⚠️ **DISCLAIMER:** Lightning data from Blitzortung.org community network. Data may have 5-15 minute delay. For life-safety decisions, consult official weather services and local emergency management. When thunder roars, go indoors!

---
*Generated: 2026-06-15T18:00:10.000Z*
*Data source: Blitzortung.org*`;

// Each test imports the server's modules anew: about 1 s, and over the default 5 s on a busy machine.
describe('the first minutes of watching an area', { timeout: 30_000 }, () => {
  it('a cold start with no strike is UNKNOWN, the whole answer, and no error', async () => {
    const { answer } = await arrange();
    const result = await answer(T0 + 10_000);
    expect(result.content[0].text).toBe(COLD_START);
    expect('isError' in result).toBe(false);
  });

  it('get_weather_summary has the same section', async () => {
    const { summary } = await arrange();
    expect((await summary(T0 + 10_000)).content[0].text).toContain(`\n${COLD_START}\n`);
  });

  it.each([5, 30, 60, 120])('ends at 15 minutes as printed, for a window of %i minutes', async timeWindow => {
    const { report } = await arrange();
    await report(T0 + 10_000);
    const before = await report(T0 + 14.9 * MINUTE, timeWindow);
    expect(headingOf(before)).toBe(JUST_STARTED);
    expect(before).toContain('The watch of this area covers only 14.9 minutes, which is too short');
    const after = await report(T0 + 14.96 * MINUTE, timeWindow);
    expect(after).toContain('covers only 15.0 of the ');
    expect(headingOf(after)).toBe(LIMITED);
    expect(after).not.toContain('too short to judge by');
    expect(after).not.toContain('Look at the sky');
  });

  it('a strike in New York proves the feed and does not lift it; later it gives the headings of before', async () => {
    const { report, send } = await arrange();
    await report(T0 + 10_000);
    send(NEW_YORK);
    expect(headingOf(await report(T0 + 5 * MINUTE))).toBe(JUST_STARTED);
    expect(headingOf(await report(T0 + 20 * MINUTE, 30))).toBe(LIMITED);
    send(NEW_YORK);
    expect(headingOf(await report(T0 + 45 * MINUTE))).toBe(LIMITED);
    expect(headingOf(await report(T0 + 45 * MINUTE, 30))).toBe(SAFE);
  });

  it('a silent feed goes on to NO RECENT DATA at 30 minutes', async () => {
    const { report } = await arrange();
    await report(T0 + 10_000);
    expect(headingOf(await report(T0 + 20 * MINUTE))).toBe(LIMITED);
    expect(headingOf(await report(T0 + 31 * MINUTE))).toBe(NO_RECENT_DATA);
  });

  it.each([
    { km: 3, heading: '## 🔴 Safety Status: EXTREME' },
    { km: 12, heading: '## 🟠 Safety Status: HIGH' },
    { km: 30, heading: '## 🟡 Safety Status: ELEVATED' }
  ])('a strike $km km away in the first minute keeps its heading', async ({ km, heading }) => {
    const { report, send } = await arrange();
    await report(T0 + 10_000);
    send(north(km));
    const text = await report(T0 + 30_000);
    expect(headingOf(text)).toBe(heading);
    expect(text).not.toContain('too short to judge by');
    expect(text).not.toContain('Look at the sky');
  });

  it('a strike 80 km away is named and does not lift it, until 15 minutes', async () => {
    const { report, send } = await arrange();
    await report(T0 + 10_000);
    send(north(80));
    const text = await report(T0 + 5 * MINUTE);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(text).toContain(
      '\nThe nearest strike in this report is 80.0 km away. A closer strike may have been missed. The watch of this ' +
      'area covers only 5.0 minutes, which is too short to judge nearer lightning. This is not an all-clear.\n'
    );
    expect(text).toContain('- Look at the sky and listen for thunder.');
    expect(text).toContain('**Nearest Strike:** 80.0 km away\n');
    expect(text).not.toMatch(/no (lightning )?strikes? (observed|detected)|no immediate/i);
    const later = await report(T0 + 15 * MINUTE);
    expect(headingOf(later)).toBe(LIMITED);
    expect(later).not.toContain('too short to judge');
  });

  it('a place that was pre-warmed 3 minutes ago has only 3 minutes', async () => {
    const { service, report } = await arrange();
    await service.prewarmLocation(SEATTLE.latitude, SEATTLE.longitude, 100);
    const text = await report(T0 + 3 * MINUTE);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(text).toContain('covers only 3.0 minutes');
  });

  it.each(['reconnect', 'overflow'] as const)('a %s one minute after the first watch does not bring SAFE back', async cause => {
    const arranged = await arrange();
    await arranged.report(T0 + 10_000);
    arranged[cause](T0 + MINUTE);
    const text = await arranged.report(T0 + 3 * MINUTE);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(text).toContain(`watch of this area covers only ${cause === 'reconnect' ? '2.0' : '3.0'} minutes`);
    // The reason stays the real one
    expect(text).toContain(cause === 'reconnect' ? 'feed dropped and was re-established.' : 'at most 10,000 strikes');
    // Removed strikes are no break in the watch, a new connection is
    expect(headingOf(await arranged.report(T0 + 15 * MINUTE))).toBe(cause === 'reconnect' ? JUST_STARTED : LIMITED);
    expect(headingOf(await arranged.report(T0 + 16 * MINUTE))).toBe(LIMITED);
  });

  it('a place watched for 40 minutes keeps its heading after a full buffer', async () => {
    const arranged = await arrange();
    await arranged.report(T0 + 10_000);
    arranged.overflow(T0 + 40 * MINUTE);
    const text = await arranged.report(T0 + 42 * MINUTE);
    expect(headingOf(text)).toBe(LIMITED);
    expect(text).toContain('spans 2.0 of the requested 60 minutes');
    expect(text).not.toContain('too short to judge by');
  });

  it.each(['reconnect', 'overflow', 'far strike'] as const)('the sky advice stands first, also with a %s', async cause => {
    const arranged = await arrange();
    await arranged.report(T0 + 10_000);
    if (cause === 'far strike') arranged.send(north(80));
    else arranged[cause](T0 + MINUTE);
    expect(await arranged.report(T0 + 3 * MINUTE)).toContain(
      '### Safety Recommendations\n\n- Look at the sky and listen for thunder.'
    );
  });

  // Both circles need the tiles c28 and c29; only Seattle needs c22 and c23
  it.each(['reconnect', 'overflow'] as const)('the newest tile decides for an area with old and new ones, after a %s', async cause => {
    const { service, report, reconnect, overflow } = await arrange();
    await service.prewarmLocation(49.6062, SEATTLE.longitude, 100);
    vi.setSystemTime(T0 + 40 * MINUTE);
    await service.prewarmLocation(SEATTLE.latitude, SEATTLE.longitude, 100);
    (cause === 'reconnect' ? reconnect : overflow)(T0 + 41 * MINUTE);
    const from = (latitude: number): number | undefined => {
      const bound: CoverageStartBound = {};
      const start = service.getCoverageStart(latitude, SEATTLE.longitude, 100, bound);
      return (bound.watchedFrom ?? start)?.getTime();
    };
    const again = T0 + 41 * MINUTE;
    expect(from(49.6062)).toBe(cause === 'reconnect' ? again : T0);
    expect(from(SEATTLE.latitude)).toBe(cause === 'reconnect' ? again : T0 + 40 * MINUTE);
    expect(headingOf(await report(T0 + 43 * MINUTE))).toBe(JUST_STARTED);
    expect(headingOf(await report(T0 + 56 * MINUTE))).toBe(LIMITED);
  });

  /** `lost` and `back` in minutes after the first watch. */
  const outage = ({ lose, reconnect }: { lose: (at: number) => void; reconnect: (at: number) => void }, lost: number, back: number) => {
    lose(T0 + lost * MINUTE);
    reconnect(T0 + back * MINUTE);
  };

  it.each(['tool', 'summary'] as const)('a new connection starts the 15 minutes anew, and the text says why (%s)', async path => {
    const arranged = await arrange();
    const ask = async (at: number) =>
      path === 'tool' ? arranged.report(at) : (await arranged.summary(at)).content[0].text;
    await ask(T0 + 10_000);
    vi.setSystemTime(T0 + 39 * MINUTE);
    arranged.send(north(80));
    outage(arranged, 40, 45);
    const text = await ask(T0 + 45.2 * MINUTE);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(text).toContain(
      '\nThe nearest strike in this report is 80.0 km away. A closer strike may have been missed. The connection to the ' +
      'lightning feed was lost and the watch began again, so the watch of this area covers only 0.2 minutes, which is too short to ' +
      'judge nearer lightning. This is not an all-clear.\n'
    );
    expect(text).toContain('feed dropped and was re-established.');
    expect(text).toContain('### Safety Recommendations\n\n- Look at the sky');
    expect(text).toContain('**Nearest Strike:** 80.0 km away\n');
    expect(headingOf(await ask(T0 + 59.9 * MINUTE))).toBe(JUST_STARTED);
    expect(headingOf(await ask(T0 + 60 * MINUTE))).toBe(LIMITED);
  });

  it('short watches do not add up', async () => {
    const arranged = await arrange();
    await arranged.report(T0 + 10_000);
    outage(arranged, 14, 20);
    outage(arranged, 34, 35);
    expect(headingOf(await arranged.report(T0 + 49.9 * MINUTE))).toBe(JUST_STARTED);
  });

  it.each([3, 12, 30])('a strike %i km away keeps its level through a new connection', async km => {
    const arranged = await arrange();
    await arranged.report(T0 + 10_000);
    vi.setSystemTime(T0 + 39 * MINUTE);
    arranged.send(north(km));
    const before = headingOf(await arranged.report(T0 + 40 * MINUTE));
    outage(arranged, 41, 45);
    const text = await arranged.report(T0 + 45.2 * MINUTE);
    expect(headingOf(text)).toBe(before);
    expect(before).toMatch(/ELEVATED|HIGH|EXTREME/);
    expect(text).not.toContain('too short to judge');
  });

  it.each(['reconnect', 'outage'] as const)('a feed that was silent is not SAFE after the 15 minutes of a new connection (%s)', async cause => {
    const arranged = await arrange();
    await arranged.report(T0 + 10_000);
    expect(headingOf(await arranged.report(T0 + 31 * MINUTE))).toBe(NO_RECENT_DATA);
    outage(arranged, 32, cause === 'outage' ? 40 : 32);
    const back = cause === 'outage' ? 40 : 32;
    expect(headingOf(await arranged.report(T0 + (back + 14) * MINUTE))).toBe(JUST_STARTED);
    const text = await arranged.report(T0 + (back + 16) * MINUTE);
    expect(headingOf(text)).toBe(NO_RECENT_DATA);
    expect(covered(text).minutes).toBe(16);
    arranged.send(NEW_YORK);
    expect(headingOf(await arranged.report(T0 + (back + 17) * MINUTE))).toBe(LIMITED);
  });

  it('a full buffer after a new connection keeps the 15 minutes of the connection', async () => {
    const arranged = await arrange();
    await arranged.report(T0 + 10_000);
    outage(arranged, 40, 41);
    arranged.overflow(T0 + 50 * MINUTE);
    const text = await arranged.report(T0 + 55 * MINUTE);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(text).toContain(
      ' The connection to the lightning feed was lost and the watch began again, so the watch of this area covers only 14.0 minutes, ' +
      'which is too short to judge by.'
    );
    // The coverage block keeps its own minutes and reason
    expect(text).toContain('spans 5.0 of the requested 60 minutes');
    expect(text).toContain('*Why: the server keeps at most 10,000 strikes');
    expect(headingOf(await arranged.report(T0 + 56 * MINUTE))).toBe(LIMITED);
  });

  it('a full buffer after a sleep: the sentence names the sleep and the minutes since', async () => {
    const { report, overflow } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 40 * MINUTE);
    clocks.setApart(T0 + 65 * MINUTE);
    await report(T0 + 65 * MINUTE + 10_000);
    overflow(T0 + 74 * MINUTE);
    const text = await report(T0 + 79 * MINUTE);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(text).toContain(
      ' The computer that runs this server slept, or its clock was changed, so the watch of this area covers only 14.0 minutes,'
    );
    expect(text).toContain('spans 5.0 of the requested 60 minutes');
    expect(text).toContain('*Why: the server keeps at most 10,000 strikes');
  });

  /** The next subscribe is refused for its first tile, as mqtt.js reports it. */
  const refuseOnce = (client: ReturnType<typeof createFakeMqttClient>): void => {
    client.subscribe.mockImplementationOnce((topics, cb) => {
      const packet = { granted: topics.map((_, i) => i === 0 ? 128 : 0) };
      cb(Object.assign(new Error('Unspecified error'), { packet }), [], packet);
      return client;
    });
  };

  it.each([1, 2])('a tile refused after a reconnect keeps the silence and the reason (%i refusals)', async refusals => {
    const { client, report, summary, reconnect, send } = await arrange();
    await report(T0 + 10_000);
    expect(headingOf(await report(T0 + 31 * MINUTE))).toBe(NO_RECENT_DATA);
    refuseOnce(client);
    reconnect(T0 + 32 * MINUTE);
    if (refusals === 2) {
      refuseOnce(client);
      expect(headingOf(await report(T0 + 32.5 * MINUTE))).toBe('## ⚪ Safety Status: UNKNOWN (LIVE FEED UNAVAILABLE)');
    }
    const text = await report(T0 + 33 * MINUTE + 10_000);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(text).toContain('The connection to the lightning feed was lost and the watch began again');
    expect(text).not.toContain('first lookup');
    expect(headingOf(await report(T0 + 49 * MINUTE))).toBe(NO_RECENT_DATA);
    expect(headingOf((await summary(T0 + 50 * MINUTE)).content[0].text)).toBe(NO_RECENT_DATA);
    send(NEW_YORK);
    expect(headingOf(await report(T0 + 51 * MINUTE))).toBe(LIMITED);
  });

  it('a refused tile loses its silence when the connection is given up', async () => {
    const { client, service, report, reconnect } = await arrange();
    await report(T0 + 10_000);
    refuseOnce(client);
    reconnect(T0 + 32 * MINUTE);
    const known = (service as unknown as { geohashFirstSubscribed: Map<string, unknown> }).geohashFirstSubscribed;
    expect(known.size).toBeGreaterThan(0);
    await service.disconnect();
    expect(known.size).toBe(0);
  });

  it('remembers at most 1,000 tiles, and never drops a tracked one', async () => {
    const { service, report } = await arrange();
    await report(T0 + 10_000);
    const inside = service as unknown as {
      subscribedGeohashes: Map<string, number>; geohashAttempts: Map<string, number>;
      geohashFirstSubscribed: Map<string, unknown>;
      acceptGeohash: (geohash: string, attempt: number) => void; untrackGeohash: (geohash: string) => void;
    };
    const tracked = [...inside.subscribedGeohashes.keys()];
    for (let i = 0; i < 1_100; i++) {
      inside.subscribedGeohashes.set(`x${i}`, 0);
      inside.geohashAttempts.set(`x${i}`, 1);
      inside.acceptGeohash(`x${i}`, 1);
      inside.untrackGeohash(`x${i}`);
    }
    expect(inside.geohashFirstSubscribed.size).toBe(1_000);
    for (const geohash of [...tracked, 'x1099']) expect(inside.geohashFirstSubscribed.has(geohash)).toBe(true);
    expect(inside.geohashFirstSubscribed.has('x0')).toBe(false);
  });

  it('a place that was dropped from the watch starts again', async () => {
    const { service, report } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 40 * MINUTE);
    const inside = service as unknown as {
      subscribedGeohashes: Map<string, number>; forgetGeohash: (geohash: string) => void;
    };
    for (const geohash of [...inside.subscribedGeohashes.keys()]) inside.forgetGeohash(geohash);
    expect(headingOf(await report(T0 + 42 * MINUTE))).toBe(JUST_STARTED);
  });
});

const CLOCK_REASON = 'the computer that runs this server slept, or its clock was changed';

/** The `since` and the minutes of the limited-coverage line. */
function covered(text: string): { minutes: number; since: number } {
  const match = /(?:spans|for) ([\d.]+) of the [a-z]+ \d+ minutes \(since ([^)]+)\)/.exec(text);
  if (match === null) throw new Error('no limited-coverage line in the report');
  return { minutes: Number(match[1]), since: Date.parse(match[2]) };
}

describe('a clock that was set, and a computer that slept', { timeout: 30_000 }, () => {
  it.each([16, 65])('a clock %i minutes behind only while the connection returns gives no watched time', async back => {
    const { report, reconnect, send } = await arrange();
    await report(T0 + 10_000);
    clocks.setApart(T0 - back * MINUTE);
    reconnect(Date.now());
    clocks.setApart(T0 + 11_000);
    send(NEW_YORK);
    const text = await report(T0 + 30_000);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(covered(text).minutes).toBeLessThan(1);
    expect(covered(text).since).toBeGreaterThanOrEqual(T0);
  });

  it('the same in a place watched for 70 minutes: no whole window', async () => {
    const { report, reconnect, send } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 70 * MINUTE);
    clocks.setApart(T0 + 5 * MINUTE);
    reconnect(Date.now());
    clocks.setApart(T0 + 70 * MINUTE);
    send(NEW_YORK);
    const text = await report(T0 + 71 * MINUTE);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(covered(text)).toEqual({ minutes: 1, since: T0 + 70 * MINUTE });
  });

  it.each([
    { step: 59_999, minutes: 6 }, { step: 60_000, minutes: 6 }, { step: 60_001, minutes: 1 }, { step: 65 * MINUTE, minutes: 1 },
    { step: -59_999, minutes: 6 }, { step: -60_000, minutes: 6 }, { step: -60_001, minutes: 1 }, { step: -65 * MINUTE, minutes: 1 }
  ])('a clock changed by $step ms after 5 minutes, and a minute more: $minutes watched', async ({ step, minutes }) => {
    const { report, send } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 5 * MINUTE);
    clocks.setApart(T0 + 5 * MINUTE + step);
    send(NEW_YORK);
    const at = T0 + 6 * MINUTE + step;
    const text = await report(at);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(covered(text)).toEqual({ minutes, since: at - minutes * MINUTE });
    expect(text.includes(CLOCK_REASON)).toBe(minutes === 1);
  });

  it('steps of 25 seconds add up', async () => {
    const { report, send } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 90 * MINUTE);
    for (const expected of [SAFE, SAFE, JUST_STARTED]) {
      clocks.setApart(Date.now() + 25_000);
      send(NEW_YORK);
      expect(headingOf(await report(Date.now() + 10_000))).toBe(expected);
    }
  });

  it('a sleep of 25 minutes is not watched time, and the answer says so', async () => {
    const { report, send } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 90 * MINUTE);
    send(NEW_YORK);
    expect(headingOf(await report(T0 + 91 * MINUTE))).toBe(SAFE);
    clocks.setApart(T0 + 116 * MINUTE);
    const text = await report(T0 + 116 * MINUTE + 10_000);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(text).toContain(
      ' The computer that runs this server slept, or its clock was changed, so the watch of this area covers only 0.2 ' +
      'minutes, which is too short to judge by. This is not an all-clear.\n'
    );
    expect(covered(text)).toEqual({ minutes: 0.2, since: T0 + 116 * MINUTE });
    expect(text).toContain(
      '*Why: the computer that runs this server slept, or its clock was changed. Strikes of that time may be ' +
      'missing, so coverage of this area restarts at 2026-06-15T19:56:00.000Z, when the server noticed it, and ' +
      'builds over the following minutes.*'
    );
  });

  it('a sleep of 30 seconds leaves a whole window whole', async () => {
    const { report, send } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 90 * MINUTE);
    send(NEW_YORK);
    clocks.setApart(T0 + 90.5 * MINUTE);
    expect(headingOf(await report(T0 + 91 * MINUTE))).toBe(SAFE);
  });

  it('a sleep does not turn NO RECENT DATA into SAFE', async () => {
    const { report } = await arrange();
    await report(T0 + 10_000);
    expect(headingOf(await report(T0 + 65 * MINUTE))).toBe(NO_RECENT_DATA);
    clocks.setApart(T0 + 75 * MINUTE);
    expect(headingOf(await report(T0 + 75 * MINUTE + 10_000))).toBe(JUST_STARTED);
    const text = await report(T0 + 91 * MINUTE);
    expect(headingOf(text)).toBe(NO_RECENT_DATA);
    expect(covered(text).minutes).toBe(16);
    expect(text).toContain('*Why the coverage is limited: the computer that runs this server slept');
  });

  it('a clock set forward does not make strikes that were removed old', async () => {
    const { report, overflow, send } = await arrange();
    await report(T0 + 10_000);
    overflow(T0 + 70 * MINUTE);
    clocks.setApart(T0 + 135 * MINUTE);
    send(NEW_YORK);
    expect(headingOf(await report(T0 + 136 * MINUTE))).toBe(JUST_STARTED);
  });

  it('a clock set back for good: the watch starts again, and goes on', async () => {
    const { report, send } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 70 * MINUTE);
    clocks.setApart(T0 - 65 * MINUTE);
    send(NEW_YORK);
    const text = await report(T0 - 60 * MINUTE);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(covered(text)).toEqual({ minutes: 5, since: T0 - 65 * MINUTE });
    vi.setSystemTime(T0 - 6 * MINUTE);
    send(NEW_YORK);
    expect(headingOf(await report(T0 - 5 * MINUTE))).toBe(SAFE);
  });

  it('a near strike that a slow clock refused is not claimed as watched', async () => {
    const { report, send } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 55 * MINUTE);
    send(NEW_YORK);
    vi.setSystemTime(T0 + 63 * MINUTE);
    clocks.setApart(T0 + 53 * MINUTE);
    vi.setSystemTime(T0 + 54 * MINUTE);
    // The network's time is 10 minutes ahead of this computer now
    send(north(3), 10 * MINUTE);
    const text = await report(T0 + 55 * MINUTE);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(covered(text).minutes).toBe(1);
  });

  it('a near strike that a fast clock deleted is not claimed as watched', async () => {
    const { service, report, send } = await arrange();
    // This clock is 100 minutes ahead of the network's time
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 35 * MINUTE);
    send(north(3), -100 * MINUTE);
    vi.setSystemTime(T0 + 62 * MINUTE);
    (service as unknown as { cleanupBuffer: () => void }).cleanupBuffer();
    clocks.setApart(T0 - 38 * MINUTE);
    send(NEW_YORK);
    const text = await report(T0 - 37 * MINUTE);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(covered(text).minutes).toBe(1);
  });

  it.each([-16, 65])('a clock that jumps %i minutes between the collection and the count changes nothing', async step => {
    const { service, handleGetLightningActivity } = await arrange();
    const read = service.getCoverageStart.bind(service);
    vi.spyOn(service, 'getCoverageStart').mockImplementationOnce((...args) => {
      clocks.setApart(Date.now() + step * MINUTE);
      return read(...args);
    });
    const pending = handleGetLightningActivity(SEATTLE, {} as never, {} as never);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await pending).content[0].text).toBe(COLD_START);
  });

  it.each([-16, 65])('a clock that jumps %i minutes inside the collection starts the watch again', async step => {
    const { report, handleGetLightningActivity } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 80 * MINUTE);
    const pending = handleGetLightningActivity(SEATTLE, {} as never, {} as never);
    await vi.advanceTimersByTimeAsync(4_000);
    clocks.setApart(Date.now() + step * MINUTE);
    await vi.advanceTimersByTimeAsync(6_000);
    const text = (await pending).content[0].text;
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(covered(text)).toEqual({ minutes: 0, since: Date.now() });
    expect(text).toContain(`*Generated: ${new Date().toISOString()}*`);
  });

  it('a clock set back does not end NO RECENT DATA, through both tools', async () => {
    const { report, summary } = await arrange();
    await report(T0 + 10_000);
    expect(headingOf(await report(T0 + 31 * MINUTE))).toBe(NO_RECENT_DATA);
    clocks.setApart(T0 + 21 * MINUTE);
    expect(headingOf(await report(Date.now() + 10_000))).toBe(JUST_STARTED);
    expect(headingOf(await report(Date.now() + 16 * MINUTE))).toBe(NO_RECENT_DATA);
    expect(headingOf((await summary(Date.now() + 10_000)).content[0].text)).toBe(NO_RECENT_DATA);
  });

  it('a clock that stays behind through a reconnect: both reasons stand', async () => {
    const { report, reconnect } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 2 * MINUTE);
    clocks.setApart(T0 - 63 * MINUTE);
    reconnect(Date.now());
    expect(headingOf(await report(T0 - 51 * MINUTE))).toBe(JUST_STARTED);
    const text = await report(T0 - 43 * MINUTE);
    expect(headingOf(text)).toBe(LIMITED);
    expect(covered(text)).toEqual({ minutes: 20, since: T0 - 63 * MINUTE });
    expect(text).toContain('feed dropped and was re-established.');
    expect(text).toContain(`builds over the following minutes. Also, ${CLOCK_REASON}. Strikes of that time may be missing.*`);
  });

  it.each(['reconnect', 'overflow'] as const)('a sleep that is noticed at a %s: both reasons stand', async cause => {
    const arranged = await arrange();
    await arranged.report(T0 + 10_000);
    vi.setSystemTime(T0 + 10 * MINUTE);
    clocks.setApart(T0 + 75 * MINUTE);
    arranged[cause](Date.now());
    const text = await arranged.report(T0 + 76 * MINUTE);
    expect(headingOf(text)).toBe(JUST_STARTED);
    expect(text).toContain(cause === 'reconnect' ? 'feed dropped and was re-established.' : 'at most 10,000 strikes');
    expect(text).toContain(`Also, ${CLOCK_REASON}.`);
  });

  it('a clock set back and partly forward again names the clock, not a first lookup', async () => {
    const { report } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 10 * MINUTE);
    clocks.setApart(T0 - 60 * MINUTE);
    await report(T0 - 59 * MINUTE);
    clocks.setApart(T0 - 30 * MINUTE);
    const text = await report(T0 - 29 * MINUTE);
    expect(text).toContain(`*Why: ${CLOCK_REASON}.`);
    expect(text).not.toContain('first lookup');
  });

  it('a place first watched after the sleep has nothing to do with it', async () => {
    const { service, report } = await arrange();
    await service.prewarmLocation(48.85, 2.35, 100);
    vi.setSystemTime(T0 + 10 * MINUTE);
    clocks.setApart(T0 + 75 * MINUTE);
    const text = await report(T0 + 75 * MINUTE + 10_000);
    expect(text).toContain('first lookup');
    expect(text).not.toContain(CLOCK_REASON);
  });

  it('a new connection after a disconnect is a new watch', async () => {
    const { service, report } = await arrange();
    await report(T0 + 10_000);
    await service.disconnect();
    expect(headingOf(await report(T0 + 61 * MINUTE))).toBe(JUST_STARTED);
  });

  it.each(['tool', 'summary'] as const)('the strikes are those of the printed window (%s)', async path => {
    const { service, handleGetLightningActivity, handleGetWeatherSummary, report, send } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + MINUTE);
    send(north(3));
    vi.setSystemTime(T0 + 59 * MINUTE);
    send(north(80));
    const ask = async (at: number): Promise<string> => {
      vi.setSystemTime(at - 10_000);
      const pending = path === 'tool'
        ? handleGetLightningActivity(SEATTLE, {} as never, {} as never)
        : handleGetWeatherSummary({ ...SEATTLE, include: ['lightning'] },
          {} as never, {} as never, {} as never, {} as never, {} as never);
      await vi.advanceTimersByTimeAsync(10_000);
      return (await pending).content[0].text;
    };
    // The clock is set back by a second when the strikes are selected and nothing is printed yet
    const buffer = (service as unknown as { strikeBuffer: { query: (...args: unknown[]) => unknown } }).strikeBuffer;
    const select = buffer.query.bind(buffer);
    vi.spyOn(buffer, 'query').mockImplementationOnce((...args) => {
      const strikes = select(...args);
      clocks.setApart(Date.now() - 1000);
      return strikes;
    });
    const first = await ask(T0 + 61 * MINUTE + 1000);
    expect(headingOf(first)).toBe(SAFE);
    expect(first).toContain('(2026-06-15T18:01:01.000Z to 2026-06-15T19:01:01.000Z)');
    expect(first).toContain('*Generated: 2026-06-15T19:01:01.000Z*');
    const second = await ask(T0 + 61 * MINUTE);
    expect(headingOf(second)).toBe('## 🔴 Safety Status: EXTREME');
    expect(second).toContain('(2026-06-15T18:01:00.000Z to 2026-06-15T19:01:00.000Z)');
  });

  it('the moment of the selection comes back also when the query fails or has no time left', async () => {
    const { service, reconnect } = await arrange();
    const { runWithToolBudget } = await import('../../src/utils/toolBudget.js');
    const sample = { at: 0, mono: 0 };
    await runWithToolBudget(0, () => service.getLightningStrikes(47.6, -122.3, 100, 60, sample));
    expect(sample.at).toBe(T0);
    const failed = service.getLightningStrikes(47.6, -122.3, 100, 60, sample);
    vi.spyOn(service as unknown as { subscribeToLocation: () => Promise<void> }, 'subscribeToLocation')
      .mockRejectedValueOnce(new Error('refused'));
    reconnect(T0 + MINUTE);
    const refused = await service.getLightningStrikes(47.6, -122.3, 100, 60, sample);
    expect(service.getFeedFailure(refused)).not.toBeNull();
    expect(sample.at).toBe(T0 + MINUTE);
    await vi.advanceTimersByTimeAsync(10_000);
    await failed;
  });

  it.each(['tool', 'summary'] as const)('a clock change that is taken back does not end a silence (%s)', async path => {
    const { report, summary, send } = await arrange();
    const ask = async (at: number) => path === 'tool' ? report(at) : (await summary(at)).content[0].text;
    await ask(T0 + 10_000);
    vi.setSystemTime(T0 + 5 * MINUTE);
    clocks.setApart(T0 + 35 * MINUTE);
    expect(headingOf(await ask(T0 + 35 * MINUTE + 10_000))).toBe(JUST_STARTED);
    clocks.setApart(T0 + 6 * MINUTE);
    expect(headingOf(await ask(T0 + 6 * MINUTE + 10_000))).toBe(JUST_STARTED);
    expect(headingOf(await ask(T0 + 22 * MINUTE))).toBe(NO_RECENT_DATA);
    send(NEW_YORK);
    expect(headingOf(await ask(T0 + 23 * MINUTE))).toBe(LIMITED);
  });

  it.each(['tool', 'summary'] as const)('a strike that was too old once does not become a recent one (%s)', async path => {
    const { report, summary, send } = await arrange();
    const ask = async (at: number) => path === 'tool' ? report(at) : (await summary(at)).content[0].text;
    await ask(T0 + 10_000);
    vi.setSystemTime(T0 + 35 * MINUTE);
    send(north(80));
    vi.setSystemTime(T0 + 40 * MINUTE);
    clocks.setApart(T0 + 70 * MINUTE);
    expect(headingOf(await ask(T0 + 70 * MINUTE + 10_000))).toBe(JUST_STARTED);
    clocks.setApart(T0 + 41 * MINUTE);
    expect(headingOf(await ask(T0 + 41 * MINUTE + 10_000))).toBe(JUST_STARTED);
    expect(headingOf(await ask(T0 + 57 * MINUTE))).toBe(NO_RECENT_DATA);
    send(north(80));
    expect(headingOf(await ask(T0 + 58 * MINUTE))).toBe(LIMITED);
  });

  it('the silence of one place says nothing about a place that is newer', async () => {
    const { service, report } = await arrange();
    await service.prewarmLocation(48.85, 2.35, 100);
    const silence = (latitude: number, longitude: number): number => {
      const bound: CoverageStartBound = {};
      const start = service.getCoverageStart(latitude, longitude, 100, bound);
      return Date.now() - (bound.silenceFrom ?? start)!.getTime();
    };
    await report(T0 + 20 * MINUTE);
    clocks.setApart(T0 + 60 * MINUTE);
    expect(silence(48.85, 2.35)).toBe(60 * MINUTE);
    clocks.setApart(T0 + 25 * MINUTE);
    expect(silence(48.85, 2.35)).toBe(60 * MINUTE);
    expect(silence(SEATTLE.latitude, SEATTLE.longitude)).toBeLessThan(21 * MINUTE);
  });

  it.each(['reconnect', 'overflow'] as const)('a clock change is told however long before a %s it was', async cause => {
    for (const delay of [0, 999, 1000, 1001, 3000, 5 * MINUTE]) {
      vi.setSystemTime(T0);
      const arranged = await arrange();
      await arranged.report(T0 + 10_000);
      vi.setSystemTime(T0 + 25 * MINUTE);
      clocks.setApart(T0 + 45 * MINUTE);
      (arranged.service as unknown as { cleanupBuffer: () => void }).cleanupBuffer();
      arranged[cause](T0 + 45 * MINUTE + delay);
      const text = await arranged.report(T0 + 55 * MINUTE);
      expect(text).toContain(cause === 'reconnect' ? 'feed dropped and was re-established.' : 'at most 10,000 strikes');
      expect(text, String(delay)).toContain(`Also, ${CLOCK_REASON}.`);
    }
  });

  it('a clock change before the look-back took nothing from the answer', async () => {
    const { service, report, reconnect } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 25 * MINUTE);
    clocks.setApart(T0 + 45 * MINUTE);
    (service as unknown as { cleanupBuffer: () => void }).cleanupBuffer();
    reconnect(T0 + 50 * MINUTE);
    expect(await report(T0 + 75 * MINUTE, 30)).toContain(`Also, ${CLOCK_REASON}.`);
    expect(await report(T0 + 75 * MINUTE + 1, 30)).not.toContain(CLOCK_REASON);
  });

  it('a clock change after the selection starts the watch again in the next answer, also when it is taken back', async () => {
    const { service, report, handleGetLightningActivity } = await arrange();
    await report(T0 + 10_000);
    const read = service.getCoverageStart.bind(service);
    vi.spyOn(service, 'getCoverageStart').mockImplementationOnce((...args) => {
      clocks.setApart(Date.now() + 20 * MINUTE);
      const start = read(...args);
      clocks.setApart(Date.now() - 20 * MINUTE);
      return start;
    });
    vi.setSystemTime(T0 + 20 * MINUTE - 10_000);
    const pending = handleGetLightningActivity(SEATTLE, {} as never, {} as never);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(covered((await pending).content[0].text).minutes).toBe(20);
    expect(covered(await report(T0 + 21 * MINUTE)).minutes).toBeLessThan(1.1);
  });

  it('a strike a few seconds ahead of the clock is no silence once the clock is there', async () => {
    const { report, send } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 40 * MINUTE + 8_500);
    send(north(80));
    clocks.setApart(Date.now() - 5_000);
    expect(headingOf(await report(T0 + 40 * MINUTE + 8_400))).toBe(NO_RECENT_DATA);
    expect(headingOf(await report(T0 + 40.5 * MINUTE))).toBe(LIMITED);
    expect(headingOf(await report(T0 + 60 * MINUTE))).toBe(SAFE);
    // 30 minutes after the strike it is too old, as any other
    expect(headingOf(await report(T0 + 71 * MINUTE))).toBe(NO_RECENT_DATA);
  });

  it.each([
    { ahead: 60_000, later: LIMITED }, { ahead: 60_001, later: NO_RECENT_DATA }
  ])('a strike $ahead ms ahead of the clock at a question: $later later', async ({ ahead, later }) => {
    const { report, send } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 40 * MINUTE);
    send(NEW_YORK);
    clocks.setApart(T0 + 40 * MINUTE - ahead - 10_000);
    expect(headingOf(await report(T0 + 40 * MINUTE - ahead))).toBe(JUST_STARTED);
    expect(headingOf(await report(T0 + 56 * MINUTE))).toBe(later);
  });

  it('a clock that was behind at the reconnect and is right again does not shorten a silence', async () => {
    const { report, summary, reconnect, send } = await arrange();
    await report(T0 + MINUTE);
    vi.setSystemTime(T0 + 2 * MINUTE);
    clocks.setApart(T0 - 63 * MINUTE);
    reconnect(Date.now());
    vi.setSystemTime(T0 - 62 * MINUTE);
    clocks.setApart(T0 + 3 * MINUTE);
    expect(headingOf(await report(T0 + 3.2 * MINUTE))).toBe(JUST_STARTED);
    expect(headingOf(await report(T0 + 19 * MINUTE))).toBe(NO_RECENT_DATA);
    expect(headingOf((await summary(T0 + 20 * MINUTE)).content[0].text)).toBe(NO_RECENT_DATA);
    send(NEW_YORK);
    expect(headingOf(await report(T0 + 21 * MINUTE))).toBe(LIMITED);
  });

  it('a silence that no question saw counts when the clock is set back', async () => {
    const { service, report } = await arrange();
    await service.prewarmLocation(SEATTLE.latitude, SEATTLE.longitude, 100);
    vi.setSystemTime(T0 + 40 * MINUTE);
    clocks.setApart(T0 - 20 * MINUTE);
    expect(headingOf(await report(T0 - 20 * MINUTE + 10_000))).toBe(JUST_STARTED);
    expect(headingOf(await report(T0 - 4 * MINUTE))).toBe(NO_RECENT_DATA);
  });

  it('a clock change is told inside the 30 minutes that a request for 5 looks back', async () => {
    const { service, report, reconnect } = await arrange();
    await report(T0 + 10_000);
    vi.setSystemTime(T0 + 25 * MINUTE);
    clocks.setApart(T0 + 45 * MINUTE);
    (service as unknown as { cleanupBuffer: () => void }).cleanupBuffer();
    reconnect(T0 + 50 * MINUTE);
    expect(await report(T0 + 60 * MINUTE, 5)).toContain(`Also, ${CLOCK_REASON}.`);
  });

  it('the clock of these tests never runs backward', () => {
    const seen = [0, 45 * MINUTE - 10_000, 45 * MINUTE, 45 * MINUTE - 10_000, 45 * MINUTE, 0, MINUTE].map(at => {
      vi.setSystemTime(T0 + at);
      return performance.now();
    });
    expect(seen).toEqual([0, 2_690_000, 2_700_000, 2_700_000, 2_700_000, 2_700_000, 2_760_000]);
  });
});
