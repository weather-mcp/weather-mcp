/**
 * What the lightning safety level looks at: the last 30 minutes and 50 km at least, whatever the
 * request says. The statistics and the list keep the caller's window and radius.
 *
 * The handler runs over a mocked service whose `getLightningStrikes` asks a real `StrikeBuffer`
 * with the arguments it receives, on a pinned clock. Every limit here is a literal, never an
 * imported constant (G160). `lightning-level-scope-service.test.ts` runs the real service.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import type { LightningActivityResponse, LightningStrike } from '../../src/types/lightning.js';
import type { CoverageStartBound } from '../../src/services/blitzortung.js';
import { StrikeBuffer } from '../../src/utils/strikeBuffer.js';

const service = vi.hoisted(() => ({
  getLightningStrikes: vi.fn(),
  getCoverageStart: vi.fn(),
  getFeedFailure: vi.fn()
}));
vi.mock('../../src/services/blitzortung.js', () => ({ blitzortungService: service }));

import { formatLightningActivityResponse, getLightningActivity } from '../../src/handlers/lightningHandler.js';

const NOW = Date.parse('2026-06-15T18:00:00.000Z');
const MINUTE = 60_000;
const HERE = { latitude: 47.6062, longitude: -122.3321 };
/** Kilometres in one degree of latitude, on the sphere that the distance function uses. */
const KM_PER_DEGREE = (6371 * Math.PI) / 180;

interface Setup {
  /** Minutes the area has been watched; null = no coverage. */
  watched?: number | null;
  boundedBy?: CoverageStartBound['boundedBy'];
  feedDown?: boolean;
}

let buffer: StrikeBuffer;
let added: number;

function add(latitude: number, longitude: number, time: number): void {
  added += 1;
  buffer.add(String(added), { latitude, longitude, timestamp: new Date(time) });
}

/** A strike `km` north of the place, `minutes` ago. */
function strike(km: number, minutes: number): void {
  add(HERE.latitude + km / KM_PER_DEGREE, HERE.longitude, NOW - minutes * MINUTE);
}

function arrange({ watched = 120, boundedBy = 'subscription', feedDown = false }: Setup = {}): void {
  let returned: LightningStrike[] | null = null;
  service.getLightningStrikes.mockImplementation(
    async (lat: number, lon: number, radiusKm: number, minutes: number) => {
      returned = buffer.query(lat, lon, radiusKm, minutes, Date.now());
      return returned;
    }
  );
  // As in the service, the failure belongs to the array that the query returned, and to no other
  service.getFeedFailure.mockImplementation((strikes: LightningStrike[]) =>
    feedDown && strikes === returned ? { at: new Date(NOW), reason: 'connect_timeout' } : null
  );
  service.getCoverageStart.mockImplementation(
    (_lat: number, _lon: number, _radiusKm: number, bound?: CoverageStartBound) => {
      if (watched === null) return null;
      if (bound) bound.boundedBy = boundedBy;
      return new Date(NOW - watched * MINUTE);
    }
  );
}

async function report(
  request: { radius?: number; timeWindow?: number } = {}
): Promise<{ response: LightningActivityResponse; text: string }> {
  const response = await getLightningActivity({ ...HERE, ...request });
  return { response, text: formatLightningActivityResponse(response) };
}

