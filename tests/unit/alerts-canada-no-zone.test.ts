/**
 * get_alerts in Canada at a point that no public forecast zone reaches (plan-alert-safety-leftovers
 * D2): both reads are made as before and alerts are listed as before, but an empty answer gives no ✅.
 *
 * Whole answers are compared (G96). Every text is a literal except the date of the zone table, which
 * changes when the table is made again. Countries come from a Nominatim fake (G48, G257).
 */

import { describe, it, expect, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { ECCC_FORECAST_ZONES_DATE } from '../../src/data/ecccForecastZones.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { GeoMetAlertFeature, GeoMetAlertList, GeoMetMarineFeature } from '../../src/types/geomet.js';
import { nominatimAnswering, nominatimFailing } from '../helpers/nominatimFakes.js';

interface Point {
  latitude: number;
  longitude: number;
}

const MARY_RIVER: Point = { latitude: 71.33, longitude: -79.37 };
const HUDSON_BAY: Point = { latitude: 60, longitude: -86 };
const ALERT: Point = { latitude: 82.5, longitude: -62.35 };
const RESOLUTE: Point = { latitude: 74.7, longitude: -94.83 };
const TORONTO: Point = { latitude: 43.65, longitude: -79.38 };

const FOOTER =
  '---\n*Data source: Environment and Climate Change Canada (MSC GeoMet). Alert content shown unaltered.*\n';
const HEAD = '# Weather Alerts — Canada\n\n**Location:** 71.3300, -79.3700\n\n';
const NOT_ALL_CLEAR =
  'ℹ️ **No active public weather alert found for this point. This is not an all-clear.**\n\n' +
  "*Checked against Environment Canada's public weather alerts. Environment Canada's public forecast zones " +
  `(list of ${ECCC_FORECAST_ZONES_DATE}) do not reach this point, so a warning for it may be missing here.*\n\n`;
const MARINE_SECTION =
  '## Marine warnings — Environment Canada\n\n### Test Inlet\n\n- **Gale warning** — Test Inlet - all\n\n' +
  '*Environment Canada marine page for this zone updated 2026-12-24 10:00 AM UTC.*\n\n';

function zoneAround({ latitude, longitude }: Point): GeoMetMarineFeature {
  const ring = [
    [longitude - 1, latitude - 1],
    [longitude + 1, latitude - 1],
    [longitude + 1, latitude + 1],
    [longitude - 1, latitude + 1],
    [longitude - 1, latitude - 1]
  ];
  return {
    type: 'Feature',
    id: 'zone-1',
    geometry: { type: 'Polygon', coordinates: [ring] },
    properties: {
      area: { value: { en: 'Test Inlet' } },
      lastUpdated: '2026-12-24T10:00:00Z',
      warnings: {
        locations: [
          { name: { en: 'Test Inlet - all' }, events: [{ name: { en: 'Gale warning' }, status: { en: 'IN EFFECT' } }] }
        ]
      }
    }
  } as unknown as GeoMetMarineFeature;
}

const WIND_WARNING = {
  type: 'Feature',
  id: 'a1',
  properties: {
    alert_type: 'warning',
    alert_name_en: 'wind warning',
    status_en: 'active',
    expiration_datetime: '2099-01-01T00:00:00.000Z',
    feature_id: 'a1',
    feature_name_en: 'Test zone',
    province: 'NU'
  }
} as GeoMetAlertFeature;

type GeoMetFake = GeoMetService & {
  getAlerts: ReturnType<typeof vi.fn>;
  getMarineZones: ReturnType<typeof vi.fn>;
};

function geoMetFake(alerts: GeoMetAlertList, zones: GeoMetMarineFeature[] | 'fail' = []): GeoMetFake {
  return {
    getAlerts: vi.fn(async () => alerts),
    getMarineZones: vi.fn(async () => {
      if (zones === 'fail') {
        throw new Error('marine read down');
      }
      return zones;
    })
  } as unknown as GeoMetFake;
}

const noStore = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const noGeocoding = {} as unknown as GeocodingService;

type Result = Awaited<ReturnType<typeof handleGetAlerts>>;

const ask = (
  point: Point,
  geoMet: GeoMetService,
  args: Record<string, unknown> = {},
  nominatim: NominatimService = nominatimAnswering('ca')
): Promise<Result> =>
  handleGetAlerts({ ...point, ...args }, {} as NOAAService, noStore, noGeocoding, undefined, geoMet, nominatim);

const textOf = (result: Result): string => result.content.map(block => block.text).join('');

describe('Mary River, in no public forecast zone', () => {
  it('no alert: not an all-clear, both reads made once, no error result', async () => {
    const geoMet = geoMetFake([]);
    const result = await ask(MARY_RIVER, geoMet);
    expect(textOf(result)).toBe(HEAD + NOT_ALL_CLEAR + FOOTER);
    expect('isError' in result).toBe(false);
    expect(geoMet.getAlerts.mock.calls).toEqual([[71.33, -79.37]]);
    expect(geoMet.getMarineZones.mock.calls).toEqual([[71.33, -79.37]]);
  });

  it.each(['summary', 'standard', 'full'])('the same at detail "%s"', async detail => {
    expect(textOf(await ask(MARY_RIVER, geoMetFake([]), { detail }))).toBe(HEAD + NOT_ALL_CLEAR + FOOTER);
  });

  it('active_only: false adds its note only', async () => {
    expect(textOf(await ask(MARY_RIVER, geoMetFake([]), { active_only: false }))).toBe(
      HEAD +
        '*Note: historical alerts are not available for this region — showing current alerts only.*\n\n' +
        NOT_ALL_CLEAR +
        FOOTER
    );
  });

  it('a matched marine zone: one more line, then the section', async () => {
    expect(textOf(await ask(MARY_RIVER, geoMetFake([], [zoneAround(MARY_RIVER)])))).toBe(
      HEAD + NOT_ALL_CLEAR + 'Marine warnings are listed separately below.\n\n' + MARINE_SECTION + FOOTER
    );
  });

  it('a failed marine read: the text as before', async () => {
    expect(textOf(await ask(MARY_RIVER, geoMetFake([], 'fail')))).toBe(
      HEAD +
        "No active weather alerts were found in Environment Canada's public weather alerts.\n\n" +
        '## Marine warnings — Environment Canada\n\n' +
        '⚠️ Environment Canada marine warnings could not be read — if this point is on or near Canadian waters, this is not an all-clear.\n\n' +
        FOOTER
    );
  });

  it('an incomplete read: the text as before', async () => {
    const cut = Object.assign([], { incomplete: { matched: 3, read: 2 } }) as GeoMetAlertList;
    expect(textOf(await ask(MARY_RIVER, geoMetFake(cut)))).toBe(
      HEAD +
        'ℹ️ **No active alerts were found in the part of the GeoMet feed that could be read.**\n\n' +
        '*GeoMet lists 3 alerts for this area and only 2 could be read, so an alert in force may be among the rest — this is not an all-clear.*\n\n' +
        FOOTER
    );
  });

  it('one alert: listed as before, with no line about the zones', async () => {
    expect(textOf(await ask(MARY_RIVER, geoMetFake([WIND_WARNING])))).toBe(
      HEAD + '⚠️ **1 active alert found**\n\n🔶 **wind warning** (warning)\n\n---\n**Area:** Test zone, NU\n\n' + FOOTER
    );
  });

  it('get_weather_summary prints the same answer', async () => {
    const out = await handleGetWeatherSummary(
      { ...MARY_RIVER, include: ['alerts'] },
      {} as NOAAService,
      {} as unknown as OpenMeteoService,
      {} as unknown as NCEIService,
      noStore,
      noGeocoding,
      undefined,
      geoMetFake([]),
      nominatimAnswering('ca')
    );
    expect(out.content[0].text).toContain(HEAD + NOT_ALL_CLEAR + FOOTER);
    expect(out.content[0].text).not.toContain('✅');
  });
});

describe('the middle of Hudson Bay', () => {
  it('with the code ca: no all-clear', async () => {
    expect(textOf(await ask(HUDSON_BAY, geoMetFake([])))).toBe(
      '# Weather Alerts — Canada\n\n**Location:** 60.0000, -86.0000\n\n' + NOT_ALL_CLEAR + FOOTER
    );
  });

  it.each([
    ['no country', nominatimAnswering(null)],
    ['a failed lookup', nominatimFailing()]
  ])('with %s: another arm, which never names the zones', async (_name, nominatim) => {
    const geoMet = geoMetFake([]);
    const text = textOf(await ask(HUDSON_BAY, geoMet, {}, nominatim));
    expect(text).toContain('Weather alerts are not yet available for this location.');
    expect(text).not.toContain('forecast zones');
    expect(text).not.toContain('✅');
    expect(geoMet.getAlerts).not.toHaveBeenCalled();
  });
});

describe('the other places', () => {
  it('Alert keeps its own reason', async () => {
    expect(textOf(await ask(ALERT, geoMetFake([])))).toBe(
      '# Weather Alerts — Canada\n\n**Location:** 82.5000, -62.3500\n\n' +
        'ℹ️ **No active public weather alert found for this point. This is not an all-clear.**\n\n' +
        "*Checked against Environment Canada's public weather alerts. Environment Canada has no public forecast zone for Alert, so a warning for this place may be missing here.*\n\n" +
        FOOTER
    );
  });

  it.each([
    ['Resolute', RESOLUTE, '74.7000, -94.8300'],
    ['Toronto', TORONTO, '43.6500, -79.3800']
  ])('%s keeps the ✅', async (_name, point, printed) => {
    expect(textOf(await ask(point, geoMetFake([])))).toBe(
      `# Weather Alerts — Canada\n\n**Location:** ${printed}\n\n✅ **No active weather alerts for this area.**\n\n` + FOOTER
    );
  });
});
