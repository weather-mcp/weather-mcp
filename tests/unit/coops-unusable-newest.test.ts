import { describe, expect, it } from 'vitest';
import {
  classifyCoopsBody,
  formatNoRecentReadingBlock,
  formatWaterLevelLines,
  type CoopsStationRow,
  type NearestStation,
  type WaterLevelReading,
} from '../../src/utils/tides.js';
import {
  classifyWaterTempBody,
  selectWaterTempReading,
  type WaterTempReading,
} from '../../src/utils/coopsWaterTemp.js';

// G67: the clock is injected, never read.
const NOW = Date.UTC(2026, 11, 7, 3, 40);
const T0324 = Date.UTC(2026, 11, 7, 3, 24);
const T0330 = Date.UTC(2026, 11, 7, 3, 30);
const T0336 = Date.UTC(2026, 11, 7, 3, 36);

const station: CoopsStationRow = { id: '8443970', name: 'Boston', lat: 42.3539, lng: -71.0503, greatlakes: false };
const near: NearestStation = { station, distanceKm: 1, bearing: 90 };

const wt = (t: string, v: unknown) => ({ t, v, f: '0,0,0' });
const wtBody = (data: unknown[]) => ({ metadata: { id: '8443970' }, data });
const wl = (t: string, v: unknown) => ({ t, v, s: '0.001', f: '0,0,0,0', q: 'p' });

function selectFromBody(data: unknown[]): { reading: WaterTempReading | null; unusableAtMs?: number } {
  const outcome = classifyWaterTempBody(wtBody(data), '8443970');
  if (outcome.kind !== 'data') throw new Error('expected data');
  return {
    reading: selectWaterTempReading(outcome.readings, NOW, outcome.unusableAtMs),
    unusableAtMs: outcome.unusableAtMs,
  };
}

describe('water temperature: an unusable newest row refuses an older value', () => {
  for (const [label, bad] of [['null', null], ['empty string', ''], ['NaN string', 'NaN']] as const) {
    it(`03:30 readable, 03:36 v ${label} -> unusableAtMs 03:36 and no reading`, () => {
      const r = selectFromBody([wt('2026-12-07 03:30', '12.0'), wt('2026-12-07 03:36', bad)]);
      expect(r.unusableAtMs).toBe(T0336);
      expect(r.reading).toBeNull();
    });
  }

  it('03:30 unusable, 03:36 readable -> the 03:36 reading shows', () => {
    const r = selectFromBody([wt('2026-12-07 03:30', null), wt('2026-12-07 03:36', '12.0')]);
    expect(r.unusableAtMs).toBe(T0330);
    expect(r.reading).toEqual({ timeMs: T0336, celsius: 12, flags: '0,0,0' });
  });

  it('an unusable row at the same instant as the readable one refuses it (>=)', () => {
    const r = selectFromBody([wt('2026-12-07 03:36', '12.0'), wt('2026-12-07 03:36', null)]);
    expect(r.unusableAtMs).toBe(T0336);
    expect(r.reading).toBeNull();
  });

  it('records the maximum unusable instant, not the last on the wire', () => {
    const r = selectFromBody([
      wt('2026-12-07 03:36', null),
      wt('2026-12-07 03:30', '12.0'),
      wt('2026-12-07 03:24', null),
    ]);
    expect(r.unusableAtMs).toBe(T0336);
  });

  it('records the 03:24 instant when it is the only unusable one', () => {
    const r = selectFromBody([wt('2026-12-07 03:24', null), wt('2026-12-07 03:30', '12.0')]);
    expect(r.unusableAtMs).toBe(T0324);
    expect(r.reading).toEqual({ timeMs: T0330, celsius: 12, flags: '0,0,0' });
  });

  it('a row with an unparseable time records nothing', () => {
    const outcome = classifyWaterTempBody(
      wtBody([wt('2026-12-07 03:30', '12.0'), { t: 'x', v: null, f: '0,0,0' }]),
      '8443970'
    );
    expect(outcome).toStrictEqual({
      kind: 'data',
      readings: [{ timeMs: T0330, celsius: 12, flags: '0,0,0' }],
    });
  });

  it('a clean body has no unusableAtMs key', () => {
    const outcome = classifyWaterTempBody(wtBody([wt('2026-12-07 03:30', '12.0')]), '8443970');
    expect(outcome).toStrictEqual({
      kind: 'data',
      readings: [{ timeMs: T0330, celsius: 12, flags: '0,0,0' }],
    });
  });

  it('an all-unusable body stays unusable: entries', () => {
    expect(classifyWaterTempBody(wtBody([wt('2026-12-07 03:36', null)]), '8443970')).toEqual({
      kind: 'unusable',
      reason: 'entries',
    });
  });

  it('the selector with no third argument behaves as before', () => {
    const readings: WaterTempReading[] = [{ timeMs: T0330, celsius: 12, flags: '0,0,0' }];
    expect(selectWaterTempReading(readings, NOW)).toEqual(readings[0]);
  });
});

