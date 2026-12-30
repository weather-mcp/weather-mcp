/**
 * What the England river report may say about a gauge that it does not list: no "nearest" outside
 * the radius, a dropped entry stated, a failed country lookup stated, a level with the station's
 * offset taken off twice left out, and a borehole never a river gauge.
 *
 * Raw bodies go through the real `EnvironmentAgencyService` and the real handler; only the HTTP
 * client's `get` is replaced. Distances and texts are literals (G160). The clock is fixed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { EAStation } from '../../src/types/environmentAgency.js';
import { filterStationsWithRiverName, hasUnreadableRiverName, stationRiverName } from '../../src/utils/eaGauges.js';
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

const NOW = Date.parse('2026-12-24T12:00:00Z');

/** Positions around 52.5, -1.5. */
const AT_17_5 = { lat: 52.6, long: -1.3 }; // 17.5 km (10.9 mi)
const AT_23_7 = { lat: 52.5, long: -1.15 }; // 23.7 km (14.7 mi)
const AT_31_5 = { lat: 52.7, long: -1.17 }; // outside a 25 km search

interface Measure {
  qualifier: string;
  unitName: string;
  value?: number;
  /** Age of the reading in minutes. */
  age?: number;
}
const measure = (qualifier: string, value: number, unitName = 'm', age = 5): Measure => ({ qualifier, unitName, value, age });

/** One raw station with its readings. */
interface Sent {
  station: Record<string, unknown>;
  readings: Array<{ measure: string; dateTime: string; value: number }>;
}
function raw(id: string, measures: Measure[], fields: Record<string, unknown>): Sent {
  const readings: Sent['readings'] = [];
  const list = measures.map(({ qualifier, unitName, value, age = 5 }, i) => {
    const measureId = `${id}-${i}`;
    if (value !== undefined) {
      readings.push({ measure: measureId, dateTime: new Date(NOW - age * 60_000).toISOString(), value });
    }
    return { '@id': measureId, qualifier, unitName, parameter: 'level' };
  });
  return { station: { notation: id, label: id, ...AT_17_5, measures: list, ...fields }, readings };
}
const river = (id: string, fields: Record<string, unknown> = {}, measures = [measure('Stage', 2)]): Sent =>
  raw(id, measures, { riverName: `River ${id}`, ...fields });
const borehole = (id: string, fields: Record<string, unknown> = {}, measures = [measure('Groundwater', 103.89, 'mAOD')]): Sent =>
  raw(id, measures, { riverName: 'Groundwater Level', ...fields });

/** A real service whose client answers from `sent`, plus `extra` raw list entries. */
function serviceFor(sent: Sent[], extra: unknown[] = []) {
  const service = new EnvironmentAgencyService();
  const get = vi.fn(async (url: string) => {
    if (url.endsWith('/id/stations')) return { data: { items: [...extra, ...sent.map(({ station }) => station)] } };
    if (url.endsWith('/data/readings')) return { data: { items: [...sent.flatMap(({ readings }) => readings), { measure: 'other', dateTime: '2026-12-24T11:50:00Z', value: 1 }] } };
    return { data: { items: { stageScale: { typicalRangeLow: 0.5, typicalRangeHigh: 3 } } } };
  });
  (service as unknown as { client: { get: typeof get } }).client.get = get;
  return { service, get };
}

async function ask(service: EnvironmentAgencyService, args: Record<string, unknown> = {}): Promise<string> {
  const result = await handleGetRiverConditions(
    { latitude: 52.5, longitude: -1.5, source: 'ea', units: 'metric', ...args },
    {} as NOAAService,
    {} as LocationStore,
    {} as GeocodingService,
    {} as OpenMeteoService,
    undefined,
    service
  );
  expect(result.isError).toBeUndefined();
  return textOf(result);
}
const report = (sent: Sent[], args: Record<string, unknown> = {}, extra: unknown[] = []): Promise<string> =>
  ask(serviceFor(sent, extra).service, args);

