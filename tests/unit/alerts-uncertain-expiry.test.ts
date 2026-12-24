/**
 * `get_alerts` and `get_weather_summary` for a warning whose expiry names no certain moment: it is
 * listed, there is no ✅, and a time with no zone says so (plan-cap-expiry-reading, D12, D15).
 *
 * MeteoAlarm runs the real service on a stubbed feed body, and the Philippines the real
 * `NationalCapService` on an axios stub, under a shipped code (G225). The clock is just after the
 * moment that `Date` makes of each expiry, so the rule before this plan ends each warning (G272).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args) as Promise<unknown>,
      interceptors: { response: { use: () => undefined } }
    }))
  }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';

interface Times {
  sent: string;
  onset: string;
  expires: string;
}

type Country = 'de' | 'ph';
const POINT = {
  de: { latitude: 52.52, longitude: 13.405 },
  ph: { latitude: 14.5995, longitude: 120.9842 }
};

function serve(country: Country, { sent, onset, expires }: Times): void {
  const document = 'https://publicalert.pagasa.dost.gov.ph/output/a.xml';
  const bodies = new Map<string, unknown>([
    [
      '/feeds-germany',
      {
        warnings: [{
          alert: {
            identifier: 'a',
            sender: 'met@example.org',
            sent,
            status: 'Actual',
            msgType: 'Alert',
            info: [{ language: 'en', event: 'Storm', severity: 'Severe', onset, expires }]
          }
        }]
      }
    ],
    [
      NATIONAL_CAP_FEEDS.ph.indexUrl,
      '<feed xmlns="http://www.w3.org/2005/Atom"><id>f</id><title>PAGASA</title><updated>2026-02-01T00:00:00Z</updated>' +
        `<entry><id>a</id><updated>2026-02-01T00:00:00Z</updated><link type="application/cap+xml" href="${document}"/></entry></feed>`
    ],
    [
      document,
      `<alert><identifier>a</identifier><sender>met@example.org</sender><sent>${sent}</sent><status>Actual</status>` +
        '<msgType>Alert</msgType><info><language>en</language><event>Storm</event><severity>Severe</severity>' +
        `<onset>${onset}</onset><expires>${expires}</expires><area><areaDesc>Zone</areaDesc></area></info></alert>`
    ]
  ]);
  mockGet.mockImplementation(async (url: string) => {
    if (!bodies.has(url)) throw new Error(`unexpected URL in test: ${url}`);
    expect(url.startsWith('/feeds-')).toBe(country === 'de');
    return { data: bodies.get(url), status: 200 };
  });
}

const store = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;
const noaa = {} as unknown as NOAAService;
const geocoding = {} as unknown as GeocodingService;

async function alerts(country: Country): Promise<string> {
  const result = await handleGetAlerts(
    { ...POINT[country] },
    noaa,
    store,
    geocoding,
    new MeteoAlarmService(),
    undefined,
    { reverseCountry: async () => country },
    undefined,
    new NationalCapService()
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0].text;
}

async function summary(country: Country): Promise<string> {
  const result = await handleGetWeatherSummary(
    { ...POINT[country], include: ['alerts'] },
    noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    store,
    geocoding,
    new MeteoAlarmService(),
    undefined,
    { reverseCountry: async () => country } as unknown as NominatimService,
    undefined,
    new NationalCapService()
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0].text;
}

const savedZone = process.env.TZ;

beforeEach(() => {
  process.env.TZ = 'UTC';
  mockGet.mockReset();
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  if (savedZone === undefined) delete process.env.TZ;
  else process.env.TZ = savedZone;
  vi.useRealTimers();
});

/** The value of each time line of the answer, whole. */
function timeLines(text: string): string[] {
  return text.split('\n').filter(line => /^\*\*(Issued|Onset|Expires):\*\*/.test(line));
}

describe.each(['de', 'ph'] as const)('a warning with an uncertain expiry, %s', country => {
  it('a time with no zone: listed, no ✅, and each line says that the zone is not given', async () => {
    vi.setSystemTime('2026-12-24T12:00:00Z');
    serve(country, { sent: '2026-12-24T06:00:00', onset: '2026-12-24T08:30', expires: '2026-12-24T10:00:00' });
    const text = await alerts(country);
    expect(timeLines(text)).toEqual([
      '**Issued:** 2026-12-24 06:00 (time zone not given)',
      '**Onset:** 2026-12-24 08:30 (time zone not given)',
      '**Expires:** 2026-12-24 10:00 (time zone not given)'
    ]);
    expect(text).toContain('Storm');
    expect(text).not.toContain('✅');
    expect(text).not.toContain('could not be');
  });

  it('30 February: listed, no ✅, and the date prints as published', async () => {
    vi.setSystemTime('2026-03-03T12:00:00Z');
    serve(country, { sent: '2026-02-28T06:00:00Z', onset: '2026-02-28T08:00:00Z', expires: '2026-02-30T10:00:00Z' });
    const text = await alerts(country);
    expect(text).toContain('**Expires:** 2026-02-30 10:00 (UTC)');
    expect(text).not.toContain('✅');
  });

  it('the summary has no ✅ either', async () => {
    vi.setSystemTime('2026-12-24T12:00:00Z');
    serve(country, { sent: '2026-12-24T06:00:00Z', onset: '2026-12-24T08:00:00Z', expires: '2026-12-24T10:00:00' });
    const text = await summary(country);
    expect(text).toMatch(/1 (active warning|country-level)|Country-level|By severity/);
    expect(text).not.toContain('✅');
  });

  it('a Z and an offset print as before', async () => {
    vi.setSystemTime('2026-12-24T07:00:00Z');
    serve(country, {
      sent: '2026-12-24T06:00:00Z',
      onset: '2026-12-24T08:00:00+0200',
      expires: '2026-12-24T10:00:00+02:00'
    });
    expect(timeLines(await alerts(country))).toEqual([
      '**Issued:** 2026-12-24 06:00 (UTC)',
      '**Onset:** 2026-12-24 08:00 (+0200)',
      '**Expires:** 2026-12-24 10:00 (+02:00)'
    ]);
  });
});
