/**
 * Canadian public alerts: the order, and what is said about the alerts that the display limit leaves out
 * (safety review of 2026-12-30, S2).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { geoMetColourCounts, isForPointZone, sortGeoMetAlerts } from '../../src/utils/geoMetAlertOrder.js';
import { logger } from '../../src/utils/logger.js';
import type { GeoMetAlertFeature } from '../../src/types/geomet.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

const LAT = 43.65;
const LON = -79.4;
const NOW = Date.parse('2026-12-30T12:00:00Z');

const square = (west: number, size = 0.05): number[][] =>
  [[west, 43.5], [west + size, 43.5], [west + size, 43.8], [west, 43.8], [west, 43.5]];
const HERE = { type: 'Polygon', coordinates: [square(-79.42)] };
const AWAY = { type: 'Polygon', coordinates: [square(-79.2)] };

interface Spec { type?: unknown; colour?: unknown; minutesAgo?: number; published?: unknown; geometry?: unknown }

function alert(id: string, { type = 'warning', colour, minutesAgo = 10, published, geometry = AWAY }: Spec = {}): GeoMetAlertFeature {
  return {
    type: 'Feature',
    id,
    geometry,
    properties: {
      alert_type: type,
      alert_name_en: `alert ${id}`,
      status_en: 'issued',
      feature_name_en: `Zone ${id}`,
      feature_id: id,
      risk_colour_en: colour,
      publication_datetime: published ?? new Date(NOW - minutesAgo * 60_000).toISOString(),
      expiration_datetime: '2099-01-01T00:00:00Z'
    }
  } as unknown as GeoMetAlertFeature;
}
const many = (n: number, spec: Spec): GeoMetAlertFeature[] => Array.from({ length: n }, (_, i) => alert(`m${i}`, { ...spec, minutesAgo: 5 + i }));
const ids = (alerts: readonly GeoMetAlertFeature[]): string[] => sortGeoMetAlerts(alerts, LAT, LON, 1).map(({ id }) => id ?? '');

async function render(alerts: GeoMetAlertFeature[], detail: 'summary' | 'standard' | 'full'): Promise<string> {
  const geoMet = { getAlerts: async () => alerts, getMarineZones: async () => [] } as unknown as GeoMetService;
  const result = await handleGetAlerts(
    { latitude: LAT, longitude: LON, detail }, {} as unknown as NOAAService, {} as unknown as LocationStore,
    {} as unknown as GeocodingService, undefined, geoMet, { reverseCountry: async () => 'ca' } as unknown as NominatimService
  );
  return result.content[0].text ?? '';
}

beforeEach(() => {
  for (const level of ['info', 'warn', 'error', 'debug'] as const) vi.spyOn(logger, level).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('the order of the Canadian alerts that are more than the display limit', () => {
  it('is type, colour, the zone of the point, then the newest', () => {
    expect(ids([
      alert('statement', { type: 'statement', minutesAgo: 1 }),
      alert('red-watch', { type: 'watch', colour: 'Red', minutesAgo: 1 }),
      alert('yellow-new', { colour: 'Yellow', minutesAgo: 1 }),
      alert('yellow-here', { colour: 'yellow', minutesAgo: 90, geometry: HERE }),
      alert('orange', { colour: 'Orange', minutesAgo: 50 }),
      alert('red-old', { colour: 'RED', minutesAgo: 80 }),
      alert('red-here', { colour: 'red', minutesAgo: 95, geometry: HERE })
    ])).toEqual(['red-here', 'red-old', 'orange', 'yellow-here', 'yellow-new', 'red-watch', 'statement']);
  });

  it.each([null, undefined, '', 'Purple', 7, { en: 'Red' }])('puts the colour %j between Orange and Yellow, the lowest', colour => {
    expect(ids([
      alert('yellow', { colour: 'Yellow', minutesAgo: 1 }), alert('unknown', { colour, minutesAgo: 60 }), alert('orange', { colour: 'Orange', minutesAgo: 90 })
    ])).toEqual(['orange', 'unknown', 'yellow']);
  });

  it('takes an unreadable time for the oldest, wherever it stands in the list', () => {
    const list = [alert('a', { minutesAgo: 5 }), alert('bad', { published: 'soon' }), alert('b', { minutesAgo: 1 })];
    expect(ids(list)).toEqual(['b', 'a', 'bad']);
    expect(ids([...list].reverse())).toEqual(['b', 'a', 'bad']);
  });

  it('reads a hole and several polygons, and an area that cannot be read is not the zone of the point', () => {
    const inside = (geometry: unknown): boolean => isForPointZone(alert('x', { geometry }), LAT, LON);
    expect(inside(HERE)).toBe(true);
    expect(inside(AWAY)).toBe(false);
    expect(inside({ type: 'MultiPolygon', coordinates: [AWAY.coordinates, HERE.coordinates] })).toBe(true);
    expect(inside({ type: 'Polygon', coordinates: [square(-80, 1), square(-79.42)] })).toBe(false);
    for (const bad of [null, undefined, 'x', { type: 'Polygon' }, { type: 'Point', coordinates: [LON, LAT] }]) expect(inside(bad)).toBe(false);
  });

  it('never cuts an alert behind a milder one of its type, for every pair of lists', () => {
    const severity = (colour: unknown): number => ['Yellow', 'Orange', 'Red'].indexOf(String(colour));
    const colours = ['Red', 'Orange', 'Yellow'];
    // A fixed sequence, so that the test is the same on every run.
    let seed = 7;
    const next = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    for (let round = 0; round < 300; round++) {
      const list = Array.from({ length: 14 }, (_, i) => alert(`r${i}`, {
        type: ['warning', 'advisory'][next(2)], colour: colours[next(3)], minutesAgo: next(500), geometry: next(3) === 0 ? HERE : AWAY
      }));
      const sorted = sortGeoMetAlerts(list, LAT, LON, 10);
      for (const cut of sorted.slice(10)) {
        for (const shown of sorted.slice(0, 10).filter(({ properties }) => properties.alert_type === cut.properties.alert_type)) {
          expect(severity(shown.properties.risk_colour_en)).toBeGreaterThanOrEqual(severity(cut.properties.risk_colour_en));
        }
      }
    }
  });
});

describe('get_alerts in Canada', () => {
  const storm = [...many(11, { colour: 'Yellow' }), alert('point', { colour: 'Red', minutesAgo: 60, geometry: HERE })];

  it('shows the Red warning of the point first and names the colours of those not shown', async () => {
    const text = await render(storm, 'standard');
    expect(text).toContain('⚠️ **12 active alerts found**\n\n🔶 **alert point** (warning)\n\n---\n**Area:** Zone point\n**Risk:** Red\n');
    expect(text).toContain('*…and 2 more alerts (2 Yellow). Use detail="full" to see more.*\n\n');
  });

  it('names a colour and the zone of the point behind the limit', async () => {
    const list = [...many(10, { colour: 'Yellow' }), alert('w', { type: 'watch', colour: 'Red', geometry: HERE }), alert('s', { type: 'statement' })];
    expect(await render(list, 'standard')).toContain(
      '*…and 2 more alerts (1 Red, 1 no colour; 1 of them for the zone of this place). Use detail="full" to see more.*'
    );
  });

  it('keeps the old line when no alert left out has a colour or is for the zone', async () => {
    expect(await render(many(11, {}), 'standard')).toContain('*…and 1 more alert. Use detail="full" to see more.*');
    expect(await render(many(26, {}), 'full')).toContain('*…and 1 more alert.*');
  });

  it('keeps the order of type and time in a list that is shown whole', () => {
    const list = [alert('red-here', { colour: 'Red', minutesAgo: 60, geometry: HERE }), alert('watch', { type: 'watch' }), alert('yellow', { colour: 'Yellow', minutesAgo: 1 })];
    expect(sortGeoMetAlerts(list, LAT, LON, 3).map(({ id }) => id)).toEqual(['yellow', 'red-here', 'watch']);
    expect(sortGeoMetAlerts(list, LAT, LON, 2).map(({ id }) => id)).toEqual(['red-here', 'yellow', 'watch']);
  });

  it('counts the colours at summary, the most severe first', async () => {
    expect(await render(storm, 'summary')).toContain('**By type:** Warning: 12\n\n**By colour:** Red: 1 | Yellow: 11\n\n*Counts only');
    expect(await render(many(2, {}), 'summary')).toContain('**By type:** Warning: 2\n\n*Counts only');
  });

  it('never prints a colour text that it does not know in a count', () => {
    expect(geoMetColourCounts([alert('a', { colour: '# Purple' }), alert('b', { colour: 'Yellow' })])).toEqual([
      { colour: 'Yellow', count: 1 }, { colour: 'another colour', count: 1 }
    ]);
  });
});
