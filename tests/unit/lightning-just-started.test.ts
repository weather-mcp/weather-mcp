/**
 * The lightning answer in the first 15 minutes of watching an area, with no strike within 50 km: UNKNOWN (JUST
 * STARTED WATCHING), never SAFE. Every other state keeps its heading.
 *
 * The real service and handlers run over the shared fake client, from one module registry (G21). Fake timers go
 * on before the import (G133), and `setImmediate` stays real. `vi.setSystemTime` moves the clock and fires no timer.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createFakeMqttClient } from '../helpers/fakeMqttClient.js';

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
  const send = (place: { lat: number; lon: number }): void => {
    client.emit('message', 'topic', Buffer.from(JSON.stringify({ ...place, time: Date.now() })));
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
  return { service, answer, report, summary, send, reconnect, overflow };
}

const headingOf = (text: string): string | undefined => text.split('\n').find(line => line.includes('Safety Status:'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(T0);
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

- Live monitoring of this area covers only 0.2 of the requested 60 minutes — treat this result as inconclusive and re-check shortly.
- Look at the sky and listen for thunder. If you see lightning or hear thunder, go indoors at once.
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
    expect(text).toContain('The watch of this area covers only 2.0 minutes');
    // The reason stays the real one
    expect(text).toContain(cause === 'reconnect' ? 'feed dropped and was re-established.' : 'at most 10,000 strikes');
    // 15 minutes after the first watch, not after the reconnect or the removed strike
    expect(headingOf(await arranged.report(T0 + 15 * MINUTE))).toBe(LIMITED);
  });

  it.each(['reconnect', 'overflow'] as const)('a place watched for 40 minutes keeps its heading after a %s', async cause => {
    const arranged = await arrange();
    await arranged.report(T0 + 10_000);
    arranged[cause](T0 + 40 * MINUTE);
    const text = await arranged.report(T0 + 42 * MINUTE);
    expect(headingOf(text)).toBe(LIMITED);
    expect(text).toContain('spans 2.0 of the requested 60 minutes');
    expect(text).not.toContain('too short to judge by');
  });

  it('a clock set back before a reconnect gives no fresh start to a place watched for the whole window', async () => {
    const { report, reconnect, send } = await arrange();
    await report(T0 + 10_000);
    reconnect(T0 - 65 * MINUTE);
    vi.setSystemTime(T0 + 4 * MINUTE);
    send(NEW_YORK);
    expect(headingOf(await report(T0 + 5 * MINUTE))).toBe(SAFE);
  });
});
