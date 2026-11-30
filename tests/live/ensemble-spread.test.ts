/**
 * Integration test for single-model ensemble spread
 * (`OpenMeteoService.getEnsembleSpread`) — per
 * docs/ensemble-spread-plan.md §Testing "Integration" bullet and
 * docs/ensemble-spread-implementation-plan.md T6.
 *
 * **This file makes live network calls** against the real Open-Meteo
 * Ensemble API (`https://ensemble-api.open-meteo.com/v1/ensemble`) and joins
 * the project's flaky-tolerant live-network set alongside
 * tests/live/model-comparison.test.ts — a red result here may be
 * independent flake and should be re-run before suspecting a diff. See the
 * "Flaky live-network tests" project memory.
 *
 * Per GOTCHAS G9 (same shape as `model-comparison.test.ts`) the try holds only
 * the live call. Its catch logs and passes only when
 * `isOpenMeteoTransportFailure` classifies the failure and rethrows anything
 * else. Every `expect` runs after the try/catch — a successful response whose
 * shape is wrong means the upstream ensemble contract changed, which is
 * exactly what this canary exists to catch.
 */

import { describe, it, expect } from 'vitest';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { isOpenMeteoTransportFailure } from '../helpers/liveServiceTransport.js';
import { ENSEMBLE_MEMBER_COUNT } from '../../src/utils/ensembleSpread.js';

/** Denver, CO — a stable, well-covered land location (major city, mid-latitude, not open ocean or polar). */
const DENVER_LAT = 39.7392;
const DENVER_LON = -104.9903;

/** Minimum non-null day-1 `temperature_2m_max` members required for the canary to consider the response healthy. */
const MIN_NON_NULL_MEMBERS = 45;

describe('Ensemble spread integration — live smoke test (tolerant of network flake)', () => {
  it('fetches a real single-model ensemble and finds 50 member keys with data for day 1', async () => {
    const openMeteoService = new OpenMeteoService();
    openMeteoService.clearCache();

    let response: Awaited<ReturnType<OpenMeteoService['getEnsembleSpread']>> | undefined;
    try {
      response = await openMeteoService.getEnsembleSpread(DENVER_LAT, DENVER_LON, 7);
    } catch (error) {
      // G9: skip only on the service's own transport failures; rethrow the rest.
      if (!isOpenMeteoTransportFailure(error)) {
        throw error;
      }
      console.warn(
        '\n=== Live ensemble-spread smoke test skipped (transport failure) ===\n',
        error instanceof Error ? error.message : String(error)
      );
    }

    if (response !== undefined) {
      // Shape: non-empty daily.time (D3 validator's baseline requirement).
      expect(Array.isArray(response.daily.time)).toBe(true);
      expect(response.daily.time.length).toBeGreaterThan(0);

      // Shape: the member-key contract (design header fact (b)) — ECMWF IFS
      // 0.25° publishes member01..member50, zero-padded, unsuffixed by model
      // name (single-model request).
      let membersPresent = 0;
      let membersNonNullDay1 = 0;

      for (let i = 1; i <= ENSEMBLE_MEMBER_COUNT; i++) {
        const key = `temperature_2m_max_member${String(i).padStart(2, '0')}`;
        const series = response.daily[key];
        const hasKey = Array.isArray(series);
        if (hasKey) {
          membersPresent++;
          const day1 = (series as unknown[])[0];
          if (typeof day1 === 'number' && Number.isFinite(day1)) {
            membersNonNullDay1++;
          }
        }
      }

      // All 50 member keys must be present (member01..member50).
      expect(membersPresent).toBe(ENSEMBLE_MEMBER_COUNT);

      // At least 45 of 50 members return non-null day-1 temperature data
      // for this well-covered location.
      expect(membersNonNullDay1).toBeGreaterThanOrEqual(MIN_NON_NULL_MEMBERS);

      console.log('\n=== Live ensemble-spread smoke test: Denver, CO ===');
      console.log(`Days returned: ${response.daily.time.length}`);
      console.log(
        `Member keys present: ${membersPresent}/${ENSEMBLE_MEMBER_COUNT}; non-null day-1 temperature_2m_max: ${membersNonNullDay1}/${ENSEMBLE_MEMBER_COUNT}`
      );
    }
  });
});
