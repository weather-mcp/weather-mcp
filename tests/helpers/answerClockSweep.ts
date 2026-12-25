import { hoursOnPlaceClock } from '../../src/utils/answerClock.js';
import { hourlyInstant, hourlyLabels } from './oneOffsetAnswer.js';

/**
 * A 16-day hourly answer asked at 12:00Z on `day`, for every zone that this Node knows. The clock comes from `Intl`,
 * never from Luxon or the module. `wrong` holds each zone with a wrong, missing or extra label, and each one whose
 * block is a new object with nothing to correct, or the old one with something.
 */
export function sweepZones(day: string): { wrong: string[]; rows: number } {
  const asked = Date.parse(`${day}T12:00Z`);
  const wrong: string[] = [];
  let rows = 0;
  for (const zone of Intl.supportedValuesOf('timeZone')) {
    const format = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short', timeStyle: 'short' });
    const clock = (ms: number): string => format.format(ms).replace(' ', 'T');
    const offsetSeconds = (Date.parse(`${clock(asked)}Z`) - asked) / 1000;
    const time = hourlyLabels({ from: clock(asked).slice(0, 10), days: 16 });
    const block = { time };
    const truth = time.map(t => clock(hourlyInstant(t, offsetSeconds)));
    const expected = truth.filter(t => t >= time[0] && t.slice(0, 10) <= time[time.length - 1].slice(0, 10));
    // `2026f`: every rule of `zoneRules.ts` counts as known, so both sides read this Node's own data.
    const result = hoursOnPlaceClock(block, offsetSeconds, zone, '2026f').block;
    rows += result.time.length;
    const isSame = truth.every((t, i) => t === time[i]);
    if ((result === block) !== isSame || result.time.join() !== expected.join()) wrong.push(zone);
  }
  return { wrong, rows };
}
