/**
 * Live checks for the RCC ACIS station-normals calls (`findNormalsStations`, `getNormalsTable`).
 * Real `AcisService`, no mock. Per GOTCHAS G9 a test skips (with a note) only on
 * `isAcisTransportFailure`; every other failure rethrows, and every `expect` runs after the
 * try/catch. Read the result with `--reporter=verbose --silent=false` (G175).
 */

import { describe, it, expect, type TestContext } from 'vitest';
import { AcisService } from '../../src/services/acis.js';
import {
  ACIS_NORMALS_RADIUS_KM,
  normalsSlot,
  selectNormalsStation,
  type AcisNormalsCandidate,
  type AcisNormalsTable
} from '../../src/utils/acisNormals.js';
import { calculateDistance } from '../../src/utils/distance.js';
import { isAcisTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';

const BOULDER_LAT = 39.99;
const BOULDER_LON = -105.27;
const DC_LAT = 38.85;
const DC_LON = -77.04;

function skipOnTransport(ctx: TestContext, label: string, error: unknown): never {
  if (!isAcisTransportFailure(error)) {
    throw error;
  }
  return skipUnverified(
    ctx,
    `ACIS normals ${label}: transport failure (${error instanceof Error ? error.message : String(error)})`
  );
}

describe('ACIS station normals — live', () => {
  it('lists a qualifying BOULDER station within 25 km of Boulder', async (ctx) => {
    const acis = new AcisService();
    let candidates: AcisNormalsCandidate[] | undefined;
    try {
      candidates = await acis.findNormalsStations(BOULDER_LAT, BOULDER_LON);
    } catch (error) {
      skipOnTransport(ctx, 'Boulder station list', error);
    }

    // An empty upstream is a failure here: Boulder has stations (G9).
    expect(candidates.length).toBeGreaterThan(0);
    // The parser keeps a candidate only when both probe-date temperature normals are finite.
    for (const c of candidates) {
      expect(c.sid.length).toBeGreaterThan(0);
      expect(Number.isFinite(c.latitude)).toBe(true);
      expect(Number.isFinite(c.longitude)).toBe(true);
    }
    const boulder = candidates.filter(
      c =>
        /BOULDER/i.test(c.name) &&
        calculateDistance(BOULDER_LAT, BOULDER_LON, c.latitude, c.longitude) <= ACIS_NORMALS_RADIUS_KM
    );
    expect(boulder.length).toBeGreaterThan(0);
    console.log(
      `Boulder: ${candidates.length} candidate(s); BOULDER within ${ACIS_NORMALS_RADIUS_KM} km: ` +
        boulder.map(c => `${c.name} (${c.sid})`).join(', ')
    );
  });

  it('returns a 366-slot normals table for the Washington DC station', async (ctx) => {
    const acis = new AcisService();
    let picked: ReturnType<typeof selectNormalsStation> = null;
    let table: AcisNormalsTable | undefined;
    try {
      const candidates = await acis.findNormalsStations(DC_LAT, DC_LON);
      picked = selectNormalsStation(candidates, DC_LAT, DC_LON);
      if (picked !== null) {
        table = await acis.getNormalsTable(picked.candidate.sid);
      }
    } catch (error) {
      skipOnTransport(ctx, 'DC station and table', error);
    }

    expect(picked).not.toBeNull();
    expect(table).toBeDefined();
    if (picked === null || table === undefined) {
      return;
    }
    expect(Object.keys(table.slots)).toHaveLength(366);
    const leapDay = normalsSlot(table, 2, 29);
    expect(leapDay).not.toBeNull();
    expect(Number.isFinite(leapDay?.tempHigh)).toBe(true);
    expect(Number.isFinite(leapDay?.tempLow)).toBe(true);

    const dec4 = normalsSlot(table, 12, 4);
    expect(dec4).not.toBeNull();
    console.log(
      `DC station: ${picked.candidate.name} (${picked.candidate.sid}), ` +
        `${picked.distanceKm.toFixed(1)} km; 12-04 normal high ${dec4?.tempHigh} / low ${dec4?.tempLow}`
    );
    // Plan T5: within +/-3 F of 52 / 37.
    expect(Math.abs((dec4?.tempHigh ?? Number.NaN) - 52)).toBeLessThanOrEqual(3);
    expect(Math.abs((dec4?.tempLow ?? Number.NaN) - 37)).toBeLessThanOrEqual(3);
  });
});
