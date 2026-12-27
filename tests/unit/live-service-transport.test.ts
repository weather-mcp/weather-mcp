/**
 * Locks the transport classifiers in `tests/helpers/liveServiceTransport.ts` against the *real*
 * Open-Meteo, NOAA, ACIS, FIRMS, AviationWeather and RainViewer services. Each row drives the
 * service through `stubAdapter` on its private axios client (`floodClient` for the flood rows,
 * `forecastClient` for the current-conditions rows, `client` elsewhere), so the message under test
 * is the one the service actually throws, not a hand-typed copy.
 *
 * The private-client casts are not typechecked (G103), and a cast proves nothing at runtime. The
 * per-row exact-message assertion and the one-request assertion are the positive control that the
 * stub reached the real mapper (G70).
 */

import { describe, it, expect, vi } from 'vitest';
import type { AxiosInstance } from 'axios';
import axios, { AxiosError } from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NOAAService } from '../../src/services/noaa.js';
import { AcisService } from '../../src/services/acis.js';
import { FIRMSService } from '../../src/services/firms.js';
import { AviationWeatherService } from '../../src/services/aviationWeather.js';
import { RainViewerService } from '../../src/services/rainviewer.js';
import { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import { CpcOutlookService } from '../../src/services/cpcOutlook.js';
import { SwpcService } from '../../src/services/swpc.js';
import { SnotelService } from '../../src/services/snotel.js';
import { UsdmService } from '../../src/services/usdm.js';
import { CpcDroughtOutlookService } from '../../src/services/cpcDroughtOutlook.js';
import { SmokeForecastService } from '../../src/services/smokeForecast.js';
import { SpcService } from '../../src/services/spc.js';
import { FIRMS_PRODUCTS } from '../../src/utils/firmsProducts.js';
import { CONNECTION_FAILURE_CODES } from '../../src/utils/connectionFailure.js';
import { stubAdapter, type Answer } from '../helpers/stubAdapter.js';
import {
  isOpenMeteoTransportFailure,
  isNoaaTransportFailure,
  isAcisTransportFailure,
  isFirmsTransportFailure,
  isAviationWeatherTransportFailure,
  isRainViewerTransportFailure,
  isEnvironmentAgencyFloodTransportFailure,
  isCpcOutlookTransportFailure,
  isSwpcTransportFailure,
  isSnotelTransportFailure,
  isUsdmTransportFailure,
  isSpcTransportFailure,
  isSmokeTransportFailure,
  isDroughtOutlookTransportFailure,
  isDirectAxiosTransportFailure,
  fanOutFailureToThrow,
} from '../helpers/liveServiceTransport.js';

type Reply = Answer | { rejectWith: string } | { oversize: true };

interface Captured {
  error: unknown;
  requests: number;
}

function privateClient(svc: unknown, field = 'client'): AxiosInstance {
  return (svc as unknown as Record<string, AxiosInstance>)[field] as AxiosInstance;
}

async function drive(
  client: AxiosInstance,
  reply: Reply,
  call: () => Promise<unknown>,
): Promise<Captured> {
  let count = (): number => 0;
  if ('oversize' in reply) {
    count = installReply(client, reply);
  } else if ('rejectWith' in reply) {
    const value = reply.rejectWith;
    let calls = 0;
    client.defaults.adapter = () => {
      calls += 1;
      return Promise.reject(value);
    };
    count = () => calls;
  } else {
    const recorded = stubAdapter(client, reply);
    count = () => recorded.length;
  }
  const result = await call().then(
    () => ({ error: undefined, resolved: true }),
    (error: unknown) => ({ error, resolved: false }),
  );
  expect(result.resolved, 'the call must reject').toBe(false);
  return { error: result.error, requests: count() };
}

interface Row {
  label: string;
  reply: Reply;
  message: string;
  /** Pinned `userMessage`, for the services whose classifier reads it. */
  userMessage?: string;
  transport: boolean;
}

// ---- drivers (a fresh service per row) ----

const captureOpenMeteoFlood = (reply: Reply): Promise<Captured> => {
  const svc = new OpenMeteoService({ maxRetries: 0 });
  return drive(privateClient(svc, 'floodClient'), reply, () => svc.getRiverDischarge([51.5], [-0.12], 7));
};

const captureOpenMeteoCurrent = (reply: Reply): Promise<Captured> => {
  const svc = new OpenMeteoService({ maxRetries: 0 });
  return drive(privateClient(svc, 'forecastClient'), reply, () => svc.getCurrentConditions(-33.87, 151.21));
};

const captureNoaa = (reply: Reply): Promise<Captured> => {
  const svc = new NOAAService({ maxRetries: 0 });
  return drive(privateClient(svc), reply, () => svc.getPointData(47.6, -122.3));
};

const captureAcis = (reply: Reply): Promise<Captured> => {
  const svc = new AcisService();
  return drive(privateClient(svc), reply, () => svc.getDailyRecords('id', 'name', 1900));
};

const captureFirms = (reply: Reply): Promise<Captured> => {
  const svc = new FIRMSService();
  const product = FIRMS_PRODUCTS[0]!;
  return drive(privateClient(svc), reply, () => svc.getDetectionsByRegion('Europe', product));
};

const captureAviation = (reply: Reply): Promise<Captured> => {
  const svc = new AviationWeatherService({ maxRetries: 0 });
  return drive(privateClient(svc), reply, () =>
    svc.getMetarsInBoundingBox({ minLat: 46.5, minLon: -123.5, maxLat: 48.5, maxLon: -121.5 }),
  );
};

const captureRainViewer = (reply: Reply): Promise<Captured> => {
  const svc = new RainViewerService();
  return drive(privateClient(svc), reply, () => svc.getRadarData());
};

// ---- vocabularies ----

const OM_DOWN = 'Open-Meteo API is currently unavailable';
const OM_RATE = 'Rate limit exceeded for Open-Meteo';
const NOAA_DOWN = 'NOAA API is currently unavailable';
const NOAA_RATE = 'Rate limit exceeded for NOAA';

const OPENMETEO_ROWS: Row[] = [
  { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: OM_DOWN, transport: true },
  { label: 'ECONNREFUSED', reply: { code: 'ECONNREFUSED' }, message: OM_DOWN, transport: true },
  { label: '429', reply: { status: 429, data: {} }, message: OM_RATE, transport: true },
  { label: '500', reply: { status: 500, data: {} }, message: OM_DOWN, transport: true },
  { label: '503', reply: { status: 503, data: {} }, message: OM_DOWN, transport: true },
  { label: '404 (regression)', reply: { status: 404, data: {} }, message: 'Open-Meteo API error (404)', transport: false },
  { label: '403 (regression)', reply: { status: 403, data: '' }, message: 'Open-Meteo API error (403)', transport: false },
  { label: '301 (regression)', reply: { status: 301, data: '' }, message: 'Open-Meteo returned status 301', transport: false },
  { label: 'ETIMEDOUT', reply: { code: 'ETIMEDOUT' }, message: OM_DOWN, transport: true },
];

const OPENMETEO_400_MESSAGE_PREFIX = 'Invalid request parameters';

const NOAA_ROWS: Row[] = [
  { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: NOAA_DOWN, transport: true },
  { label: 'ECONNREFUSED', reply: { code: 'ECONNREFUSED' }, message: NOAA_DOWN, transport: true },
  { label: '429', reply: { status: 429, data: {} }, message: NOAA_RATE, transport: true },
  { label: '500', reply: { status: 500, data: {} }, message: NOAA_DOWN, transport: true },
  { label: '503', reply: { status: 503, data: {} }, message: NOAA_DOWN, transport: true },
  { label: '301 (regression)', reply: { status: 301, data: '' }, message: 'NOAA returned status 301', transport: false },
  { label: 'ETIMEDOUT', reply: { code: 'ETIMEDOUT' }, message: NOAA_DOWN, transport: true },
];

const ACIS_ROWS: Row[] = [
  { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: 'ACIS request timed out', transport: true },
  { label: 'ETIMEDOUT', reply: { code: 'ETIMEDOUT' }, message: 'ACIS request timed out', transport: true },
  { label: 'ECONNREFUSED', reply: { code: 'ECONNREFUSED' }, message: 'Unable to connect to ACIS API', transport: true },
  { label: '429', reply: { status: 429, data: {} }, message: 'ACIS API returned status 429', transport: true },
  { label: '500', reply: { status: 500, data: {} }, message: 'ACIS API returned status 500', transport: true },
  { label: '503', reply: { status: 503, data: {} }, message: 'ACIS API returned status 503', transport: true },
  { label: '404 (regression)', reply: { status: 404, data: {} }, message: 'ACIS API returned status 404', transport: false },
  { label: '403 (regression)', reply: { status: 403, data: '' }, message: 'ACIS API returned status 403', transport: false },
  { label: '301 (regression)', reply: { status: 301, data: '' }, message: 'ACIS API returned status 301', transport: false },
  { label: '200 malformed StnData', reply: { status: 200, data: {} }, message: 'Malformed ACIS StnData response', transport: false },
  { label: 'ECONNRESET', reply: { code: 'ECONNRESET' }, message: 'Unable to connect to ACIS API', transport: true },
  { label: '500 with body message', reply: { status: 500, data: { message: 'backend down' } }, message: 'ACIS API returned status 500', transport: true },
];

const FIRMS_ROWS: Row[] = [
  { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: 'FIRMS service request timed out. The service may be temporarily unavailable.', transport: true },
  { label: 'ETIMEDOUT (no response)', reply: { code: 'ETIMEDOUT' }, message: 'Failed to reach FIRMS service. Please check your network connection.', transport: true },
  { label: 'ECONNREFUSED (no response)', reply: { code: 'ECONNREFUSED' }, message: 'Failed to reach FIRMS service. Please check your network connection.', transport: true },
  { label: '503', reply: { status: 503, data: '' }, message: 'FIRMS service is temporarily unavailable. Please try again later.', transport: true },
  { label: '429', reply: { status: 429, data: '' }, message: 'FIRMS service rate limit reached. Please try again later.', transport: true },
  { label: '500', reply: { status: 500, data: '' }, message: 'FIRMS service is temporarily unavailable. Please try again later.', transport: true },
  { label: '502', reply: { status: 502, data: '' }, message: 'FIRMS service is temporarily unavailable. Please try again later.', transport: true },
  { label: '600 (regression)', reply: { status: 600, data: '' }, message: 'FIRMS service returned an error response.', transport: false },
  { label: '403 (regression)', reply: { status: 403, data: '' }, message: 'FIRMS service returned an error response.', transport: false },
  { label: '301 (regression)', reply: { status: 301, data: '' }, message: 'FIRMS service returned an error response.', transport: false },
  { label: '404 (regression)', reply: { status: 404, data: '' }, message: 'FIRMS regional data file not found.', transport: false },
  { label: '200 empty body', reply: { status: 200, data: '' }, message: 'FIRMS returned an unexpected response.', transport: false },
];

const AW_DOWN = 'AviationWeather API is currently unavailable';
const AW_UNKNOWN = 'Unknown error occurred while contacting AviationWeather API';

const AVIATION_ROWS: Row[] = [
  { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: AW_DOWN, userMessage: 'AviationWeather API request timed out', transport: true },
  { label: 'ETIMEDOUT', reply: { code: 'ETIMEDOUT' }, message: AW_DOWN, userMessage: 'AviationWeather API request timed out', transport: true },
  { label: 'ECONNREFUSED', reply: { code: 'ECONNREFUSED' }, message: AW_DOWN, userMessage: 'Unable to connect to AviationWeather API', transport: true },
  { label: 'ECONNRESET', reply: { code: 'ECONNRESET' }, message: AW_DOWN, userMessage: 'connect ECONNRESET', transport: true },
  { label: '502 with an HTML body', reply: { status: 502, data: '<html><body>Bad Gateway</body></html>' }, message: AW_DOWN, userMessage: 'AviationWeather API returned status 502', transport: true },
  { label: '503 with an HTML body', reply: { status: 503, data: '<html><body>Unavailable</body></html>' }, message: AW_DOWN, userMessage: 'AviationWeather API returned status 503', transport: true },
  { label: '429', reply: { status: 429, data: '' }, message: 'AviationWeather API request failed with status 429', transport: true },
  // 500 maps to a non-transient ApiError (TRANSIENT_STATUSES = {502,503,504}), so it is a regression here.
  { label: '500 (non-transient ApiError)', reply: { status: 500, data: '' }, message: 'AviationWeather API request failed with status 500', transport: false },
  { label: '404 (regression)', reply: { status: 404, data: '' }, message: 'AviationWeather API request failed with status 404', transport: false },
  { label: '403 (regression)', reply: { status: 403, data: {} }, message: 'AviationWeather API request failed with status 403', transport: false },
  { label: '400 (regression)', reply: { status: 400, data: '' }, message: 'AviationWeather API request failed with status 400', transport: false },
  { label: '301 (regression)', reply: { status: 301, data: '' }, message: 'AviationWeather API returned status 301', transport: false },
  { label: 'unknown (non-error rejection)', reply: { rejectWith: 'not an error' }, message: AW_DOWN, userMessage: AW_UNKNOWN, transport: false },
];

const RV_DOWN = 'RainViewer API is currently unavailable';
const RV = 'Failed to fetch radar data: ';

const RAINVIEWER_ROWS: Row[] = [
  { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: RV_DOWN, userMessage: `${RV}the request timed out`, transport: true },
  { label: 'ECONNREFUSED', reply: { code: 'ECONNREFUSED' }, message: RV_DOWN, userMessage: `${RV}unable to connect to RainViewer`, transport: true },
  { label: '429', reply: { status: 429, data: '' }, message: RV_DOWN, userMessage: `${RV}RainViewer returned HTTP 429`, transport: true },
  { label: '500', reply: { status: 500, data: '' }, message: RV_DOWN, userMessage: `${RV}RainViewer returned HTTP 500`, transport: true },
  { label: '503', reply: { status: 503, data: '' }, message: RV_DOWN, userMessage: `${RV}RainViewer returned HTTP 503`, transport: true },
  { label: '404 (regression)', reply: { status: 404, data: '' }, message: RV_DOWN, userMessage: `${RV}RainViewer returned HTTP 404`, transport: false },
  { label: '403 (regression)', reply: { status: 403, data: {} }, message: RV_DOWN, userMessage: `${RV}RainViewer returned HTTP 403`, transport: false },
  { label: '301 (regression)', reply: { status: 301, data: '' }, message: RV_DOWN, userMessage: `${RV}RainViewer returned HTTP 301`, transport: false },
  { label: '200 empty body', reply: { status: 200, data: '' }, message: RV_DOWN, userMessage: 'Invalid response format from RainViewer API', transport: false },
  { label: '200 wrong envelope', reply: { status: 200, data: {} }, message: RV_DOWN, userMessage: 'Invalid response format from RainViewer API', transport: false },
];

function userMessageOf(err: unknown): unknown {
  return (err as { userMessage?: unknown }).userMessage;
}

async function checkRow(
  capture: (reply: Reply) => Promise<Captured>,
  classify: (err: unknown) => boolean,
  row: Row,
): Promise<void> {
  const { error, requests } = await capture(row.reply);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe(row.message);
  if (row.userMessage !== undefined) {
    expect(userMessageOf(error)).toBe(row.userMessage);
  }
  expect(requests).toBe(1);
  expect(classify(error)).toBe(row.transport);
}

describe('Open-Meteo transport classifier (real service, stubbed adapter)', () => {
  it.each(OPENMETEO_ROWS)('flood client: $label', async (row) => {
    await checkRow(captureOpenMeteoFlood, isOpenMeteoTransportFailure, row);
  });

  it.each(OPENMETEO_ROWS)(
    'forecast client: $label',
    async (row) => {
      await checkRow(captureOpenMeteoCurrent, isOpenMeteoTransportFailure, row);
    },
  );

  it('forecast client: 400 is a regression', async () => {
    const { error, requests } = await captureOpenMeteoCurrent({ status: 400, data: {} });
    expect((error as Error).message.startsWith(OPENMETEO_400_MESSAGE_PREFIX)).toBe(true);
    expect(requests).toBe(1);
    expect(isOpenMeteoTransportFailure(error)).toBe(false);
  });

  it('forecast client: 200 without current data is a shape regression', async () => {
    const { error, requests } = await captureOpenMeteoCurrent({ status: 200, data: {} });
    expect((error as Error).message).toBe(
      'No current conditions data available for the specified location',
    );
    expect(requests).toBe(1);
    expect(isOpenMeteoTransportFailure(error)).toBe(false);
  });
});

describe('NOAA transport classifier (real service, stubbed adapter)', () => {
  it.each(NOAA_ROWS)('$label', async (row) => {
    await checkRow(captureNoaa, isNoaaTransportFailure, row);
  });

  it.each([404, 403])('%i is a regression', async (status) => {
    const { error, requests } = await captureNoaa({ status, data: {} });
    expect(error).toBeInstanceOf(Error);
    expect(requests).toBe(1);
    expect(isNoaaTransportFailure(error)).toBe(false);
  });
});

describe('ACIS transport classifier (real service, stubbed adapter)', () => {
  it.each(ACIS_ROWS)('$label', async (row) => {
    await checkRow(captureAcis, isAcisTransportFailure, row);
  });
});

describe('FIRMS transport classifier (real service, stubbed adapter)', () => {
  it.each(FIRMS_ROWS)('$label', async (row) => {
    await checkRow(captureFirms, isFirmsTransportFailure, row);
  });
});

describe('AviationWeather transport classifier (real service, stubbed adapter)', () => {
  it.each(AVIATION_ROWS)('$label', async (row) => {
    await checkRow(captureAviation, isAviationWeatherTransportFailure, row);
  });
});

describe('RainViewer transport classifier (real service, stubbed adapter)', () => {
  it.each(RAINVIEWER_ROWS)('$label', async (row) => {
    await checkRow(captureRainViewer, isRainViewerTransportFailure, row);
  });
});

describe('RainViewer rethrows a non-Error rejection unchanged', () => {
  it('the raw value reaches the caller and is refused', async () => {
    const { error, requests } = await captureRainViewer({ rejectWith: 'not an error' });
    expect(error).toBe('not an error');
    expect(requests).toBe(1);
    expect(isRainViewerTransportFailure(error)).toBe(false);
  });
});

// ---- six more services: EA flood warnings, CPC outlooks, SWPC, SNOTEL, USDM, SPC ----
//
// Same seam and same controls as above: the real service, `stubAdapter` (or a non-Error
// rejection) on its private client, a fresh service per row so no cache answers, the exact
// message and the request count asserted before the classifier is read (G70, G103).
//
// 429 is a skip on purpose, in every classifier below: a throttle is "could not be reached"
// (G9), as it already is for NOAA, Open-Meteo, ACIS, FIRMS, AviationWeather and RainViewer.
// The contract 4xx (403, 404) is a regression.

/** Install a stub (or a non-Error rejection) on `client`; returns the request counter. */
function installReply(client: AxiosInstance, reply: Reply): () => number {
  if ('oversize' in reply) {
    // The body-size cap axios raises; the pattern of upstream-bounds-feeds.test.ts.
    let calls = 0;
    client.defaults.adapter = (config) => {
      calls += 1;
      return Promise.reject(
        new AxiosError('maxContentLength size of 4194304 exceeded', AxiosError.ERR_BAD_RESPONSE, config),
      );
    };
    return () => calls;
  }
  if ('rejectWith' in reply) {
    const value = reply.rejectWith;
    let calls = 0;
    client.defaults.adapter = () => {
      calls += 1;
      return Promise.reject(value);
    };
    return () => calls;
  }
  const recorded = stubAdapter(client, reply);
  return () => recorded.length;
}

async function checkCountedRow(
  capture: (reply: Reply) => Promise<Captured>,
  classify: (err: unknown) => boolean,
  row: Row,
  requests: number,
): Promise<void> {
  const captured = await capture(row.reply);
  expect(captured.error).toBeInstanceOf(Error);
  expect((captured.error as Error).message).toBe(row.message);
  expect(captured.requests).toBe(requests);
  expect(classify(captured.error)).toBe(row.transport);
}

const captureEaFloods = (reply: Reply): Promise<Captured> => {
  const svc = new EnvironmentAgencyService();
  return drive(privateClient(svc), reply, () => svc.getFloodWarnings(51.5074, -0.1278));
};

/**
 * `getOutlook` resolves: four layer results, each `{ layer }` or `{ error }`. Every layer must
 * fail here, and the first one's error is the one under test. One request per layer.
 */
const captureCpcOutlook = async (reply: Reply): Promise<Captured> => {
  const svc = new CpcOutlookService();
  const count = installReply(privateClient(svc), reply);
  const results = await svc.getOutlook(39.1, -94.58);
  expect(results).toHaveLength(4);
  expect(results.every((r) => 'error' in r), 'every layer must fail').toBe(true);
  const first = results[0]!;
  return { error: 'error' in first ? first.error : undefined, requests: count() };
};

const CPC_OUTLOOK_REQUESTS = 4;

const captureSwpc =
  (call: (svc: SwpcService) => Promise<unknown>) =>
  (reply: Reply): Promise<Captured> => {
    const svc = new SwpcService();
    return drive(privateClient(svc), reply, () => call(svc));
  };

const captureSwpcKp = captureSwpc((svc) => svc.getKpRows());
const captureSwpcAurora = captureSwpc((svc) => svc.getAuroraGrid());
const captureSwpcScales = captureSwpc((svc) => svc.getScales());
const captureSwpcAlerts = captureSwpc((svc) => svc.getAlerts());

const captureSnotelSite = (reply: Reply): Promise<Captured> => {
  const svc = new SnotelService();
  return drive(privateClient(svc), reply, () => svc.getSiteData('415:CO:SNTL'));
};

const captureSnotelStations = (reply: Reply): Promise<Captured> => {
  const svc = new SnotelService();
  return drive(privateClient(svc), reply, () => svc.getStations());
};

const USDM_NOW_MS = Date.UTC(2026, 0, 15, 12);

const captureUsdmRows = (reply: Reply): Promise<Captured> => {
  const svc = new UsdmService();
  return drive(privateClient(svc, 'usdmClient'), reply, () => svc.getCountyRows('17031', USDM_NOW_MS));
};

const captureCensusCounty = (reply: Reply): Promise<Captured> => {
  const svc = new UsdmService();
  return drive(privateClient(svc, 'censusClient'), reply, () => svc.getCountyFips(41.8781, -87.6298));
};

const captureSpcOutlook = (reply: Reply): Promise<Captured> => {
  const svc = new SpcService();
  return drive(privateClient(svc), reply, () => svc.getDayOutlook(1));
};

const captureSpcReports = (reply: Reply): Promise<Captured> => {
  const svc = new SpcService();
  return drive(privateClient(svc), reply, () => svc.getStormReports('2025-04-02'));
};

/** The shared reader keeps its client to itself, so it is taken from the call that makes it. */
const captureSmoke = (reply: Reply): Promise<Captured> => {
  const create = vi.spyOn(axios, 'create');
  const svc = new SmokeForecastService();
  const client = create.mock.results[0]?.value as AxiosInstance;
  create.mockRestore();
  return drive(client, reply, () => svc.getForecast(39.74, -104.99, 'conus'));
};

/** One read of the drought outlooks. The monthly client is made first, the seasonal one second. */
const captureDrought = (map: 'monthly' | 'seasonal', reply: Reply): Promise<Captured> => {
  const create = vi.spyOn(axios, 'create');
  const svc = new CpcDroughtOutlookService();
  const client = create.mock.results[map === 'monthly' ? 0 : 1]?.value as AxiosInstance;
  create.mockRestore();
  return drive(client, reply, () => (map === 'monthly' ? svc.getMonthly(39.74, -104.99) : svc.getSeasonal(39.74, -104.99)));
};

const NOT_AN_ERROR: Reply = { rejectWith: 'not an error' };

const EA = 'Environment Agency flood-monitoring';
const EA_UNKNOWN = `Unknown error occurred while contacting the ${EA} API`;

const SMOKE = 'NWS smoke forecast';
const SMOKE_UNKNOWN = `Unknown error occurred while contacting the ${SMOKE} service`;

const SMOKE_ROWS: Row[] = [
  { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: `${SMOKE} request timed out`, transport: true },
  { label: 'ETIMEDOUT', reply: { code: 'ETIMEDOUT' }, message: `${SMOKE} request timed out`, transport: true },
  { label: 'ECONNREFUSED', reply: { code: 'ECONNREFUSED' }, message: `Unable to connect to the ${SMOKE} service`, transport: true },
  { label: 'ECONNRESET', reply: { code: 'ECONNRESET' }, message: `Unable to connect to the ${SMOKE} service`, transport: true },
  { label: '429', reply: { status: 429, data: {} }, message: `${SMOKE} rate limit exceeded`, transport: true },
  { label: '500', reply: { status: 500, data: {} }, message: `${SMOKE} server error (status 500)`, transport: true },
  { label: '503', reply: { status: 503, data: {} }, message: `${SMOKE} server error (status 503)`, transport: true },
  { label: '404 (regression)', reply: { status: 404, data: {} }, message: `${SMOKE} returned status 404`, transport: false },
  { label: '301 (regression)', reply: { status: 301, data: '' }, message: `${SMOKE} returned status 301`, transport: false },
  { label: '200 error body', reply: { status: 200, data: { error: { code: 400 } } }, message: `${SMOKE} returned an unusable response`, transport: false },
  { label: 'oversize body', reply: { oversize: true }, message: `${SMOKE} response too large`, transport: false },
  { label: 'ERR_BAD_OPTION (catch-all)', reply: { code: 'ERR_BAD_OPTION' }, message: SMOKE_UNKNOWN, transport: false },
  { label: 'non-Error rejection (catch-all)', reply: NOT_AN_ERROR, message: SMOKE_UNKNOWN, transport: false },
];

const droughtRows = (map: 'monthly' | 'seasonal'): Row[] => {
  const label = `NOAA ${map} drought outlook`;
  return [
    { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: `${label} request timed out`, transport: true },
    { label: 'ETIMEDOUT', reply: { code: 'ETIMEDOUT' }, message: `${label} request timed out`, transport: true },
    { label: 'ECONNREFUSED', reply: { code: 'ECONNREFUSED' }, message: `Unable to connect to the ${label} service`, transport: true },
    { label: 'ECONNRESET', reply: { code: 'ECONNRESET' }, message: `Unable to connect to the ${label} service`, transport: true },
    { label: '429', reply: { status: 429, data: {} }, message: `${label} rate limit exceeded`, transport: true },
    { label: '500', reply: { status: 500, data: {} }, message: `${label} server error (status 500)`, transport: true },
    { label: '503', reply: { status: 503, data: {} }, message: `${label} server error (status 503)`, transport: true },
    { label: '404 (regression)', reply: { status: 404, data: {} }, message: `${label} returned status 404`, transport: false },
    { label: '301 (regression)', reply: { status: 301, data: '' }, message: `${label} returned status 301`, transport: false },
    { label: '200 error body', reply: { status: 200, data: { error: { code: 400 } } }, message: `${label} returned an unusable response`, transport: false },
    { label: 'oversize body', reply: { oversize: true }, message: `${label} response too large`, transport: false },
    { label: 'ERR_BAD_OPTION (catch-all)', reply: { code: 'ERR_BAD_OPTION' }, message: `Unknown error occurred while contacting the ${label} service`, transport: false },
    { label: 'non-Error rejection (catch-all)', reply: NOT_AN_ERROR, message: `Unknown error occurred while contacting the ${label} service`, transport: false },
  ];
};

const EA_FLOOD_ROWS: Row[] = [
  { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: `${EA} request timed out`, transport: true },
  { label: 'ETIMEDOUT', reply: { code: 'ETIMEDOUT' }, message: `${EA} request timed out`, transport: true },
  { label: 'ENOTFOUND', reply: { code: 'ENOTFOUND' }, message: `Unable to connect to the ${EA} API`, transport: true },
  { label: 'ECONNREFUSED', reply: { code: 'ECONNREFUSED' }, message: `Unable to connect to the ${EA} API`, transport: true },
  // EA reads the shared connection set, isConnectionFailureCode (G138).
  { label: 'ECONNRESET', reply: { code: 'ECONNRESET' }, message: `Unable to connect to the ${EA} API`, transport: true },
  { label: 'EAI_AGAIN', reply: { code: 'EAI_AGAIN' }, message: `Unable to connect to the ${EA} API`, transport: true },
  { label: 'EPIPE', reply: { code: 'EPIPE' }, message: `Unable to connect to the ${EA} API`, transport: true },
  { label: 'ENETUNREACH', reply: { code: 'ENETUNREACH' }, message: `Unable to connect to the ${EA} API`, transport: true },
  { label: 'EHOSTUNREACH', reply: { code: 'EHOSTUNREACH' }, message: `Unable to connect to the ${EA} API`, transport: true },
  { label: '429', reply: { status: 429, data: {} }, message: `${EA} rate limit exceeded`, transport: true },
  { label: '500', reply: { status: 500, data: {} }, message: `${EA} server error (status 500)`, transport: true },
  { label: '503', reply: { status: 503, data: {} }, message: `${EA} server error (status 503)`, transport: true },
  { label: '403 (regression)', reply: { status: 403, data: {} }, message: `${EA} returned status 403`, transport: false },
  { label: '404 (regression)', reply: { status: 404, data: {} }, message: `${EA} returned status 404`, transport: false },
  { label: '301 (regression)', reply: { status: 301, data: '' }, message: `${EA} returned status 301`, transport: false },
  { label: 'ERR_BAD_OPTION (catch-all)', reply: { code: 'ERR_BAD_OPTION' }, message: EA_UNKNOWN, transport: false },
  { label: 'non-Error rejection (catch-all)', reply: NOT_AN_ERROR, message: EA_UNKNOWN, transport: false },
];

interface GarnishTexts {
  timeout: string;
  connect: string;
  /** The `<prefix>` of `<prefix> returned status N`, `<prefix> redirected` and the catch-all. */
  prefix: string;
  /** False where a 404 is answered before the mapper (SPC storm reports: not-published). */
  has404Row: boolean;
}

/** The shared row table of the garnish mappers that T1 gave a status text and a catch-all. */
function garnishRows(t: GarnishTexts): Row[] {
  const status = (n: number): string => `${t.prefix} returned status ${n}`;
  const unexpected = `${t.prefix} request failed unexpectedly`;
  const rows: Row[] = [
    { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: t.timeout, transport: true },
    { label: 'ETIMEDOUT', reply: { code: 'ETIMEDOUT' }, message: t.timeout, transport: true },
    { label: 'ECONNREFUSED', reply: { code: 'ECONNREFUSED' }, message: t.connect, transport: true },
    { label: 'ECONNRESET', reply: { code: 'ECONNRESET' }, message: t.connect, transport: true },
    { label: '429', reply: { status: 429, data: '' }, message: status(429), transport: true },
    { label: '500', reply: { status: 500, data: '' }, message: status(500), transport: true },
    { label: '503', reply: { status: 503, data: '' }, message: status(503), transport: true },
    { label: '403 (regression)', reply: { status: 403, data: '' }, message: status(403), transport: false },
  ];
  if (t.has404Row) {
    rows.push({ label: '404 (regression)', reply: { status: 404, data: '' }, message: status(404), transport: false });
  }
  rows.push(
    { label: '301 (regression)', reply: { status: 301, data: '' }, message: `${t.prefix} redirected`, transport: false },
    { label: 'ERR_BAD_OPTION (catch-all)', reply: { code: 'ERR_BAD_OPTION' }, message: unexpected, transport: false },
    { label: 'non-Error rejection (catch-all)', reply: NOT_AN_ERROR, message: unexpected, transport: false },
  );
  return rows;
}

const CPC_OUTLOOK_ROWS = garnishRows({
  timeout: 'CPC outlook request timed out',
  connect: 'Unable to connect to the CPC outlook service',
  prefix: 'CPC outlook',
  has404Row: true,
});

const SNOTEL_ROWS = garnishRows({
  timeout: 'SNOTEL request timed out',
  connect: 'Unable to connect to SNOTEL',
  prefix: 'SNOTEL',
  has404Row: true,
});

const USDM_ROWS = garnishRows({
  timeout: 'US Drought Monitor request timed out',
  connect: 'Unable to connect to US Drought Monitor',
  prefix: 'US Drought Monitor',
  has404Row: true,
});

const CENSUS_ROWS = garnishRows({
  timeout: 'Census county lookup request timed out',
  connect: 'Unable to connect to Census county lookup',
  prefix: 'Census county lookup',
  has404Row: true,
});

const SPC_OUTLOOK_ROWS = garnishRows({
  timeout: 'SPC outlook request timed out',
  connect: 'Unable to connect to the SPC',
  prefix: 'SPC outlook',
  has404Row: true,
});

// A 404 on a report day is not-published, answered before the mapper; 403 is the 4xx row.
const SPC_REPORTS_ROWS = garnishRows({
  timeout: 'SPC storm reports request timed out',
  connect: 'Unable to connect to the SPC',
  prefix: 'SPC storm reports',
  has404Row: false,
});

// SWPC splits 429 and 5xx into fixed texts of its own, so its rows are written out.
const SWPC_KP_ROWS: Row[] = [
  { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: 'SWPC Kp index request timed out', transport: true },
  { label: 'ETIMEDOUT', reply: { code: 'ETIMEDOUT' }, message: 'SWPC Kp index request timed out', transport: true },
  { label: 'ECONNREFUSED', reply: { code: 'ECONNREFUSED' }, message: 'Unable to connect to SWPC', transport: true },
  { label: 'ECONNRESET', reply: { code: 'ECONNRESET' }, message: 'Unable to connect to SWPC', transport: true },
  { label: '429', reply: { status: 429, data: '' }, message: 'SWPC rate limit reached', transport: true },
  { label: '500', reply: { status: 500, data: '' }, message: 'SWPC Kp index unavailable (server error)', transport: true },
  { label: '503', reply: { status: 503, data: '' }, message: 'SWPC Kp index unavailable (server error)', transport: true },
  { label: '403 (regression)', reply: { status: 403, data: '' }, message: 'SWPC Kp index returned status 403', transport: false },
  { label: '404 (regression)', reply: { status: 404, data: '' }, message: 'SWPC Kp index returned status 404', transport: false },
  { label: '301 (regression)', reply: { status: 301, data: '' }, message: 'SWPC Kp index redirected', transport: false },
  { label: 'ERR_BAD_OPTION (catch-all)', reply: { code: 'ERR_BAD_OPTION' }, message: 'SWPC Kp index request failed unexpectedly', transport: false },
  { label: 'non-Error rejection (catch-all)', reply: NOT_AN_ERROR, message: 'SWPC Kp index request failed unexpectedly', transport: false },
];

/** Timeout and 503 per remaining product, so every product's texts are pinned. */
const SWPC_PRODUCT_ROWS: Array<[string, (reply: Reply) => Promise<Captured>, Row]> = [
  ['aurora grid', captureSwpcAurora, { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: 'SWPC aurora grid request timed out', transport: true }],
  ['aurora grid', captureSwpcAurora, { label: '503', reply: { status: 503, data: '' }, message: 'SWPC aurora grid unavailable (server error)', transport: true }],
  ['scales', captureSwpcScales, { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: 'SWPC space weather scales request timed out', transport: true }],
  ['scales', captureSwpcScales, { label: '503', reply: { status: 503, data: '' }, message: 'SWPC space weather scales unavailable (server error)', transport: true }],
  ['alerts', captureSwpcAlerts, { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: 'SWPC watches and warnings request timed out', transport: true }],
  ['alerts', captureSwpcAlerts, { label: '503', reply: { status: 503, data: '' }, message: 'SWPC watches and warnings unavailable (server error)', transport: true }],
];

// ---- 200 malformed body and oversize body: regressions in every section (design D9) ----
// Appended, so no pre-existing row moves. A malformed body is what the parser refuses;
// `data: null` is not used (axios delivers '' for an empty body, G111).

const OVERSIZE: Reply = { oversize: true };
const MALFORMED: Reply = { status: 200, data: 'not json' };

const row200 = (message: string, reply: Reply = MALFORMED): Row => ({ label: '200 malformed body', reply, message, transport: false });
const rowBig = (message: string): Row => ({ label: 'oversize body', reply: OVERSIZE, message, transport: false });

const EA_BODY_ROWS: Row[] = [
  row200('Environment Agency flood warnings response is not usable'),
  rowBig('Environment Agency flood-monitoring response too large'),
];
const CPC_BODY_ROWS: Row[] = [
  row200('Malformed CPC outlook response'),
  rowBig('CPC outlook response too large'),
];
const SWPC_KP_BODY_ROWS: Row[] = [
  row200('SWPC Kp index is not usable'),
  rowBig('SWPC Kp index response too large'),
];
const SNOTEL_SITE_BODY_ROWS: Row[] = [
  row200('SNOTEL data is not usable'),
  rowBig('SNOTEL response too large'),
];
const SNOTEL_STATIONS_BODY_ROWS: Row[] = [
  row200('SNOTEL station list is not usable'),
  rowBig('SNOTEL response too large'),
];
const USDM_BODY_ROWS: Row[] = [
  row200('US Drought Monitor answer was not JSON'),
  rowBig('US Drought Monitor response too large'),
];
const CENSUS_BODY_ROWS: Row[] = [
  row200('Census county lookup answer was not JSON'),
  rowBig('Census county lookup response too large'),
];
const SPC_OUTLOOK_BODY_ROWS: Row[] = [
  row200('SPC outlook is not a JSON object'),
  rowBig('SPC outlook response too large'),
];
const SPC_REPORTS_BODY_ROWS: Row[] = [
  row200('SPC storm reports file has an unexpected shape'),
  rowBig('SPC storm reports response too large'),
];

describe('Environment Agency flood warnings transport classifier (real service, stubbed adapter)', () => {
  it.each(EA_FLOOD_ROWS)('$label', async (row) => {
    await checkRow(captureEaFloods, isEnvironmentAgencyFloodTransportFailure, row);
  });

  it.each(EA_BODY_ROWS)('$label', async (row) => {
    await checkRow(captureEaFloods, isEnvironmentAgencyFloodTransportFailure, row);
  });
});

describe('CPC outlook transport classifier (real service, stubbed adapter)', () => {
  it.each(CPC_OUTLOOK_ROWS)('$label', async (row) => {
    await checkCountedRow(captureCpcOutlook, isCpcOutlookTransportFailure, row, CPC_OUTLOOK_REQUESTS);
  });

  it.each(CPC_BODY_ROWS)('$label', async (row) => {
    await checkCountedRow(captureCpcOutlook, isCpcOutlookTransportFailure, row, CPC_OUTLOOK_REQUESTS);
  });
});

describe('SWPC transport classifier (real service, stubbed adapter)', () => {
  it.each(SWPC_KP_ROWS)('Kp index: $label', async (row) => {
    await checkRow(captureSwpcKp, isSwpcTransportFailure, row);
  });

  it.each(SWPC_KP_BODY_ROWS)('Kp index: $label', async (row) => {
    await checkRow(captureSwpcKp, isSwpcTransportFailure, row);
  });

  it.each(SWPC_PRODUCT_ROWS)('%s: %#', async (_product, capture, row) => {
    await checkRow(capture, isSwpcTransportFailure, row);
  });
});

describe('SNOTEL transport classifier (real service, stubbed adapter)', () => {
  it.each(SNOTEL_ROWS)('site data: $label', async (row) => {
    await checkRow(captureSnotelSite, isSnotelTransportFailure, row);
  });

  it.each(SNOTEL_ROWS)('station list: $label', async (row) => {
    await checkRow(captureSnotelStations, isSnotelTransportFailure, row);
  });

  it.each(SNOTEL_SITE_BODY_ROWS)('site data: $label', async (row) => {
    await checkRow(captureSnotelSite, isSnotelTransportFailure, row);
  });

  it.each(SNOTEL_STATIONS_BODY_ROWS)('station list: $label', async (row) => {
    await checkRow(captureSnotelStations, isSnotelTransportFailure, row);
  });
});

describe('USDM transport classifier (real service, stubbed adapter)', () => {
  it.each(USDM_ROWS)('county rows: $label', async (row) => {
    await checkRow(captureUsdmRows, isUsdmTransportFailure, row);
  });

  it.each(CENSUS_ROWS)('Census county lookup: $label', async (row) => {
    await checkRow(captureCensusCounty, isUsdmTransportFailure, row);
  });

  it.each(USDM_BODY_ROWS)('county rows: $label', async (row) => {
    await checkRow(captureUsdmRows, isUsdmTransportFailure, row);
  });

  it.each(CENSUS_BODY_ROWS)('Census county lookup: $label', async (row) => {
    await checkRow(captureCensusCounty, isUsdmTransportFailure, row);
  });
});

describe('SPC transport classifier (real service, stubbed adapter)', () => {
  it.each(SPC_OUTLOOK_ROWS)('day outlook: $label', async (row) => {
    await checkRow(captureSpcOutlook, isSpcTransportFailure, row);
  });

  it.each(SPC_REPORTS_ROWS)('storm reports: $label', async (row) => {
    await checkRow(captureSpcReports, isSpcTransportFailure, row);
  });

  it.each(SPC_OUTLOOK_BODY_ROWS)('day outlook: $label', async (row) => {
    await checkRow(captureSpcOutlook, isSpcTransportFailure, row);
  });

  it.each(SPC_REPORTS_BODY_ROWS)('storm reports: $label', async (row) => {
    await checkRow(captureSpcReports, isSpcTransportFailure, row);
  });
});

describe('NWS smoke forecast transport classifier (real service, stubbed adapter)', () => {
  it.each(SMOKE_ROWS)('$label', async (row) => {
    await checkRow(captureSmoke, isSmokeTransportFailure, row);
  });
});

describe.each(['monthly', 'seasonal'] as const)('isDroughtOutlookTransportFailure, the %s map', (map) => {
  it.each(droughtRows(map))('$label', async (row) => {
    await checkRow((reply) => captureDrought(map, reply), isDroughtOutlookTransportFailure, row);
  });
});

// ---- the direct-axios classifier (a test's own request, no service mapper) ----

/** A real axios error from a real instance, through axios's own `settle` (G70). */
async function directAxiosError(reply: Answer): Promise<unknown> {
  const client = axios.create({ maxRedirects: 0 });
  const recorded = stubAdapter(client, reply);
  const error = await client.get('https://example.invalid/x').then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(recorded).toHaveLength(1);
  expect(error).toBeInstanceOf(AxiosError);
  return error;
}

const DIRECT_TIMEOUT_CODES = ['ECONNABORTED', 'ETIMEDOUT', 'ERR_CANCELED'];

describe('direct-axios transport classifier', () => {
  it.each([...DIRECT_TIMEOUT_CODES, ...CONNECTION_FAILURE_CODES])('code %s is transport', async (code) => {
    const error = await directAxiosError({ code });
    expect((error as AxiosError).code).toBe(code);
    expect(isDirectAxiosTransportFailure(error)).toBe(true);
  });

  it('covers every code in CONNECTION_FAILURE_CODES (G138: the copy must not drift)', () => {
    expect(CONNECTION_FAILURE_CODES.size).toBeGreaterThan(0);
    for (const code of CONNECTION_FAILURE_CODES) {
      expect(isDirectAxiosTransportFailure(new AxiosError('x', code)), code).toBe(true);
    }
  });

  it('ERR_BAD_OPTION is a regression', async () => {
    const error = await directAxiosError({ code: 'ERR_BAD_OPTION' });
    expect(isDirectAxiosTransportFailure(error)).toBe(false);
  });

  it('an axios error with no code is a regression', () => {
    const error = new AxiosError('no code');
    expect(error.code).toBeUndefined();
    expect(isDirectAxiosTransportFailure(error)).toBe(false);
  });

  it.each([
    ['a plain Error with a transport code', Object.assign(new Error('connect ECONNRESET'), { code: 'ECONNRESET' })],
    ['a plain object with isAxiosError and a code', { isAxiosError: 'true', code: 'ECONNRESET' }],
    ['a bare string', 'ECONNRESET'],
    ['undefined', undefined],
    ['null', null],
  ])('a non-axios value is refused: %s', (_label, value) => {
    expect(isDirectAxiosTransportFailure(value)).toBe(false);
  });

  it.each([429, 500, 503])('response %i is transport', async (status) => {
    const error = await directAxiosError({ status, data: '' });
    expect((error as AxiosError).response?.status).toBe(status);
    expect(isDirectAxiosTransportFailure(error)).toBe(true);
  });

  it.each([301, 400, 403, 404, 499, 600])('response %i is a regression', async (status) => {
    const error = await directAxiosError({ status, data: '' });
    expect((error as AxiosError).response?.status).toBe(status);
    expect(isDirectAxiosTransportFailure(error)).toBe(false);
  });

  it('a response wins over a transport code: 400 with ECONNRESET is a regression', async () => {
    const answered = (await directAxiosError({ status: 400, data: '' })) as AxiosError;
    const mixed = new AxiosError('mixed', 'ECONNRESET', answered.config, answered.request, answered.response);
    expect(mixed.response?.status).toBe(400);
    expect(mixed.code).toBe('ECONNRESET');
    expect(isDirectAxiosTransportFailure(mixed)).toBe(false);
  });
});

const CLASSIFIERS: Array<[string, (err: unknown) => boolean]> = [
  ['Open-Meteo', isOpenMeteoTransportFailure],
  ['NOAA', isNoaaTransportFailure],
  ['ACIS', isAcisTransportFailure],
  ['FIRMS', isFirmsTransportFailure],
  ['AviationWeather', isAviationWeatherTransportFailure],
  ['RainViewer', isRainViewerTransportFailure],
  ['EA floods', isEnvironmentAgencyFloodTransportFailure],
  ['CPC outlook', isCpcOutlookTransportFailure],
  ['SWPC', isSwpcTransportFailure],
  ['SNOTEL', isSnotelTransportFailure],
  ['USDM', isUsdmTransportFailure],
  ['SPC', isSpcTransportFailure],
  ['Smoke', isSmokeTransportFailure],
  ['Drought outlook', isDroughtOutlookTransportFailure],
];

describe('classifiers refuse what is not a service transport error', () => {
  it('a real Vitest assertion failure is not a transport failure', () => {
    let caught: unknown;
    try {
      expect(1).toBe(2);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    for (const [name, classify] of CLASSIFIERS) {
      expect(classify(caught), name).toBe(false);
    }
  });

  it.each([
    ['a bare string', 'ACIS request timed out'],
    ['undefined', undefined],
    ['null', null],
    ['a plain object with a matching message', { message: 'ACIS request timed out' }],
    [
      'a plain object with message and userMessage',
      { message: RV_DOWN, userMessage: `${RV}the request timed out` },
    ],
    [
      'a plain object for AviationWeather',
      { message: AW_DOWN, userMessage: 'AviationWeather API request timed out' },
    ],
    ['a bare Open-Meteo string', OM_DOWN],
  ])('a non-Error value is refused: %s', (_label, value) => {
    for (const [name, classify] of CLASSIFIERS) {
      expect(classify(value), name).toBe(false);
    }
  });

  it("refuses each service's real transport errors in every other classifier", async () => {
    const groups: Array<[string, Array<Promise<Captured>>]> = [
      ['Open-Meteo', OPENMETEO_ROWS.filter((r) => r.transport).map((r) => captureOpenMeteoFlood(r.reply))],
      ['NOAA', NOAA_ROWS.filter((r) => r.transport).map((r) => captureNoaa(r.reply))],
      ['ACIS', ACIS_ROWS.filter((r) => r.transport).map((r) => captureAcis(r.reply))],
      ['FIRMS', FIRMS_ROWS.filter((r) => r.transport).map((r) => captureFirms(r.reply))],
      ['AviationWeather', AVIATION_ROWS.filter((r) => r.transport).map((r) => captureAviation(r.reply))],
      ['RainViewer', RAINVIEWER_ROWS.filter((r) => r.transport).map((r) => captureRainViewer(r.reply))],
      ['EA floods', EA_FLOOD_ROWS.filter((r) => r.transport).map((r) => captureEaFloods(r.reply))],
      ['CPC outlook', CPC_OUTLOOK_ROWS.filter((r) => r.transport).map((r) => captureCpcOutlook(r.reply))],
      [
        'SWPC',
        [
          ...SWPC_KP_ROWS.filter((r) => r.transport).map((r) => captureSwpcKp(r.reply)),
          ...SWPC_PRODUCT_ROWS.map(([, capture, r]) => capture(r.reply)),
        ],
      ],
      [
        'SNOTEL',
        [
          ...SNOTEL_ROWS.filter((r) => r.transport).map((r) => captureSnotelSite(r.reply)),
          ...SNOTEL_ROWS.filter((r) => r.transport).map((r) => captureSnotelStations(r.reply)),
        ],
      ],
      [
        'USDM',
        [
          ...USDM_ROWS.filter((r) => r.transport).map((r) => captureUsdmRows(r.reply)),
          ...CENSUS_ROWS.filter((r) => r.transport).map((r) => captureCensusCounty(r.reply)),
        ],
      ],
      ['Smoke', SMOKE_ROWS.filter((r) => r.transport).map((r) => captureSmoke(r.reply))],
      [
        'Drought outlook',
        (['monthly', 'seasonal'] as const).flatMap((map) =>
          droughtRows(map).filter((r) => r.transport).map((r) => captureDrought(map, r.reply))
        ),
      ],
      [
        'SPC',
        [
          ...SPC_OUTLOOK_ROWS.filter((r) => r.transport).map((r) => captureSpcOutlook(r.reply)),
          ...SPC_REPORTS_ROWS.filter((r) => r.transport).map((r) => captureSpcReports(r.reply)),
        ],
      ],
    ];
    for (const [owner, pending] of groups) {
      const captured = await Promise.all(pending);
      expect(captured.length, owner).toBeGreaterThan(0);
      for (const { error } of captured) {
        for (const [name, classify] of CLASSIFIERS) {
          expect(classify(error), `${owner} error in ${name} classifier`).toBe(name === owner);
        }
      }
    }
  });

  it.each([
    ['ACIS: transport text plus a suffix', 'ACIS request timed out (retry 2)', isAcisTransportFailure],
    ['ACIS: status 600 is not a server error', 'ACIS API returned status 600', isAcisTransportFailure],
    ['ACIS: status 499 is not a server error', 'ACIS API returned status 499', isAcisTransportFailure],
    ['ACIS: case folded', 'acis request timed out', isAcisTransportFailure],
    ['ACIS: padded', ' ACIS request timed out', isAcisTransportFailure],
    ['Open-Meteo: transport text plus a suffix', `${OM_DOWN}.`, isOpenMeteoTransportFailure],
    ['NOAA: case folded', 'noaa api is currently unavailable', isNoaaTransportFailure],
    [
      'FIRMS: padded',
      'FIRMS service is temporarily unavailable. Please try again later. ',
      isFirmsTransportFailure,
    ],
  ])('exact match only: %s', (_label, message, classify) => {
    expect(classify(new Error(message))).toBe(false);
  });

  it('exact match only: RainViewer and AviationWeather userMessage', () => {
    const withDetail = (message: string, userMessage: string): Error =>
      Object.assign(new Error(message), { userMessage });
    expect(isRainViewerTransportFailure(withDetail(RV_DOWN, `${RV}RainViewer returned HTTP 600`))).toBe(false);
    expect(isRainViewerTransportFailure(withDetail(RV_DOWN, `${RV}RainViewer returned HTTP 499`))).toBe(false);
    expect(isRainViewerTransportFailure(withDetail(RV_DOWN, `${RV}the request timed out `))).toBe(false);
    expect(isRainViewerTransportFailure(withDetail(RV_DOWN, `${RV}RainViewer returned HTTP 503`))).toBe(true);
    expect(isRainViewerTransportFailure(new Error(RV_DOWN))).toBe(false);
    expect(isAviationWeatherTransportFailure(withDetail(`${AW_DOWN} `, 'x'))).toBe(false);
    expect(isAviationWeatherTransportFailure(withDetail(AW_DOWN, 'x'))).toBe(true);
    expect(
      isAviationWeatherTransportFailure(new Error('AviationWeather API request failed with status 429 ')),
    ).toBe(false);
  });
});

describe('exact match only: the six newer classifiers', () => {
  it.each([
    ['EA: transport text plus a suffix', `${EA} request timed out.`, isEnvironmentAgencyFloodTransportFailure],
    ['EA: status 600 is not a server error', `${EA} server error (status 600)`, isEnvironmentAgencyFloodTransportFailure],
    ['EA: status 499 is not a server error', `${EA} server error (status 499)`, isEnvironmentAgencyFloodTransportFailure],
    ['CPC: transport text plus a suffix', 'CPC outlook returned status 503 (retry 2)', isCpcOutlookTransportFailure],
    ['CPC: case folded', 'cpc outlook request timed out', isCpcOutlookTransportFailure],
    ['CPC: status 600 is not a server error', 'CPC outlook returned status 600', isCpcOutlookTransportFailure],
    ['CPC: status 499 is not a server error', 'CPC outlook returned status 499', isCpcOutlookTransportFailure],
    ['CPC: the catch-all is not transport', 'CPC outlook request failed unexpectedly', isCpcOutlookTransportFailure],
    ['SWPC: padded', ' SWPC rate limit reached', isSwpcTransportFailure],
    ['SWPC: case folded', 'swpc kp index request timed out', isSwpcTransportFailure],
    ['SWPC: an unknown product', 'SWPC solar wind request timed out', isSwpcTransportFailure],
    ['SNOTEL: transport text plus a suffix', 'SNOTEL returned status 429 ', isSnotelTransportFailure],
    ['SNOTEL: case folded', 'snotel request timed out', isSnotelTransportFailure],
    ['SNOTEL: status 600 is not a server error', 'SNOTEL returned status 600', isSnotelTransportFailure],
    ['SNOTEL: status 499 is not a server error', 'SNOTEL returned status 499', isSnotelTransportFailure],
    ['SNOTEL: the pre-T1 catch-all is not transport', 'SNOTEL is not available', isSnotelTransportFailure],
    ['USDM: transport text plus a suffix', 'US Drought Monitor returned status 500!', isUsdmTransportFailure],
    ['USDM: case folded', 'census county lookup request timed out', isUsdmTransportFailure],
    ['USDM: status 600 is not a server error', 'US Drought Monitor returned status 600', isUsdmTransportFailure],
    ['USDM: status 499 is not a server error', 'Census county lookup returned status 499', isUsdmTransportFailure],
    ['USDM: an unknown label', 'US Drought returned status 503', isUsdmTransportFailure],
    ['SPC: transport text plus a suffix', 'SPC outlook returned status 503.', isSpcTransportFailure],
    ['SPC: case folded', 'unable to connect to the spc', isSpcTransportFailure],
    ['SPC: status 600 is not a server error', 'SPC storm reports returned status 600', isSpcTransportFailure],
    ['SPC: status 499 is not a server error', 'SPC outlook returned status 499', isSpcTransportFailure],
    ['Smoke: transport text plus a suffix', 'NWS smoke forecast request timed out.', isSmokeTransportFailure],
    ['Smoke: status 600 is not a server error', 'NWS smoke forecast server error (status 600)', isSmokeTransportFailure],
    ['Drought outlook: transport text plus a suffix', 'NOAA monthly drought outlook request timed out.', isDroughtOutlookTransportFailure],
    ['Drought outlook: status 600 is not a server error', 'NOAA seasonal drought outlook server error (status 600)', isDroughtOutlookTransportFailure],
    ['Drought outlook: a map that does not exist', 'NOAA weekly drought outlook request timed out', isDroughtOutlookTransportFailure],
    ['SPC: an unknown product', 'SPC watches returned status 503', isSpcTransportFailure],
  ])('%s', (_label, message, classify) => {
    expect(classify(new Error(message))).toBe(false);
  });

  it.each([
    ['EA', `${EA} server error (status 599)`, isEnvironmentAgencyFloodTransportFailure],
    ['CPC', 'CPC outlook returned status 599', isCpcOutlookTransportFailure],
    ['SNOTEL', 'SNOTEL returned status 599', isSnotelTransportFailure],
    ['USDM', 'Census county lookup returned status 599', isUsdmTransportFailure],
    ['SPC', 'SPC storm reports returned status 599', isSpcTransportFailure],
    ['Smoke', 'NWS smoke forecast server error (status 599)', isSmokeTransportFailure],
    ['Drought outlook', 'NOAA seasonal drought outlook server error (status 599)', isDroughtOutlookTransportFailure],
  ])('%s: the pattern itself still matches 599 (non-vacuity)', (_label, message, classify) => {
    expect(classify(new Error(message))).toBe(true);
  });
});

// G9 fan-out clause: a test over a fan-out (CPC's four layers) classifies every rejection, so a
// skippable failure on one layer cannot hide a contract failure on another.
describe('fanOutFailureToThrow: every rejection of a fan-out is classified', () => {
  const transport503 = new Error('CPC outlook returned status 503');
  const timedOut = new Error('CPC outlook request timed out');
  const contract404 = new Error('CPC outlook returned status 404');
  const shape = new Error('Malformed CPC outlook response');

  it('returns undefined when nothing failed', () => {
    expect(fanOutFailureToThrow([], isCpcOutlookTransportFailure)).toBeUndefined();
  });

  it('a transport failure on the first layer does not hide a 404 on a later one', () => {
    expect(fanOutFailureToThrow([transport503, contract404], isCpcOutlookTransportFailure)).toBe(contract404);
  });

  it('a transport failure on the first layer does not hide a shape error on a later one', () => {
    expect(fanOutFailureToThrow([timedOut, transport503, shape], isCpcOutlookTransportFailure)).toBe(shape);
  });

  it('the first refused failure wins when several are refused', () => {
    expect(fanOutFailureToThrow([shape, contract404], isCpcOutlookTransportFailure)).toBe(shape);
  });

  it('when every failure is transport, the first is returned (and the caller skips on it)', () => {
    const picked = fanOutFailureToThrow([timedOut, transport503], isCpcOutlookTransportFailure);
    expect(picked).toBe(timedOut);
    expect(isCpcOutlookTransportFailure(picked)).toBe(true);
  });

  it('a non-Error rejection is refused, so it is the one returned', () => {
    expect(fanOutFailureToThrow([transport503, 'not an error'], isCpcOutlookTransportFailure)).toBe('not an error');
  });
});