const headings = (text: string): string[] => text.split('\n').filter((line) => line.startsWith('### '));
const stationLines = (text: string): string[] => text.split('\n').filter((line) => line.startsWith('- **Station'));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a gauge outside the radius is never called the nearest', () => {
  const tide = raw('T', [{ qualifier: 'Tidal Level', unitName: 'mAOD' }], {});
  const level = raw('U', [measure('Stage', 1)], {});
  const silent = raw('S', [{ qualifier: 'Stage', unitName: 'm' }], {});

  it.each([
    ['nothing inside', [], 'river gauge'],
    ['a tidal station inside', [tide], 'river gauge'],
    ['a station with a level inside', [level], 'station with a river name'],
    ['a station with no level inside', [silent], 'station with a river name']
  ])('%s', async (_name, inside, noun) => {
    const text = await report([...inside, river('Far', AT_31_5)]);
    expect(text).toContain(` A ${noun} was found outside the radius, 31.5 km (19.6 mi) away; another may be nearer.`);
    expect(text).not.toMatch(/nearest (river gauge|station with a river name)/);
    const edge = await report([...inside, river('Edge', { lat: 52.55, long: -1.860887 })]);
    expect(edge).toContain(` A ${noun} was found just outside the radius.`);
    expect(edge).not.toMatch(/nearest (river gauge|station with a river name)/);
  });
});

describe('a river name behind many blank ones', () => {
  it.each([8, 9, 40])('is read after the borehole name and %i blank members', async (blanks) => {
    const mixed = raw('M', [measure('Stage', 1)], { riverName: ['Groundwater Level', ...Array<string>(blanks).fill(''), 'River Wey'] });
    const alone = await serviceFor([mixed]).service.getStationsNear(52.5, -1.5, 25);
    expect(alone.stations).toHaveLength(1);
    expect(alone.unreadable).toBeUndefined();
    const text = await report([mixed, river('A')]);
    expect(text).toContain('**Found 2 river gauges**');
    expect(headings(text).some((line) => line.startsWith('### River Wey'))).toBe(true);
  });
});

describe('an entry that could not be read', () => {
  const ONE =
    "📊 **Found 1 river gauge**\n\n*Note: 1 entry in the Environment Agency's list could not be read, so a nearer river gauge may be missing here.*\n\n### River A — A\n";
  const BAD = { notation: 'BAD', riverName: { a: 1 }, ...AT_17_5 };

  it('is stated directly under the count, also from the cache', async () => {
    const { service, get } = serviceFor([river('A')], [BAD]);
    expect(await ask(service)).toContain(ONE);
    expect(await ask(service)).toContain(ONE);
    expect(get.mock.calls.filter(([url]) => url.endsWith('/id/stations'))).toHaveLength(1);
  });

  it('is counted', async () => {
    expect(await report([river('A')], {}, [BAD, null])).toContain(
      "**Found 1 river gauge**\n\n*Note: 2 entries in the Environment Agency's list could not be read, so a nearer river gauge may be missing here.*\n\n"
    );
  });

  it('gets no note when there is none', async () => {
    const text = await report([river('A')]);
    expect(text).toContain('**Found 1 river gauge**\n\n### River A — A\n');
    expect(text).not.toContain('could not be read');
  });

  it('is not a count for a list over the limit', async () => {
    const many = Array.from({ length: 10_001 }, (_, i) => ({ notation: `S${i}`, riverName: 'R' }));
    const { service } = serviceFor([], [null, ...many]);
    expect(await service.getStationsNear(52.5, -1.5, 25)).toStrictEqual({ stations: [], truncated: true });
    expect(await service.getStationsNear(52.5, -1.5, 25)).toStrictEqual({ stations: [], truncated: true });
    expect(await ask(service)).not.toContain('could not be read');
  });

  it.each([
    ['alone', []],
    ['with a gauge outside the radius', [river('Far', AT_31_5)]],
    ['with a borehole inside', [borehole('B')]]
  ])('makes the answer an error with no gauge inside the radius: %s', async (_name, sent) => {
    await expect(report(sent, {}, [BAD])).rejects.toThrow('Environment Agency flood-monitoring response is not usable');
  });
});

