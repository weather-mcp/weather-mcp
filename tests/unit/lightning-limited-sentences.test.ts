/**
 * The sentences of a lightning report whose coverage is limited, for each cause: a first lookup, a
 * reconnect, a full strike buffer and an outage. Each is read through `get_lightning_activity` and
 * through `get_weather_summary`, and compared as a whole line.
 *
 * The real service and handlers run over the shared fake client. Service and handlers come from one
 * module registry (G21). Fake timers go on before the import, and time moves only by
 * `advanceTimersByTimeAsync` (G107), so every printed time is fixed.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import {
  createFakeMqttClient, type FakeMqttClient, type FakeSubscribeCallback
} from '../helpers/fakeMqttClient.js';
import { monotonicWithDate } from '../helpers/monotonicClock.js';

const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
/** 80.0 km north of Seattle: inside the radius, outside the 50 km threshold of the SAFE level. */
const FAR = { lat: 48.3257, lon: SEATTLE.longitude };
/** 30.0 km north of Seattle: ELEVATED. */
const MIDDLE = { lat: 47.876, lon: SEATTLE.longitude };
const MINUTE = 60_000;
const PATHS = ['tool', 'summary'] as const;
type Path = typeof PATHS[number];

async function arrange() {
  const client = createFakeMqttClient();
  vi.resetModules();
  vi.doMock('mqtt', () => ({ default: { connect: vi.fn(() => client) } }));
  const { handleGetLightningActivity } = await import('../../src/handlers/lightningHandler.js');
  const { handleGetWeatherSummary } = await import('../../src/handlers/weatherSummaryHandler.js');
  const { logger } = await import('../../src/utils/logger.js');
  for (const level of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
  const start = (path: Path) => path === 'tool'
    ? handleGetLightningActivity({ ...SEATTLE, radius: 100, timeWindow: 60 }, {} as never, {} as never)
    : handleGetWeatherSummary(
        { ...SEATTLE, include: ['lightning'] }, {} as never, {} as never, {} as never, {} as never, {} as never
      );
  return { client, start };
}

type Arranged = Awaited<ReturnType<typeof arrange>>;

function strike(client: FakeMqttClient, at: { lat: number; lon: number }): void {
  client.emit('message', 'topic', Buffer.from(JSON.stringify({ ...at, time: Date.now() })));
}

/** Fill the buffer past its limit of 10000 with strikes in New York: the oldest 1000 are removed. */
function overflow(client: FakeMqttClient): void {
  const time = Date.now();
  for (let i = 0; i <= 10000; i++) {
    client.emit('message', 'topic', Buffer.from(JSON.stringify({ lat: 40.7128, lon: -74.006 + i * 1e-6, time })));
  }
}

/** Let the 10 s collection window of a started report finish, and return its text. */
async function textOf(report: ReturnType<Arranged['start']>): Promise<string> {
  await vi.advanceTimersByTimeAsync(11_000);
  return (await report).content.map(c => c.text).join('\n');
}

/** Start the first report and wait, on a still clock, until it has subscribed. */
async function firstReport(a: Arranged, path: Path): Promise<{ report: ReturnType<Arranged['start']> }> {
  const report = a.start(path);
  for (let i = 0; i < 200 && a.client.subscribe.mock.calls.length === 0; i++) {
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  expect(a.client.subscribe).toHaveBeenCalled();
  return { report };
}

/** Watch Seattle from 18:00:00 for 20 minutes and 11 seconds. */
async function watched(): Promise<Arranged> {
  const a = await arrange();
  await textOf((await firstReport(a, 'tool')).report);
  await vi.advanceTimersByTimeAsync(20 * MINUTE);
  return a;
}

type Place = { lat: number; lon: number } | null;

async function firstLookupText(path: Path, place: Place): Promise<string> {
  const a = await arrange();
  const { report } = await firstReport(a, path);
  if (place) strike(a.client, place);
  return textOf(report);
}

async function reconnectText(path: Path, place: Place): Promise<string> {
  const a = await watched();
  a.client.emit('close');
  await vi.advanceTimersByTimeAsync(2 * MINUTE);
  a.client.emit('connect');
  if (place) strike(a.client, place);
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  return textOf(a.start(path));
}

async function fullBufferText(path: Path, place: Place): Promise<string> {
  const a = await watched();
  overflow(a.client);
  if (place) strike(a.client, place);
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  return textOf(a.start(path));
}

/** The feed drops and returns inside the query; `full` also fills the buffer after its return. */
async function outageText(path: Path, full: boolean): Promise<string> {
  const a = await watched();
  const report = a.start(path);
  await vi.advanceTimersByTimeAsync(1);
  a.client.emit('close');
  await vi.advanceTimersByTimeAsync(2_999);
  a.client.emit('connect');
  await vi.advanceTimersByTimeAsync(1_000);
  if (full) overflow(a.client);
  strike(a.client, FAR);
  return textOf(report);
}

async function completeText(path: Path, place: Place): Promise<string> {
  const a = await watched();
  // A query on the way keeps the area from being pruned as idle
  await textOf(a.start('tool'));
  await vi.advanceTimersByTimeAsync(50 * MINUTE);
  // With no strike in the circle, one in New York shows that the feed lives
  strike(a.client, place ?? { lat: 40.7128, lon: -74.006 });
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  return textOf(a.start(path));
}

/** The lines under test, cut out of the report before they are compared (G96). */
function sentences(text: string) {
  const one = (pattern: RegExp): string => {
    const found = [...text.matchAll(pattern)];
    expect(found).toHaveLength(1);
    return found[0][1];
  };
  return {
    heading: one(/^## ([^\n]*Safety Status: [^\n]*)$/gm),
    message: one(/^## [^\n]*Safety Status: [^\n]*\n\n([^\n]*)$/gm),
    caveat: one(/^(⚠️ \*\*L[^\n]*)$/gm),
    why: one(/^(\*Why: [^\n]*)$/gm),
    recommendation: one(/^### Safety Recommendations\n\n- ([^\n]*)$/gm)
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(new Date('2026-06-15T18:00:00.000Z'));
  monotonicWithDate();
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('mqtt');
  vi.restoreAllMocks();
});

const FIRST_LOOKUP_WHY =
  '*Why: lightning is monitored via a live feed that only begins buffering strikes once an area is first queried, ' +
  'so a location’s first lookup starts near zero coverage and builds over the following minutes. Saved locations ' +
  'are pre-warmed at startup. Historical strikes cannot be backfilled.*';
const reconnectWhy = (acceptedAt: string) =>
  '*Why: the connection to the live Blitzortung.org lightning feed dropped and was re-established. Strikes during ' +
  `the gap were not received and cannot be backfilled, so coverage of this area restarts at ${acceptedAt}, when the ` +
  'feed accepted the area again, and builds over the following minutes.*';
const FULL_BUFFER_WHY =
  '*Why: the server keeps at most 10,000 strikes for all the areas it watches. That limit was reached, and the ' +
  'oldest strikes were removed, so coverage of this area starts after the newest strike that was removed.*';
const OUTAGE_WHY =
  '*Why: strikes come from a live Blitzortung.org feed, and the server could not reach it for this query. It ' +
  'reconnects automatically in the background; a later query may succeed. No strike data is fabricated while the ' +
  'feed is down.*';

describe.each(PATHS)('Lightning sentences under limited coverage, through the %s', path => {
  it('a strike at 80 km after a first lookup', async () => {
    expect(sentences(await firstLookupText(path, FAR))).toEqual({
      heading: '⚪ Safety Status: UNKNOWN (JUST STARTED WATCHING)',
      message:
        'The nearest strike in this report is 80.0 km away. A closer strike may have been missed. The watch of this ' +
        'area covers only 0.2 minutes, which is too short to judge nearer lightning. This is not an all-clear.',
      caveat:
        '⚠️ **Limited monitoring coverage:** Live strike collection for this area spans 0.2 of the requested ' +
        '60 minutes (since 2026-06-15T18:00:00.000Z). The nearest-strike distance below is therefore an upper ' +
        'limit — a closer strike could have occurred during the minutes that were not monitored. Re-check in a ' +
        'few minutes or consult official weather services before making safety decisions.',
      why: FIRST_LOOKUP_WHY,
      recommendation: 'Look at the sky and listen for thunder. If you see lightning or hear thunder, go indoors at once.'
    });
  });

  it('a strike at 80 km after a reconnect', async () => {
    expect(sentences(await reconnectText(path, FAR))).toEqual({
      heading: '⚪ Safety Status: UNKNOWN (JUST STARTED WATCHING)',
      message:
        'The nearest strike in this report is 80.0 km away. A closer strike may have been missed. The connection to the ' +
        'lightning feed was lost and the watch began again, so the watch of this area covers only 5.2 minutes, which is too short to ' +
        'judge nearer lightning. This is not an all-clear.',
      caveat:
        '⚠️ **Limited monitoring coverage:** Live strike collection for this area spans 5.2 of the requested ' +
        '60 minutes (since 2026-06-15T18:22:11.000Z). The nearest-strike distance below is therefore an upper ' +
        'limit — a closer strike could have occurred during the minutes that were not monitored. Re-check in a ' +
        'few minutes or consult official weather services before making safety decisions.',
      why: reconnectWhy('2026-06-15T18:22:11.000Z'),
      recommendation: 'Look at the sky and listen for thunder. If you see lightning or hear thunder, go indoors at once.'
    });
  });

  it('a strike at 80 km with a full buffer', async () => {
    const text = await fullBufferText(path, FAR);
    expect(sentences(text)).toEqual({
      heading: '🟢 Safety Status: SAFE (LIMITED DATA)',
      message: 'The nearest strike still in the buffer is 80.0 km away. A closer strike may have been removed.',
      caveat:
        '⚠️ **Limited monitoring coverage:** Live strike collection for this area spans 5.2 of the requested ' +
        '60 minutes (since 2026-06-15T18:20:11.001Z). The nearest-strike distance below is therefore an upper ' +
        'limit — a closer strike may be among those that were removed. Consult official weather services before ' +
        'making safety decisions.',
      why: FULL_BUFFER_WHY,
      recommendation:
        'Live monitoring of this area covers only 5.2 of the requested 60 minutes — treat this result as ' +
        'inconclusive and consult official weather services.'
    });
    expect(text).not.toMatch(/re-check/i);
  });

  it('no strike with a full buffer', async () => {
    const text = await fullBufferText(path, null);
    expect(sentences(text)).toEqual({
      heading: '🟢 Safety Status: SAFE (LIMITED DATA)',
      message:
        'No lightning strikes observed during the limited monitoring period. This does NOT confirm the absence ' +
        'of lightning activity.',
      caveat:
        '⚠️ **Limited monitoring coverage:** Live strike collection for this area spans 5.2 of the requested ' +
        '60 minutes (since 2026-06-15T18:20:11.001Z). An absence of strikes in this report does not confirm an ' +
        'absence of lightning. Consult official weather services before making safety decisions.',
      why: FULL_BUFFER_WHY,
      recommendation:
        'Live monitoring of this area covers only 5.2 of the requested 60 minutes — treat this result as ' +
        'inconclusive and consult official weather services.'
    });
    expect(text).not.toMatch(/re-check/i);
  });

  it('an ELEVATED strike keeps its message, and the caveat calls its distance an upper limit', async () => {
    const elevated = {
      heading: '🟡 Safety Status: ELEVATED',
      message: 'Lightning detected 30.0 km away. Thunderstorm in the vicinity.',
      recommendation: 'Move activities indoors if possible.'
    };
    expect(sentences(await firstLookupText(path, MIDDLE))).toEqual({
      ...elevated,
      caveat:
        '⚠️ **Limited monitoring coverage:** Live strike collection for this area spans 0.2 of the requested ' +
        '60 minutes (since 2026-06-15T18:00:00.000Z). The nearest-strike distance below is therefore an upper ' +
        'limit — a closer strike could have occurred during the minutes that were not monitored. Re-check in a ' +
        'few minutes or consult official weather services before making safety decisions.',
      why: FIRST_LOOKUP_WHY
    });
  });

  it('an ELEVATED strike with a full buffer', async () => {
    expect(sentences(await fullBufferText(path, MIDDLE))).toEqual({
      heading: '🟡 Safety Status: ELEVATED',
      message: 'Lightning detected 30.0 km away. Thunderstorm in the vicinity.',
      caveat:
        '⚠️ **Limited monitoring coverage:** Live strike collection for this area spans 5.2 of the requested ' +
        '60 minutes (since 2026-06-15T18:20:11.001Z). The nearest-strike distance below is therefore an upper ' +
        'limit — a closer strike may be among those that were removed. Consult official weather services before ' +
        'making safety decisions.',
      why: FULL_BUFFER_WHY,
      recommendation: 'Move activities indoors if possible.'
    });
  });

  it.each([
    { full: false, since: '2026-06-15T18:20:14.000Z' },
    { full: true, since: '2026-06-15T18:20:15.001Z' }
  ])('an outage with a buffered strike at 80 km, full buffer = $full', async ({ full, since }) => {
    // The start of the coverage proves which bound applies: the drop, or the acceptance
    expect(sentences(await outageText(path, full))).toEqual({
      heading: '⚪ Safety Status: UNKNOWN (LIVE FEED UNAVAILABLE)',
      message:
        'Buffered strikes from earlier monitoring are shown below, but the live lightning feed could not be ' +
        'reached for this query, so current conditions are unknown. This is not an all-clear.',
      caveat:
        '⚠️ **Live feed unavailable:** The connection to the lightning detection feed failed for this query, so ' +
        `live strike collection for this area spans 0.1 of the requested 60 minutes (since ${since}) — from ` +
        'earlier monitoring only, if any. The nearest-strike distance below is therefore an upper limit — a ' +
        'closer strike could have occurred during the minutes that were not monitored. Consult official weather ' +
        'services before making safety decisions.',
      why: OUTAGE_WHY,
      recommendation:
        'The live lightning feed was unreachable for this query — consult official weather services (the NWS or ' +
        'your national authority) before making safety decisions.'
    });
  });

  it('prints the time the feed accepted the area again, not the time of the reconnect', async () => {
    const a = await watched();
    a.client.emit('close');
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    let answer: (() => void) | undefined;
    a.client.subscribe.mockImplementationOnce((topics: string[], cb: FakeSubscribeCallback) => {
      answer = () => cb(null, [], { granted: topics.map(() => 0) });
    });
    a.client.emit('connect');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(answer).toBeDefined();
    answer?.();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);

    const { why, caveat } = sentences(await textOf(a.start(path)));

    expect(why).toBe(reconnectWhy('2026-06-15T18:22:14.000Z'));
    expect(caveat).toContain('(since 2026-06-15T18:22:14.000Z)');
  });
});

/*
 * Whole reports with complete coverage, recorded from `main` at v1.100.10, before the
 * limited-coverage sentences changed. They must stay byte-identical.
 */
const COMPLETE_FAR = `# ⚡ Lightning Activity Report

**Location:** 47.6062, -122.3321
**Search Radius:** 100 km
**Time Window:** 60 minutes (2026-06-15T18:15:32.000Z to 2026-06-15T19:15:32.000Z)

## 🟢 Safety Status: SAFE

Nearest lightning 80.0 km away — no immediate lightning threat at this location.

### Safety Recommendations

- Active thunderstorm detected in the region. Conditions may change rapidly.
- Continue to monitor weather conditions.
- Lightning can strike from distant storms, so stay alert to changing conditions.
- Thunderstorm is active - expect continued lightning activity.

## 📊 Lightning Statistics

**Total Strikes:** 1
**Monitoring Coverage:** 60.0 of 60 minutes
**Strike type:** not published by the feed (cloud-to-ground and in-cloud strikes are counted together above)
**Nearest Strike:** 80.0 km away
**Average Distance:** 80.0 km
**Strike Rate:** 0.02 strikes/minute
**Density:** 0.0000 strikes/km²
**Active Thunderstorm:** Yes

## 🌩️ Recent Strikes

### Strike 1
- **Distance:** 80.0 km
- **Time:** 2026-06-15T19:10:22.000Z (5.2 minutes ago)
- **Location:** 48.3257, -122.3321

---

⚠️ **DISCLAIMER:** Lightning data from Blitzortung.org community network. Data may have 5-15 minute delay. For life-safety decisions, consult official weather services and local emergency management. When thunder roars, go indoors!

---
*Generated: 2026-06-15T19:15:32.000Z*
*Data source: Blitzortung.org*`;
const COMPLETE_NONE = `# ⚡ Lightning Activity Report

**Location:** 47.6062, -122.3321
**Search Radius:** 100 km
**Time Window:** 60 minutes (2026-06-15T18:15:32.000Z to 2026-06-15T19:15:32.000Z)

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
*Generated: 2026-06-15T19:15:32.000Z*
*Data source: Blitzortung.org*`;
const SUMMARY_HEAD = `# Weather Summary

**Location:** 47.6062, -122.3321

**Includes:** lightning

---

`;
const SUMMARY_TAIL = `

---

*Composite summary. Use the individual tools (get_forecast, get_current_conditions, get_alerts, ...) for deeper detail.*
`;

describe('Lightning sentences under complete coverage', () => {
  it.each([
    { name: 'a strike at 80 km', place: FAR, recorded: COMPLETE_FAR },
    { name: 'no strike', place: null, recorded: COMPLETE_NONE }
  ])('keeps the recorded report with $name, through both tools', async ({ place, recorded }) => {
    expect(await completeText('tool', place)).toBe(recorded);
    vi.setSystemTime(new Date('2026-06-15T18:00:00.000Z'));
    expect(await completeText('summary', place)).toBe(SUMMARY_HEAD + recorded + SUMMARY_TAIL);
  });
});
