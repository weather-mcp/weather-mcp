/**
 * A stand-in for the Open-Meteo archive that works out the times itself, as the archive does: rows in one
 * offset, shifted by its whole hours, with a value that names the instant. A row on the wrong clock has a
 * wrong value. It knows `auto` (the offset is given), `GMT` and `GMT±H[:MM]`, and lists of periods.
 */
import { vi } from 'vitest';
import { guessTimezoneFromCoords } from '../../src/utils/timezone.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export type Params = Record<string, string | number>;

/** The value of every hourly series at an instant: whole hours since 2020, so a later instant has a higher value. */
export const valueAt = (instant: string | number): number =>
  Math.floor(((typeof instant === 'string' ? Date.parse(instant) : instant) - Date.parse('2020-01-01T00:00Z')) / HOUR);

function offsetOf(timezone: string, auto: number): number {
  if (timezone === 'auto') return auto;
  const found = /^GMT(?:([+-])(\d{1,2})(?::(\d\d))?)?$/.exec(timezone);
  if (!found) throw new Error(`fake archive: ${timezone}`);
  return (found[1] === '-' ? -1 : 1) * (Number(found[2] ?? 0) * 3600 + Number(found[3] ?? 0) * 60);
}

function body(params: Params, start: string, end: string, timezone: string, auto: number): Record<string, unknown> {
  const offset = offsetOf(timezone, auto);
  const shift = Math.trunc(offset / 3600) * HOUR;
  const from = Date.parse(`${start}T00:00Z`);
  const to = Date.parse(`${end}T00:00Z`) + DAY;
  const base = { latitude: 1, longitude: 2, elevation: 1600, utc_offset_seconds: offset, timezone };
  if (params.hourly) {
    const labels: number[] = [];
    for (let ms = from; ms < to; ms += HOUR) labels.push(ms);
    const values = labels.map(ms => valueAt(ms - shift));
    return {
      ...base,
      hourly_units: { snow_depth: 'm' },
      hourly: {
        time: labels.map(ms => new Date(ms).toISOString().slice(0, 16)),
        temperature_2m: values,
        wind_speed_10m: values.map(() => 1),
        wind_gusts_10m: values,
        snow_depth: values.map(v => v / 100),
      },
    };
  }
  const labels: number[] = [];
  for (let ms = from; ms < to; ms += DAY) labels.push(ms);
  return {
    ...base,
    daily_units: { snow_depth_max: 'm' },
    daily: {
      time: labels.map(ms => new Date(ms).toISOString().slice(0, 10)),
      // The first hour of the 24 is the low, the last one the high.
      temperature_2m_min: labels.map(ms => valueAt(ms - shift)),
      temperature_2m_max: labels.map(ms => valueAt(ms - shift + 23 * HOUR)),
      wind_gusts_10m_max: labels.map(ms => valueAt(ms - shift + 23 * HOUR)),
    },
  };
}

/** The answer to the params of one request: an object, or a list when the dates are lists. */
export function answerTo(params: Params, auto = 0): unknown {
  const lists = [params.start_date, params.end_date, params.timezone].map(v => String(v).split(','));
  const bodies = lists[0].map((start, i) => body(params, start, lists[1][i], lists[2][i], auto));
  return bodies.length === 1 ? bodies[0] : bodies;
}

/**
 * The real service with its transport replaced. `auto` is the offset of `timezone=auto`, in seconds, and `zone`
 * the name that the archive has for the point (by default the one that the server finds). The small request for
 * that name goes to `zoneRequest`, every other one to `request`.
 */
export function archiveService(auto = 0, zone?: string) {
  const service = new OpenMeteoService();
  const request = vi.fn(async (_path: string, params: Params): Promise<unknown> => answerTo(params, auto));
  const zoneRequest = vi.fn(async (_path: string, params: Params): Promise<unknown> => ({
    ...(answerTo(params, auto) as object),
    timezone: zone ?? guessTimezoneFromCoords(Number(params.latitude), Number(params.longitude)),
  }));
  (service as unknown as { makeRequest: unknown }).makeRequest = (path: string, params: Params): Promise<unknown> =>
    (params.daily === 'temperature_2m_max' ? zoneRequest : request)(path, params);
  return { service, request, zoneRequest };
}
