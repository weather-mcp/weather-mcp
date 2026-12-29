/**
 * What `get_alerts` says when PAGASA's documents cannot be loaded, here because the server's certificate
 * chain cannot be checked: a count, no ✅, and PAGASA's own page as the place to look.
 */
import { describe, expect, it } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const PAGE = "PAGASA's own site: https://www.pagasa.dost.gov.ph/";
const NOW = Date.parse('2026-12-24T12:00:00Z');

/** The answer for Manila when the index lists `documents` alerts and every document fails. */
async function answer(documents: number): Promise<string> {
  const entries = Array.from({ length: documents }, (_, n) =>
    `<entry><id>${n}</id><updated>2026-12-24T11:00:00+00:00</updated>` +
    `<link type="application/cap+xml" href="https://src.panahon.gov.ph/cap-tool/output/gfa/${n}.cap"/></entry>`
  ).join('');
  const service = new NationalCapService({ now: () => new Date(NOW) });
  (service as unknown as { client: { get: (url: string) => Promise<unknown> } }).client = {
    get: async url => {
      if (url !== NATIONAL_CAP_FEEDS.ph.indexUrl) {
        throw Object.assign(new Error('unable to verify the first certificate'), {
          isAxiosError: true,
          code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
        });
      }
      const data = `<feed xmlns="http://www.w3.org/2005/Atom"><id>f</id><title>PAGASA</title><updated>2026-12-24T11:00:00Z</updated>${entries}</feed>`;
      return { data, status: 200 };
    }
  };
  const result = await handleGetAlerts(
    { latitude: 14.5995, longitude: 120.9842 },
    {} as unknown as NOAAService,
    { get: () => undefined } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    undefined,
    undefined,
    nominatimAnswering('ph'),
    undefined,
    service
  );
  return result.content[0].text;
}

describe('PAGASA documents that cannot be loaded', () => {
  it.each([
    [1, '1 alert in the PAGASA-DOST feed could not be loaded and is not shown'],
    [3, '3 alerts in the PAGASA-DOST feed could not be loaded and are not shown']
  ])('%i: counted, never a ✅, and the page once', async (documents, count) => {
    const text = await answer(documents);
    expect(text).toContain(`⚠️ *${count} — this is not an all-clear for those alerts.*\n\n`);
    expect(text.split(PAGE)).toHaveLength(2);
    expect(text).not.toContain('✅');
  });

  it('an empty list that was read in full is no all-clear either, and names the page once', async () => {
    const text = await answer(0);
    expect(text).toContain('This is not an all-clear.');
    expect(text.split(PAGE)).toHaveLength(2);
    expect(text).not.toContain('✅');
  });
});
