/** The recorded answers of DMI's station values, and made ones in the same form. For tests only. */

import { readFileSync } from 'node:fs';
import { dmiDayWindows, type DmiDailyRequest, type DmiElement } from '../../src/utils/dmiDaily.js';

export interface DmiBody {
  type: string;
  features: Array<{ geometry?: unknown; properties: Record<string, unknown> }>;
  numberReturned?: number;
}

export type DmiSeries = 'high' | 'low' | 'precip' | 'dst' | 'ny' | 'nuuk';

const load = (name: string): DmiBody =>
  JSON.parse(readFileSync(new URL(`../fixtures/dmi-daily/${name}.json`, import.meta.url), 'utf8')) as DmiBody;

export const dmiStationList = (range: '2024-05-to-2025-05' | '2026-12' = '2024-05-to-2025-05'): DmiBody => load(`stations-${range}`);
export const dmiHourly = (name: DmiSeries): DmiBody => load(`hourly-${name}`);
export const dmiDaily = (name: DmiSeries): DmiBody => load(`daily-${name}`);

export const DMI_NAMES: Record<DmiElement, { daily: string; hourly: string }> = {
  high: { daily: 'max_temp_w_date', hourly: 'temp_max_past1h' },
  low: { daily: 'min_temp', hourly: 'temp_min_past1h' },
  precip: { daily: 'acc_precip', hourly: 'precip_past1h' }
};

export const collection = (features: DmiBody['features']): DmiBody => ({ type: 'FeatureCollection', features, numberReturned: features.length });

/** MADE hourly rows: `valueOf` gives the value of an hour by its day and its place in the day, or undefined for a gap. */
export function madeHours(request: DmiDailyRequest, valueOf: (date: string, hour: number) => number | undefined): DmiBody {
  return collection(dmiDayWindows(request).flatMap(({ date, startMs, endMs }) =>
    Array.from({ length: (endMs - startMs) / 3_600_000 }, (_, hour) => {
      const value = valueOf(date, hour);
      const observed = `${new Date(startMs + (hour + 1) * 3_600_000).toISOString().slice(0, 19)}Z`;
      return value === undefined ? [] : [{ properties: { stationId: request.stationId, parameterId: DMI_NAMES[request.element].hourly, observed, value } }];
    }).flat()));
}

/** MADE daily rows, computed two hours after each day. */
export function madeDays(request: DmiDailyRequest, valueOf: (date: string) => number | undefined, over: Record<string, unknown> = {}): DmiBody {
  return collection(dmiDayWindows(request).flatMap(({ date, startMs, endMs }) => {
    const value = valueOf(date);
    return value === undefined ? [] : [{
      geometry: null,
      properties: {
        stationId: request.stationId, parameterId: DMI_NAMES[request.element].daily, value, validity: true, qcStatus: 'manual', noValuesInCalculation: 24,
        from: new Date(startMs + 1).toISOString(), to: new Date(endMs).toISOString(), calculatedAt: new Date(endMs + 7_200_000).toISOString(), ...over
      }
    }];
  }));
}
