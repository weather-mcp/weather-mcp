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

import { describe, it, expect } from 'vitest';
import type { AxiosInstance } from 'axios';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { NOAAService } from '../../src/services/noaa.js';
import { AcisService } from '../../src/services/acis.js';
import { FIRMSService } from '../../src/services/firms.js';
import { AviationWeatherService } from '../../src/services/aviationWeather.js';
import { RainViewerService } from '../../src/services/rainviewer.js';
import { FIRMS_PRODUCTS } from '../../src/utils/firmsProducts.js';
import { stubAdapter, type Answer } from '../helpers/stubAdapter.js';
import {
  isOpenMeteoTransportFailure,
  isNoaaTransportFailure,
  isAcisTransportFailure,
  isFirmsTransportFailure,
  isAviationWeatherTransportFailure,
  isRainViewerTransportFailure,
} from '../helpers/liveServiceTransport.js';

type Reply = Answer | { rejectWith: string };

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
  if ('rejectWith' in reply) {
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
  { label: 'ETIMEDOUT (src finding S2)', reply: { code: 'ETIMEDOUT' }, message: 'Open-Meteo API request failed: connect ETIMEDOUT', transport: false },
];

const OPENMETEO_400_MESSAGE_PREFIX = 'Invalid request parameters';

const NOAA_ROWS: Row[] = [
  { label: 'ECONNABORTED', reply: { code: 'ECONNABORTED' }, message: NOAA_DOWN, transport: true },
  { label: 'ECONNREFUSED', reply: { code: 'ECONNREFUSED' }, message: NOAA_DOWN, transport: true },
  { label: '429', reply: { status: 429, data: {} }, message: NOAA_RATE, transport: true },
  { label: '500', reply: { status: 500, data: {} }, message: NOAA_DOWN, transport: true },
  { label: '503', reply: { status: 503, data: {} }, message: NOAA_DOWN, transport: true },
  { label: '301 (regression)', reply: { status: 301, data: '' }, message: 'NOAA returned status 301', transport: false },
  { label: 'ETIMEDOUT (src finding S2)', reply: { code: 'ETIMEDOUT' }, message: 'NOAA API request failed: connect ETIMEDOUT', transport: false },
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
  { label: '200 malformed StnData', reply: { status: 200, data: {} }, message: 'Malformed ACIS StnData response for station id', transport: false },
  { label: 'ECONNRESET (src finding S1)', reply: { code: 'ECONNRESET' }, message: 'connect ECONNRESET', transport: false },
  { label: '500 with body message (src finding S1)', reply: { status: 500, data: { message: 'backend down' } }, message: 'backend down', transport: false },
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

  it.each(OPENMETEO_ROWS.filter((r) => !r.label.includes('S2')))(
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

const CLASSIFIERS: Array<[string, (err: unknown) => boolean]> = [
  ['Open-Meteo', isOpenMeteoTransportFailure],
  ['NOAA', isNoaaTransportFailure],
  ['ACIS', isAcisTransportFailure],
  ['FIRMS', isFirmsTransportFailure],
  ['AviationWeather', isAviationWeatherTransportFailure],
  ['RainViewer', isRainViewerTransportFailure],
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
