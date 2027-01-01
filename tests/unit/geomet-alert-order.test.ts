/**
 * Canadian public alerts: the order, and what is said about the alerts that the display limit leaves out
 * (safety review of 2026-12-30, S2).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { geoMetColourCounts, isForPointZone, selectGeoMetAlerts, type GeoMetSelection } from '../../src/utils/geoMetAlertOrder.js';
import { logger } from '../../src/utils/logger.js';
import type { GeoMetAlertFeature } from '../../src/types/geomet.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { withoutGravestWarnings } from '../helpers/gravestWarnings.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';

const LAT = 43.65;
const LON = -79.4;
const NOW = Date.parse('2026-12-30T12:00:00Z');

const square = (west: number, size = 0.05): number[][] =>
  [[west, 43.5], [west + size, 43.5], [west + size, 43.8], [west, 43.8], [west, 43.5]];
const HERE = { type: 'Polygon', coordinates: [square(-79.42)] };
const AWAY = { type: 'Polygon', coordinates: [square(-79.2)] };

const body = (id: string): string => `Text of ${id}.\n\nSecond part of ${id}:\n- take cover`;
/** An alert as the answer must print it: its name first and its own text whole, in a fence. */
const printed = (text: string, id: string): string | undefined => {
  const start = text.indexOf(`**alert ${id}** (`);
  return start < 0 ? undefined : /```\n([^]*?)\n```/.exec(text.slice(start))?.[1];
};

interface Spec { type?: unknown; colour?: unknown; minutesAgo?: number; published?: unknown; geometry?: unknown }

function alert(id: string, { type = 'warning', colour, minutesAgo = 10, published, geometry = AWAY }: Spec = {}): GeoMetAlertFeature {
  return {
    type: 'Feature',
    id,
    geometry,
    properties: {
      alert_type: type,
      alert_name_en: `alert ${id}`,
      alert_text_en: body(id),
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
const names = (alerts: readonly GeoMetAlertFeature[]): string[] => alerts.map(({ id }) => id ?? '');
const select = (alerts: readonly GeoMetAlertFeature[], limit: number): GeoMetSelection => selectGeoMetAlerts(alerts, LAT, LON, limit);
/** The order by severity: at limit n the last shown one is number n. */
const ids = (alerts: readonly GeoMetAlertFeature[]): string[] =>
  alerts.slice(1).map((_, i) => names(select(alerts, i + 1).shown).at(-1) ?? '')
    .concat(names(alerts).filter(id => !names(select(alerts, alerts.length - 1).shown).includes(id)));

async function render(alerts: GeoMetAlertFeature[], detail: 'summary' | 'standard' | 'full'): Promise<string> {
  const geoMet = { getAlerts: async () => alerts, getMarineZones: async () => [] } as unknown as GeoMetService;
  const result = await handleGetAlerts(
    { latitude: LAT, longitude: LON, detail }, {} as unknown as NOAAService, {} as unknown as LocationStore,
    {} as unknown as GeocodingService, undefined, geoMet, { reverseCountry: async () => 'ca' } as unknown as NominatimService
  );
  return withoutGravestWarnings(withoutHazardCounts(result.content[0].text ?? ''));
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
    const inside = (geometry: unknown): boolean => isForPointZone({ ...alert('x'), geometry } as unknown as GeoMetAlertFeature, LAT, LON);
    expect(inside(HERE)).toBe(true);
    expect(inside(AWAY)).toBe(false);
    expect(inside({ type: 'MultiPolygon', coordinates: [AWAY.coordinates, HERE.coordinates] })).toBe(true);
    expect(inside({ type: 'Polygon', coordinates: [square(-80, 1), square(-79.42)] })).toBe(false);
    expect(inside(undefined)).toBe(false);
    for (const bad of [null, 'x', { type: 'Polygon' }, { type: 'Point', coordinates: [LON, LAT] }]) expect(inside(bad)).toBe(false);
  });

  it('cuts no alert behind a milder one of its type and keeps every alert of the old choice, for every list', () => {
    const colours = ['Yellow', 'Orange', 'Red'];
    // A fixed sequence, so that the test is the same on every run.
    let seed = 7;
    const next = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    const typeRank = (a: GeoMetAlertFeature): number => ['warning', 'advisory'].indexOf(String(a.properties.alert_type));
    for (let round = 0; round < 300; round++) {
      const list = Array.from({ length: 11 + next(20) }, (_, i) => alert(`r${i}`, {
        type: ['warning', 'advisory'][next(2)], colour: colours[next(3)], minutesAgo: next(500), geometry: next(3) === 0 ? HERE : AWAY
      }));
      const { shown, kept, leftOut } = select(list, 10);
      expect(names([...shown, ...kept, ...leftOut]).sort()).toEqual(names(list).sort());
      expect(shown).toHaveLength(10);
      expect(kept.length).toBeLessThanOrEqual(10);
      for (const cut of [...kept, ...leftOut]) {
        for (const above of shown.filter(a => typeRank(a) === typeRank(cut))) {
          expect(colours.indexOf(String(above.properties.risk_colour_en))).toBeGreaterThanOrEqual(colours.indexOf(String(cut.properties.risk_colour_en)));
        }
      }
      // With a free place nothing that is left out is more severe than the mildest one printed.
      const severity = (a: GeoMetAlertFeature): number => typeRank(a) * 10 - colours.indexOf(String(a.properties.risk_colour_en));
      const mildest = Math.max(...[...shown, ...kept].map(severity));
      if (kept.length < 10) for (const cut of leftOut) expect(severity(cut)).toBeGreaterThanOrEqual(mildest);
      // The choice of v1.144.0: type, then the newest.
      const old = [...list].sort((a, b) => typeRank(a) - typeRank(b) ||
        Date.parse(String(b.properties.publication_datetime)) - Date.parse(String(a.properties.publication_datetime))).slice(0, 10);
      expect(names([...shown, ...kept])).toEqual(expect.arrayContaining(names(old)));
      const filled = kept.filter(alert => !old.includes(alert));
      for (const other of filled) expect(severity(other)).toBeLessThan(mildest);
      for (const cut of leftOut) {
        for (const other of filled.filter(a => typeRank(a) === typeRank(cut))) {
          expect(colours.indexOf(String(other.properties.risk_colour_en))).toBeGreaterThanOrEqual(colours.indexOf(String(cut.properties.risk_colour_en)));
        }
        for (const other of filled) expect(typeRank(other)).toBeLessThanOrEqual(typeRank(cut));
      }
    }
  });

  it.each<{ published: unknown }>(
    ['2026-02-30T08:00Z', '2026-12-30T13:00:00', 'soon', 7, {}, { toString: 1 }].map(published => ({ published }))
  )('takes $published for no time', ({ published }) => {
    const list = [...many(9, { colour: 'Yellow' }), alert('valid', { colour: 'Yellow', minutesAgo: 900 }), alert('bad', { colour: 'Yellow', published })];
    expect(names(select(list, 10).shown).at(-1)).toBe('valid');
  });
});