describe('the model answer after a failed country lookup', () => {
  const NOTE =
    '*Note: the country lookup failed, so no measured river gauge was read for this point. For a place in England, call again with `source: "ea"` to read the Environment Agency\'s gauges.*';
  const CAVEAT_THEN_NOTE = `and the forecast ensemble.\n\n${NOTE}\n\n`;
  const failing = (): Promise<string | null> => Promise.reject(new Error('lookup down'));

  /** Nine cells; with `flow` the centre one has a river. */
  const cells = (flow?: number): unknown[] =>
    Array.from({ length: 9 }, () => ({
      latitude: 51.5,
      longitude: -0.1,
      utc_offset_seconds: 0,
      daily: { time: ['2026-12-23', '2026-12-24', '2026-12-25'], river_discharge: [flow ?? null, flow ?? null, flow ?? null] }
    }));

  async function model(
    lookup: () => Promise<string | null>,
    { args = {}, flow, countryCode }: { args?: Record<string, unknown>; flow?: number; countryCode?: string } = {}
  ) {
    const { service, get } = serviceFor([river('A', { lat: 52.7, long: -2.75 })]);
    const store = { get: () => ({ name: 'Home', latitude: 52.7, longitude: -2.75, country_code: countryCode }) };
    const result = await handleGetRiverConditions(
      { ...(countryCode === undefined ? { latitude: 52.7, longitude: -2.75 } : { location_name: 'home' }), ...args },
      {} as NOAAService,
      store as unknown as LocationStore,
      {} as GeocodingService,
      { getRiverDischarge: vi.fn().mockResolvedValue(cells(flow)) } as unknown as OpenMeteoService,
      { reverseCountry: vi.fn(lookup) } as unknown as NominatimService,
      service
    );
    expect(result.isError).toBeUndefined();
    return { text: textOf(result), agencyCalls: get.mock.calls.length };
  }

  it.each([['with a river in the model', 12], ['with no river in the model', undefined]])(
    'says under the caveat that no gauge was read: %s',
    async (_name, flow) => {
      const { text, agencyCalls } = await model(failing, { flow });
      expect(text).toContain(CAVEAT_THEN_NOTE);
      expect(text.indexOf(NOTE)).toBeLessThan(text.indexOf(flow === undefined ? 'No river data' : '## Current Discharge'));
      expect(text.includes('No river data')).toBe(flow === undefined);
      expect(agencyCalls).toBe(0);
    }
  );

  it('says nothing when the lookup answers with no country, or with another one', async () => {
    for (const code of [null, 'ie']) {
      expect((await model(async () => code, { flow: 12 })).text).not.toContain('country lookup');
    }
  });

  it('says nothing for gb, or for a saved country code', async () => {
    const looked = await model(async () => 'gb');
    expect(looked.text).toContain('Found 1 river gauge');
    expect(looked.text).not.toContain('country lookup');
    expect((await model(failing, { countryCode: 'GB' })).text).not.toContain('country lookup');
    expect((await model(failing, { countryCode: 'IE', flow: 12 })).text).not.toContain('country lookup');
  });

  it('says nothing for a forced model, or for a point outside the box', async () => {
    expect((await model(failing, { args: { source: 'openmeteo' }, flow: 12 })).text).not.toContain('country lookup');
    const rotterdam = { latitude: 51.92, longitude: 4.48 };
    expect((await model(failing, { args: rotterdam, flow: 12 })).text).not.toContain('country lookup');
  });
});

