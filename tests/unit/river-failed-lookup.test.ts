/**
 * get_river_conditions after a failed country lookup (row 238, T2).
 *
 * A failed lookup is an unknown country, and an unknown country backs no
 * coverage claim. When the lookup failed and the point is inside the isInUS
 * boxes, NWPS is still asked, and an empty list is disclosed as unconfirmed
 * coverage — never the in-coverage "No river gauges found … try expanding"
 * advice, because the boxes also hold Toronto (G53). Two spellings of "failed"
 * count: the empty branch's own re-ask failing, and `skipEmptyListLookup` (the
 * Canada arm's lookup failed behind a queue; pinned in
 * river-conditions-canada-queue-deadline.test.ts cases h and i). A Canada-arm
 * deadline is not a failure: only the re-ask decides.
 *
 * Fakes in the river-conditions-global.test.ts style; one case drives a real
 * NominatimService whose transport answers HTTP 629, the failure seen live on
 * 2026-12-06 (G48). See .devdocs/plan-failed-lookup-border-fallback.md.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { AxiosError } from 'axios';
import type { AxiosAdapter, AxiosInstance, InternalAxiosRequestConfig } from 'axios';

// Pinned before the static imports evaluate (G61, G26).
vi.hoisted(() => {
  process.env.WEATHER_DEFAULT_LOCATION = '';
  // Caching stays on, so the G7 assertion below ("a failed lookup is never cached")
  // is real. Every NominatimService here is built fresh per test, so no state leaks.
  process.env.CACHE_ENABLED = 'true';
});

import {
  handleGetRiverConditions,
  CANADA_ARM_LOOKUP_DEADLINE_MS
} from '../../src/handlers/riverConditionsHandler.js';
import { NominatimService } from '../../src/services/nominatim.js';
import { RequestSpacer } from '../../src/utils/requestSpacer.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NWPSGauge } from '../../src/types/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { EcccHydrometricService } from '../../src/services/ecccHydrometric.js';
import type { LocationStore } from '../../src/services/locationStore.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Canada, inside the Canada gauge box and the deliberately sloppy CONUS box. */
const TORONTO = { latitude: 43.65, longitude: -79.38 };
/** A real US point outside the Canada box: the disclosure must fire there during an outage. */
const MEMPHIS = { latitude: 35.15, longitude: -90.05 };
/** Lake Ontario: open water inside the Canada gauge box and the CONUS box, where the lookup answers with no country. */
const LAKE_ONTARIO = { latitude: 43.6, longitude: -78.5 };
/** Outside every isInUS box. */
const ROTTERDAM = { latitude: 51.92, longitude: 4.48 };

const FROZEN_NOW = new Date('2026-12-06T16:00:00Z');
/** Margin past the Canada-arm deadline for the routed call to finish under fake timers. */
const MARGIN_MS = 50;

const UNCONFIRMED_HEADLINE =
  '**No gauges were returned within 50 km, but this location could not be confirmed as inside NWPS coverage.**';

/** Today's in-coverage advice for an empty NWPS list (the three lines, verbatim). */
const IN_COVERAGE_ADVICE =
  'ℹ️ **No river gauges found within 50 km**\n\n' +
  'Try expanding the search radius or choosing a location closer to rivers or streams.\n\n' +
  '**Tip:** River gauges are typically located along major rivers and waterways.\n';

const NWPS_FOOTER =
  '\n---\n' +
  '*Data source: NOAA National Water Prediction Service (NWPS)*\n' +
  '*River conditions are updated hourly. Always consult official sources for critical decisions.*\n';

/** One NWPS gauge inside 50 km of MEMPHIS. */
const MEMPHIS_GAUGE: NWPSGauge = {
  lid: 'MEMT1',
  name: 'Mississippi River at Memphis',
  latitude: 35.13,
  longitude: -90.06,
  state: { abbreviation: 'TN', name: 'Tennessee' },
  status: {
    observed: { primary: 12.4, secondary: 0, floodCategory: null, validTime: '2026-12-06T15:00:00Z' }
  }
};

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

interface Fakes {
  noaa: {
    getNWPSGaugesInBoundingBox: ReturnType<typeof vi.fn>;
    getNWPSGauge: ReturnType<typeof vi.fn>;
    getNWPSStageFlow: ReturnType<typeof vi.fn>;
  };
  eccc: {
    getStations: ReturnType<typeof vi.fn>;
    getLatestReadings: ReturnType<typeof vi.fn>;
  };
  openMeteo: { getRiverDischarge: ReturnType<typeof vi.fn> };
  nominatim?: NominatimService;
}

function buildFakes(gauges: NWPSGauge[] = []): Fakes {
  return {
    noaa: {
      getNWPSGaugesInBoundingBox: vi.fn().mockResolvedValue(gauges),
      getNWPSGauge: vi.fn().mockRejectedValue(new Error('detail unavailable')),
      getNWPSStageFlow: vi.fn().mockRejectedValue(new Error('stageflow unavailable'))
    },
    eccc: {
      getStations: vi.fn().mockResolvedValue({ stations: [], truncated: false }),
      getLatestReadings: vi.fn(async () => new Map())
    },
    openMeteo: { getRiverDischarge: vi.fn().mockResolvedValue([]) }
  };
}