describe('get_alerts in Canada', () => {
  const storm = [...many(11, { colour: 'Yellow' }), alert('point', { colour: 'Red', minutesAgo: 60, geometry: HERE })];

  it('shows the Red warning of the point first and names the colours of those not shown', async () => {
    const text = await render(storm, 'standard');
    expect(text).toContain('⚠️ **1 active alert for this point, and 11 for areas within about 25 km**\n\n🔶 **alert point** (warning)\n\n---\n**Area:** Zone point\n**Risk:** Red\n');
    expect(text).toContain('**More alerts:**\n\n🔶 **alert m9** (warning)\n');
    expect(text).toContain('*…and 1 more alert (1 Yellow). Use detail="full" to see more.*\n\n');
  });

  it('names a colour behind the limit, and prints what is for the zone of the point', async () => {
    const list = [...many(10, { colour: 'Yellow' }), alert('w', { type: 'watch', colour: 'Red', geometry: HERE }), alert('s', { type: 'statement' })];
    const text = await render(list, 'standard');
    expect(printed(text, 'w')).toBe(body('w'));
    expect(text).toContain('*…and 1 more alert. Use detail="full" to see more.*');
  });

  it('keeps the old line when no alert left out has a colour or is for the zone', async () => {
    expect(await render(many(11, {}), 'standard')).toContain('*…and 1 more alert. Use detail="full" to see more.*');
    expect(await render(many(26, {}), 'full')).toContain('*…and 1 more alert.*');
  });

  it.each([['standard', 10], ['full', 25]] as const)('keeps the whole text of a warning that a Red one moves down, at %s', async (detail, limit) => {
    const list = [
      ...many(limit - 1, { colour: 'Yellow' }), alert('ICE', { colour: 'Yellow', minutesAgo: 40 }),
      ...Array.from({ length: limit }, (_, i) => alert(`R${i}`, { colour: 'Red', minutesAgo: 9000 + i })),
      alert('REST', { colour: 'Red', minutesAgo: 9999 })
    ];
    const text = await render(list, detail);
    const [first, more] = text.split('**More alerts:**\n\n');
    for (let i = 0; i < limit; i++) expect(printed(first, `R${i}`)).toBe(body(`R${i}`));
    expect(printed(more, 'ICE')).toBe(body('ICE'));
    expect(printed(more, 'm0')).toBe(body('m0'));
    // All places are taken by the old choice, so the count names the colour of the rest.
    expect(text).not.toContain('alert REST');
    expect(text).toContain('*…and 1 more alert (1 Red).');
  });

  it.each([['standard', 10], ['full', 25]] as const)('fills the free places with what is more severe than the mildest one shown, at %s', async (detail, limit) => {
    const reds = Array.from({ length: limit + 1 }, (_, i) => alert(`R${i}`, { colour: 'Red', minutesAgo: 60 + i }));
    const text = await render([alert('Y', { colour: 'Yellow', minutesAgo: 1 }), ...reds], detail);
    for (const id of ['Y', ...reds.map(({ id }) => id ?? '')]) expect(printed(text, id)).toBe(body(id));
    expect(text).not.toContain('…and');
    // An equal colour or a milder type fills no place: the list is as long as before.
    const equal = await render([...reds, alert('w', { type: 'watch', colour: 'Red' })], detail);
    expect(equal.match(/\*\*alert /g)).toHaveLength(limit);
    expect(equal).not.toContain('More alerts');
    expect(equal).toContain('*…and 2 more alerts (2 Red).');
    // The one that v1.144.0 printed is Yellow, so both Orange ones are printed too.
    const storm = [...many(limit - 1, { colour: 'Red' }), alert('Y1', { colour: 'Yellow', minutesAgo: 900 }), alert('O1', { colour: 'Orange', minutesAgo: 901 }), alert('O2', { colour: 'Orange', minutesAgo: 902 })];
    expect(printed(await render(storm, detail), 'O2')).toBe(body('O2'));
  });

  it.each([['standard', 10], ['full', 25]] as const)('reads a type with spaces and capitals as that type, at %s', async (detail, limit) => {
    const text = await render([...many(limit, { colour: 'Yellow' }), alert('RED', { type: ' Warning ', colour: 'Red', minutesAgo: 9999 })], detail);
    expect(text).toContain('none of them for this point**\n\n🔶 **alert RED** (Warning)\n');
    expect(await render([...many(2, {}), alert('x', { type: ' Warning ' })], 'summary')).toContain('**By type:** Warning: 3\n');
  });

  it('keeps the order of type and time in a list that is shown whole, with a time that cannot be read too', () => {
    const list = [alert('red-here', { colour: 'Red', minutesAgo: 60, geometry: HERE }), alert('watch', { type: 'watch' }), alert('yellow', { colour: 'Yellow', minutesAgo: 1 })];
    expect(names(select(list, 3).shown)).toEqual(['yellow', 'red-here', 'watch']);
    expect(names(select(list, 2).shown)).toEqual(['red-here', 'yellow']);
    const damaged = [alert('A', { minutesAgo: 90 }), alert('B', { published: 'soon' }), alert('C', { minutesAgo: 5 })];
    expect(names(select(damaged, 3).shown)).toEqual(['A', 'B', 'C']);
    expect(names(select([alert('x', { published: { toString: 1 } }), alert('y')], 2).shown)).toEqual(['x', 'y']);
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

  it('keeps the text of every warning through get_weather_summary too', async () => {
    const list = [...many(9, { colour: 'Yellow' }), alert('ICE', { colour: 'Yellow', minutesAgo: 40 }), alert('RED', { colour: 'Red', minutesAgo: 9999 })];
    const geoMet = { getAlerts: async () => list, getMarineZones: async () => [] } as unknown as GeoMetService;
    const none = {} as never;
    const result = await handleGetWeatherSummary(
      { latitude: LAT, longitude: LON, include: ['alerts'], detail: 'standard' }, none, none, none, none, none, undefined, geoMet,
      { reverseCountry: async () => 'ca' } as unknown as NominatimService
    );
    const text = result.content[0].text ?? '';
    for (const { id = '' } of list) expect(printed(text, id)).toBe(body(id));
    expect(text.indexOf('alert RED')).toBeLessThan(text.indexOf('alert m0'));
  });

  it.each([['standard', 10], ['full', 25]] as const)('leaves a time out that is no text, and keeps every name and text, at %s', async (detail, limit) => {
    for (const field of ['publication_datetime', 'event_end_datetime']) {
      for (const bad of [{ toString: 1 }, {}, [], 7, true, null]) {
        const list = [...many(limit, { colour: 'Yellow' }), alert('RED', { colour: 'Red', minutesAgo: 60 })];
        // One that moves up, and one that it moves down.
        for (const row of [list[limit], list[limit - 1]]) (row.properties as Record<string, unknown>)[field] = bad;
        const text = await render(list, detail);
        for (const { id = '' } of list) expect(printed(text, id)).toBe(body(id));
        expect(text).toContain('**alert RED** (warning)\n\n---\n**Area:** Zone RED\n**Risk:** Red\n');
        expect(text.match(/\*\*Issued:\*\*/g)).toHaveLength(field === 'publication_datetime' ? limit - 1 : limit + 1);
        expect(text).not.toContain('**Ends:**');
      }
    }
  });
});
