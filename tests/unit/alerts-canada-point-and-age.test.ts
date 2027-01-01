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
import { arrangeGeoMetAlerts, isForPointZone, selectGeoMetAlerts } from '../../src/utils/geoMetAlertOrder.js';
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

describe('a list of Canadian alerts that is longer than the limit', () => {
  const LOCAL = WOOD_BUFFALO.find(({ properties }) => properties.feature_name_en?.includes('Fort McMurray and Anzac')) as GeoMetAlertFeature;
  const NEARBY = WOOD_BUFFALO.find(alert => alert !== LOCAL) as GeoMetAlertFeature;
  const copy = (alert: GeoMetAlertFeature, name: string, over: Record<string, unknown> = {}): GeoMetAlertFeature =>
    ({ ...alert, id: name, properties: { ...alert.properties, alert_name_en: name, alert_text_en: `Text of ${name}.`, ...over } }) as GeoMetAlertFeature;
  const printed = (text: string): string[] => [...text.matchAll(/🔶 \*\*(.*?)\*\* \(/g)].map(([, name]) => name);
  const numbers = (count: number): string[] => Array.from({ length: count }, (_, i) => `warning ${i}`);
  const OPEN = { expiration_datetime: '2027-01-02T06:00:00Z', event_end_datetime: '2027-01-02T09:00:00Z' };
  const OVER = { ...OPEN, expiration_datetime: '2027-01-02T02:06:00Z', publication_datetime: '2027-01-02T00:00:00Z' };

  it.each([['standard', 11], ['full', 26]] as const)('loses none of them to one that is kept for its event, at %s', async (detail, count) => {
    vi.setSystemTime('2027-01-02T02:10:00Z');
    for (const alert of [LOCAL, NEARBY]) {
      const list = numbers(count).map((name, i) => copy(alert, name, i === count - 1 ? OVER : OPEN));
      const text = await ask(FORT_MCMURRAY, list, detail);
      expect(printed(text).sort()).toEqual(numbers(count).sort());
      for (const name of numbers(count)) expect(text).toContain(`Text of ${name}.`);
      expect(text).not.toContain('…and');
    }
  });

  it.each([1798848000000, true, '2027-01-02T01:00:00Z'])('gives a newer one with the message end %j no place of an open one', async end => {
    vi.setSystemTime('2027-01-02T02:10:00Z');
    const late = ['late A', 'late B', 'late C'].map(name => copy(NEARBY, name, { ...OVER, expiration_datetime: end }));
    const open = numbers(10).map(name => copy(NEARBY, name, { ...OPEN, publication_datetime: '2027-01-01T10:00:00Z' }));
    expect(printed(await ask(FORT_MCMURRAY, [...open, ...late], 'standard')).sort()).toEqual(['late A', 'late B', 'late C', ...numbers(10)].sort());
  });

  it('has a line between the gravest ones and those whose message has ended, at summary', async () => {
    vi.setSystemTime('2027-01-02T02:10:00Z');
    const red = { risk_colour_en: 'Red' };
    const both = await ask(FORT_MCMURRAY, [copy(LOCAL, 'open', { ...OPEN, ...red }), copy(LOCAL, 'late', { ...OVER, ...red })], 'summary');
    expect(both).toMatch(/\n- Red: open [^\n]*\n\nMessage ended, event goes on:\n\n- Red: late [^\n]*\n\n\*Counts only/);
    expect(await ask(FORT_MCMURRAY, [copy(LOCAL, 'open', { ...OPEN, ...red })], 'summary')).not.toContain('Message ended');
  });

  it.each([['standard', 10], ['full', 25]] as const)('has the one for the point first, and all that stood there before, at %s', async (detail, count) => {
    const red = numbers(count).map(name => copy(NEARBY, name, { risk_colour_en: 'Red', publication_datetime: '2027-01-01T10:05:00Z' }));
    for (const published of ['2027-01-01T10:08:00Z', '2027-01-01T10:00:00Z']) {
      const text = await ask(FORT_MCMURRAY, [...red, copy(LOCAL, 'LOCAL', { risk_colour_en: 'Yellow', publication_datetime: published })], detail);
      expect(printed(text)).toEqual(['LOCAL', ...numbers(count)]);
    }
  });

  it('says at summary that the counts hold the areas nearby too, and the colours for the point', async () => {
    const near = ['a', 'b'].map(name => copy(NEARBY, name, { risk_colour_en: 'Red' }));
    const own = (colour: unknown): GeoMetAlertFeature => copy(LOCAL, `own ${String(colour)}`, { risk_colour_en: colour });
    const summary = (list: GeoMetAlertFeature[]): Promise<string> => ask(FORT_MCMURRAY, list, 'summary');
    expect(await summary([...near, own('Yellow')])).toContain('km**\n\n*The counts below are for all 3 alerts. For this point: 1 Yellow.*\n\n**By type:**');
    expect(await summary([...near, own('Yellow'), own('Red')])).toContain('for all 4 alerts. For this point: 1 Red, 1 Yellow.*');
    expect(await summary([...near, own(null)])).toContain('*The counts below are for all 3 alerts.*');
    expect(await summary(near)).toContain('*The counts below are for the areas nearby, not for this point.*\n\n**By type:**');
    expect(await summary([own('Yellow')])).not.toContain('The counts below');
  });

  it('names at summary what it named before, and what is for the point or kept for its event beside it', async () => {
    vi.setSystemTime('2027-01-02T02:10:00Z');
    const list = [
      ...numbers(12).map(name => copy(NEARBY, name, { ...OPEN, risk_colour_en: 'Orange' })),
      ...['late A', 'late B'].map(name => copy(NEARBY, name, { ...OVER, risk_colour_en: 'Red' })), copy(LOCAL, 'local', { ...OPEN, risk_colour_en: 'Yellow' })
    ];
    const line = (await ask(FORT_MCMURRAY, list, 'summary')).split('\n').find(text => text.startsWith('**By hazard:**')) ?? '';
    for (const name of [...numbers(10), 'late A', 'late B', 'local']) expect(line).toContain(`${name}: 1`);
    expect(line).toContain('others: 2');
  });

  it('counts a damaged outline, and a point at the edge of one, as for the point', async () => {
    const outline = (NEARBY.geometry as { coordinates: unknown }).coordinates;
    const box = (rest: unknown[] = []): unknown => [[-111.38, 56.7], [-111.18, 56.7], [-111.18, 56.8], [-111.38, 56.8], ...rest];
    const closed = [-111.38, 56.7];
    const at = async (geometry: unknown, longitude = -111.38): Promise<boolean> =>
      (await ask({ latitude: 56.727, longitude }, [{ ...LOCAL, geometry } as GeoMetAlertFeature])).includes('**1 active alert found**\n');
    expect(await at({ type: 'MultiPolygon', coordinates: [outline, null] })).toBe(true);
    for (const ring of [[closed, closed, closed], box(), box([null, closed]), [closed, [-111.28, 56.8], [-111.18, 56.9], closed]]) {
      expect(await at({ type: 'Polygon', coordinates: [ring] }, -112)).toBe(true);
    }
    const whole = { type: 'Polygon', coordinates: [box([closed])] };
    for (const longitude of [-111.38, -111.38001, -111.385]) expect(await at(whole, longitude)).toBe(true);
    expect(await at(whole, -111.4)).toBe(false);
    expect(await at({ type: 'Polygon', coordinates: [outline] }, -112)).toBe(true); // One level of brackets too many.
  });

  it('prints for every list what was printed without the alerts kept for their event', () => {
    let seed = 11;
    const next = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    const now = Date.parse('2027-01-02T02:10:00Z');
    for (let round = 0; round < 400; round++) {
      const list = Array.from({ length: 1 + next(40) }, (_, i) => copy(next(3) === 0 ? LOCAL : NEARBY, `r${i}`, {
        ...(next(3) === 0 ? { ...OVER, expiration_datetime: [OVER.expiration_datetime, 1798848000000, true][next(3)] } : OPEN), alert_type: ['warning', 'watch', 'statement'][next(3)], risk_colour_en: ['Red', 'Orange', 'Yellow', null][next(4)],
        publication_datetime: new Date(now - next(900) * 60_000).toISOString()
      }));
      const { latitude, longitude } = FORT_MCMURRAY;
      const { first, more, leftOut } = arrangeGeoMetAlerts(list, latitude, longitude, 10, now);
      const before = selectGeoMetAlerts(list.filter(({ properties }) => properties.expiration_datetime === OPEN.expiration_datetime), latitude, longitude, 10);
      expect([...first, ...more, ...leftOut].map(({ id }) => id).sort()).toEqual(list.map(({ id }) => id).sort());
      for (const alert of [...before.shown, ...before.kept]) expect(leftOut).not.toContain(alert);
      const own = list.filter(alert => isForPointZone(alert, latitude, longitude));
      expect(new Set(first.slice(0, own.length))).toEqual(new Set(own));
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
    for (const bad of ['2027-01-02T02:09:00', '2026-02-30T09:00:00Z', 0, true, '', { toString: 0 }]) {
      expect(at('2027-02-01T00:00:00Z', { event_end_datetime: bad })).toBe(1);
      expect(at('2027-02-01T00:00:00Z', { expiration_datetime: bad })).toBe(1);
    }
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
    for (const text of [SEASON[1], 'Forecasts are unavailable until further request.', 'Forecasts are not currently available.', 'Forecasts are no longer issued.', 'No forecast is available.',
      'Forecasts were terminated.', 'The forecast has ceased.', 'Forecasts stopped.', 'Forecasts are discontinued.', "Forecasts aren't available.", 'The forecast isn’t issued.']) {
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
    expect(zone('2027-01-01T14:15:00Z')).toContain('No marine warning is in effect for Lake Simcoe');
    expect(zone('2027-01-02T02:10:00Z')).toContain(
      `Environment Canada's marine page for Lake Simcoe has an update time that is still ahead (2027-01-02 2:10 AM UTC), ${UNKNOWN}`);
    for (const time of ['2026-12-31T14:09:59Z', '2027-01-01T14:15:01Z', '2027-01-02T02:10:00Z', '2027-01-03T00:00:00Z', 'yesterday', null]) expect(zone(time)).toContain(UNKNOWN);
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
  it('prints every different status text, and none of them formats another', () => {
    const texts = ['~~A', 'Forecasts have ended for the season.', 'C~~', 'D', 'E', 'F', '✅ G'];
    expect(zone('2027-01-01T10:21:00Z', texts.map(text => [undefined, text]))).toContain(
      'The page says: ∼∼A / Forecasts have ended for the season. / C∼∼ / D / E / F / G\n');
  });
});