const locationStore = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;

function callRiverConditions(args: Record<string, unknown>, fakes: Fakes) {
  return handleGetRiverConditions(
    args,
    fakes.noaa as unknown as NOAAService,
    locationStore,
    {} as unknown as GeocodingService,
    fakes.openMeteo as unknown as OpenMeteoService,
    fakes.nominatim,
    {} as unknown as EnvironmentAgencyService,
    fakes.eccc as unknown as EcccHydrometricService
  );
}

function makeNominatimFake(impl: () => Promise<string | null>) {
  const reverseCountry = vi.fn(impl);
  const service = { reverseCountry } as unknown as NominatimService;
  return { service, reverseCountry };
}

const rejectingNominatim = () => makeNominatimFake(async () => {
  throw new Error('Nominatim unavailable');
});

/**
 * A real NominatimService whose transport answers HTTP 629, Nominatim's live
 * rate-limit status. The adapter is replaced (not `client.get`), so the
 * rejection still passes the service's own response interceptor and comes out
 * as the error production throws. A zero-interval spacer keeps it timer-free
 * (the default 1 s spacer would delay the empty branch's re-ask).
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

/** Every part of the disclosure, and none of the in-coverage advice. */
function expectUnconfirmedDisclosure(text: string): void {
  expect(text).toContain(UNCONFIRMED_HEADLINE);
  expect(text).toContain('The country lookup failed, so the server could not confirm');
  expect(text).toContain('An empty answer here is not an all-clear.');
  expect(text).toContain(
    'If this location is in the United States, no NWPS gauge is within 50 km, and a larger `radius` may find one.'
  );
  expect(text).toContain('source: "openmeteo"');
  expect(text).toContain(NWPS_FOOTER);
  expect(text).not.toContain('No river gauges found');
  expect(text).not.toContain('Try expanding');
  expect(text).not.toContain('omit');
  expect(text).not.toContain('ℹ️');
  // Not the known-outside disclosure either.
  expect(text).not.toContain('United States and Puerto Rico only');
}

function expectOnlyNwpsAsked(fakes: Fakes): void {
  expect(fakes.noaa.getNWPSGaugesInBoundingBox).toHaveBeenCalledTimes(1);
  expect(fakes.eccc.getStations).not.toHaveBeenCalled();
  expect(fakes.eccc.getLatestReadings).not.toHaveBeenCalled();
  expect(fakes.openMeteo.getRiverDischarge).not.toHaveBeenCalled();
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// The disclosure
// ---------------------------------------------------------------------------

describe('get_river_conditions — empty NWPS answer after a failed lookup inside the box', () => {
  it('Toronto, auto (via the Canada arm): unconfirmed disclosure, ECCC and Open-Meteo never called, no isError', async () => {
    const fakes = buildFakes();
    const nominatim = rejectingNominatim();
    fakes.nominatim = nominatim.service;

    const result = await callRiverConditions({ ...TORONTO }, fakes);

    // The Canada arm's lookup, then the empty branch's re-ask (unqueued: both are made).
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(2);
    expectOnlyNwpsAsked(fakes);
    expectUnconfirmedDisclosure(result.content[0].text);
    expect(result).not.toHaveProperty('isError');
  });

  it('Toronto, forced noaa: the same disclosure, no isError', async () => {
    const fakes = buildFakes();
    const nominatim = rejectingNominatim();
    fakes.nominatim = nominatim.service;

    const result = await callRiverConditions({ ...TORONTO, source: 'noaa' }, fakes);

    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expectOnlyNwpsAsked(fakes);
    expectUnconfirmedDisclosure(result.content[0].text);
    expect(result).not.toHaveProperty('isError');
  });

  it('Memphis, auto: the disclosure fires at a real US point during an outage, no isError', async () => {
    const fakes = buildFakes();
    const nominatim = rejectingNominatim();
    fakes.nominatim = nominatim.service;

    const result = await callRiverConditions({ ...MEMPHIS }, fakes);

    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expectOnlyNwpsAsked(fakes);
    expectUnconfirmedDisclosure(result.content[0].text);
    expect(result).not.toHaveProperty('isError');
  });

  it('Toronto, auto, through a real NominatimService answering HTTP 629 (G48)', async () => {
    const fakes = buildFakes();
    const { nominatim, adapter } = nominatimAnswering629();
    fakes.nominatim = nominatim;

    const result = await callRiverConditions({ ...TORONTO }, fakes);

    // A failed lookup is never cached (G7), so the re-ask reaches the transport again.
    expect(adapter).toHaveBeenCalledTimes(2);
    expectOnlyNwpsAsked(fakes);
    expectUnconfirmedDisclosure(result.content[0].text);
    expect(result).not.toHaveProperty('isError');
  });
});

// ---------------------------------------------------------------------------
// A Canada-arm deadline is not a failure: only the re-ask decides
// ---------------------------------------------------------------------------

describe('get_river_conditions — the Canada arm outlives its deadline, then the empty branch re-asks', () => {
  /**
   * The arm's lookup never settles; the empty branch's re-ask (the second call)
   * answers with `reask`. Fake timers, start → advance → await (G133).
   */
  async function runDeadlineCase(reask: () => Promise<string | null>) {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(FROZEN_NOW);
    const reverseCountry = vi
      .fn<() => Promise<string | null>>()
      .mockImplementationOnce(() => new Promise<string | null>(() => undefined))
      .mockImplementationOnce(reask);
    const fakes = buildFakes();
    fakes.nominatim = { reverseCountry } as unknown as NominatimService;

    const state = { settled: false };
    const pending = callRiverConditions({ ...TORONTO }, fakes).finally(() => {
      state.settled = true;
    });
    await vi.advanceTimersByTimeAsync(CANADA_ARM_LOOKUP_DEADLINE_MS - 1);
    expect(state.settled).toBe(false);
    expect(fakes.noaa.getNWPSGaugesInBoundingBox).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1 + MARGIN_MS);
    expect(state.settled).toBe(true);
    const result = await pending;

    expect(reverseCountry).toHaveBeenCalledTimes(2);
    expectOnlyNwpsAsked(fakes);
    expect(vi.getTimerCount()).toBe(0);
    return result;
  }

  it('the re-ask succeeds with us: today\'s in-coverage advice, not the disclosure', async () => {
    const result = await runDeadlineCase(async () => 'us');
    const text = result.content[0].text;

    expect(text).toContain(IN_COVERAGE_ADVICE + NWPS_FOOTER);
    expect(text).not.toContain(UNCONFIRMED_HEADLINE);
    expect(result).not.toHaveProperty('isError');
  });

  it('the re-ask rejects: the disclosure', async () => {
    const result = await runDeadlineCase(async () => {
      throw new Error('Nominatim unavailable');
    });

    expectUnconfirmedDisclosure(result.content[0].text);
    expect(result).not.toHaveProperty('isError');
  });
});

