/**
 * A place that a name was matched to, and that has no readable name itself, shows its coordinates
 * (D3 of the small-faults-1226 design). An answer with a ✅ then still says where it is for.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { criticalAlertBannerFromError } from '../../src/handlers/criticalAlertBanner.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { clearCityGeocodeCache, formatLocationLine } from '../../src/utils/locationResolver.js';
import type { ResolvedLocation } from '../../src/utils/locationResolver.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const RIVER = { latitude: 29.7443, longitude: -102.6747 };
const LINE = '**Location:** 29.7443, -102.6747 (this place has no readable name)\n\n';

/** No default on the name: an absent one must stay absent (G95). */
const line = (source: ResolvedLocation['source'], location_name: string | undefined): string =>
  formatLocationLine({ ...RIVER, source, location_name });

/** `display_name` as given, a missing one included. */
const geocoder = (display_name: string | undefined): never =>
  ({ geocode: async () => [{ ...RIVER, display_name, country_code: 'us' }] }) as never;

beforeEach(() => {
  clearCityGeocodeCache();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const NO_NAME: Array<[string, string | undefined]> = [
  ['missing', undefined],
  ['empty', ''],
  ['blank', ' \n\t '],
  ['made of invisible characters', '\u200B\u202E\u2060\uFEFF'],
];

describe('formatLocationLine', () => {
  it.each(NO_NAME)('a name that is %s: the coordinates, and that there is no readable name', (_title, name) => {
    expect(line('geocoded', name)).toBe(LINE);
    expect(line('saved_location', name)).toBe(LINE);
    expect(line('default', name)).toBe('**Location:** 29.7443, -102.6747 — server default\n\n');
  });

  it('coordinates that the caller sent: no line, with or without a name', () => {
    expect(line('coordinates', undefined)).toBe('');
    expect(line('coordinates', 'Rio Grande')).toBe('');
  });

  it('a readable name: as before', () => {
    expect(line('geocoded', 'Rio Grande')).toBe('**Location:** Rio Grande (29.7443, -102.6747)\n\n');
  });

  it('the namesakes stay under it', () => {
    const otherPlaces = { places: ['Rio Grande, Rio Grande do Sul, Brazil'], more: false };
    const text = formatLocationLine({ ...RIVER, source: 'geocoded', location_name: '', otherPlaces });
    expect(text.startsWith(`${LINE}*This answer is only for the place above. The same name is also: Rio Grande, Rio Grande do Sul, Brazil.`)).toBe(true);
  });
});

describe('through the tools', () => {
  it.each(NO_NAME)('get_alerts, a label that is %s: the coordinates stand above the ✅', async (_title, name) => {
    const text = textOf(await handleGetAlerts(
      { city_name: 'Rio Grande, Texas' },
      { getAlerts: async () => ({ updated: '2026-12-25T12:00:00Z', features: [] }) } as never,
      NONE, geocoder(name), NONE, NONE, nominatimAnswering('us')
    ));
    // The whole start: the body prints the bare coordinates too, below its heading.
    const head = `${LINE}# Weather Alerts`;
    expect(text.slice(0, head.length)).toBe(head);
    expect(text.indexOf('✅')).toBeGreaterThan(head.length);
  });

  it('get_forecast fails under a banner: the line stands under the banner', async () => {
    const tornado = {
      event: 'Tornado Warning', severity: 'Extreme', urgency: 'Immediate', certainty: 'Observed', response: 'Shelter',
    };
    const error = await handleGetForecast(
      { city_name: 'Rio Grande, Texas' },
      {
        getPointData: async () => { throw new ServiceUnavailableError('NOAA', 'NOAA API is currently unavailable'); },
        getAlerts: async () => ({ type: 'FeatureCollection', features: [{ properties: tornado }] }),
      } as never,
      NONE, NONE, geocoder(' '), undefined, undefined, true
    ).catch((e: unknown) => e);
    const text = criticalAlertBannerFromError(error);
    expect(text.startsWith('🚨')).toBe(true);
    expect(text.endsWith(`\n\n---\n\n${LINE}`)).toBe(true);
  });
});