describe('water level: an unusable newest row refuses an older value', () => {
  function render(data: unknown[]): string {
    const outcome = classifyCoopsBody({ data });
    if (outcome.kind !== 'data' || outcome.product !== 'water_level') throw new Error('expected water level');
    return formatWaterLevelLines(near, outcome.readings, 'MLLW', NOW, 'UTC', outcome.unusableAtMs);
  }

  it('03:30 = 4.50, 03:36 v empty -> the no-recent-reading block', () => {
    expect(render([wl('2026-12-07 03:30', '4.50'), wl('2026-12-07 03:36', '')])).toBe(
      formatNoRecentReadingBlock('waterLevel', station)
    );
  });

  it('reversed: 03:30 empty, 03:36 = 4.50 -> the value shows with the 03:36 observation', () => {
    const out = render([wl('2026-12-07 03:30', ''), wl('2026-12-07 03:36', '4.50')]);
    expect(out).toContain('4.5 ft');
    expect(out).toContain('Dec 7, 2026, 3:36');
    expect(out).not.toBe(formatNoRecentReadingBlock('waterLevel', station));
  });

  it('records the max unusable instant on the outcome, wire order irrelevant', () => {
    const outcome = classifyCoopsBody({
      data: [wl('2026-12-07 03:36', null), wl('2026-12-07 03:30', '4.50'), wl('2026-12-07 03:24', 'NaN')],
    });
    expect(outcome).toMatchObject({ kind: 'data', product: 'water_level', unusableAtMs: T0336 });
  });

  it('with no sixth argument the output is today\'s output for the same readings', () => {
    const readings: WaterLevelReading[] = [{ timeMs: T0330, feet: 4.5, quality: 'p' }];
    const out = formatWaterLevelLines(near, readings, 'MLLW', NOW, 'UTC');
    expect(out).toBe(formatWaterLevelLines(near, readings, 'MLLW', NOW, 'UTC', undefined));
    expect(out).toContain('**Station:**');
    expect(out).toContain('**Water level:** 4.5 ft');
    expect(out).toContain('(preliminary, not quality-controlled)');
  });

  it('a clean water-level body has no unusableAtMs key', () => {
    expect(classifyCoopsBody({ data: [wl('2026-12-07 03:30', '4.50')] })).toStrictEqual({
      kind: 'data',
      product: 'water_level',
      readings: [{ timeMs: T0330, feet: 4.5, quality: 'p' }],
    });
  });

  it('the predictions branch is untouched: a null-v row sets no unusableAtMs', () => {
    const outcome = classifyCoopsBody({
      predictions: [
        { t: '2026-12-07 04:00', v: null, type: 'H' },
        { t: '2026-12-07 10:00', v: '3.2', type: 'L' },
      ],
    });
    expect(outcome).toStrictEqual({
      kind: 'data',
      product: 'predictions',
      predictions: [{ timeMs: Date.UTC(2026, 11, 7, 10, 0), feet: 3.2, kind: 'L' }],
      rowsSkipped: true,
    });
  });
});
