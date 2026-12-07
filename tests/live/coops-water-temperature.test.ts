/**
 * Live drift guard for the CO-OPS water-temperature index and reading shape (get_marine_conditions).
 *
 * The observed water-temperature part depends on two upstream shapes: the sensor-filtered station
 * index (`type=watertemp&expand=sensors`) and the `product=water_temperature&date=latest` body.
 *
 * REVISIT TRIGGER: this test failing. An index with no `'active'` or no `'none'` rows means
 * `expand=sensors` changed shape (every row falls to `'unknown'`); revisit `sensorStateOf` in
 * `src/utils/coopsWaterTemp.ts`. A reading that no candidate station yields means the datagetter
 * body or the flag/range/age rules drifted.
 *
 * G9: skip (log and pass) only on the service's fixed transport strings; rethrow everything else;
 * every expect sits after the try/catch. G187: a typed `no-data`, an empty `data` array or a `null`
 * from `selectWaterTempReading` is a normal answer and advances to the next candidate.
 */

import { describe, it, expect } from 'vitest';
import { CoopsService } from '../../src/services/coops.js';
import {
  nearestWaterTempStation,
  selectWaterTempReading,
  type WaterTempReading,
  type WaterTempStationIndex,
} from '../../src/utils/coopsWaterTemp.js';

const MIAMI_LAT = 25.73;
const MIAMI_LON = -80.16;
/** Fallback order: Virginia Key, Charleston, The Battery. */
const FALLBACK_IDS = ['8723214', '8665530', '8518750'];
const MAX_CANDIDATES = 3;

const TRANSPORT_MESSAGES = new Set([
  'CO-OPS request timed out',
  'Unable to connect to CO-OPS',
  'CO-OPS throttled',
]);

function isCoopsTransportFailure(err: unknown): boolean {
  return err instanceof Error && TRANSPORT_MESSAGES.has(err.message);
}

describe('CO-OPS water temperature (live)', () => {
  it('the sensor-filtered index carries active and inactive rows', async () => {
    let index: WaterTempStationIndex | undefined;
    let skipped: string | undefined;

    try {
      index = await new CoopsService().getWaterTempStations();
    } catch (err) {
      if (!isCoopsTransportFailure(err)) throw err;
      skipped = (err as Error).message;
    }

    if (skipped !== undefined) {
      console.log(`CO-OPS water-temperature index skipped (transport): ${skipped}`);
    }
    if (index !== undefined) {
      const active = index.stations.filter((s) => s.waterTempSensor === 'active').length;
      const none = index.stations.filter((s) => s.waterTempSensor === 'none').length;
      const unknown = index.stations.filter((s) => s.waterTempSensor === 'unknown').length;
      console.log(
        `CO-OPS water-temperature index: ${index.stations.length} rows, ${active} active, ${none} none, ${unknown} unknown`
      );
      expect(index.trimmed).toBe(false);
      expect(index.stations.length).toBeGreaterThanOrEqual(100);
      expect(active).toBeGreaterThanOrEqual(100);
      expect(none).toBeGreaterThanOrEqual(1);
    }
  });

  it('a candidate station yields an unflagged, fresh reading', async () => {
    const service = new CoopsService();
    const tried: string[] = [];
    let selected: WaterTempReading | undefined;
    let skipped: string | undefined;
    let indexRead = false;

    try {
      const index = await service.getWaterTempStations();
      indexRead = true;
      const candidates: string[] = [];
      const nearest = nearestWaterTempStation(index.stations, MIAMI_LAT, MIAMI_LON);
      const nearestRow =
        nearest === null ? undefined : index.stations.find((s) => s.id === nearest.station.id);
      if (nearestRow !== undefined && nearestRow.waterTempSensor === 'active') {
        candidates.push(nearestRow.id);
      }
      for (const id of FALLBACK_IDS) {
        const row = index.stations.find((s) => s.id === id);
        if (row !== undefined && row.waterTempSensor === 'active' && !candidates.includes(id)) {
          candidates.push(id);
        }
      }

      for (const id of candidates.slice(0, MAX_CANDIDATES)) {
        const outcome = await service.getLatestWaterTemperature(id);
        if (outcome.kind === 'no-data') {
          tried.push(`${id}:no-data`);
          continue;
        }
        if (outcome.readings.length === 0) {
          tried.push(`${id}:empty`);
          continue;
        }
        const reading = selectWaterTempReading(outcome.readings, Date.now());
        if (reading === null) {
          tried.push(`${id}:unselectable`);
          continue;
        }
        tried.push(`${id}:data`);
        selected = reading;
        break;
      }
    } catch (err) {
      if (!isCoopsTransportFailure(err)) throw err;
      skipped = (err as Error).message;
    }

    if (skipped !== undefined) {
      console.log(`CO-OPS water-temperature reading skipped (transport): ${skipped}; tried ${tried.join(', ')}`);
    }
    if (indexRead && skipped === undefined) {
      console.log(`CO-OPS water-temperature candidates tried: ${tried.join(', ') || '(none)'}`);
      expect(
        selected,
        `no candidate yielded a usable reading; tried: ${tried.join(', ') || '(none)'}`
      ).toBeDefined();
    }
    if (selected !== undefined) {
      console.log(`CO-OPS water temperature: ${selected.celsius} C at ${new Date(selected.timeMs).toISOString()}`);
      expect(Number.isFinite(selected.celsius)).toBe(true);
      expect(selected.flags).toBeDefined();
      expect((selected.flags as string).split(',').every((f) => f.trim() === '0')).toBe(true);
    }
  });
});
