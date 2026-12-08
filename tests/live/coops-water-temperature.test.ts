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
 * every expect sits after the try/catch. Each candidate is tried on its own: a transport failure is
 * recorded (`id:transport`) and the next candidate runs; the reading test skips only when the index
 * or every candidate failed in transport. G187: a typed `no-data`, an empty `data` array or a `null`
 * from `selectWaterTempReading` is a normal answer and advances to the next candidate.
 */

import { describe, it, expect } from 'vitest';
import { CoopsService, type WaterTempDataOutcome } from '../../src/services/coops.js';
import {
  nearestWaterTempStation,
  selectWaterTempReading,
  type WaterTempReading,
  type WaterTempStationIndex,
} from '../../src/utils/coopsWaterTemp.js';
import { isIncompleteIndex } from '../../src/utils/tides.js';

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
      expect(isIncompleteIndex(index)).toBe(false);
      expect(index.stations.length).toBeGreaterThanOrEqual(100);
      expect(active).toBeGreaterThanOrEqual(100);
      expect(none).toBeGreaterThanOrEqual(1);
    }
  });

  it('a candidate station yields an unflagged, fresh reading', async () => {
    const service = new CoopsService();
    const tried: string[] = [];
    let selected: WaterTempReading | undefined;
    let indexSkipped: string | undefined;
    let candidates: string[] = [];

    try {
      const index = await service.getWaterTempStations();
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
      candidates = candidates.slice(0, MAX_CANDIDATES);
    } catch (err) {
      if (!isCoopsTransportFailure(err)) throw err;
      indexSkipped = (err as Error).message;
    }

    // Each candidate on its own: a transport failure is recorded and the next candidate runs; any
    // other error rethrows at once (G9).
    let transportFailures = 0;
    for (const id of candidates) {
      let outcome: WaterTempDataOutcome;
      try {
        outcome = await service.getLatestWaterTemperature(id);
      } catch (err) {
        if (!isCoopsTransportFailure(err)) throw err;
        transportFailures += 1;
        tried.push(`${id}:transport (${(err as Error).message})`);
        continue;
      }
      if (outcome.kind === 'no-data') {
        tried.push(`${id}:no-data`);
        continue;
      }
      if (outcome.readings.length === 0) {
        tried.push(`${id}:empty`);
        continue;
      }
      const reading = selectWaterTempReading(outcome.readings, Date.now(), outcome.unusableAtMs);
      if (reading === null) {
        tried.push(`${id}:unselectable`);
        continue;
      }
      tried.push(`${id}:data`);
      selected = reading;
      break;
    }

    const triedText = tried.join(', ') || '(none)';
    const allTransport = candidates.length > 0 && transportFailures === candidates.length;
    if (indexSkipped !== undefined) {
      console.log(`CO-OPS water-temperature reading skipped (index transport): ${indexSkipped}`);
    } else if (allTransport) {
      console.log(`CO-OPS water-temperature reading skipped (every candidate a transport failure): tried ${triedText}`);
    } else {
      console.log(`CO-OPS water-temperature candidates tried: ${triedText}`);
      expect(selected, `no candidate yielded a usable reading; tried: ${triedText}`).toBeDefined();
    }
    if (selected !== undefined) {
      console.log(`CO-OPS water temperature: ${selected.celsius} C at ${new Date(selected.timeMs).toISOString()}`);
      expect(Number.isFinite(selected.celsius)).toBe(true);
      expect(selected.flags).toBeDefined();
      expect((selected.flags as string).split(',').every((f) => f.trim() === '0')).toBe(true);
    }
  });
});
