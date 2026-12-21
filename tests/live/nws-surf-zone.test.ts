/**
 * Live smoke test for the NWS surf zone forecast (product `SRF`) behind the rip current risk of
 * `get_marine_conditions` (GOTCHAS G9, G33, G47). Never in `npm test`; run with `npm run test:live`
 * (read it with `--reporter=verbose --silent=false`, G175).
 *
 * Miami Beach and San Diego go through `NOAAService`, `publicZoneOf` and the parser, so the test
 * asserts what production reads. The words are not asserted, only that each text has a readable
 * segment for its zone. It is read as at its own issue time: between two issues a text can be past its
 * expiry, which is not a fault. What the server would show now is logged.
 *
 * It skips (reported skipped, with the reason as its note) only on a NOAA transport failure or when
 * an office has no current text. Anything else is rethrown. Every `expect` sits after that check.
 */
import { describe, it, expect } from 'vitest';
import { isNoaaTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';
import { NOAAService, NWS_PRODUCT_NOT_PUBLISHED } from '../../src/services/noaa.js';
import type { NwsTextProduct } from '../../src/types/noaa.js';
import { formatRipCurrentBlock, publicZoneOf, selectRipCurrentRisk } from '../../src/utils/surfZoneForecast.js';

/** A literal, not the module's constant, so a changed constant cannot move the expectation. */
const MAX_AGE_MS = 30 * 60 * 60 * 1000;
const PLACES = [
  { name: 'Miami Beach', latitude: 25.7907, longitude: -80.13, office: 'MFL', zone: 'FLZ173', timeZone: 'America/New_York' },
  { name: 'San Diego', latitude: 32.7157, longitude: -117.1611, office: 'SGX', zone: 'CAZ043', timeZone: 'America/Los_Angeles' },
] as const;

interface Answer {
  office: unknown;
  zone: string | null;
  product: NwsTextProduct | typeof NWS_PRODUCT_NOT_PUBLISHED;
}

describe('Live NWS surf zone forecast', () => {
  it.for(PLACES)('$name: $zone has a readable rip current segment', async (place, ctx) => {
    const service = new NOAAService();
    let answer: Answer;
    try {
      const points = await service.getPointData(place.latitude, place.longitude);
      const product = await service.getLatestTextProduct('SRF', place.office);
      answer = { office: points.properties.cwa, zone: publicZoneOf(points), product };
    } catch (err) {
      if (!isNoaaTransportFailure(err)) throw err;
      skipUnverified(ctx, `NWS surf zone forecast ${place.office}: transport failure (${(err as Error).message})`);
    }

    const { office, zone, product } = answer;
    expect({ office, zone }).toEqual({ office: place.office, zone: place.zone });
    if (product === NWS_PRODUCT_NOT_PUBLISHED) {
      skipUnverified(ctx, `NWS surf zone forecast ${place.office}: none published`);
    }
    const issuedMs = Date.parse(product.issuanceTime);
    expect(issuedMs, 'the issue time is a real instant').not.toBeNaN();
    const nowMs = Date.now();
    if (nowMs - issuedMs > MAX_AGE_MS) {
      skipUnverified(ctx, `NWS surf zone forecast ${place.office}: the newest text is from ${product.issuanceTime}`);
    }

    const shownNow = selectRipCurrentRisk(product, place.zone, place.timeZone, nowMs);
    console.log(
      `Surf zone forecast live ${place.name}: issued ${product.issuanceTime}\n` +
        (shownNow === null ? 'nothing to show now' : formatRipCurrentBlock(shownNow, place.office))
    );

    const risk = selectRipCurrentRisk(product, place.zone, place.timeZone, issuedMs);
    expect(risk, `${place.zone} is readable in the text of ${product.issuanceTime}`).not.toBeNull();
    expect(risk?.officeName, 'the office is named').toBeTruthy();
    for (const day of risk?.days ?? []) {
      expect(day.values.length, `${day.name} has a word`).toBeGreaterThan(0);
      for (const { level } of day.values) expect(['Low', 'Moderate', 'High']).toContain(level);
    }
  });
});
