/**
 * get_wildfire_info after a failed country lookup (row 238, T1).
 *
 * A failed lookup is an unknown country, and an unknown country backs no
 * coverage claim. When the lookup failed and the point is inside the isInUS
 * boxes, auto and forced `source: "nifc"` both ask NIFC, and an empty answer
 * is disclosed as unconfirmed coverage — never the ✅ all-clear, because the
 * boxes also hold Toronto (G53). Positive results, the lookup-failed note and
 * the outside-coverage disclosure are unchanged.
 *
 * Fakes in the wildfire-routing.test.ts style; one case drives a real
 * NominatimService whose transport answers HTTP 629, the failure seen live on
 * 2026-12-06 (G48). See .devdocs/plan-failed-lookup-border-fallback.md.
 */

import { describe, it, expect, vi } from 'vitest';
import { AxiosError } from 'axios';
import type { AxiosAdapter, AxiosInstance, InternalAxiosRequestConfig } from 'axios';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { RequestSpacer } from '../../src/utils/requestSpacer.js';
import type { FIRMSService } from '../../src/services/firms.js';
import type { NIFCService } from '../../src/services/nifc.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NIFCQueryResponse, FirePerimeterFeature } from '../../src/types/wildfire.js';
import { nominatimWithMock as makeNominatimFake } from '../helpers/nominatimFakes.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Canada, inside the deliberately sloppy CONUS box. */
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
/** A real US point: the disclosure must still fire there during an outage. */
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };
/** Real US point for the positive control. */
const SACRAMENTO = { latitude: 38.5816, longitude: -121.4944 };
/** Lake Ontario: open water inside the CONUS box, where the lookup answers with no country. */
const LAKE_ONTARIO = { latitude: 43.6, longitude: -78.5 };
/** Outside every isInUS box. */
const LISBON = { latitude: 38.72, longitude: -9.14 };

const LOOKUP_FAILED_NOTE =
  '*Note: the country lookup service was unavailable, so routing fell back to coordinate checks.*';
const UNCONFIRMED_HEADLINE =
  '**No incidents were returned within 100 km, but this location could not be confirmed as inside NIFC coverage.**';
const TRUNCATION_LINE =
  '*Results may be incomplete — the fire data service truncated the response.*';

function makeNifcFake(response: NIFCQueryResponse = { features: [] }) {
  const queryFirePerimeters = vi.fn(async () => response);
  const service = { queryFirePerimeters, queryIncidentLocations: async () => ({ features: [] }) } as unknown as NIFCService;
  return { service, queryFirePerimeters };
}

function makeFirmsFake() {
  const isKeyAvailable = vi.fn(() => false);
  const getDetectionsByBbox = vi.fn(async () => []);
  const getDetectionsByRegion = vi.fn(async () => ({ detections: [], lastModified: undefined }));
  const getProductAvailability = vi.fn(async () => undefined);
  const service = {
    isKeyAvailable, getDetectionsByBbox, getDetectionsByRegion, getProductAvailability
  } as unknown as FIRMSService;
  return { service, getDetectionsByBbox, getDetectionsByRegion };
}

/** A fake whose reverseCountry rejects, as resolveCountryCode's catch sees it. */
const rejectingNominatim = () => makeNominatimFake(async () => {
  throw new Error('Nominatim unavailable');
});

/**
 * A real NominatimService whose transport answers HTTP 629, Nominatim's
 * live rate-limit status. The adapter is replaced (not `client.get`), so the
 * rejection still passes the service's own response interceptor and comes out
 * as the error production throws. A zero-interval spacer keeps it timer-free.
 */
function nominatimAnswering629() {
  const nominatim = new NominatimService({ spacer: new RequestSpacer(0) });
  const client = (nominatim as unknown as { client: AxiosInstance }).client;
  const adapter = vi.fn<AxiosAdapter>(async (config: InternalAxiosRequestConfig) => {
    const response = {
      data: '',
      status: 629,
      statusText: '',
      headers: {},
      config
    };
    throw new AxiosError(
      'Request failed with status code 629',
      AxiosError.ERR_BAD_RESPONSE,
      config,
      null,
      response
    );
  });
  client.defaults.adapter = adapter;
  return { nominatim, adapter };
}