describe('a level with the offset of the station taken off twice', () => {
  const NOTHING_SHOWN =
    '- **Level:** not shown. The Environment Agency sent a reading for this gauge, but its date, value or unit cannot be right. This does not mean that the level is normal.';
  const NOT_SHOWN = '- **Not shown:** a reading that this tool would use first, because its date, value or unit cannot be right';
  const gauge = (value: number, datumOffset: unknown, unitName = 'mASD', more: Measure[] = [], qualifier = 'Stage'): Promise<string> =>
    report([river('G', { datumOffset }, [measure(qualifier, value, unitName), ...more])]);

  it.each([
    ['Downham Lane', -27.654, 28, 'Stage'],
    ['Penryn Trelawney Park', -13.013, 13, 'Downstream Stage'],
    ['Ferring Outfall', -3.405, 4.324, 'Stage']
  ])('is not shown, and the gauge is still counted: %s', async (_name, value, offset, qualifier) => {
    const text = await gauge(value, offset, 'mASD', [], qualifier);
    expect(text).toContain('**Found 1 river gauge**');
    expect(text).toContain(`${NOTHING_SHOWN}\n`);
    expect(text).not.toContain('typical range:**');
    expect(text).not.toContain(value.toFixed(2));
  });

  it('is one below minus half of the offset, not at it', async () => {
    expect(await gauge(-5, 10)).toContain('- **Level:** -5.00 m above the gauge datum');
    expect(await gauge(-5.001, 10)).toContain(NOTHING_SHOWN);
  });

  it('is judged only for an offset above 1 m that is a number', async () => {
    expect(await gauge(-0.9, 1)).toContain('- **Level:** -0.90 m');
    expect(await gauge(-0.9, 1.01)).toContain(NOTHING_SHOWN);
    for (const offset of [undefined, null, '28', [28], -28, 0]) {
      expect(await gauge(-27.654, offset)).toContain('- **Level:** -27.65 m');
    }
  });

  it.each(['m', 'mAOD', '---'])('is never judged in %s', async (unitName) => {
    expect(await gauge(-27.654, 28, unitName)).toContain('- **Level:** -27.65 m');
  });

  it.each([
    ['Groundwater', -35, 60],
    ['Tidal Level', -2.5, 1.5]
  ])('is never judged for a %s measure', async (qualifier, value, offset) => {
    expect(await gauge(value, offset, 'mASD', [], qualifier)).toContain(`- **Level:** ${value.toFixed(2)} m`);
  });

  it('is never judged at a borehole', async () => {
    const [line] = stationLines(await report([borehole('B', { datumOffset: 60 }, [measure('Groundwater', -35, 'mASD')])]));
    expect(line).toContain('Groundwater level -35.00 m');
  });

  it('gives way to a good second measure, and is stated', async () => {
    const text = await gauge(-27.654, 28, 'mASD', [measure('Downstream Stage', 0.8, 'mASD')]);
    expect(text).toContain('- **Level:** 0.80 m, downstream of the structure');
    expect(text).toContain(NOT_SHOWN);
  });

  it('is not shown for a station with no river name', async () => {
    const unnamed = (more: Measure[]): Sent => raw('U', [measure('Stage', -27.654, 'mASD'), ...more], { datumOffset: 28 });
    const text = await report([unnamed([]), river('A')]);
    expect(stationLines(text)).toEqual([]);
    expect(text).toContain('1 more level station within 25 km has no river name and is not listed.');
    const [line] = stationLines(await report([unnamed([measure('Downstream Stage', 0.8)])]));
    expect(line).toContain('Water level downstream of the structure 0.80 m');
    expect(line).toContain('A reading that this tool would use first is not shown');
  });
});

