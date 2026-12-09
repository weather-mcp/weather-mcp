/**
 * Integration tests for global wildfire coverage (NASA FIRMS satellite
 * fire detections) — per docs/plans/global-wildfire-plan.md D3/D4/D5 and the
 * "Testing" section's T6 (integration tests): mocked CSV shapes end-to-end
 * through the real handler, plus one keyless live smoke test.
 *
 * **This file makes live network calls** (the keyless FIRMS flat-file
 * fetch in the second describe block). Per GOTCHAS G9 it skips only on a
 * FIRMS transport failure, read from the handler's rendered `Error details:`
 * line with the exact-string classifier in tests/helpers/liveServiceTransport.ts;
 * any other failure, including an assertion, fails red.
 *
 * **Mock/live split — approach chosen:** Block 1 needs mocked HTTP; Block 2
 * needs the real network, in the same file. A module-level `vi.mock('axios')`
 * (the tests/unit/firms-service.test.ts style) would also swallow Block 2's
 * live call. Instead, this file follows the *other* established pattern in
 * this repo — tests/live/almanac.test.ts's `AcisService` block, which
 * `vi.spyOn`s the private axios `client` field of one real service instance
 * rather than mocking the `axios` module globally. Block 1 constructs real
 * `FIRMSService` instances and spies on each instance's own
 * `(service as any).client.get`; Block 2 constructs a separate, completely
 * unspied `FIRMSService` that issues real HTTP. Because the mock is scoped
 * to individual instances (not the module), both blocks coexist safely in
 * one file with no `vi.mock` hoisting at all.
 */

import { describe, it, expect, vi } from 'vitest';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { FIRMSService } from '../../src/services/firms.js';
import type { NIFCService } from '../../src/services/nifc.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import { isFirmsTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';

// ---------------------------------------------------------------------------
// Shared fakes
// ---------------------------------------------------------------------------

/** Never called on the FIRMS path — the handler only reaches NIFC when useFirms is false. */
const inertNifcService = {} as unknown as NIFCService;
/** Explicit lat/lon short-circuits resolveLocationAsync — neither is touched. */
const inertLocationStore = {} as unknown as LocationStore;
const inertGeocodingService = {} as unknown as GeocodingService;

function makeNominatimFake(countryCode: string | null): NominatimService {
  return {
    reverseCountry: vi.fn(async () => countryCode)
  } as unknown as NominatimService;
}

function textResponse(data: string) {
  return Promise.resolve({ data, status: 200 });
}

// ---------------------------------------------------------------------------
// Block 1 — mocked HTTP fixtures, real FIRMSService + real handler
// ---------------------------------------------------------------------------

/**
 * Trimmed Area-API (keyed) capture — 14 columns, `instrument` present,
 * confidence abbreviated (`n`/`h`), unpadded `acq_time` (`215`/`48`).
 * Header + shapes per the plan's Live re-verification notes. Five rows,
 * all within ~1 km of each other near Lisbon, Portugal — well inside the
 * default 100 km radius and close enough to fall into one cluster
 * (default cluster radius 2 km).
 */
/**
 * The keyed handler path filters Area-API rows to a rolling `day_range`-day
 * window ending now (the API counts calendar UTC days; see the handler
 * comment), so this fixture's timestamps must be *recent*, not static — a
 * hard-coded date would age out of the window and silently empty the
 * result. Times are generated a few hours in the past, formatted in the
 * Area API's unpadded acq_time style (`215`, `48`).
 */
function recentAcq(hoursAgo: number): { date: string; time: string } {
  const d = new Date(Date.now() - hoursAgo * 60 * 60 * 1000);
  const date = d.toISOString().slice(0, 10);
  const padded = `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}`;
  const time = String(Number(padded)); // strip leading zeros — Area API style
  return { date, time };
}

const ACQ_A = recentAcq(2);
const ACQ_B = recentAcq(5);

const AREA_API_CSV = [
  'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight',
  `39.501,-8.001,330.5,0.4,0.4,${ACQ_A.date},${ACQ_A.time},N,VIIRS,n,2.0NRT,290.1,15.3,D`,
  `39.502,-8.002,335.0,0.4,0.4,${ACQ_A.date},${ACQ_A.time},N,VIIRS,h,2.0NRT,295.0,22.7,D`,
  `39.499,-8.003,328.0,0.4,0.4,${ACQ_B.date},${ACQ_B.time},N,VIIRS,n,2.0NRT,288.0,9.1,N`,
  `39.503,-8.000,340.0,0.4,0.4,${ACQ_A.date},${ACQ_A.time},N,VIIRS,h,2.0NRT,300.0,30.5,D`,
  `39.498,-8.002,325.0,0.4,0.4,${ACQ_B.date},${ACQ_B.time},N,VIIRS,n,2.0NRT,287.0,7.4,N`
].join('\n');

const AREA_API_QUERY_LAT = 39.5;
const AREA_API_QUERY_LON = -8.0;

/**
 * Recent acquisition in the flat files' zero-padded `acq_time` style
 * (`0048`, `0130`). The keyless render now filters rows to the 24 h it names
 * (G168), so like the keyed fixture these must be recent, not static.
 */