const emptyStore = {} as unknown as LocationStore;
const emptyGeocoding = {} as unknown as GeocodingService;

function fireAt(point: { latitude: number; longitude: number }): FirePerimeterFeature {
  return {
    attributes: {
      poly_IncidentName: 'Ridge Fire',
      attr_IncidentTypeCategory: 'WF',
      poly_GISAcres: 250,
      attr_PercentContained: 10,
      attr_FireDiscoveryDateTime: Date.parse('2026-07-10T00:00:00Z'),
      attr_InitialLatitude: point.latitude,
      attr_InitialLongitude: point.longitude,
      attr_POOState: 'CA'
    },
    geometry: { rings: [[[point.longitude, point.latitude]]] }
  };
}

/** Every part of the disclosure, and none of the all-clear. */
function expectUnconfirmedDisclosure(text: string): void {
  expect(text).toContain(UNCONFIRMED_HEADLINE);
  expect(text).toContain('The country lookup failed, so the server could not confirm');
  expect(text).toContain('An empty answer here is not an all-clear.');
  expect(text).toContain('If this location is in the United States, no NIFC-tracked incident was found within 100 km.');
  expect(text).toContain('source: "firms"');
  expect(text).toContain(LOOKUP_FAILED_NOTE);
  expect(text).not.toContain('✅');
  expect(text).not.toContain('currently clear');
  expect(text).not.toContain('omit');
  expect(text).not.toContain('No active wildfires found');
}

// ---------------------------------------------------------------------------
// The disclosure
// ---------------------------------------------------------------------------

describe('get_wildfire_info — empty NIFC answer after a failed lookup inside the box', () => {
  for (const [name, point] of [['Toronto', TORONTO], ['Seattle', SEATTLE]] as const) {
    it(`${name}, auto: unconfirmed disclosure, FIRMS never called, no isError`, async () => {
      const nifc = makeNifcFake();
      const firms = makeFirmsFake();
      const nominatim = rejectingNominatim();

      const result = await handleGetWildfireInfo(
        { ...point },
        nifc.service,
        emptyStore,
        emptyGeocoding,
        firms.service,
        nominatim.service
      );

      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
      expect(nifc.queryFirePerimeters).toHaveBeenCalledTimes(1);
      expect(firms.getDetectionsByBbox).not.toHaveBeenCalled();
      expect(firms.getDetectionsByRegion).not.toHaveBeenCalled();
      expectUnconfirmedDisclosure(result.content[0].text);
      expect(result).not.toHaveProperty('isError');
    });

    it(`${name}, forced nifc: the same disclosure, no isError`, async () => {
      const nifc = makeNifcFake();
      const firms = makeFirmsFake();
      const nominatim = rejectingNominatim();

      const result = await handleGetWildfireInfo(
        { ...point, source: 'nifc' },
        nifc.service,
        emptyStore,
        emptyGeocoding,
        firms.service,
        nominatim.service
      );

      expect(nifc.queryFirePerimeters).toHaveBeenCalledTimes(1);
      expect(firms.getDetectionsByBbox).not.toHaveBeenCalled();
      expect(firms.getDetectionsByRegion).not.toHaveBeenCalled();
      expectUnconfirmedDisclosure(result.content[0].text);
      // Not the forced-source outside-coverage disclosure either.
      expect(result.content[0].text).not.toContain('United States and its territories only');
      expect(result).not.toHaveProperty('isError');
    });
  }

  it('Toronto, auto, through a real NominatimService answering HTTP 629 (G48)', async () => {
    const nifc = makeNifcFake();
    const firms = makeFirmsFake();
    const { nominatim, adapter } = nominatimAnswering629();

    const result = await handleGetWildfireInfo(
      { ...TORONTO },
      nifc.service,
      emptyStore,
      emptyGeocoding,
      firms.service,
      nominatim
    );

    expect(adapter).toHaveBeenCalledTimes(1);
    expect(nifc.queryFirePerimeters).toHaveBeenCalledTimes(1);
    expect(firms.getDetectionsByRegion).not.toHaveBeenCalled();
    expectUnconfirmedDisclosure(result.content[0].text);
    expect(result).not.toHaveProperty('isError');
  });

  it('keeps the truncation line after the headline when the empty answer was truncated', async () => {
    const nifc = makeNifcFake({ features: [], exceededTransferLimit: true });
    const nominatim = rejectingNominatim();

    const result = await handleGetWildfireInfo(
      { ...TORONTO },
      nifc.service,
      emptyStore,
      emptyGeocoding,
      makeFirmsFake().service,
      nominatim.service
    );

    const text = result.content[0].text;
    expectUnconfirmedDisclosure(text);
    expect(text).toContain(`${UNCONFIRMED_HEADLINE}\n\n${TRUNCATION_LINE}\n\n`);
  });
});