beforeEach(() => {
  buffer = new StrikeBuffer({ maxSize: 10_000, retentionMs: 120 * MINUTE });
  added = 0;
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  arrange();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/*
 * Whole reports for requests that ask for at least 30 minutes and 50 km, recorded from the base,
 * v1.106.0 (`59630422`), before the level had its own scope. They must stay byte-identical,
 * but for the rate line of a window that was watched in part (2026-12-30).
 */
const DEFAULT_COMPLETE = `# ⚡ Lightning Activity Report

**Location:** 47.6062, -122.3321
**Search Radius:** 100 km
**Time Window:** 60 minutes (2026-06-15T17:00:00.000Z to 2026-06-15T18:00:00.000Z)

## 🟠 Safety Status: HIGH

Lightning strike detected 12.0 km away. High risk - seek shelter immediately.

### Safety Recommendations

- SEEK SHELTER IMMEDIATELY in a substantial building or hard-topped vehicle.
- Do NOT shelter under trees or in open-sided structures.
- Stay away from windows, doors, and electrical equipment.
- If caught outside, crouch low with feet together and hands on knees.
- Wait 30 minutes after the last thunder before resuming outdoor activities.
- Thunderstorm is active - expect continued lightning activity.

## 📊 Lightning Statistics

**Total Strikes:** 3
**Monitoring Coverage:** 60.0 of 60 minutes
**Strike type:** not published by the feed (cloud-to-ground and in-cloud strikes are counted together above)
**Nearest Strike:** 12.0 km away
**Average Distance:** 40.7 km
**Strike Rate:** 0.05 strikes/minute
**Density:** 0.0001 strikes/km²
**Active Thunderstorm:** Yes

## 🌩️ Recent Strikes

### Strike 1
- **Distance:** 12.0 km
- **Time:** 2026-06-15T17:53:00.000Z (7.0 minutes ago)
- **Location:** 47.7141, -122.3321

### Strike 2
- **Distance:** 30.0 km
- **Time:** 2026-06-15T17:40:00.000Z (20.0 minutes ago)
- **Location:** 47.8760, -122.3321

### Strike 3
- **Distance:** 80.0 km
- **Time:** 2026-06-15T17:15:00.000Z (45.0 minutes ago)
- **Location:** 48.3257, -122.3321

---

⚠️ **DISCLAIMER:** Lightning data from Blitzortung.org community network. Data may have 5-15 minute delay. For life-safety decisions, consult official weather services and local emergency management. When thunder roars, go indoors!

---
*Generated: 2026-06-15T18:00:00.000Z*
*Data source: Blitzortung.org*`;
const DEFAULT_LIMITED = `# ⚡ Lightning Activity Report

**Location:** 47.6062, -122.3321
**Search Radius:** 100 km
**Time Window:** 60 minutes (2026-06-15T17:00:00.000Z to 2026-06-15T18:00:00.000Z)

## ⚪ Safety Status: UNKNOWN (JUST STARTED WATCHING)

The nearest strike in this report is 80.0 km away. A closer strike may have been missed. The watch of this area covers only 6.0 minutes, which is too short to judge nearer lightning. This is not an all-clear.

⚠️ **Limited monitoring coverage:** Live strike collection for this area spans 6.0 of the requested 60 minutes (since 2026-06-15T17:54:00.000Z). The nearest-strike distance below is therefore an upper limit — a closer strike could have occurred during the minutes that were not monitored. Re-check in a few minutes or consult official weather services before making safety decisions.

*Why: lightning is monitored via a live feed that only begins buffering strikes once an area is first queried, so a location’s first lookup starts near zero coverage and builds over the following minutes. Saved locations are pre-warmed at startup. Historical strikes cannot be backfilled.*

### Safety Recommendations

- Look at the sky and listen for thunder. If you see lightning or hear thunder, go indoors at once.
- Live monitoring of this area covers only 6.0 of the requested 60 minutes — treat this result as inconclusive and re-check shortly.
- Active thunderstorm detected in the region. Conditions may change rapidly.
- Continue to monitor weather conditions.
- Lightning can strike from distant storms, so stay alert to changing conditions.
- Thunderstorm is active - expect continued lightning activity.

## 📊 Lightning Statistics

**Total Strikes:** 2
**Monitoring Coverage:** 6.0 of 60 minutes ⚠️
**Strike type:** not published by the feed (cloud-to-ground and in-cloud strikes are counted together above)
**Nearest Strike:** 80.0 km away
**Average Distance:** 89.5 km
**Strike Rate:** 0.33 strikes/minute in the 6.0 minutes watched
**Density:** 0.0001 strikes/km²
**Active Thunderstorm:** Yes

## 🌩️ Recent Strikes

### Strike 1
- **Distance:** 80.0 km
- **Time:** 2026-06-15T17:56:00.000Z (4.0 minutes ago)
- **Location:** 48.3257, -122.3321

### Strike 2
- **Distance:** 99.0 km
- **Time:** 2026-06-15T17:55:00.000Z (5.0 minutes ago)
- **Location:** 48.4965, -122.3321

---

⚠️ **DISCLAIMER:** Lightning data from Blitzortung.org community network. Data may have 5-15 minute delay. For life-safety decisions, consult official weather services and local emergency management. When thunder roars, go indoors!

---
*Generated: 2026-06-15T18:00:00.000Z*
*Data source: Blitzortung.org*`;
const EDGE_COMPLETE = `# ⚡ Lightning Activity Report

**Location:** 47.6062, -122.3321
**Search Radius:** 50 km
**Time Window:** 30 minutes (2026-06-15T17:30:00.000Z to 2026-06-15T18:00:00.000Z)

## 🔴 Safety Status: EXTREME

EXTREME DANGER: Lightning strike within 3.0 km. You are in immediate danger.

### Safety Recommendations

- ⚠️ TAKE IMMEDIATE SHELTER - Lightning is striking nearby!
- Get inside a substantial building or hard-topped vehicle NOW.
- If no shelter available, crouch low immediately with feet together.
- Do NOT lie flat - minimize contact with ground.
- Stay away from tall objects, water, and metal objects.
- Remain in shelter for 30 minutes after the last thunder.
- Thunderstorm is active - expect continued lightning activity.

## 📊 Lightning Statistics

**Total Strikes:** 2
**Monitoring Coverage:** 30.0 of 30 minutes
**Strike type:** not published by the feed (cloud-to-ground and in-cloud strikes are counted together above)
**Nearest Strike:** 3.0 km away
**Average Distance:** 26.4 km
**Strike Rate:** 0.07 strikes/minute
**Density:** 0.0003 strikes/km²
**Active Thunderstorm:** Yes

## 🌩️ Recent Strikes

### Strike 1
- **Distance:** 3.0 km
- **Time:** 2026-06-15T17:53:18.000Z (6.7 minutes ago)
- **Location:** 47.6332, -122.3321

### Strike 2
- **Distance:** 49.9 km
- **Time:** 2026-06-15T17:30:06.000Z (29.9 minutes ago)
- **Location:** 48.0550, -122.3321

---

⚠️ **DISCLAIMER:** Lightning data from Blitzortung.org community network. Data may have 5-15 minute delay. For life-safety decisions, consult official weather services and local emergency management. When thunder roars, go indoors!

---
*Generated: 2026-06-15T18:00:00.000Z*
*Data source: Blitzortung.org*`;
const EDGE_LIMITED = `# ⚡ Lightning Activity Report

**Location:** 47.6062, -122.3321
**Search Radius:** 50 km
**Time Window:** 30 minutes (2026-06-15T17:30:00.000Z to 2026-06-15T18:00:00.000Z)

## 🟡 Safety Status: ELEVATED

Lightning detected 30.0 km away. Thunderstorm in the vicinity.

⚠️ **Limited monitoring coverage:** Live strike collection for this area spans 12.0 of the requested 30 minutes (since 2026-06-15T17:48:00.000Z). The nearest-strike distance below is therefore an upper limit — a closer strike could have occurred during the minutes that were not monitored. Re-check in a few minutes or consult official weather services before making safety decisions.

*Why: lightning is monitored via a live feed that only begins buffering strikes once an area is first queried, so a location’s first lookup starts near zero coverage and builds over the following minutes. Saved locations are pre-warmed at startup. Historical strikes cannot be backfilled.*

### Safety Recommendations

- Move activities indoors if possible.
- Avoid open areas, tall objects, and bodies of water.
- If outdoors, seek shelter in a substantial building or hard-topped vehicle.
- Monitor conditions closely - storms can move quickly.
- Thunderstorm is active - expect continued lightning activity.

## 📊 Lightning Statistics

**Total Strikes:** 1
**Monitoring Coverage:** 12.0 of 30 minutes ⚠️
**Strike type:** not published by the feed (cloud-to-ground and in-cloud strikes are counted together above)
**Nearest Strike:** 30.0 km away
**Average Distance:** 30.0 km
**Strike Rate:** 0.08 strikes/minute in the 12.0 minutes watched
**Density:** 0.0001 strikes/km²
**Active Thunderstorm:** Yes

## 🌩️ Recent Strikes

### Strike 1
- **Distance:** 30.0 km
- **Time:** 2026-06-15T17:55:00.000Z (5.0 minutes ago)
- **Location:** 47.8760, -122.3321

---

⚠️ **DISCLAIMER:** Lightning data from Blitzortung.org community network. Data may have 5-15 minute delay. For life-safety decisions, consult official weather services and local emergency management. When thunder roars, go indoors!

---
*Generated: 2026-06-15T18:00:00.000Z*
*Data source: Blitzortung.org*`;
const WIDEST_COMPLETE = `# ⚡ Lightning Activity Report

**Location:** 47.6062, -122.3321
**Search Radius:** 500 km
**Time Window:** 120 minutes (2026-06-15T16:00:00.000Z to 2026-06-15T18:00:00.000Z)

## 🟢 Safety Status: SAFE

Nearest lightning 60.0 km away — no immediate lightning threat at this location.

### Safety Recommendations

- Continue to monitor weather conditions.
- Lightning can strike from distant storms, so stay alert to changing conditions.

## 📊 Lightning Statistics

**Total Strikes:** 3
**Monitoring Coverage:** 120.0 of 120 minutes
**Strike type:** not published by the feed (cloud-to-ground and in-cloud strikes are counted together above)
**Nearest Strike:** 60.0 km away
**Average Distance:** 286.3 km
**Strike Rate:** 0.03 strikes/minute
**Density:** 0.0000 strikes/km²
**Active Thunderstorm:** No

## 🌩️ Recent Strikes

### Strike 1
- **Distance:** 60.0 km
- **Time:** 2026-06-15T16:01:00.000Z (119.0 minutes ago)
- **Location:** 48.1458, -122.3321

### Strike 2
- **Distance:** 300.0 km
- **Time:** 2026-06-15T16:20:00.000Z (100.0 minutes ago)
- **Location:** 50.3042, -122.3321

### Strike 3
- **Distance:** 499.0 km
- **Time:** 2026-06-15T17:49:00.000Z (11.0 minutes ago)
- **Location:** 52.0938, -122.3321

---

⚠️ **DISCLAIMER:** Lightning data from Blitzortung.org community network. Data may have 5-15 minute delay. For life-safety decisions, consult official weather services and local emergency management. When thunder roars, go indoors!

---
*Generated: 2026-06-15T18:00:00.000Z*
*Data source: Blitzortung.org*`;
const WIDEST_LIMITED = `# ⚡ Lightning Activity Report

**Location:** 47.6062, -122.3321
**Search Radius:** 500 km
**Time Window:** 120 minutes (2026-06-15T16:00:00.000Z to 2026-06-15T18:00:00.000Z)

## 🟠 Safety Status: HIGH

Lightning strike detected 15.0 km away. High risk - seek shelter immediately.

⚠️ **Limited monitoring coverage:** Live strike collection for this area spans 90.0 of the requested 120 minutes (since 2026-06-15T16:30:00.000Z). The nearest-strike distance below is therefore an upper limit — a closer strike could have occurred during the minutes that were not monitored. Re-check in a few minutes or consult official weather services before making safety decisions.

*Why: lightning is monitored via a live feed that only begins buffering strikes once an area is first queried, so a location’s first lookup starts near zero coverage and builds over the following minutes. Saved locations are pre-warmed at startup. Historical strikes cannot be backfilled.*

### Safety Recommendations

- SEEK SHELTER IMMEDIATELY in a substantial building or hard-topped vehicle.
- Do NOT shelter under trees or in open-sided structures.
- Stay away from windows, doors, and electrical equipment.
- If caught outside, crouch low with feet together and hands on knees.
- Wait 30 minutes after the last thunder before resuming outdoor activities.

## 📊 Lightning Statistics

**Total Strikes:** 2
**Monitoring Coverage:** 90.0 of 120 minutes ⚠️
**Strike type:** not published by the feed (cloud-to-ground and in-cloud strikes are counted together above)
**Nearest Strike:** 15.0 km away
**Average Distance:** 157.5 km
**Strike Rate:** at least 0.02 strikes/minute (over all 120 minutes, of which 90.0 were watched)
**Density:** 0.0000 strikes/km²
**Active Thunderstorm:** No

## 🌩️ Recent Strikes

### Strike 1
- **Distance:** 15.0 km
- **Time:** 2026-06-15T16:40:00.000Z (80.0 minutes ago)
- **Location:** 47.7411, -122.3321

### Strike 2
- **Distance:** 300.0 km
- **Time:** 2026-06-15T16:20:00.000Z (100.0 minutes ago)
- **Location:** 50.3042, -122.3321

---

⚠️ **DISCLAIMER:** Lightning data from Blitzortung.org community network. Data may have 5-15 minute delay. For life-safety decisions, consult official weather services and local emergency management. When thunder roars, go indoors!

---
*Generated: 2026-06-15T18:00:00.000Z*
*Data source: Blitzortung.org*`;

const WIDE = [
  { name: 'the default call', request: {}, watched: 120, strikes: [[12, 7], [30, 20], [80, 45], [300, 100]], recorded: DEFAULT_COMPLETE },
  { name: 'the default call', request: {}, watched: 6, strikes: [[80, 4], [99, 5]], recorded: DEFAULT_LIMITED },
  { name: '30 min and 50 km', request: { timeWindow: 30, radius: 50 }, watched: 120, strikes: [[3, 6.7], [49.9, 29.9], [50.04, 1], [10, 31]], recorded: EDGE_COMPLETE },
  { name: '30 min and 50 km', request: { timeWindow: 30, radius: 50 }, watched: 12, strikes: [[30, 5], [50.04, 1], [10, 31]], recorded: EDGE_LIMITED },
  { name: '120 min and 500 km', request: { timeWindow: 120, radius: 500 }, watched: 120, strikes: [[60, 119], [300, 100], [499, 11]], recorded: WIDEST_COMPLETE },
  { name: '120 min and 500 km', request: { timeWindow: 120, radius: 500 }, watched: 90, strikes: [[15, 80], [300, 100]], recorded: WIDEST_LIMITED }
] as const;

/** The line when the request lists the nearest strike, or there is none: what is wider, and what was asked. */
const WIDER = (looks: string, asked: string) =>
  `*The safety level looks at ${looks}, not only ${asked}. The strike count and list below keep to your request.*`;
/** The line when the request leaves the nearest strike out: that strike, and the limit it is outside of. */
const OUTSIDE = (where: string, limit: string) =>
  `*The nearest strike, ${where}, is outside the ${limit} you asked for, so the strike count and list below leave it out.*`;
const isScopeLine = (line: string) =>
  line.startsWith('*The safety level looks at') || line.startsWith('*The nearest strike, ');

/** The line after the level's message; fails when the report has no such line. */
function scopeLine(text: string): string {
  const lines = text.split('\n').filter(isScopeLine);
  expect(lines).toHaveLength(1);
  return lines[0];
}

function heading(text: string): string {
  return text.split('\n').find(line => line.includes('Safety Status:')) ?? '';
}

describe('a request narrower than 30 minutes or 50 km does not lower the level', () => {
  it.each([
    { minutes: 6, level: 'extreme', ago: '6.0' },
    { minutes: 29.9, level: 'extreme', ago: '29.9' },
    { minutes: 30.1, level: 'safe', ago: null }
  ])('a strike 3 km away, $minutes minutes ago, for a 5-minute request: $level', async ({ minutes, level, ago }) => {
    strike(3, minutes);
    const { response, text } = await report({ timeWindow: 5 });

    expect(response.safety.level).toBe(level);
    expect(scopeLine(text)).toBe(ago === null
      ? WIDER('the last 30 minutes', '5')
      : OUTSIDE(`3.0 km away and ${ago} minutes ago`, '5 minutes'));
    expect(response.strikes).toEqual([]);
    expect(response.statistics.totalStrikes).toBe(0);
    expect(text).toContain('**Total Strikes:** 0\n');
    expect(text).not.toContain('### Strike 1');
  });

  it.each([
    { km: 3, level: 'extreme', shown: '3.0' },
    { km: 15, level: 'high', shown: '15.0' },
    { km: 49.9, level: 'elevated', shown: '49.9' },
    { km: 50.04, level: 'elevated', shown: '50.0' },
    { km: 50.06, level: 'safe', shown: null }
  ])('a strike $km km away, for a 2 km request: $level', async ({ km, level, shown }) => {
    strike(km, 1);
    const { response, text } = await report({ radius: 2 });

    expect(response.safety.level).toBe(level);
    expect(response.strikes).toEqual([]);
    expect(scopeLine(text)).toBe(shown === null
      ? WIDER('everything within 50 km', '2')
      : OUTSIDE(`${shown} km away and 1.0 minutes ago`, '2 km'));
    if (shown !== null) {
      expect(response.safety.message).toContain(`${shown} km`);
    }
  });

  it.each([
    { radius: 1, asked: 50.05 },
    { radius: 49, asked: 50.05 },
    { radius: 50, asked: 50.05 },
    { radius: 51, asked: 51 }
  ])('a $radius km request asks the service for $asked km, for the strikes and for the coverage', async ({ radius, asked }) => {
    await report({ radius, timeWindow: 45 });
    expect(service.getLightningStrikes.mock.calls.at(-1)?.slice(0, 4)).toEqual([47.6062, -122.3321, asked, 45]);
    expect(service.getCoverageStart.mock.calls.at(-1)?.slice(0, 3)).toEqual([47.6062, -122.3321, asked]);
  });

  it('asks the service for 30 minutes when the request has fewer', async () => {
    await report({ timeWindow: 29 });
    expect(service.getLightningStrikes.mock.calls.at(-1)?.slice(0, 4)).toEqual([47.6062, -122.3321, 100, 30]);
  });

  it('names both limits when the strike is outside both', async () => {
    strike(3, 6.7);
    const { response, text } = await report({ timeWindow: 5, radius: 2 });
    expect(response.safety.level).toBe('extreme');
    expect(response.safety.nearestOutsideRequest).toMatchObject({ outsideWindow: true, outsideRadius: true });
    expect(scopeLine(text)).toBe(OUTSIDE('3.0 km away and 6.7 minutes ago', '5 minutes and 2 km'));
  });

  it.each([
    { km: 3, minutes: 1, limit: '2 km' },
    { km: 1.5, minutes: 9, limit: '5 minutes' }
  ])('names only the limit that the strike is outside of: $limit', async ({ km, minutes, limit }) => {
    strike(km, minutes);
    const { text } = await report({ timeWindow: 5, radius: 2 });
    expect(scopeLine(text)).toContain(` is outside the ${limit} you asked for, so `);
  });

  it.each([
    // Rounded to a tenth, each strike would read as inside the limit that it is outside of
    { name: 'the radius', radius: 2.03, timeWindow: 60, km: 2.04, minutes: 1,
      where: 'just beyond 2.03 km away and 1.0 minutes ago', limit: '2.03 km' },
    { name: 'the window', radius: 100, timeWindow: 5.03, km: 3, minutes: 5.04,
      where: '3.0 km away and just over 5.03 minutes ago', limit: '5.03 minutes' },
    { name: 'both', radius: 2.03, timeWindow: 5.03, km: 2.04, minutes: 5.04,
      where: 'just beyond 2.03 km away and just over 5.03 minutes ago', limit: '5.03 minutes and 2.03 km' },
    // Rounded, equal to the limit
    { name: 'a whole radius', radius: 2, timeWindow: 60, km: 2.04, minutes: 1,
      where: 'just beyond 2 km away and 1.0 minutes ago', limit: '2 km' },
    { name: 'a whole window', radius: 100, timeWindow: 5, km: 3, minutes: 5.04,
      where: '3.0 km away and just over 5 minutes ago', limit: '5 minutes' },
    // The next tenth is outside as printed, so the figures stay
    { name: 'both, by a tenth', radius: 2, timeWindow: 5, km: 2.06, minutes: 5.06,
      where: '2.1 km away and 5.1 minutes ago', limit: '5 minutes and 2 km' },
    // Inside the window, so only the radius is put in words
    { name: 'the radius alone, at the window', radius: 2, timeWindow: 5, km: 2.04, minutes: 4.96,
      where: 'just beyond 2 km away and 5.0 minutes ago', limit: '2 km' }
  ])('never prints an omitted strike as inside the limit: $name', async c => {
    strike(c.km, c.minutes);
    const { response, text } = await report({ radius: c.radius, timeWindow: c.timeWindow });
    expect(response.strikes).toEqual([]);
    expect(response.safety.level).toBe('extreme');
    expect(scopeLine(text)).toBe(OUTSIDE(c.where, c.limit));
  });

  it('lists a strike inside the request, and the line names none, though a farther one is left out', async () => {
    strike(1.5, 1);
    strike(20, 1);
    const { response, text } = await report({ timeWindow: 5, radius: 2 });
    expect(response.safety).not.toHaveProperty('nearestOutsideRequest');
    expect(response.strikes).toHaveLength(1);
    expect(text).toContain('**Nearest Strike:** 1.5 km away');
    expect(scopeLine(text)).toBe(WIDER('the last 30 minutes within 50 km', '5 minutes and 2 km'));
  });

  it('puts the line after the level’s message, with a blank line on each side', async () => {
    strike(3, 6.7);
    const { text } = await report({ timeWindow: 5 });
    const lines = text.split('\n');
    const at = lines.indexOf(scopeLine(text));
    expect(lines[at - 2]).toBe('EXTREME DANGER: Lightning strike within 3.0 km. You are in immediate danger.');
    expect([lines[at - 1], lines[at + 1]]).toEqual(['', '']);
    expect(lines[at + 2]).toBe('### Safety Recommendations');
  });

  it('never prints a negative age', async () => {
    strike(3, -2);
    const { text } = await report({ radius: 2 });
    expect(scopeLine(text)).toContain('3.0 km away and 0.0 minutes ago');
  });
});

describe('the list and the statistics keep the caller’s request', () => {
  it('lists a strike exactly at the window start and exactly at the radius', async () => {
    add(0, 0.02697964817756192, NOW - 300_000);
    const response = await getLightningActivity({ latitude: 0, longitude: 0, radius: 3, timeWindow: 5 });
    expect(response.strikes).toHaveLength(1);
    expect(response.strikes[0].distance).toBe(3);
    expect(response.safety).not.toHaveProperty('nearestOutsideRequest');
  });

  it('compares with the exact cutoff of a fractional window, not with a whole millisecond', async () => {
    vi.setSystemTime(1781546400000);
    // The cutoff of 5.00001 minutes is …099999.4, so this strike is 0.4 ms too old
    add(HERE.latitude + 3 / KM_PER_DEGREE, HERE.longitude, 1781546099999);
    const { response } = await report({ timeWindow: 5.00001 });
    expect(response.strikes).toEqual([]);
    expect(response.safety.level).toBe('extreme');
    expect(response.safety.nearestOutsideRequest).toMatchObject({ outsideWindow: true, outsideRadius: false });
  });

  it('counts only the requested strikes, over the requested minutes and circle', async () => {
    strike(1, 2);
    strike(3, 2);
    strike(1, 12);
    const { response } = await report({ timeWindow: 5, radius: 2 });
    expect(response.statistics).toMatchObject({ totalStrikes: 1, strikesPerMinute: 0.2 });
    expect(response.statistics.nearestDistance).toBeCloseTo(1, 6);
    expect(response.statistics.densityPerSqKm).toBeCloseTo(1 / (Math.PI * 4), 10);
  });

  it('never gives a lower level than the caller’s own strikes, and lists exactly those', async () => {
    let seed = 20261225;
    const random = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const RANK = ['safe', 'elevated', 'high', 'extreme'];
    /** The rule of v1.106.0: the bands over the strikes of the request itself. */
    const baseRank = (nearest: number | undefined): number => {
      if (nearest === undefined) return 0;
      const shown = Number(nearest.toFixed(1));
      return shown > 50 ? 0 : shown > 16 ? 1 : shown > 8 ? 2 : 3;
    };
    let higher = 0;
    let listed = 0;
    for (let round = 0; round < 400; round++) {
      buffer = new StrikeBuffer({ maxSize: 10_000, retentionMs: 120 * MINUTE });
      const count = Math.floor(random() * 8);
      for (let i = 0; i < count; i++) {
        strike(random() ** 2 * 200, random() * 120);
      }
      const radius = 1 + random() ** 2 * 499;
      const timeWindow = 5 + random() ** 2 * 115;
      const base = buffer.query(HERE.latitude, HERE.longitude, radius, timeWindow, NOW);

      const { response } = await report({ radius, timeWindow });

      const rank = RANK.indexOf(response.safety.level);
      expect(rank).toBeGreaterThanOrEqual(baseRank(base[0]?.distance));
      expect(response.strikes).toEqual(base);
      if (rank > baseRank(base[0]?.distance)) higher += 1;
      listed += base.length;
    }
    // The comparison met both kinds of case
    expect(higher).toBeGreaterThan(20);
    expect(listed).toBeGreaterThan(100);
  });

  it('still calls a storm active when only the requested window has the high strike rate', async () => {
    for (let i = 0; i < 8; i++) {
      strike(30, 12 + i / 4);
    }
    // 8 in 15 minutes is over 0.5 a minute; 8 in 30 minutes is not
    const { response } = await report({ timeWindow: 15 });
    expect(response.safety.isActiveThunderstorm).toBe(true);
  });

  it('calls a storm active when only the look-back has the high strike rate', async () => {
    for (let i = 0; i < 16; i++) {
      strike(30, 12 + i / 4);
    }
    const { response, text } = await report({ timeWindow: 5 });
    expect(response.statistics.strikesPerMinute).toBe(0);
    expect(response.safety.isActiveThunderstorm).toBe(true);
    expect(text).toContain('- Thunderstorm is active - expect continued lightning activity.');
  });
});

describe('the line names only what is wider than the request', () => {
  it.each([
    { request: { timeWindow: 5 }, line: '*The safety level looks at the last 30 minutes, not only 5. The strike count and list below keep to your request.*' },
    { request: { timeWindow: 29.5, radius: 50 }, line: '*The safety level looks at the last 30 minutes, not only 29.5. The strike count and list below keep to your request.*' },
    { request: { radius: 10 }, line: '*The safety level looks at everything within 50 km, not only 10. The strike count and list below keep to your request.*' },
    { request: { radius: 49.9, timeWindow: 30 }, line: '*The safety level looks at everything within 50 km, not only 49.9. The strike count and list below keep to your request.*' },
    { request: { timeWindow: 5, radius: 10 }, line: '*The safety level looks at the last 30 minutes within 50 km, not only 5 minutes and 10 km. The strike count and list below keep to your request.*' }
  ])('$request', async ({ request, line }) => {
    expect((await report(request)).text.split('\n').filter(isScopeLine)).toEqual([line]);
    // A strike that the request lists changes nothing in the line
    strike(4, 1);
    const { response, text } = await report(request);
    expect(response.strikes).toHaveLength(1);
    expect(text.split('\n').filter(isScopeLine)).toEqual([line]);
  });

  it('names the nearest strike and nothing else when the request leaves it out', async () => {
    strike(1.5, 5.2);
    expect(scopeLine((await report({ timeWindow: 5 })).text)).toBe(
      '*The nearest strike, 1.5 km away and 5.2 minutes ago, is outside the 5 minutes you asked for, ' +
      'so the strike count and list below leave it out.*'
    );
  });
});

describe('an active storm outside the request', () => {
  const PLAIN = '**Active Thunderstorm:** Yes';
  const OUTSIDE_WORDS = '**Active Thunderstorm:** Yes (counting strikes outside your request)';
  const activeLine = (text: string) => text.split('\n').find(line => line.startsWith('**Active Thunderstorm:**'));

  it('says so when only a strike that is left out is recent', async () => {
    strike(5, 20);
    strike(45, 2);
    const { response, text } = await report({ radius: 10 });
    expect(response.safety).toMatchObject({ isActiveThunderstorm: true, activeOutsideRequest: true });
    expect(activeLine(text)).toBe(OUTSIDE_WORDS);
    // The nearest strike is in the list, so no line names one
    expect(scopeLine(text)).toBe(WIDER('everything within 50 km', '10'));
  });

  it('is a plain Yes when a listed strike is recent too', async () => {
    strike(5, 2);
    strike(45, 2);
    const { response, text } = await report({ radius: 10 });
    expect(response.safety).not.toHaveProperty('activeOutsideRequest');
    expect(activeLine(text)).toBe(PLAIN);
  });

  it('is a plain Yes for a 5-minute request with a listed strike', async () => {
    strike(5, 4);
    expect(activeLine((await report({ timeWindow: 5 })).text)).toBe(PLAIN);
  });

  it('says so when only the rate over the level’s circle is high', async () => {
    strike(5, 20);
    for (let i = 0; i < 15; i++) {
      strike(45, 12 + i / 2);
    }
    // 16 in 30 minutes is over 0.5 a minute; 1 in 30 minutes is not. No strike is under 10 minutes old
    const { response, text } = await report({ radius: 10, timeWindow: 30 });
    expect(response.strikes).toHaveLength(1);
    expect(activeLine(text)).toBe(OUTSIDE_WORDS);
  });

  it('is a plain Yes when the rate of the request alone is high', async () => {
    for (let i = 0; i < 8; i++) {
      strike(5, 12 + i / 4);
    }
    expect(activeLine((await report({ timeWindow: 15, radius: 10 })).text)).toBe(PLAIN);
  });

  it('judges both at one moment, also when the clock moves during the call', async () => {
    strike(5, 9.9999);
    // Every reading of the clock is 100 ms after the last, so a second one would find the strike too old
    let reads = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => NOW + 100 * reads++);
    const { response, text } = await report();
    expect(response.safety.isActiveThunderstorm).toBe(true);
    expect(response.safety).not.toHaveProperty('activeOutsideRequest');
    expect(activeLine(text)).toBe(PLAIN);
  });

  it('is No, with no words, when nothing is active', async () => {
    strike(5, 20);
    strike(45, 21);
    expect(activeLine((await report({ radius: 10 })).text)).toBe('**Active Thunderstorm:** No');
  });
});

describe('whose nearest strike the statistics give', () => {
  const nearestLine = (text: string) => text.split('\n').find(line => line.startsWith('**Nearest Strike:**'));

  it('says so when another strike is named above', async () => {
    strike(1.5, 5.2);
    strike(4.6, 1);
    const { text } = await report({ timeWindow: 5 });
    expect(scopeLine(text)).toBe(OUTSIDE('1.5 km away and 5.2 minutes ago', '5 minutes'));
    expect(nearestLine(text)).toBe('**Nearest Strike:** 4.6 km away (of those you asked for)');
  });

  it.each([
    { name: 'the default call', request: {} },
    { name: 'a narrow request that lists the nearest', request: { timeWindow: 5 } }
  ])('says nothing more for $name', async ({ request }) => {
    strike(4.6, 1);
    strike(30, 5.2);
    expect(nearestLine((await report(request)).text)).toBe('**Nearest Strike:** 4.6 km away');
  });
});

describe('a strike that prints as 50.0 km', () => {
  it.each([
    { radius: 49, where: '50.0 km away', limit: '49 km' },
    { radius: 50, where: 'just beyond 50 km away', limit: '50 km' },
    { radius: 50.02, where: 'just beyond 50.02 km away', limit: '50.02 km' },
    { radius: 51, where: null, limit: null }
  ])('is ELEVATED for a radius of $radius km', async ({ radius, where, limit }) => {
    strike(50.04, 1);
    const { response, text } = await report({ radius });
    expect(heading(text)).toBe('## 🟡 Safety Status: ELEVATED');
    expect(response.safety.message).toBe('Lightning detected 50.0 km away. Thunderstorm in the vicinity.');
    expect(response.strikes).toHaveLength(where === null ? 1 : 0);
    expect(text.split('\n').filter(isScopeLine)).toEqual(
      where === null ? [] : [OUTSIDE(`${where} and 1.0 minutes ago`, String(limit))]
    );
  });

  it('is the limit: a strike at 50.06 km is SAFE at a radius of 50 km, with no line', async () => {
    for (const plant of [() => undefined, () => strike(50.06, 1)]) {
      plant();
      const { response, text } = await report({ radius: 50 });
      expect(heading(text)).toBe('## 🟢 Safety Status: SAFE');
      expect(response.safety.message).toBe('No significant lightning activity detected in the area.');
      expect(text.split('\n').filter(isScopeLine)).toEqual([]);
    }
  });

  it('never gives a lower level than v1.107.0, for random strikes and radii near 50 km', async () => {
    let seed = 20261226;
    const random = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const RANK = ['safe', 'elevated', 'high', 'extreme'];
    /** v1.107.0: a radius of 50 or more was the level's circle, and a smaller one gave 50.05. */
    const oldRank = (radius: number, timeWindow: number): number => {
      const circle = radius >= 50 ? radius : 50.05;
      const nearest = buffer.query(HERE.latitude, HERE.longitude, circle, Math.max(timeWindow, 30), NOW)[0]?.distance;
      if (nearest === undefined) return 0;
      const shown = Number(nearest.toFixed(1));
      return shown > 50 ? 0 : shown > 16 ? 1 : shown > 8 ? 2 : 3;
    };
    let higher = 0;
    let same = 0;
    for (let round = 0; round < 600; round++) {
      buffer = new StrikeBuffer({ maxSize: 10_000, retentionMs: 120 * MINUTE });
      const count = Math.floor(random() * 4);
      for (let i = 0; i < count; i++) {
        strike(random() < 0.8 ? 49.9 + random() * 0.2 : random() * 60, random() * 60);
      }
      const radius = random() < 0.3 ? 50 : 49.9 + random() * 0.2;
      const timeWindow = 5 + random() * 60;
      const { response } = await report({ radius, timeWindow });
      const rank = RANK.indexOf(response.safety.level);
      const old = oldRank(radius, timeWindow);
      expect(rank).toBeGreaterThanOrEqual(old);
      if (rank > old) higher += 1;
      else same += 1;
    }
    // The comparison met both kinds of case
    expect(higher).toBeGreaterThan(20);
    expect(same).toBeGreaterThan(100);
  });
});

describe('coverage is judged over the look-back', () => {
  it.each([
    { watched: 6, shown: '6.0', status: '⚪ Safety Status: UNKNOWN (JUST STARTED WATCHING)' },
    { watched: 29.9, shown: '29.9', status: '🟢 Safety Status: SAFE (LIMITED DATA)' }
  ])('$watched minutes watched, for a 5-minute request: limited, against the last 30 minutes', async ({ watched, shown, status }) => {
    arrange({ watched });
    const { response, text } = await report({ timeWindow: 5 });
    expect(response.coverage).toMatchObject({ isComplete: false, lookbackMinutes: 30 });
    expect(heading(text)).toBe(`## ${status}`);
    expect(text).toContain(`Live strike collection for this area spans ${shown} of the last 30 minutes (since `);
    expect(text).toContain(`- Live monitoring of this area covers only ${shown} of the last 30 minutes — treat`);
    expect(text).toContain(`**Monitoring Coverage:** ${shown} of 30 minutes ⚠️\n`);
    expect(text).not.toMatch(/requested 5 minutes|of 5 minutes/);
  });

  it('30 minutes watched, for a 5-minute request: a plain SAFE', async () => {
    arrange({ watched: 30 });
    const { response, text } = await report({ timeWindow: 5 });
    expect(response.coverage).toMatchObject({ isComplete: true, coverageMinutes: 30 });
    expect(heading(text)).toBe('## 🟢 Safety Status: SAFE');
    expect(text).toContain('**Monitoring Coverage:** 30.0 of 30 minutes\n');
  });

  it('a small radius over 60 minutes keeps the words for the requested window', async () => {
    arrange({ watched: 6 });
    const { response, text } = await report({ timeWindow: 60, radius: 2 });
    expect(response.coverage).not.toHaveProperty('lookbackMinutes');
    expect(text).toContain('spans 6.0 of the requested 60 minutes (since ');
    expect(text).toContain('covers only 6.0 of the requested 60 minutes — treat');
    expect(text).toContain('**Monitoring Coverage:** 6.0 of 60 minutes ⚠️\n');
    expect(scopeLine(text)).toBe(WIDER('everything within 50 km', '2'));
  });

  it('calls the distance "above" an upper limit when only the line names the strike', async () => {
    strike(30, 6);
    arrange({ watched: 7 });
    const outside = (await report({ timeWindow: 5 })).text;
    expect(outside).toContain(
      'The nearest-strike distance above is therefore an upper limit — a closer strike could have occurred'
    );
    strike(20, 1);
    const inside = (await report({ timeWindow: 5 })).text;
    expect(inside).toContain('The nearest-strike distance below is therefore an upper limit — a closer strike');
  });
});

describe('an outage under a narrow request', () => {
  const UNKNOWN = '## ⚪ Safety Status: UNKNOWN (LIVE FEED UNAVAILABLE)';

  it('names a buffered strike outside the request, and does not say that it is shown', async () => {
    strike(80, 9);
    arrange({ watched: 12, feedDown: true });
    const { text } = await report({ timeWindow: 5 });
    expect(heading(text)).toBe(UNKNOWN);
    expect(text).toContain(
      '\n\nA buffered strike from earlier monitoring is named below, but the live lightning feed could not be ' +
      'reached for this query, so current conditions are unknown. This is not an all-clear.\n\n' +
      OUTSIDE('80.0 km away and 9.0 minutes ago', '5 minutes') + '\n\n' +
      '⚠️ **Live feed unavailable:** The connection to the lightning detection feed failed for this query, so ' +
      'live strike collection for this area spans 12.0 of the last 30 minutes (since 2026-06-15T17:48:00.000Z) — ' +
      'from earlier monitoring only, if any. The nearest-strike distance above is therefore an upper limit — a ' +
      'closer strike could have occurred during the minutes that were not monitored. Consult'
    );
  });

  it('keeps today’s words for a buffered strike inside the request', async () => {
    strike(80, 4);
    arrange({ watched: 12, feedDown: true });
    const { text } = await report({ timeWindow: 5 });
    expect(heading(text)).toBe(UNKNOWN);
    expect(text).toContain(
      '\n\nBuffered strikes from earlier monitoring are shown below, but the live lightning feed could not be ' +
      'reached for this query, so current conditions are unknown. This is not an all-clear.\n\n' +
      WIDER('the last 30 minutes', '5')
    );
    expect(text).toContain('The nearest-strike distance below is therefore an upper limit');
  });

  it.each([
    { km: 3, urgent: '## 🔴 Safety Status: EXTREME' },
    { km: 15, urgent: '## 🟠 Safety Status: HIGH' },
    { km: 30, urgent: '## 🟡 Safety Status: ELEVATED' }
  ])('keeps the urgent heading for a strike $km km away that the request leaves out', async ({ km, urgent }) => {
    strike(km, 6);
    arrange({ watched: 12, feedDown: true });
    const { response, text } = await report({ timeWindow: 5 });
    expect(heading(text)).toBe(urgent);
    expect(text).toContain('⚠️ **Live feed unavailable:** ');
    expect(scopeLine(text)).toContain(
      `*The nearest strike, ${km}.0 km away and 6.0 minutes ago, is outside the 5 minutes you asked for, `
    );
    expect(response.strikes).toEqual([]);
    expect(text).toContain('**Total Strikes:** 0\n');
  });

  it('keeps the urgent heading when the request lists only a farther strike', async () => {
    strike(3, 6);
    strike(80, 1);
    arrange({ watched: 12, feedDown: true });
    const { response, text } = await report({ timeWindow: 5 });
    expect(heading(text)).toBe('## 🔴 Safety Status: EXTREME');
    expect(text).toContain('⚠️ **Live feed unavailable:** ');
    expect(scopeLine(text)).toContain('*The nearest strike, 3.0 km away and 6.0 minutes ago, is outside');
    expect(response.strikes).toHaveLength(1);
    expect(text).toContain('**Nearest Strike:** 80.0 km away');
  });

  it.each([{ timeWindow: 5 }, { radius: 2 }, { timeWindow: 5, radius: 2 }])(
    'is UNKNOWN with nothing in the buffer: %o', async request => {
      arrange({ watched: 120, feedDown: true });
      const { response, text } = await report(request);
      expect(response.coverage).toMatchObject({ feedUnavailable: true, isComplete: false });
      expect(heading(text)).toBe(UNKNOWN);
      expect(scopeLine(text)).toContain('The strike count and list below keep to your request.*');
    }
  );
});

describe('a request of at least 30 minutes and 50 km', () => {
  it.each(WIDE)('$name, $watched minutes watched: the recorded report', async ({ request, watched, strikes, recorded }) => {
    strikes.forEach(([km, minutes]) => strike(km, minutes));
    arrange({ watched });
    const { response, text } = await report(request);
    expect(text).toBe(recorded);
    expect(response.coverage).not.toHaveProperty('lookbackMinutes');
    expect(response.safety).not.toHaveProperty('nearestOutsideRequest');
  });

  it('gets the array that the service returned, not a copy', async () => {
    strike(30, 5);
    const { response } = await report();
    expect(response.strikes).toBe(await service.getLightningStrikes.mock.results[0].value);
  });
});
