/**
 * Canada: alerts of neighbouring zones are counted apart from those of the point, an alert stays until its event is over,
 * and a marine page that is old does not say that no warning is in effect. Alerts of 2027-01-01, as published.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { filterActiveGeoMetAlerts, type GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GeoMetAlertFeature, GeoMetMarineFeature } from '../../src/types/geomet.js';
import { formatMarineSection, matchMarineZones } from '../../src/utils/ecccMarineZones.js';

const { features } = JSON.parse(readFileSync(new URL('../fixtures/geomet-alerts-2027-01-01.json', import.meta.url), 'utf8')) as { features: GeoMetAlertFeature[] };
const PARRY_SOUND = features.filter(({ properties }) => properties.feature_name_en?.includes('Parry Sound'));
const WOOD_BUFFALO = features.filter(({ properties }) => properties.feature_name_en?.includes('Wood Buffalo'));
const BRACEBRIDGE = { latitude: 45.041, longitude: -79.311 };
const FORT_MCMURRAY = { latitude: 56.727, longitude: -111.38 };
const NOW = new Date('2027-01-01T14:10:00Z');
const none = {} as never;

async function ask(point: object, alerts: GeoMetAlertFeature[], detail = 'standard'): Promise<string> {
  const geoMet = { getAlerts: async () => alerts, getMarineZones: async () => [] } as unknown as GeoMetService;
  const country = { reverseCountry: async () => 'ca' } as unknown as NominatimService;
  return (await handleGetAlerts({ ...point, detail }, none, none, none, undefined, geoMet, country)).content[0].text;
}
beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
afterEach(() => void vi.useRealTimers());

describe('the count of the Canadian alerts', () => {
  it.each(['summary', 'standard', 'full'])('splits the point from the areas around it, the point first, at %s', async detail => {
    for (const list of [WOOD_BUFFALO, [...WOOD_BUFFALO].reverse()]) {
      const text = await ask(FORT_MCMURRAY, list, detail);
      expect(text).toContain('⚠️ **1 active alert for this point, and 2 for areas within about 25 km**\n\n');
      const areas = [...text.matchAll(/\*\*Area:\*\* (.*)/g)].map(([, area]) => area);
      if (detail !== 'summary') {
        expect(areas).toHaveLength(3);
        expect(areas[0]).toContain('Fort McMurray and Anzac');
      }
    }
  });

  it('says so when none is for the point, and gives no all-clear', async () => {
    const text = await ask(BRACEBRIDGE, PARRY_SOUND);
    expect(text).toContain('⚠️ **1 active alert found for an area within about 25 km, not for this point**\n\n');
    expect(text).toContain('**Area:** Town of Parry Sound');
    expect(text).not.toContain('✅');
    expect(await ask(BRACEBRIDGE, WOOD_BUFFALO)).toContain('⚠️ **3 active alerts found for areas within about 25 km, none of them for this point**');
  });

  it('counts an alert whose outline cannot be read as one for the point', async () => {
    for (const geometry of [undefined, null, { type: 'Polygon', coordinates: 'x' }]) {
      const text = await ask(BRACEBRIDGE, [{ ...PARRY_SOUND[0], geometry } as GeoMetAlertFeature]);
      expect(text).toContain('⚠️ **1 active alert found**\n\n');
    }
  });
});

describe('the end of a Canadian alert', () => {
  const at = (time: string, over: Record<string, unknown> = {}): number =>
    filterActiveGeoMetAlerts([{ ...WOOD_BUFFALO[0], properties: { ...WOOD_BUFFALO[0].properties, ...over } }], new Date(time)).length;

  it('is the end of its event when the message ends first', () => {
    expect(at('2027-01-02T02:10:00Z')).toBe(1); // the message ended at 02:06, the snowfall goes on to 09:00
    expect(at('2027-01-02T09:00:00Z')).toBe(0);
  });

  it('is the end of the message when that is the later one', () => {
    const over = { event_end_datetime: '2027-01-01T22:00:00Z' };
    expect(at('2027-01-01T23:00:00Z', over)).toBe(1);
    expect(at('2027-01-02T02:10:00Z', over)).toBe(0);
  });

  it('keeps an alert with an unclear time, and drops an ended one at once', () => {
    expect(at('2027-02-01T00:00:00Z', { event_end_datetime: 'soon' })).toBe(1);
    expect(at('2027-02-01T00:00:00Z', { expiration_datetime: 'soon' })).toBe(1);
    expect(at('2027-01-02T02:10:00Z', { event_end_datetime: null })).toBe(0);
    expect(at('2027-01-01T14:10:00Z', { status_en: 'ended' })).toBe(0);
  });
});

describe('a marine page with no warning on it', () => {
  const zone = (lastUpdated: unknown, statements: Array<[string | undefined, string]> = [], events: unknown[] = []): string => {
    const feature = {
      type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[-80, 44], [-79, 44], [-79, 45], [-80, 45], [-80, 44]]] },
      properties: {
        area: { value: { en: 'Lake Simcoe' } }, lastUpdated, warnings: { locations: [{ events }] },
        regularForecast: { locations: statements.map(([name, en]) => ({ ...(name && { name: { en: name } }), statusStatement: { en } })) }
      }
    } as unknown as GeoMetMarineFeature;
    return formatMarineSection({ ok: true, zones: matchMarineZones(44.4, -79.4, [feature]) }, { attribution: false, timeFormat: '12h', nowMs: NOW.getTime() });
  };
  const SEASON: [undefined, string] = [undefined, 'Forecasts have ended for the season.'];
  const UNKNOWN = 'so it does not show whether a marine warning is in effect now.';

  it('a month old: says only how old it is, and why', () => {
    const text = zone('2026-12-01T11:03:00Z', [SEASON]);
    expect(text).toContain(
      "### Lake Simcoe\n\nEnvironment Canada's marine page for Lake Simcoe (updated 2026-12-01 11:03 AM UTC) lists no marine warning, " +
      'but that does not show whether one applies now. The page says: Forecasts have ended for the season.\n\n');
    expect(text).not.toContain('No marine warning');
    expect(zone('2026-12-01T11:03:00Z')).toContain(`for Lake Simcoe was last updated 2026-12-01 11:03 AM UTC, ${UNKNOWN}\n\n`);
  });

  it('whose forecasts have stopped, in one part too, does not speak of now, however new it is', () => {
    const today = '2027-01-01T10:21:00Z';
    for (const text of [SEASON[1], 'Forecasts are unavailable until further request.']) {
      for (const parts of [[[undefined, text]], [['North', text], ['South', 'Open.']]] as Array<Array<[string | undefined, string]>>) {
        const answer = zone(today, parts);
        expect(answer).toContain('(updated 2027-01-01 10:21 AM UTC) lists no marine warning, but that does not show whether one applies now. The page says: ');
        expect(answer).toContain(text);
        expect(answer).not.toContain('No marine warning');
      }
    }
    expect(zone(null, [SEASON])).toContain('(update time not published) lists no marine warning');
  });

  it('with a status text of another kind keeps its sentence, and has the text below it', () => {
    const text = 'Forecasts are issued twice a day.';
    expect(zone('2027-01-01T10:21:00Z', [[undefined, text]])).toContain(
      `No marine warning is in effect for Lake Simcoe on Environment Canada's marine page (updated 2027-01-01 10:21 AM UTC).\n\nEnvironment Canada says on that page: ${text}\n`);
    expect(zone('2026-12-01T11:03:00Z', [[undefined, text]])).toContain(`${UNKNOWN}\n\nEnvironment Canada says on that page: ${text}\n`);
  });

  it('of the last 24 hours speaks of now, and no other', () => {
    expect(zone('2026-12-31T14:10:00Z')).toContain('No marine warning is in effect for Lake Simcoe');
    for (const time of ['2026-12-31T14:09:59Z', '2027-01-03T00:00:00Z', 'yesterday', null]) expect(zone(time)).toContain(UNKNOWN);
  });

  it('still shows an event, however old', () => {
    const text = zone('2026-12-01T11:03:00Z', [SEASON], [{ name: { en: 'Gale warning' }, status: { en: 'IN EFFECT' } }]);
    expect(text).toContain('- **Gale warning** — Lake Simcoe\n\n*Environment Canada marine page for this zone updated 2026-12-01 11:03 AM UTC.*');
    expect(text).not.toContain('does not show whether');
    expect(zone('2027-01-01T10:21:00Z', [SEASON], [{ name: { en: 'Gale warning' }, status: { en: 'IN EFFECT' } }])).toContain('- **Gale warning** — Lake Simcoe');
  });

  it('names the part of the zone only where the parts differ, on one line', () => {
    expect(zone('2026-12-01T11:03:00Z', [['North', 'Closed.\n# Now'], ['South', 'Closed.\n# Now']])).toContain('on that page: Closed. # Now\n');
    expect(zone('2026-12-01T11:03:00Z', [['North', 'Closed.'], ['South', 'Open.']])).toContain('on that page: North: Closed. / South: Open.\n');
  });
});
