/**
 * Google's empty answer in the Dominican Republic has no ✅ (plan-norway-point-warnings D12): Google's own
 * coverage page lists no weather alerts for the country. Only that one answer differs. An answer with an
 * alert, a 404 and another country are compared whole with the text of a country that has no such row.
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { GoogleWeatherAlert } from '../../src/types/googleWeather.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimAnswering, nominatimFailing } from '../helpers/nominatimFakes.js';

const SANTO_DOMINGO = { latitude: 18.47, longitude: -69.9 };
const DETAILS = ['summary', 'standard', 'full'];

const NOTE =
  "*Google's own coverage page lists no weather alerts for the Dominican Republic, so an empty list here is not an all-clear. The national weather service is INDOMET (https://indomet.gob.do).*";
const NO_CHECK = `ℹ️ **No active alerts listed for this location via the Google Weather API.**\n\n${NOTE}\n\n`;
const CHECK = '✅ **No active weather alerts found for this location via the Google Weather API.**\n\n';
const NOT_COVERED =
  'ℹ️ **No alert coverage for this location.**\n\nThe Google Weather API does not cover this area, so **this is not an all-clear** — no check for active weather could be made here. A national or local weather service may still be issuing warnings.\n\n' +
  'Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.\n\n';
const CREDIT =
  '---\n*Data source: official national weather services, aggregated by the Google Weather API. Alert text is shown in its source language, as issued. Source: Includes weather data from Google*\n';
const COVERED_TAIL =
  '*Coverage note: Google aggregates official national alert feeds across ~45+ territories and matches them by provider polygon, so country and region coverage alignment may not be exact — warnings may not correspond to your exact point, and an empty result means no alerts were found rather than a guarantee that this location is covered.*\n\n' + CREDIT;
const UNCOVERED_TAIL =
  '*Coverage note: Google aggregates official national alert feeds across ~45+ territories, and this location falls outside that aggregation. Alerts for this area may still be published directly by the responsible national weather service.*\n\n' + CREDIT;
const head = (country: string): string => `# Weather Alerts — ${country}\n\n**Location:** 18.4700, -69.9000\n\n`;

const FLOOD: GoogleWeatherAlert = {
  alertId: 'a1',
  alertTitle: { text: 'Flood Warning', languageCode: 'en' },
  areaName: 'Santo Domingo',
  severity: 'SEVERE',
  urgency: 'IMMEDIATE',
  certainty: 'LIKELY'
};

const google = (alerts: GoogleWeatherAlert[], covered = true): GoogleWeatherService =>
  ({ isKeyAvailable: () => true, getPublicAlerts: async () => ({ alerts, covered }) }) as unknown as GoogleWeatherService;
const store = { get: () => undefined } as unknown as LocationStore;

async function ask(country: string | Error, source: GoogleWeatherService, detail = 'standard'): Promise<string> {
  const result = await handleGetAlerts(
    { ...SANTO_DOMINGO, detail },
    {} as unknown as NOAAService,
    store,
    {} as unknown as GeocodingService,
    undefined,
    undefined,
    country instanceof Error ? nominatimFailing() : nominatimAnswering(country),
    source
  );
  expect(result).not.toHaveProperty('isError');
  return result.content.map(block => block.text).join('');
}

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the Dominican Republic, with a Google key', () => {
  it.each(DETAILS)('an empty list has the note and no ✅, at %s', async detail => {
    expect(await ask('do', google([]), detail)).toBe(head('Dominican Republic') + NO_CHECK + COVERED_TAIL);
  });

  it('the weather summary has the same section', async () => {
    const result = await handleGetWeatherSummary(
      { ...SANTO_DOMINGO, include: ['alerts'] },
      {} as unknown as NOAAService,
      {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService,
      store,
      {} as unknown as GeocodingService,
      undefined,
      undefined,
      nominatimAnswering('do'),
      google([])
    );
    expect(result.content[0].text).toContain(NO_CHECK);
    expect(result.content[0].text).not.toContain('✅');
  });

  it.each(DETAILS)('with an alert the answer is that of any country, with no note, at %s', async detail => {
    const dominican = await ask('do', google([FLOOD]), detail);
    expect(dominican).toContain('⚠️ **1 active alert found**\n\n');
    expect(dominican).not.toContain(NOTE);
    expect(dominican).toBe((await ask('au', google([FLOOD]), detail)).replace('Australia', 'Dominican Republic'));
  });

  it('a 404 of Google keeps its own text', async () => {
    expect(await ask('do', google([], false))).toBe(head('Dominican Republic') + NOT_COVERED + UNCOVERED_TAIL);
  });
});

it.each([['au', 'Australia'], ['ht', 'Haiti']])('an empty list for %s keeps the ✅', async (country, name) => {
  expect(await ask(country, google([]))).toBe(head(name) + CHECK + COVERED_TAIL);
});

it('a failed country lookup keeps its own note at the same point', async () => {
  const text = await ask(new Error('down'), google([]));
  expect(text).toContain('The country of this point is not known');
  expect(text).not.toContain(NOTE);
  expect(text).not.toContain('✅');
});