function recentFlatAcq(hoursAgo: number): { date: string; time: string } {
  const d = new Date(Date.now() - hoursAgo * 60 * 60 * 1000);
  const date = d.toISOString().slice(0, 10);
  const time = `${String(d.getUTCHours()).padStart(2, '0')}${String(d.getUTCMinutes()).padStart(2, '0')}`;
  return { date, time };
}

const FLAT_A = recentFlatAcq(2);
const FLAT_B = recentFlatAcq(5);

/**
 * Trimmed flat-file (keyless) capture — 13 columns, no `instrument`,
 * confidence spelled out (`nominal`/`high`/`low`), zero-padded `acq_time`.
 * Five rows near Vienna, Austria, same clustering logic as above.
 */
const FLAT_FILE_CSV = [
  'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight',
  `48.201,16.401,325.0,0.4,0.4,${FLAT_A.date},${FLAT_A.time},N,nominal,2.0NRT,288.0,9.7,N`,
  `48.202,16.402,330.0,0.4,0.4,${FLAT_A.date},${FLAT_A.time},N,high,2.0NRT,292.0,18.2,N`,
  `48.199,16.403,320.0,0.4,0.4,${FLAT_B.date},${FLAT_B.time},N,nominal,2.0NRT,285.0,6.5,D`,
  `48.203,16.400,340.0,0.4,0.4,${FLAT_B.date},${FLAT_B.time},N,high,2.0NRT,298.0,25.0,D`,
  `48.198,16.399,318.0,0.4,0.4,${FLAT_A.date},${FLAT_A.time},N,low,2.0NRT,283.0,4.2,N`
].join('\n');

const FLAT_FILE_QUERY_LAT = 48.2;
const FLAT_FILE_QUERY_LON = 16.4;

/** Private axios client, typed only as far as the spy needs (same shape as tests/unit/imagery-fetch-bounds.test.ts). */
type Client = { get: (...a: unknown[]) => Promise<unknown> };

/**
 * The handler reads every FIRMS product. Answer the fixture for NOAA-20
 * only, a header-only body for NOAA-21, and a current `data_availability`
 * body, so the rendered counts are the fixture's own.
 */
function productAwareResponse(csv: string) {
  return (...args: unknown[]) => {
    const url = String(args[0]);
    if (url.includes('/data_availability/')) {
      const today = new Date().toISOString().slice(0, 10);
      return textResponse(
        `data_id,min_date,max_date\nVIIRS_NOAA20_NRT,2026-01-01,${today}\nVIIRS_NOAA21_NRT,2026-01-01,${today}`
      );
    }
    const isNoaa20 = url.includes('VIIRS_NOAA20_NRT') || url.includes('/J1_');
    return textResponse(isNoaa20 ? csv : csv.split('\n')[0]);
  };
}

describe('Global wildfire integration — mocked CSV shapes end-to-end (deterministic)', () => {
  it('renders a keyed Area-API (14-column) response through the real service and handler', async () => {
    const firmsService = new FIRMSService({ mapKey: 'FAKE_TEST_MAP_KEY' });
    vi.spyOn((firmsService as unknown as { client: Client }).client, 'get').mockImplementation(productAwareResponse(AREA_API_CSV));

    const nominatimService = makeNominatimFake('pt'); // Portugal — non-US, routes to FIRMS

    const result = await handleGetWildfireInfo(
      { latitude: AREA_API_QUERY_LAT, longitude: AREA_API_QUERY_LON },
      inertNifcService,
      inertLocationStore,
      inertGeocodingService,
      firmsService,
      nominatimService
    );

    expect(result.content).toHaveLength(1);
    const text = result.content[0].text;

    // FIRMS framing (D5): source line + not-managed-incident disclosure.
    expect(text).toContain('**Source:** NASA FIRMS satellite fire detections (VIIRS, near real-time)');
    expect(text).toContain('⚠️ Satellite heat detections — not managed incident data.');

    // Cluster fields render.
    expect(text).toMatch(/\*\*Detections:\*\* \d+ hotspots?/);
    expect(text).toContain('**Distance:**');
    expect(text).toContain('**Peak intensity:**');
    expect(text).toContain('**Confidence:**');
    expect(text).toContain('**Satellite:**');

    // All five rows fell into the search radius and clustered.
    expect(text).toContain('5 satellite fire detections in the last 24 h');

    // FIRMS attribution footer.
    expect(text).toContain('*Data source: NASA FIRMS (Fire Information for Resource Management System)*');
    expect(text).toContain('We acknowledge the use of data from NASA FIRMS');

    // No day_range upgrade note — the key was accepted and used.
    expect(text).not.toContain('Multi-day detection history requires a free FIRMS_MAP_KEY');
  });

  it('renders a keyless flat-file (13-column) response through the real service and handler, with the day_range upgrade note', async () => {
    // '' not undefined: the constructor's `mapKey = FIRMS_MAP_KEY` default fills an
    // undefined from the environment, which made this case keyed whenever the key was set.
    const firmsService = new FIRMSService({ mapKey: '' }); // keyless path, whatever the env holds
    vi.spyOn((firmsService as unknown as { client: Client }).client, 'get').mockImplementation(productAwareResponse(FLAT_FILE_CSV));

    const nominatimService = makeNominatimFake('at'); // Austria — non-US, routes to FIRMS

    const result = await handleGetWildfireInfo(
      {
        latitude: FLAT_FILE_QUERY_LAT,
        longitude: FLAT_FILE_QUERY_LON,
        day_range: 3 // keyed-path-only param; without a key, expect the upgrade note
      },
      inertNifcService,
      inertLocationStore,
      inertGeocodingService,
      firmsService,
      nominatimService
    );

    expect(result.content).toHaveLength(1);
    const text = result.content[0].text;

    // Same FIRMS framing as the keyed path.
    expect(text).toContain('**Source:** NASA FIRMS satellite fire detections (VIIRS, near real-time)');
    expect(text).toContain('⚠️ Satellite heat detections — not managed incident data.');

    // Cluster fields render.
    expect(text).toMatch(/\*\*Detections:\*\* \d+ hotspots?/);
    expect(text).toContain('**Distance:**');
    expect(text).toContain('**Peak intensity:**');
    expect(text).toContain('**Confidence:**');
    expect(text).toContain('**Satellite:**');

    expect(text).toContain('5 satellite fire detections in the last 24 h');

    // day_range > 1 without a key -> the keyless-24h upgrade note (D6).
    expect(text).toContain(
      'Multi-day detection history requires a free FIRMS_MAP_KEY; showing the last 24 hours.'
    );

    // FIRMS attribution footer.
    expect(text).toContain('*Data source: NASA FIRMS (Fire Information for Resource Management System)*');
    expect(text).toContain('We acknowledge the use of data from NASA FIRMS');
  });
});

