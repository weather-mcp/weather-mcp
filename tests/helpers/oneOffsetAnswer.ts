/**
 * A made-up Open-Meteo answer in one UTC offset, as the source gives it: hourly labels move by the whole hours of
 * the offset (cut toward zero), sun times and `current.time` by the full offset. The value of an hourly row is the
 * UTC hour that it stands for, so a wrong label shows beside a wrong value. The offset is always an argument: it
 * must never come from the code under test.
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface OneOffset {
  zone: string;
  offsetSeconds: number;
  /** The first local date, `YYYY-MM-DD`. */
  from: string;
  days: number;
}

const label = (ms: number): string => new Date(ms).toISOString().slice(0, 16);

export function hourlyLabels({ from, days }: Pick<OneOffset, 'from' | 'days'>): string[] {
  const start = Date.parse(`${from}T00:00Z`);
  return Array.from({ length: days * 24 }, (_, i) => label(start + i * HOUR_MS));
}

export function dailyDates({ from, days }: Pick<OneOffset, 'from' | 'days'>): string[] {
  const start = Date.parse(`${from}T00:00Z`);
  return Array.from({ length: days }, (_, i) => label(start + i * DAY_MS).slice(0, 10));
}

/** The instant that the source means by an hourly label. */
export function hourlyInstant(time: string, offsetSeconds: number): number {
  const whole = offsetSeconds < 0 ? -Math.floor(-offsetSeconds / 3600) : Math.floor(offsetSeconds / 3600);
  return Date.parse(`${time}Z`) - whole * HOUR_MS;
}

/** The hourly block: `utc_hour` in every one of `series`. */
export function hourlyBlock(answer: OneOffset, series: string[]): { time: string[]; [name: string]: (string | number)[] } & { time: string[] } {
  const time = hourlyLabels(answer);
  const values = time.map(t => new Date(hourlyInstant(t, answer.offsetSeconds)).getUTCHours());
  return { ...Object.fromEntries(series.map(name => [name, [...values]])), time };
}

/** An instant (`2027-03-14T13:10Z`) as the source prints a sun time or `current.time`. */
export function fullOffsetLabel(instant: string, offsetSeconds: number): string {
  return label(Date.parse(instant) + offsetSeconds * 1000);
}