// ---------------------------------------------------------------------------
// Controls: what must not change
// ---------------------------------------------------------------------------

describe('get_wildfire_info — controls around the disclosure', () => {
  it('fires found under a failed lookup render the fire list, with no disclosure', async () => {
    const nifc = makeNifcFake({ features: [fireAt(SACRAMENTO)] });
    const nominatim = rejectingNominatim();

    const result = await handleGetWildfireInfo(
      { ...SACRAMENTO },
      nifc.service,
      emptyStore,
      emptyGeocoding,
      makeFirmsFake().service,
      nominatim.service
    );

    const text = result.content[0].text;
    expect(text).toContain('🔥 **Found 1 active fire**');
    expect(text).toContain('Ridge Fire');
    expect(text).toContain(LOOKUP_FAILED_NOTE);
    expect(text).not.toContain('could not be confirmed');
    expect(text).not.toContain('not an all-clear');
    expect(result).not.toHaveProperty('isError');
  });

  it('forced nifc at Lisbon under a failed lookup keeps the outside-coverage disclosure', async () => {
    const nifc = makeNifcFake();
    const nominatim = rejectingNominatim();

    const result = await handleGetWildfireInfo(
      { ...LISBON, source: 'nifc' },
      nifc.service,
      emptyStore,
      emptyGeocoding,
      makeFirmsFake().service,
      nominatim.service
    );

    const text = result.content[0].text;
    expect(text).toContain('United States and its territories only');
    expect(text).not.toContain('could not be confirmed');
    expect(text).not.toContain('✅');
    expect(text).toContain(LOOKUP_FAILED_NOTE);
  });

  it('a lookup that answered "us" at Seattle keeps today\'s all-clear', async () => {
    const nifc = makeNifcFake();
    const nominatim = makeNominatimFake(async () => 'us');

    const result = await handleGetWildfireInfo(
      { ...SEATTLE },
      nifc.service,
      emptyStore,
      emptyGeocoding,
      makeFirmsFake().service,
      nominatim.service
    );

    const text = result.content[0].text;
    expect(text).toContain('✅ **No active wildfires found within 100 km**');
    expect(text).toContain('The area is currently clear of reported wildfire activity.');
    expect(text).not.toContain('could not be confirmed');
    expect(text).not.toContain('country lookup service was unavailable');
  });

  for (const source of [undefined, 'nifc'] as const) {
    it(`a lookup that answered no country (open water, Lake Ontario), ${source ?? 'auto'}: no all-clear beside Canada, no disclosure of a failed lookup`, async () => {
      const nifc = makeNifcFake();
      const firms = makeFirmsFake();
      const nominatim = makeNominatimFake(async () => null);

      const result = await handleGetWildfireInfo(
        { ...LAKE_ONTARIO, ...(source ? { source } : {}) },
        nifc.service,
        emptyStore,
        emptyGeocoding,
        firms.service,
        nominatim.service
      );

      const text = result.content[0].text;
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
      expect(nifc.queryFirePerimeters).toHaveBeenCalledTimes(1);
      expect(firms.getDetectionsByRegion).not.toHaveBeenCalled();
      expect(text).toContain('This search circle reaches or nearly reaches Canada.');
      expect(text).not.toContain('✅');
      expect(text).not.toContain('could not be confirmed');
      expect(text).not.toContain('The country lookup failed');
      expect(text).not.toContain('country lookup service was unavailable');
      expect(result).not.toHaveProperty('isError');
    });
  }
});