describe('a groundwater station is not a river gauge', () => {
  const LINE =
    '- **Station B:** Hodcott, 17.5 km (10.9 mi) away. Groundwater level 103.89 m above Ordnance Datum (a water-surface elevation, not river depth), not a river level, observed 5 minutes ago.';

  it('is listed after the river gauges and never takes the place of one', async () => {
    const five = ['A', 'C', 'D', 'E', 'F'].map((id) => river(id, AT_23_7));
    const text = await report([borehole('B', { label: 'Hodcott' }), ...five]);
    expect(text).toContain('**Found 5 river gauges**');
    expect(headings(text)).toEqual(['### River A — A', '### River C — C', '### River D — D', '### River E — E', '### River F — F']);
    expect(text).toContain('Also 1 level station with no river name that reports a level, listed below the river gauges.');
    expect(stationLines(text)).toEqual([LINE]);
    expect(text).not.toContain('additional gauge');
  });

  it('alone inside the radius, it is a level station and no gauge', async () => {
    const text = await report([borehole('B', { label: 'Hodcott' })]);
    expect(text).toContain('**No gauge with a river name was found within 25 km, but 1 level station without one reports a level.**');
    expect(stationLines(text)).toEqual([LINE]);
    expect(text).toContain('This is not an all-clear');
    expect(headings(text)).toEqual([]);
    expect(text).not.toContain('Found 1');
  });

  it('gets no typical-range request', async () => {
    const { service, get } = serviceFor([borehole('B'), river('A')]);
    await ask(service);
    expect(get.mock.calls.map(([url]) => url).filter((url) => /stations\/./.test(url)).map((url) => url.split('/').pop())).toEqual(['A']);
  });

  describe('the source line and the introduction', () => {
    const PRESENT_SOURCE = '**Source:** Environment Agency real-time river level gauges (observed, 15-minute)\n\n';
    const SOURCE = '**Search Radius:** 25 km (15.5 miles)\n**Source:** Environment Agency water level observations\n\n';
    const START = '## Level stations with no river name\n\nGroundwater levels are identified separately. For other stations the water body is not stated. No level here is given as a river level. Some are at pumping stations, boreholes, reservoirs or the coast';
    const END = 'No level here is compared with a typical range, so none of them shows whether there is a flood.\n\n';
    const PRESENT_START = 'The Environment Agency gives no river name for these stations, so this tool cannot say';
    const level = (id: string): Sent => raw(id, [measure('Stage', 1)], {});

    it.each([
      ['alone', [borehole('B')], '. '],
      ['beside a river gauge', [borehole('B'), river('A')], ', and one can stand beside a gauge listed above and measure from a different zero. '],
      ['on the fifth line', [...['1', '2', '3', '4'].map(level), borehole('B', AT_23_7)], '. ']
    ])('fit a listed borehole: %s', async (_name, sent, middle) => {
      const text = await report(sent);
      expect(text).toContain(SOURCE);
      expect(text).toContain(`${START}${middle}${END}`);
      expect(text).not.toContain('15-minute');
      expect(text).not.toContain(PRESENT_START);
    });

    it('stay as they were when the borehole is past the last line, and fit it at full', async () => {
      const sent = [...['1', '2', '3', '4', '5'].map(level), borehole('B', AT_23_7), river('A')];
      const text = await report(sent);
      expect(text).toContain(PRESENT_SOURCE);
      expect(text).toContain(PRESENT_START);
      expect(text).not.toMatch(/groundwater/i);
      expect(text).toContain('1 additional level station with no river name found within radius (showing nearest 5 only');
      const full = await report(sent, { detail: 'full' });
      expect(full).toContain(SOURCE);
      expect(full).toContain(START);
    });

    it.each([
      ['a station that is no borehole', [level('U')]],
      ['a borehole with no current level', [level('U'), borehole('B', {}, [measure('Groundwater', 9, 'mAOD', 361)])]],
      ['a borehole outside the radius', [level('U'), borehole('B', AT_31_5)]]
    ])('stay as they were for %s', async (_name, sent) => {
      const text = await report(sent);
      expect(text).toContain(PRESENT_SOURCE);
      expect(text).toContain(`## Level stations with no river name\n\n${PRESENT_START}`);
      expect(text).not.toContain('identified separately');
    });

    it('stay as they were for a list over the limit', async () => {
      const many = Array.from({ length: 10_001 }, (_, i) => ({ notation: `S${i}`, riverName: 'Groundwater Level' }));
      const text = await report([], {}, [...many, { notation: 'R', riverName: 'R' }]);
      expect(text).toContain(`${PRESENT_SOURCE}**The Environment Agency returned more stations than this server reads`);
    });
  });

  it('outside the radius, it is no gauge that was found there', async () => {
    const text = await report([borehole('B', AT_31_5)]);
    expect(text).toContain('**No Environment Agency monitoring stations were found within 25 km.**');
    expect(text).not.toContain('outside the radius');
  });

  it('with no current level, it is counted in the note', async () => {
    const old = [measure('Groundwater', 103.89, 'mAOD', 361)];
    const text = await report([borehole('B', { label: 'Hodcott' }, old), river('A')]);
    expect(stationLines(text)).toEqual([]);
    expect(text).toContain('**Found 1 river gauge**');
    expect(text).toContain('1 more level station within 25 km has no river name and is not listed. It is Hodcott (a groundwater station), 17.5 km (10.9 mi) away.');
  });

  it('is called one when it is the nearest that is not listed, and no other station is', async () => {
    const old = [measure('Groundwater', 103.89, 'mAOD', 361)];
    expect(await report([borehole('B', { label: 'Hodcott' }, old)])).toContain('It is Hodcott (a groundwater station), 17.5 km (10.9 mi) away.');
    expect(await report([borehole('B', { label: 'Hodcott', lat: undefined }, old)])).toContain(
      'It is Hodcott (a groundwater station), whose position is not known.'
    );
    const other = await report([raw('U', [{ qualifier: 'Stage', unitName: 'm' }], {}), borehole('B', AT_23_7, old)]);
    expect(other).toContain('The nearest is U, 17.5 km (10.9 mi) away.');
  });

  it.each(['m', 'mASD', 'mAOD'])('shows a Groundwater level in %s', async (unitName) => {
    expect(stationLines(await report([borehole('B', {}, [measure('Groundwater', 7.5, unitName)])]))[0]).toContain('Groundwater level 7.50 m');
  });

  it.each(['---', 'mBDAT', 'V'])('does not show one in %s', async (unitName) => {
    expect(stationLines(await report([borehole('B', {}, [measure('Groundwater', 7.5, unitName)])]))).toEqual([]);
  });

  it('reads the Groundwater measure beside a Stage one, and never the Stage', async () => {
    const both = [measure('Stage', 1.23, 'm', 0), measure('Groundwater', 103.89, 'mAOD')];
    const text = await report([borehole('B', { label: 'Hodcott' }, both)]);
    expect(stationLines(text)).toEqual([LINE]);
    expect(text).not.toContain('1.23');
    expect(stationLines(await report([borehole('B', {}, [measure('Stage', 1.23)])]))).toEqual([]);
  });

  it('checks the value of a borehole as of any other station', async () => {
    const bad = [measure('Groundwater', 1000.1, 'm'), measure('Groundwater', 103.89, 'mAOD')];
    expect(stationLines(await report([borehole('B', { label: 'Hodcott' }, bad)]))).toEqual([
      `${LINE} A reading that this tool would use first is not shown, because its date or value cannot be right.`
    ]);
  });

  it.each([
    ['the name', 'Groundwater Level', undefined, false],
    ['the name with outer spaces', ' Groundwater Level ', undefined, false],
    ['an array with the name alone', ['Groundwater Level'], undefined, false],
    ['an array with the name and blanks', ['Groundwater Level', null, ' '], undefined, false],
    ['an array with a river', ['Groundwater Level', 'River Wey'], 'River Wey', false],
    ['an array with a member that cannot be read', ['Groundwater Level', { a: 1 }], undefined, true],
    ['another case', 'groundwater level', 'groundwater level', false],
    ['a longer name', 'Groundwater Level Brook', 'Groundwater Level Brook', false]
  ])('the river name, for %s', (_name, riverName, expected, unreadable) => {
    const station = { riverName } as unknown as EAStation;
    expect(stationRiverName(station)).toBe(expected);
    expect(hasUnreadableRiverName(station)).toBe(unreadable);
    expect(filterStationsWithRiverName([station])).toHaveLength(expected === undefined ? 0 : 1);
  });

  it('an array with a river stays a river gauge', async () => {
    const text = await report([river('W', { riverName: ['Groundwater Level', 'River Wey'], label: 'Weir' })]);
    expect(headings(text)).toEqual(['### River Wey — Weir']);
    expect(stationLines(await report([borehole('B', { riverName: ['Groundwater Level'], label: 'Hodcott' })]))).toEqual([LINE]);
  });
});
