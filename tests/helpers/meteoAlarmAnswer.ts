/**
 * `get_alerts` and `get_weather_summary` for a MeteoAlarm country, from the real handlers and a stub of
 * `getWarnings`. The country is passed as known, and the stub must have been asked for it: a point outside
 * the feed's area, or a country no longer routed to MeteoAlarm, fails the call and not only the text.
 */

import { expect, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { MeteoAlarmWarning, MeteoAlarmWarningList } from '../../src/types/meteoalarm.js';

type FloodReader = Pick<EnvironmentAgencyService, 'getFloodWarnings'>;

const ZURICH = { latitude: 47.37, longitude: 8.54 };
/** Three countries have places outside the area of their feed, so each has a point of its own (`meteoAlarmArea.ts`). */
const POINTS: Record<string, { latitude: number; longitude: number }> = {
  fr: { latitude: 48.86, longitude: 2.35 },
  nl: { latitude: 52.11, longitude: 5.18 },
  no: { latitude: 59.91, longitude: 10.75 }
};

export function meteoAlarmPoint(country: string): { latitude: number; longitude: number } {
  return POINTS[country] ?? ZURICH;
}

/** A warning that never ends. */
export function madeWarning(overrides: Partial<MeteoAlarmWarning> = {}): MeteoAlarmWarning {
  return {
    identifier: 'made.1',
    sender: 'noreply@example.org',
    msgType: 'Alert',
    status: 'Actual',
    references: [],
    event: 'Wind',
    severity: 'Moderate',
    urgency: 'Expected',
    certainty: 'Likely',
    colour: 'yellow',
    areaDesc: ['Valley'],
    sent: '2026-12-24T08:16:10+01:00',
    expires: '2099-12-31T23:00:00+01:00',
    ...overrides
  };
}

export interface ListFacts {
  listUpdated?: string;
  unreadableCount?: number;
}

export function warningList(warnings: MeteoAlarmWarning[], facts: ListFacts = {}): MeteoAlarmWarningList {
  return Object.assign([...warnings], facts);
}

export interface AnswerOptions {
  detail?: string;
  active_only?: boolean;
  floods?: FloodReader;
}

const noaa = {} as unknown as NOAAService;
const geocoding = {} as unknown as GeocodingService;
const nominatim = {
  reverseCountry: async (): Promise<string | null> => {
    throw new Error('reverse lookup reached');
  }
} satisfies Pick<NominatimService, 'reverseCountry'>;

function stubOf(answer: MeteoAlarmWarningList | Error) {
  return {
    getWarnings: vi.fn(async () => {
      if (answer instanceof Error) {
        throw answer;
      }
      return answer;
    })
  } satisfies Pick<MeteoAlarmService, 'getWarnings'>;
}

/** The text of `get_alerts`. An `Error` as the answer rejects the call, as the service does. */
export async function alertsAnswer(
  country: string,
  answer: MeteoAlarmWarningList | Error,
  { floods, ...args }: AnswerOptions = {}
): Promise<string> {
  const stub = stubOf(answer);
  try {
    const result = await handleGetAlerts(
      { ...meteoAlarmPoint(country), ...args },
      noaa,
      { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore,
      geocoding,
      stub as unknown as MeteoAlarmService,
      undefined,
      nominatim,
      undefined,
      undefined,
      undefined,
      country,
      floods
    );
    expect(result).not.toHaveProperty('isError');
    const [block] = result.content;
    return block?.type === 'text' ? block.text : '';
  } finally {
    expect(stub.getWarnings).toHaveBeenCalledExactlyOnceWith(country);
  }
}

/** The text of `get_weather_summary` with the alerts section only. */
export async function summaryAnswer(
  country: string,
  answer: MeteoAlarmWarningList | Error,
  detail?: string
): Promise<string> {
  const stub = stubOf(answer);
  const saved = {
    get: () => ({
      name: 'Place',
      ...meteoAlarmPoint(country),
      country_code: country.toUpperCase(),
      saved_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z'
    }),
    getAll: () => ({})
  } as unknown as LocationStore;
  const result = await handleGetWeatherSummary(
    { location_name: 'place', include: ['alerts'], ...(detail ? { detail } : {}) },
    noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    saved,
    geocoding,
    stub as unknown as MeteoAlarmService,
    undefined,
    nominatim as unknown as NominatimService
  );
  expect(stub.getWarnings).toHaveBeenCalledExactlyOnceWith(country);
  const [block] = result.content;
  return block?.type === 'text' ? block.text : '';
}