// ---------------------------------------------------------------------------
// Controls
// ---------------------------------------------------------------------------

describe('get_river_conditions — controls around the unconfirmed disclosure', () => {
  it('positive control: gauges returned at Memphis under a failed lookup render as today, no disclosure', async () => {
    const fakes = buildFakes([MEMPHIS_GAUGE]);
    const nominatim = rejectingNominatim();
    fakes.nominatim = nominatim.service;

    const result = await callRiverConditions({ ...MEMPHIS }, fakes);
    const text = result.content[0].text;

    expect(text).toContain('📊 **Found 1 river gauge**');
    expect(text).toContain('Mississippi River at Memphis');
    expect(text).not.toContain(UNCONFIRMED_HEADLINE);
    expect(text).not.toContain('could not be confirmed');
    // The lookup lives on the empty branch only.
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty('isError');
  });

  it('outside-box control: a failing lookup at Rotterdam, forced noaa, keeps the existing outside disclosure', async () => {
    const fakes = buildFakes();
    const nominatim = rejectingNominatim();
    fakes.nominatim = nominatim.service;

    const result = await callRiverConditions({ ...ROTTERDAM, source: 'noaa' }, fakes);
    const text = result.content[0].text;

    expect(text).toContain('United States and Puerto Rico only');
    expect(text).not.toContain(UNCONFIRMED_HEADLINE);
    expect(text).not.toContain('could not be confirmed');
    expect(result).not.toHaveProperty('isError');
  });

  it('known-country control: us at Memphis renders today\'s three lines verbatim', async () => {
    const fakes = buildFakes();
    const nominatim = makeNominatimFake(async () => 'us');
    fakes.nominatim = nominatim.service;

    const result = await callRiverConditions({ ...MEMPHIS }, fakes);

    expect(result.content[0].text).toBe(
      '# River Conditions Report\n\n' +
      '**Location:** 35.1500, -90.0500\n' +
      '**Search Radius:** 50 km (31.1 miles)\n\n' +
      IN_COVERAGE_ADVICE +
      NWPS_FOOTER
    );
    expect(result).not.toHaveProperty('isError');
  });

  for (const source of [undefined, 'noaa'] as const) {
    it(`a lookup that answered no country (open water, Lake Ontario), ${source ?? 'auto'}: today's in-coverage advice, no disclosure`, async () => {
      const fakes = buildFakes();
      const nominatim = makeNominatimFake(async () => null);
      fakes.nominatim = nominatim.service;

      const result = await callRiverConditions({ ...LAKE_ONTARIO, ...(source ? { source } : {}) }, fakes);
      const text = result.content[0].text;

      expect(nominatim.reverseCountry).toHaveBeenCalled();
      expectOnlyNwpsAsked(fakes);
      expect(text).toContain(IN_COVERAGE_ADVICE + NWPS_FOOTER);
      expect(text).not.toContain(UNCONFIRMED_HEADLINE);
      expect(text).not.toContain('could not be confirmed');
      expect(text).not.toContain('United States and Puerto Rico only');
      expect(result).not.toHaveProperty('isError');
    });
  }
});