// ---------------------------------------------------------------------------
// Block 2 — one live smoke test on the keyless path (skips only on a FIRMS transport failure)
// ---------------------------------------------------------------------------

describe('Global wildfire integration — live keyless smoke test (skips only on a FIRMS transport failure)', () => {
  it('fetches real FIRMS keyless data for a small regional file (Vienna, Austria) through the real handler', async (ctx) => {
    // A real FIRMSService — real axios, real network. `mapKey: ''` forces the keyless flat-file
    // path even when FIRMS_MAP_KEY is exported in the shell running the live suite.
    const firmsService = new FIRMSService({ mapKey: '' });
    // Call-through spy: the handler renders only the first product's rejection, so record every
    // one, and let a non-transport sibling fail the test even when the first one would skip (G9).
    const rejections: unknown[] = [];
    const realGetDetectionsByRegion = firmsService.getDetectionsByRegion.bind(firmsService);
    vi.spyOn(firmsService, 'getDetectionsByRegion').mockImplementation(async (...args) => {
      try {
        return await realGetDetectionsByRegion(...args);
      } catch (error) {
        rejections.push(error);
        throw error;
      }
    });
    const nominatimService = makeNominatimFake('at'); // Austria — avoids a live Nominatim dependency

    const result = await handleGetWildfireInfo(
      { latitude: 48.2, longitude: 16.4 }, // Vienna area — Europe regional cut (~410 KB)
      inertNifcService,
      inertLocationStore,
      inertGeocodingService,
      firmsService,
      nominatimService
    );

    // FIRMS failures never escape the handler: it renders them as an isError result with an
    // `Error details:` line. Classify that rendered detail with the same exact-string
    // classifier the other live tests use (G9). Only a FIRMS transport failure skips; any
    // other error fails red below, with the rendered detail in view.
    // Any product rejection that is not a transport failure fails the test, whether or not a
    // sibling product answered (a partial report would otherwise hide it).
    const regression = rejections.find(error => !isFirmsTransportFailure(error));
    if (regression !== undefined) {
      throw regression;
    }
    if (result.isError === true) {
      const detail = /Error details: (.*)/.exec(result.content[0]?.text ?? '')?.[1];
      if (rejections.length > 0 && detail !== undefined && isFirmsTransportFailure(new Error(detail))) {
        skipUnverified(ctx, `FIRMS keyless Vienna: transport failure (${detail})`);
      }
    }
    expect(result.isError).toBeUndefined();

    expect(result.content).toHaveLength(1);
    const text = result.content[0].text;

    // Shape, not values — never assume fire activity either way.
    expect(text.startsWith('# Wildfire Information Report')).toBe(true);
    expect(text).toContain('**Source:** NASA FIRMS');

    const hasNoDetectionsMessage = /No satellite fire detections in the (last 24 h|last \d+ days) within \d+ km\./.test(
      text
    );
    const hasDetectionsCountLine = /\d+ satellite fire detections? in the (last 24 h|last \d+ days), grouped into \d+ clusters? within \d+ km/.test(
      text
    );
    expect(hasNoDetectionsMessage || hasDetectionsCountLine).toBe(true);

    console.log('\n=== Live FIRMS keyless smoke test: Vienna, Austria ===');
    console.log(`Response length: ${text.length} chars`);
    console.log(`Detections present: ${hasDetectionsCountLine}`);
  });
});
