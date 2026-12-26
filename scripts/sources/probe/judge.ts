import type { NationalCapService } from '../../../src/services/nationalCap.js';
import {
  PEGEL_MAX_AGE_MS,
  PEGEL_WATERWAYS_SHOWN,
  selectPegelGauges,
} from '../../../src/utils/pegelGauges.js';
import type { LandslideFeed } from '../../../src/types/landslide.js';
import type { AvalancheRegionList } from '../../../src/utils/avalancheForecast.js';
import type { PegelStation } from '../../../src/utils/pegelGauges.js';
import { NEA_MAX_AGE_MS, selectNeaReading } from '../../../src/utils/singaporeReadings.js';
import type { NeaFeed } from '../../../src/utils/singaporeReadings.js';
import { SWOB_MAX_AGE_MS, selectSwobReading } from '../../../src/utils/swobReadings.js';
import type { SwobRow } from '../../../src/utils/swobReadings.js';
import type { ProbeReason } from './report.js';

/**
 * What a parsed answer means at a given clock. Pure.
 *
 * The server's own selectors decide whether a value is usable. The code here only says why there
 * is none.
 */

export interface Place {
  readonly latitude: number;
  readonly longitude: number;
}

export type Judgement =
  | {
      readonly usable: true;
      readonly reason: Extract<ProbeReason, 'ok' | 'quiet-index' | 'partial-answer'>;
      /** Age of the freshest usable reading, or null when the answer has no age. */
      readonly ageMinutes: number | null;
    }
  | {
      readonly usable: false;
      readonly reason: Extract<ProbeReason, 'unusable-body' | 'no-usable-reading' | 'stale-data'>;
    };

const usable = (ageMinutes: number | null): Judgement => ({ usable: true, reason: 'ok', ageMinutes });
const noReading = (stale: boolean): Judgement => ({
  usable: false,
  reason: stale ? 'stale-data' : 'no-usable-reading',
});

export function judgeSwob(rows: readonly SwobRow[], place: Place, nowMs: number): Judgement {
  const reading = selectSwobReading(rows, place.latitude, place.longitude, nowMs);
  if (reading !== null) return usable(reading.ageMinutes);
  return noReading(rows.length > 0 && rows.every(row => nowMs - row.observedAtMs > SWOB_MAX_AGE_MS));
}

export function judgeNea(feed: NeaFeed, place: Place, nowMs: number): Judgement {
  const reading = selectNeaReading(feed, place.latitude, place.longitude, nowMs);
  if (reading !== null) return usable(reading.ageMinutes);
  return noReading(nowMs - feed.observedAtMs > NEA_MAX_AGE_MS);
}

export function judgePegel(stations: readonly PegelStation[], place: Place, nowMs: number): Judgement {
  const gauges = selectPegelGauges(stations, place.latitude, place.longitude, PEGEL_WATERWAYS_SHOWN, nowMs);
  if (gauges.length > 0) {
    const ages = gauges
      .flatMap(gauge => [gauge.level, gauge.discharge, gauge.temperature])
      .flatMap(reading => (reading?.state === 'value' ? [reading.ageMinutes] : []));
    return usable(Math.min(...ages));
  }
  const series = stations.flatMap(station => Object.values(station.series));
  return noReading(
    series.length > 0 &&
      series.every(
        ({ state, observedAtMs }) =>
          state === 'out-dated' || (observedAtMs !== undefined && nowMs - observedAtMs > PEGEL_MAX_AGE_MS)
      )
  );
}

const DAY_MS = 86_400_000;

/** A calendar date as a count of days. Read by its parts, so the computer's time zone has no effect. */
function dayNumber(text: string): number | undefined {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (parts === null) return undefined;
  const date = new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])));
  // Date.UTC turns 31 February into 3 March.
  return date.toISOString().slice(0, 10) === text ? date.getTime() / DAY_MS : undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Takes `unknown`, because the service does not check these fields itself. */
export function judgeOpenMeteo(answer: unknown, nowMs: number): Judgement {
  const unusable: Judgement = { usable: false, reason: 'unusable-body' };
  if (!isRecord(answer) || !isRecord(answer.daily) || !isRecord(answer.daily_units)) return unusable;
  const { time, temperature_2m_max: highs, temperature_2m_min: lows } = answer.daily;
  if (!Array.isArray(time) || !Array.isArray(highs) || !Array.isArray(lows)) return unusable;
  const { temperature_2m_max: highUnit, temperature_2m_min: lowUnit } = answer.daily_units;
  if (highUnit !== '°C' || lowUnit !== '°C') return unusable;
  const firstDate: unknown = time[0];
  const firstDay = typeof firstDate === 'string' ? dayNumber(firstDate) : undefined;
  if (firstDay === undefined) return unusable;

  // The date is the place's own, so it can be one day from today in UTC.
  if (Math.abs(firstDay - Math.floor(nowMs / DAY_MS)) > 1) return noReading(true);
  return Number.isFinite(highs[0]) && Number.isFinite(lows[0]) ? usable(null) : noReading(false);
}

type CapIndex = Awaited<ReturnType<NationalCapService['getIndex']>>;

/** An empty index is healthy: the service refuses one that it cannot trust. */
export function judgeCapIndex(index: Pick<CapIndex, 'entries' | 'trimmed' | 'dropped'>): Judgement {
  const partial = index.trimmed || index.dropped > 0;
  const reason = partial ? 'partial-answer' : index.entries.length === 0 ? 'quiet-index' : 'ok';
  return { usable: true, reason, ageMinutes: null };
}

/** NVE had 46 regions on 2026-12-26, 24 of type A and 22 of type B. */
const NVE_MIN_REGIONS = 40;

/** The list of regions only. It has no time of its own, and it says nothing about the daily levels. */
export function judgeNveRegions({ regions, whole }: AvalancheRegionList): Judgement {
  const bothTypes = (['A', 'B'] as const).every(type => regions.some(region => region.type === type));
  return whole && bothTypes && regions.length > NVE_MIN_REGIONS ? usable(null) : { usable: false, reason: 'unusable-body' };
}

/** NVE's list of landslide warnings only. A quiet one is healthy: the service refuses a list that it cannot trust. */
export function judgeLandslideFeed({ items, overLimit }: LandslideFeed): Judgement {
  const partial = overLimit.length > 0 || items.some(({ identifier }) => identifier === undefined);
  const reason = partial ? 'partial-answer' : items.length === 0 ? 'quiet-index' : 'ok';
  return { usable: true, reason, ageMinutes: null };
}
