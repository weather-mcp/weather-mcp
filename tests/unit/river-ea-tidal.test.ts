/**
 * What the England river report says about the tide: a river gauge with a tidal measure says so and
 * is never set beside a typical range, and a station that the Agency lists under the tide, a sea or a
 * coast is no river gauge, is shown apart, and never leaves the answer without a word.
 *
 * Raw bodies go through the real `EnvironmentAgencyService` and the real handler; only the HTTP
 * client's `get` is replaced (G286). Distances, limits, names and texts are literals (G160). The
 * clock is fixed, and every station is off the meridian of the query (G269).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import {
  hasUnreadableRiverName,
  splitUnnamedStations,
  stationPlaceName,
  stationRiverName
} from '../../src/utils/eaGauges.js';
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

const NOW = Date.parse('2026-12-26T12:00:00Z');

/** Positions around 52.5, -1.5. */
const AT_17_5 = { lat: 52.6, long: -1.3 }; // 17.5 km (10.9 mi)
const AT_23_7 = { lat: 52.5, long: -1.15 }; // 23.7 km (14.7 mi)
const AT_31_5 = { lat: 52.7, long: -1.17 }; // in a corner of the square, outside a 25 km search
/** `n` steps east of the query, about 0.68 km each, so that a larger n is farther. */
const east = (n: number): { lat: number; long: number } => ({ lat: 52.5, long: -1.5 + n / 100 });

interface Measure {
  qualifier: string;
  unitName: string;
  /** Absent: the measure has no reading. */
  value?: number;
  /** Age of the reading in minutes. */
  age: number;
}
const measure = (qualifier: string, unitName: string, value: number, age = 5): Measure => ({ qualifier, unitName, value, age });
const silent = (qualifier: string, unitName: string): Measure => ({ qualifier, unitName, age: 0 });

/** One raw station with its readings. */
interface Sent {
  station: Record<string, unknown>;
  readings: Array<{ measure: string; dateTime: string; value: number }>;
}
function raw(id: string, measures: Measure[], fields: Record<string, unknown>): Sent {
  const readings: Sent['readings'] = [];
  const list = measures.map(({ qualifier, unitName, value, age }, i) => {
    const measureId = `${id}-${i}`;
    if (value !== undefined) {
      readings.push({ measure: measureId, dateTime: new Date(NOW - age * 60_000).toISOString(), value });
    }
    return { '@id': measureId, qualifier, unitName, parameter: 'level' };
  });
  return { station: { notation: id, measures: list, ...fields }, readings };
}

/** A real service whose client answers from `sent`, plus `extra` raw list entries first. */
function serviceFor(
  sent: Sent[],
  { extra = [], detailFails = false, cut = false }: { extra?: unknown[]; detailFails?: boolean; cut?: boolean } = {}
) {
  const service = new EnvironmentAgencyService();
  const get = vi.fn(async (url: string) => {
    if (url.endsWith('/id/stations')) return { data: { items: [...extra, ...sent.map(({ station }) => station)] } };
    if (url.endsWith('/data/readings')) {
      const others = Array.from({ length: cut ? 25_001 : 1 }, (_, i) => ({ measure: `other-${i}`, dateTime: '2026-12-26T11:50:00Z', value: 1 }));
      return { data: { items: [...sent.flatMap(({ readings }) => readings), ...others] } };
    }
    if (detailFails) throw Object.assign(new Error('down'), { isAxiosError: true, code: 'ECONNABORTED' });
    return { data: { items: { stageScale: { typicalRangeLow: -0.44, typicalRangeHigh: 3.95 } } } };
  });
  (service as unknown as { client: { get: typeof get } }).client.get = get;
  /** The stations whose typical range was asked for. */
  const detailRefs = (): string[] =>
    get.mock.calls.map(([url]) => /\/id\/stations\/([^/?]+)/.exec(url)?.[1]).filter((ref): ref is string => ref !== undefined);
  return { service, get, detailRefs };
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
const report = (sent: Sent[], args: Record<string, unknown> = {}, options?: Parameters<typeof serviceFor>[1]): Promise<string> =>
  ask(serviceFor(sent, options).service, args);

/** One gauge block, from its heading to the empty line that ends it. */
function block(text: string, heading: string): string {
  const start = text.indexOf(`### ${heading}\n`);
  expect(start, `no block "${heading}"`).toBeGreaterThanOrEqual(0);
  return text.slice(start, text.indexOf('\n\n', start));
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const TIDAL_SHOWN =
  '- **Tidal:** the Environment Agency marks this as a tidal level. It can rise and fall with the tide, so it does not show by itself whether the river is high';
const TIDAL_BESIDE = '- **Tidal:** this station also measures a tidal level, so the level above can rise and fall with the tide';

describe('a river gauge with a tidal measure', () => {
  const berwick = raw('BERW', [measure('Tidal Level', 'mAOD', 2.36)], { riverName: 'River Tweed', label: 'Berwick', ...AT_17_5 });

  it('says that the level it shows is a tidal one', async () => {
    expect(block(await report([berwick]), 'River Tweed — Berwick')).toBe(
      [
        '### River Tweed — Berwick',
        '- **Distance:** 17.5 km (10.9 mi)',
        '- **Level:** 2.36 m above Ordnance Datum (a water-surface elevation, not river depth)',
        '- **Observed:** 5 minutes ago',
        TIDAL_SHOWN
      ].join('\n')
    );
    expect(block(await report([berwick], { units: 'imperial' }), 'River Tweed — Berwick')).toBe(
      [
        '### River Tweed — Berwick',
        '- **Distance:** 17.5 km (10.9 mi)',
        '- **Level:** 7.74 ft above Ordnance Datum (a water-surface elevation, not river depth)',
        '- **Observed:** 5 minutes ago',
        TIDAL_SHOWN
      ].join('\n')
    );
  });

  it('says that the station also measures the tide when it shows another level', async () => {
    const hull = raw('HULL', [measure('Stage', 'mAOD', 1.2), silent('Tidal Level', 'mAOD')], {
      riverName: 'River Hull', label: 'Hull Barrier Victoria Pier', ...AT_17_5
    });
    expect(block(await report([hull]), 'River Hull — Hull Barrier Victoria Pier')).toBe(
      [
        '### River Hull — Hull Barrier Victoria Pier',
        '- **Distance:** 17.5 km (10.9 mi)',
        '- **Level:** 1.20 m above Ordnance Datum (a water-surface elevation, not river depth)',
        '- **Observed:** 5 minutes ago',
        TIDAL_BESIDE
      ].join('\n')
    );
  });

  describe('Keadby, a Stage with a published range beside tidal measures', () => {
    const stages = [measure('Stage', 'mASD', 2), silent('Stage', 'mASD')];
    const fields = { riverName: 'River Trent', label: 'Keadby', ...AT_17_5 };
    const keadby = raw('KEAD', [...stages, silent('Tidal Level', 'mAOD'), silent('Tidal Level', 'mASD')], fields);
    const HEAD = [
      '### River Trent — Keadby',
      '- **Distance:** 17.5 km (10.9 mi)',
      "- **Level:** 2.00 m above the gauge datum (the gauge's own zero; may not be the water depth)",
      '- **Observed:** 5 minutes ago'
    ];

    it.each([false, true])('is not compared, and nothing is said about a range (detail request fails: %s)', async (detailFails) => {
      const { service, detailRefs } = serviceFor([keadby], { detailFails });
      expect(block(await ask(service), 'River Trent — Keadby')).toBe([...HEAD, TIDAL_BESIDE].join('\n'));
      // The request stays: the design leaves every request as it is.
      expect(detailRefs()).toEqual(['KEAD']);
    });

    it('is compared without its tidal measures', async () => {
      const plain = raw('KEAD', stages, fields);
      expect(block(await report([plain]), 'River Trent — Keadby')).toBe(
        [...HEAD, '- **Typical range:** -0.44 m to 3.95 m', '- **Against typical range:** within the published typical range'].join('\n')
      );
      expect(block(await report([plain], {}, { detailFails: true }), 'River Trent — Keadby')).toBe(
        [...HEAD, "- **Against typical range:** not checked — the Environment Agency's typical range for this gauge could not be retrieved"].join('\n')
      );
    });
  });

  it('has no Tidal line when it shows no level', async () => {
    const fields = { riverName: 'River Tweed', label: 'Berwick', ...AT_17_5 };
    expect(block(await report([raw('NONE', [silent('Tidal Level', 'mAOD')], fields)]), 'River Tweed — Berwick')).toBe(
      '### River Tweed — Berwick\n- **Distance:** 17.5 km (10.9 mi)\n- **Level:** not currently reported by this gauge'
    );
    expect(block(await report([raw('BAD', [measure('Tidal Level', 'mAOD', 5000)], fields)]), 'River Tweed — Berwick')).toBe(
      '### River Tweed — Berwick\n- **Distance:** 17.5 km (10.9 mi)\n- **Level:** not shown. The Environment Agency sent a reading for this gauge, ' +
        'but its date, value or unit cannot be right. This does not mean that the level is normal.'
    );
  });

  it('has the Tidal line before the one on a reading that is left out', async () => {
    const text = await report([
      raw('B', [measure('Stage', 'mAOD', 5000), measure('Tidal Level', 'mAOD', 2.36)], { riverName: 'River Tweed', label: 'Berwick', ...AT_17_5 })
    ]);
    expect(block(text, 'River Tweed — Berwick').split('\n').slice(3)).toEqual([
      '- **Observed:** 5 minutes ago',
      TIDAL_SHOWN,
      '- **Not shown:** a reading that this tool would use first, because its date, value or unit cannot be right'
    ]);
  });

  it.each(['Thames Tideway', 'Exe Estuary', 'River Caen (Tidal)'])('stays a river gauge under the name %s', async (riverName) => {
    const { service, detailRefs } = serviceFor([raw('W', [measure('Tidal Level', 'mAOD', 2.36)], { riverName, label: 'Weir', ...AT_17_5 })]);
    const text = await ask(service);
    expect(text).toContain('**Found 1 river gauge**');
    expect(block(text, `${riverName} — Weir`).split('\n').at(-1)).toBe(TIDAL_SHOWN);
    expect(detailRefs()).toEqual(['W']);
  });
});

describe('a river gauge with no tidal measure', () => {
  it('shows a downstream level with no range and no word on a failed lookup', async () => {
    const { service, detailRefs } = serviceFor(
      [raw('D', [measure('Downstream Stage', 'mAOD', 2.36)], { riverName: 'River Ouse', label: 'Lock', ...AT_23_7 })],
      { detailFails: true }
    );
    expect(block(await ask(service), 'River Ouse — Lock')).toBe(
      [
        '### River Ouse — Lock',
        '- **Distance:** 23.7 km (14.7 mi)',
        '- **Level:** 2.36 m, downstream of the structure, above Ordnance Datum (a water-surface elevation, not river depth)',
        '- **Observed:** 5 minutes ago'
      ].join('\n')
    );
    expect(detailRefs()).toEqual(['D']);
  });
});

/** A station that the Agency lists under `Tide` (or `under`), with a tidal level unless `measures` says otherwise. */
const tide = (
  id: string,
  at: Record<string, unknown>,
  measures: Measure[] = [measure('Tidal Level', 'mAOD', 1.93)],
  under: unknown = 'Tide'
): Sent => raw(id, measures, { riverName: under, label: `${id} pier`, ...at });
const noLevel = [silent('Tidal Level', 'mAOD')];
const river = (id: string, at: Record<string, unknown>): Sent =>
  raw(id, [measure('Stage', 'm', 2)], { riverName: `River ${id}`, label: id, ...at });
/** A level station with no river name. */
const other = (id: string, at: Record<string, unknown>, measures: Measure[] = [measure('Stage', 'm', 1.5)]): Sent =>
  raw(id, measures, { label: id, ...at });
const unnamedTidal = (id: string, at: Record<string, unknown>): Sent => other(id, at, [measure('Tidal Level', 'mAOD', 3)]);
const borehole = (id: string, at: Record<string, unknown>): Sent =>
  raw(id, [measure('Groundwater', 'mAOD', 34.11)], { riverName: 'Groundwater Level', label: id, ...at });

const lines = (text: string): string[] => text.split('\n');
const headings = (text: string): string[] => lines(text).filter((line) => line.startsWith('### '));
const stationLines = (text: string): string[] => lines(text).filter((line) => line.startsWith('- **Station'));
const printedIds = (text: string): string[] => stationLines(text).map((line) => /^- \*\*Station (\S+):/.exec(line)?.[1] ?? '?');
/** The paragraph after `heading`. */
const opening = (text: string): string => {
  const paragraphs = text.split('\n\n');
  return paragraphs[paragraphs.indexOf('## Level stations with no river name') + 1];
};
/** The heading and the paragraph under the source line, in an answer with no river gauge. */
const facts = (text: string): string[] => text.slice(text.indexOf('**Source:**')).split('\n\n').slice(1, 3);
const notes = (text: string): string[] => lines(text).filter((line) => line.startsWith('*Note: '));

const WATER_SOURCE = '**Source:** Environment Agency water level observations';
const RIVER_SOURCE = '**Source:** Environment Agency real-time river level gauges (observed, 15-minute)';
const CUT_NOTE =
  '*Note: the Environment Agency sent more readings than this server reads, so a level station that is not listed may report a level.*';
const NOT_ALL_CLEAR =
  'This is not an all-clear: rivers here may be in flood. Try a larger `radius`, or use `source: "openmeteo"` for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.';

describe('a river name that names no river', () => {
  const at = (riverName: unknown) => ({ notation: 'X', riverName }) as Parameters<typeof stationRiverName>[0];

  it.each([
    'Tide', 'North Sea', 'Irish Sea', 'Dorset Coast', 'North Cornwall Coast', 'Suffolk Coast', 'South Devon Coast', 'Essex Coast',
    'Norfolk Coast', 'North Norfolk Coast', 'South Cornwall Coast', 'North Somerset Coast', 'Christchurch Coast', 'Kent Coast', ' Tide ',
    'Groundwater Level'
  ])('%j is none, and can be read', (name) => {
    expect(stationRiverName(at(name))).toBeUndefined();
    expect(stationRiverName(at([name]))).toBeUndefined();
    expect(hasUnreadableRiverName(at([name]))).toBe(false);
  });

  it.each([
    'Thames Tideway', 'Exe Estuary', 'River Caen (Tidal)', 'Oldbury Tidal Naite Rhyne', 'Salt Haven', 'Sea Cut', 'Coastal Stream',
    'tide', 'Coast', 'Coast Brook', 'north sea', 'Kent coast', 'Bythecoast', 'WestCoast'
  ])('%j stays a river', (name) => {
    expect(stationRiverName(at(name))).toBe(name);
  });

  it('is left out of an array, and never hides a member that cannot be read', () => {
    expect(stationRiverName(at(['Tide', 'River Dart']))).toBe('River Dart');
    expect(stationRiverName(at([...Array.from({ length: 10 }, () => 'Tide'), 'River Dart']))).toBe('River Dart');
    expect(stationRiverName(at([...Array.from({ length: 12 }, (_, i) => `C${i} Coast`), 'River Dart']))).toBe('River Dart');
    expect(stationRiverName(at(['Tide', 'Groundwater Level']))).toBeUndefined();
    expect(hasUnreadableRiverName(at(['Tide', 'Groundwater Level']))).toBe(false);
    expect(hasUnreadableRiverName(at(['Tide', '', null]))).toBe(false);
    expect(hasUnreadableRiverName(at(['Tide', 7]))).toBe(true);
    expect(hasUnreadableRiverName(at(['', null]))).toBe(true);
  });

  it('stays in the place name, because the heading does not hold it', () => {
    const station = { ...at(['Kent Coast', 'River Dart']), label: ['Kent Coast', 'River Dart', 'Weir'] };
    expect(stationPlaceName(station)).toBe('Kent Coast / Weir');
  });
});

describe('the split of the stations with no river name', () => {
  it('holds every one of them once, and each kind nearest first', () => {
    const sent = [
      tide('t-none', {}, noLevel), tide('t-far', {}, noLevel), tide('t-level', {}), other('o', {}), other('silent', {}, [silent('Stage', 'm')]),
      tide('t-b', {}, noLevel), tide('t-a', {}, noLevel), river('r', {}), borehole('b', {})
    ];
    const km: Record<string, number | undefined> = { 't-far': 9, 't-b': 4, 't-a': 4, 't-level': 3, o: 2, silent: 1, r: 0.5, b: 5 };
    const readings = new Map(sent.flatMap((entry) => entry.readings).map(({ measure: id, ...reading }) => [id, reading]));
    const split = splitUnnamedStations(
      sent.map(({ station }) => ({ station, distanceKm: km[station.notation as string] })),
      readings,
      new Date(NOW)
    );
    const ids = (entries: Array<{ station: { notation?: string } }>) => entries.map(({ station }) => station.notation);
    expect(ids(split.listed)).toEqual(['o', 't-level', 'b']);
    expect(split.listed.map((entry) => entry.listedUnder)).toEqual([undefined, 'Tide', undefined]);
    expect(split.listed.map((entry) => 'listedUnder' in entry)).toEqual([false, true, false]);
    expect(ids(split.notListed)).toEqual(['silent']);
    expect(ids(split.tideOrCoastWithoutLevel)).toEqual(['t-b', 't-a', 't-far', 't-none']);
  });
});

describe('a tide station among river gauges', () => {
  const dover = tide('E71639', east(1), [measure('Tidal Level', 'mAOD', 1.93, 43)]);
  const rivers = [river('A', east(2)), river('B', east(3)), river('C', east(4)), river('D', east(5)), river('E', east(6))];
  const LINE =
    '- **Station E71639:** E71639 pier, 0.7 km (0.4 mi) away. Tidal level 1.93 m above Ordnance Datum (a water-surface elevation, not river depth), listed under "Tide" and not under a river, observed 43 minutes ago.';
  const REST =
    'Some are at pumping stations, boreholes, reservoirs or the coast, and one can stand beside a gauge listed above and measure from a different zero. No level here is compared with a typical range, so none of them shows whether there is a flood.';

  it('is shown apart, and takes no place and no request of a river gauge', async () => {
    const { service, detailRefs } = serviceFor([dover, ...rivers]);
    const text = await ask(service);
    expect(text).toContain(`${WATER_SOURCE}\n\n📊 **Found 5 river gauges**\n\nAlso 1 level station with no river name that reports a level, listed below the river gauges. It is 0.7 km (0.4 mi) away.\n\n### River A — A\n`);
    expect(headings(text)).toEqual(['### River A — A', '### River B — B', '### River C — C', '### River D — D', '### River E — E']);
    expect(stationLines(text)).toEqual([LINE]);
    // Only this kind is printed, so nothing is said about other stations.
    expect(opening(text)).toBe(
      'Stations on the tide or the coast are identified separately. No level here is given as a river level. One can stand beside a gauge listed above and measure from a different zero. No level here is compared with a typical range, so none of them shows whether there is a flood.'
    );
    expect(notes(text)).toEqual([]);
    expect(detailRefs()).toEqual(['A', 'B', 'C', 'D', 'E']);
  });

  it('is shown in feet', async () => {
    expect(stationLines(await report([dover, ...rivers], { units: 'imperial' }))).toEqual([LINE.replace('1.93 m', '6.33 ft')]);
  });

  it('is named with a station of unknown water in the opening', async () => {
    const text = await report([dover, other('O', east(7)), ...rivers]);
    expect(opening(text)).toBe(
      `Stations on the tide or the coast are identified separately. For other stations the water body is not stated. No level here is given as a river level. ${REST}`
    );
    expect(printedIds(text)).toEqual(['E71639', 'O']);
  });

  it('is named with a borehole in the opening', async () => {
    const text = await report([dover, borehole('B1', east(7)), ...rivers]);
    expect(opening(text)).toBe(
      `Groundwater levels and stations on the tide or the coast are identified separately. For other stations the water body is not stated. No level here is given as a river level. ${REST}`
    );
    expect(printedIds(text)).toEqual(['E71639', 'B1']);
    expect(stationLines(text)[1]).toContain('Groundwater level 34.11 m');
    expect(stationLines(text)[1]).toContain('not a river level');
  });

  it('leaves the present texts alone when it is not there', async () => {
    const plain = await report([other('O', east(1)), ...rivers]);
    expect(plain).toContain(`${RIVER_SOURCE}\n\n`);
    expect(opening(plain)).toBe(
      `The Environment Agency gives no river name for these stations, so this tool cannot say which water each one measures, and no level here is given as a river level. ${REST}`
    );
    const bore = await report([borehole('B1', east(1)), ...rivers]);
    expect(bore).toContain(`${WATER_SOURCE}\n\n`);
    expect(opening(bore)).toBe(
      `Groundwater levels are identified separately. For other stations the water body is not stated. No level here is given as a river level. ${REST}`
    );
  });
});

describe('the line of a tide or coast station', () => {
  const AOD = 'above Ordnance Datum (a water-surface elevation, not river depth)';
  const line = async (measures: Measure[], under: unknown = 'Tide', fields: Record<string, unknown> = {}): Promise<string> => {
    const { station, readings } = tide('X', AT_17_5, measures, under);
    const printed = stationLines(await report([{ station: { ...station, ...fields }, readings }]));
    expect(printed).toHaveLength(1);
    return printed[0];
  };
  const START = '- **Station X:** X pier, 17.5 km (10.9 mi) away. ';

  it.each([
    ['Tidal Level', 'Tidal level'],
    ['Stage', 'Water level'],
    ['1', 'Water level'],
    ['Groundwater', 'Water level'],
    ['Downstream Stage', 'Water level downstream of the structure']
  ])('names the measure %s', async (qualifier, quantity) => {
    expect(await line([measure(qualifier, 'mAOD', 1.57)])).toBe(
      `${START}${quantity} 1.57 m ${AOD}, listed under "Tide" and not under a river, observed 5 minutes ago.`
    );
  });

  it('gives every name under which the station is listed', async () => {
    const level = [measure('Tidal Level', 'mAOD', 1.57)];
    expect(await line(level, 'Suffolk Coast')).toContain(', listed under "Suffolk Coast" and not under a river, ');
    expect(await line(level, ['Tide', 'Groundwater Level'])).toContain(', listed under "Tide / Groundwater Level" and not under a river, ');
  });

  it.each([
    ['a value', measure('Stage', 'mAOD', 5000)],
    ['a unit', measure('Stage', 'V', 12.4)]
  ])('says that the first reading is left out for %s', async (_name, first) => {
    expect(await line([first, measure('Tidal Level', 'mAOD', 1.57)])).toBe(
      `${START}Tidal level 1.57 m ${AOD}, listed under "Tide" and not under a river, observed 5 minutes ago. A reading that this tool would use first is not shown, because its date, value or unit cannot be right.`
    );
  });

  it('keeps the present reason for the other stations', async () => {
    const [printed] = stationLines(await report([other('O', AT_17_5, [measure('Stage', 'm', 5000), measure('Downstream Stage', 'm', 1)])]));
    expect(printed.endsWith(' A reading that this tool would use first is not shown, because its date or value cannot be right.')).toBe(true);
  });

  it('states an unknown time and an unknown position', async () => {
    expect(await line([measure('Tidal Level', 'mAOD', 1.57, -60)])).toContain(
      'observed at an unknown time (the time that the Environment Agency gives is ahead of the clock).'
    );
    expect(await line([measure('Tidal Level', 'mAOD', 1.57)], 'Tide', { lat: undefined, long: undefined })).toContain(
      '- **Station X:** X pier, position not known. Tidal level 1.57 m'
    );
  });

  it('keeps a label with line breaks on its one line', async () => {
    expect(await line([measure('Tidal Level', 'mAOD', 1.57)], 'Tide', { label: 'Pier\n\n# **Head**' })).toContain('- **Station X:** Pier # **Head**, 17.5 km');
  });
});

describe('the limits of the section', () => {
  /** Tide and other stations in turn, a tide station first. */
  const mixed = (tides: number, others: number): Sent[] => [
    ...Array.from({ length: tides }, (_, i) => tide(`T${i + 1}`, east(0.5 * (2 * i + 1)))),
    ...Array.from({ length: others }, (_, i) => other(`O${i + 1}`, east(0.5 * (2 * i + 2))))
  ];

  it('are five of each kind, in one list by distance', async () => {
    const text = await report(mixed(7, 7));
    expect(printedIds(text)).toEqual(['T1', 'O1', 'T2', 'O2', 'T3', 'O3', 'T4', 'O4', 'T5', 'O5']);
    expect(notes(text)).toEqual([
      '*Note: 4 additional level stations with no river name found within radius (showing up to 5 tide and coast stations and up to 5 others, the nearest of each, only — use detail="full" for more)*'
    ]);
    expect(text).toContain('but 14 level stations without one report a level.**');
  });

  it('are 25 of each kind at full', async () => {
    const text = await report(mixed(30, 30), { detail: 'full' });
    const ids = printedIds(text);
    expect(ids).toEqual(Array.from({ length: 25 }, (_, i) => [`T${i + 1}`, `O${i + 1}`]).flat());
    expect(notes(text)).toEqual([
      '*Note: 10 additional level stations with no river name found within radius (showing up to 25 tide and coast stations and up to 25 others, the nearest of each)*'
    ]);
  });

  it('are named as limits when one kind has fewer', async () => {
    const text = await report(mixed(7, 2));
    expect(printedIds(text)).toEqual(['T1', 'O1', 'T2', 'O2', 'T3', 'T4', 'T5']);
    expect(notes(text)).toEqual([
      '*Note: 2 additional level stations with no river name found within radius (showing up to 5 tide and coast stations and up to 5 others, the nearest of each, only — use detail="full" for more)*'
    ]);
  });

  it('are true words when there are no others', async () => {
    const text = await report(mixed(6, 0));
    expect(printedIds(text)).toEqual(['T1', 'T2', 'T3', 'T4', 'T5']);
    expect(notes(text)).toEqual([
      '*Note: 1 additional level station with no river name found within radius (showing up to 5 tide and coast stations and up to 5 others, the nearest of each, only — use detail="full" for more)*'
    ]);
  });

  it('keep the present note with no tide or coast station', async () => {
    const text = await report(mixed(0, 7));
    expect(printedIds(text)).toEqual(['O1', 'O2', 'O3', 'O4', 'O5']);
    expect(notes(text)).toEqual([
      '*Note: 2 additional level stations with no river name found within radius (showing nearest 5 only — use detail="full" for more)*'
    ]);
  });
});

describe('a tide or coast station with no level', () => {
  const ONE =
    '*Note: 1 station on the tide or the coast within 25 km has no current level that this tool can show: T pier, 17.5 km (10.9 mi) away. This does not mean that the level is normal.*';
  const silentTide = tide('T', AT_17_5, noLevel);
  const silentOther = other('S', AT_23_7, [silent('Stage', 'm')]);
  const MORE =
    '*Note: Apart from the station on the tide or the coast in the note below, 1 more level station within 25 km has no river name and is not listed. It is S, 23.7 km (14.7 mi) away. This tool found no current stage reading for it that it can show.*';

  it.each([
    ['no reading', noLevel],
    ['a reading 361 minutes old', [measure('Tidal Level', 'mAOD', 1, 361)]],
    ['an impossible value 361 minutes old', [measure('Tidal Level', 'mAOD', 5000, 361)]]
  ])('is named: %s', async (_name, measures) => {
    expect(notes(await report([tide('T', AT_17_5, measures), river('A', AT_23_7)]))).toEqual([ONE]);
  });

  it.each([
    ['a value', measure('Tidal Level', 'mAOD', 5000)],
    ['a unit', measure('Stage', 'V', 12.4)],
    ['a date', measure('Tidal Level', 'mAOD', 1, -71)]
  ])('is named with the reason when its reading cannot be right: %s', async (_name, reading) => {
    expect(notes(await report([tide('T', AT_17_5, [reading]), tide('Q', AT_23_7, noLevel), river('A', AT_23_7)]))).toEqual([
      '*Note: 2 stations on the tide or the coast within 25 km have no current level that this tool can show: T pier, 17.5 km (10.9 mi) away (the Environment Agency sent a reading for this station, but its date, value or unit cannot be right); Q pier, 23.7 km (14.7 mi) away. This does not mean that the level is normal.*'
    ]);
  });

  it('limits the present note to the other stations, also with more of each', async () => {
    const quiet = (id: string, at: Record<string, unknown>): Sent => other(id, at, [silent('Stage', 'm')]);
    const others = [quiet('S1', east(2)), quiet('S2', east(3))];
    const rest = '2 more level stations within 25 km have no river name and are not listed.';
    const found = 'This tool found no current stage reading for them that it can show.*';
    expect(notes(await report([tide('T', east(1), noLevel), tide('Q', AT_23_7, noLevel), ...others, river('A', AT_23_7)]))[0]).toBe(
      `*Note: Apart from the stations on the tide or the coast in the note below, ${rest} The nearest of these is S1, 1.4 km (0.8 mi) away. ${found}`
    );
    // A tide station with a level is in the list and in no note, so the text stays as it was.
    expect(notes(await report([tide('T', east(1)), ...others, river('A', AT_23_7)]))).toEqual([
      `*Note: ${rest} The nearest is S1, 1.4 km (0.8 mi) away. ${found}`
    ]);
  });

  it('is named with every other one, the nearest first, up to the limit', async () => {
    const three = await report([tide('C', AT_23_7, noLevel), tide('A', east(1), noLevel), tide('N', { lat: undefined, long: undefined }, noLevel), river('R', AT_23_7)]);
    expect(notes(three)).toEqual([
      '*Note: 3 stations on the tide or the coast within 25 km have no current level that this tool can show: A pier, 0.7 km (0.4 mi) away; C pier, 23.7 km (14.7 mi) away; N pier, position not known. This does not mean that the level is normal.*'
    ]);

    // Four nearer ones, a tie at the limit, and one with no position.
    const seven = (first: string, second: string): Sent[] => [
      tide('N', { lat: undefined, long: undefined }, noLevel),
      tide(first, AT_17_5, noLevel), tide(second, AT_17_5, noLevel),
      ...[4, 3, 2, 1].map((n) => tide(`T${n}`, east(n), noLevel)),
      river('R', AT_23_7)
    ];
    const FOUR = 'T1 pier, 0.7 km (0.4 mi) away; T2 pier, 1.4 km (0.8 mi) away; T3 pier, 2.0 km (1.3 mi) away; T4 pier, 2.7 km (1.7 mi) away';
    const start = '*Note: 7 stations on the tide or the coast within 25 km have no current level that this tool can show: ';
    const end = '. This does not mean that the level is normal.*';
    expect(notes(await report(seven('Zed', 'Alpha')))).toEqual([`${start}${FOUR}; Zed pier, 17.5 km (10.9 mi) away; and 2 more${end}`]);
    expect(notes(await report(seven('Alpha', 'Zed')))).toEqual([`${start}${FOUR}; Alpha pier, 17.5 km (10.9 mi) away; and 2 more${end}`]);
    expect(notes(await report(seven('Zed', 'Alpha'), { detail: 'full' }))).toEqual([
      `${start}${FOUR}; Zed pier, 17.5 km (10.9 mi) away; Alpha pier, 17.5 km (10.9 mi) away; N pier, position not known${end}`
    ]);
  });

  it('is named up to 25 times at full, in order, with a tie at the limit', async () => {
    const id = (n: number): string => `T${String(n).padStart(2, '0')}`;
    // Farthest first: 26 behind the tie, then the two at the same place, then 24 to 1.
    const sent = [
      tide('Far', east(26), noLevel), tide('TieA', east(25), noLevel), tide('TieB', east(25), noLevel),
      ...Array.from({ length: 24 }, (_, i) => tide(id(24 - i), east(24 - i), noLevel))
    ];
    const [note, ...rest] = notes(await report(sent, { detail: 'full' }));
    expect(rest).toEqual([]);
    expect(note.startsWith('*Note: 27 stations on the tide or the coast within 25 km have no current level that this tool can show: T01 pier, 0.7 km')).toBe(true);
    expect([...note.matchAll(/(\S+) pier,/g)].map(([, name]) => name)).toEqual([...Array.from({ length: 24 }, (_, i) => id(i + 1)), 'TieA']);
    expect(note.endsWith(' mi) away; and 2 more. This does not mean that the level is normal.*')).toBe(true);
  });

  it('is beside river gauges, after the present note and not counted in it', async () => {
    const sent = [silentTide, silentOther, river('A', AT_23_7)];
    expect(notes(await report(sent))).toEqual([MORE, ONE]);
    expect(notes(await report(sent, {}, { cut: true }))).toEqual([
      MORE, ONE, CUT_NOTE,
      '*Note: the Environment Agency sent more readings than this server reads, so a gauge listed without a level may have one.*'
    ]);
    expect(notes(await report([silentTide, river('A', AT_23_7)], {}, { cut: true })).slice(0, 2)).toEqual([ONE, CUT_NOTE]);
  });

  it('is beside listed stations', async () => {
    const text = await report([silentTide, silentOther, other('O', AT_23_7)]);
    expect(notes(text)).toEqual([MORE, ONE]);
    expect(text).toContain('**No gauge with a river name was found within 25 km, but 1 level station without one reports a level.**');
    expect(text).toContain(`${ONE}\n\n${NOT_ALL_CLEAR}\n`);
  });

  it('is in the answer that names a station with no river name and no level', async () => {
    const text = await report([silentTide, silentOther], {}, { cut: true });
    expect(facts(text)).toEqual([
      '**No gauge with a river name was found within 25 km.**',
      'Apart from the station on the tide or the coast in the note below, 1 level station was found, and it is not marked as tidal. It is S, 23.7 km (14.7 mi) away. This tool found no current stage reading for it that it can show.'
    ]);
    expect(notes(text)).toEqual([ONE, CUT_NOTE]);
    expect(text).toContain(`${ONE}\n\n${CUT_NOTE}\n\n${NOT_ALL_CLEAR}\n`);
  });

  describe('beside stations with no river name and no level', () => {
    const silentAt = (id: string, at: Record<string, unknown>): Sent => other(id, at, [silent('Stage', 'm')]);

    it('is not the one that a count or a "nearest" speaks for', async () => {
      const others = [silentAt('GEORGE', east(1)), silentAt('HARBOUR', east(2))];
      const FACTS = [
        '**No gauge with a river name was found within 25 km.**',
        'Apart from the station on the tide or the coast in the note below, 2 level stations were found, none of them marked as tidal. The nearest of these is GEORGE, 0.7 km (0.4 mi) away. This tool found no current stage reading for them that it can show.'
      ];
      const NOTE =
        '*Note: 1 station on the tide or the coast within 25 km has no current level that this tool can show: BAY pier, 0.0 km (0.0 mi) away. This does not mean that the level is normal.*';
      for (const measures of [noLevel, [silent('Stage', 'mAOD')]]) {
        const text = await report([tide('BAY', east(0), measures), ...others]);
        expect(facts(text)).toEqual(FACTS);
        expect(notes(text)).toEqual([NOTE]);
        expect(text).toContain(`${NOTE}\n\n${NOT_ALL_CLEAR}\n`);
      }
    });

    it('has the same scope with more of them, with a tidal one and with no position', async () => {
      const START = 'Apart from the stations on the tide or the coast in the note below, ';
      const END = ' This tool found no current stage reading for them that it can show.';
      const tides = [silentTide, tide('T2', AT_23_7, noLevel)];
      const nowhere = { lat: undefined, long: undefined };
      expect(facts(await report([...tides, silentAt('A', nowhere), silentAt('B', nowhere)]))[1]).toBe(
        `${START}2 level stations were found, none of them marked as tidal. One of these is A, whose position is not known.${END}`
      );
      expect(facts(await report([...tides, silentAt('A', east(1)), unnamedTidal('U', east(2))]))[1]).toBe(
        `${START}2 level stations were found, 1 of them marked as tidal. The other one is A, 0.7 km (0.4 mi) away.${END}`
      );
    });

    it('leaves the answer as it was when there is none', async () => {
      expect(facts(await report([silentAt('GEORGE', east(1)), silentAt('HARBOUR', east(2))]))).toEqual([
        '**The Environment Agency has level stations within 25 km, but gives no river name for them.**',
        '2 level stations were found, none of them marked as tidal. The nearest is GEORGE, 0.7 km (0.4 mi) away. This tool found no current stage reading for them that it can show.'
      ]);
    });
  });

  describe('alone', () => {
    /** Totnes: listed under `Tide`, on the River Dart, with a `Stage` and no tidal measure. */
    const totnes = tide('46155', AT_17_5, [measure('Stage', 'mAOD', 1.2, 361)]);
    const NOTE = ONE.replace('T pier', '46155 pier');
    const body = (text: string): string => text.slice(text.indexOf('**Source:**'), text.indexOf('\n---\n'));
    const START = `${RIVER_SOURCE}\n\n**No gauge with a river name was found within 25 km.**\n\n`;

    it('gives no reason for a claim about river gauging', async () => {
      const text = await report([totnes]);
      expect(body(text)).toBe(`${START}${NOT_ALL_CLEAR}\n\n${NOTE}\n`);
      expect(body(await report([totnes], {}, { cut: true }))).toBe(`${START}${NOT_ALL_CLEAR}\n\n${NOTE}\n\n${CUT_NOTE}\n`);
      expect(text).not.toMatch(/absence of river gauging|publish a river name|Found/);
    });

    it('states the tidal stations with no name beside it', async () => {
      const one = await report([totnes, unnamedTidal('U1', AT_23_7)]);
      expect(body(one)).toBe(
        `${START}The Environment Agency has 1 level station here that it marks as tidal and does not list under the name of any water.\n\n${NOT_ALL_CLEAR}\n\n${NOTE}\n`
      );
      const two = await report([totnes, unnamedTidal('U1', AT_23_7), unnamedTidal('U2', AT_23_7)]);
      expect(two).toContain('The Environment Agency has 2 level stations here that it marks as tidal and does not list under the name of any water.\n');
      for (const text of [one, two]) expect(text).not.toMatch(/absence of river gauging|publish a river name/);
    });

    it('states a river gauge outside the radius by its name', async () => {
      expect(await report([totnes, river('Far', AT_31_5)])).toContain(
        ' A station with a river name was found outside the radius, 31.5 km (19.6 mi) away; another may be nearer.'
      );
    });

    it('leaves the answer with only unnamed tidal stations as it was', async () => {
      const text = await report([unnamedTidal('U1', AT_23_7)], {}, { cut: true });
      expect(body(text)).toBe(
        `${RIVER_SOURCE}\n\n**No Environment Agency river gauges were found within 25 km.**\n\n` +
          '1 Environment Agency monitoring station was found nearby, but it does not publish a river name — they are tidal or coastal gauges, which this tool does not report as river levels.\n\n' +
          'That is an absence of river gauging, not an all-clear. Try a larger `radius`, or use `source: "openmeteo"` for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.\n'
      );
    });
  });
});

describe('an area with a tide station and no river gauge', () => {
  it('says that there is no gauge with a river name, and that this is not an all-clear', async () => {
    const text = await report([tide('T', AT_17_5)]);
    expect(text).toContain(
      `${WATER_SOURCE}\n\n**No gauge with a river name was found within 25 km, but 1 level station without one reports a level.**\n`
    );
    expect(opening(text)).toBe(
      'Stations on the tide or the coast are identified separately. No level here is given as a river level. No level here is compared with a typical range, so none of them shows whether there is a flood.'
    );
    expect(text).toContain(`\n\n${NOT_ALL_CLEAR}\n\n---\n`);
    expect(text).not.toContain('Found');
  });

  it('never calls a tide station in a corner of the square a river gauge', async () => {
    const text = await report([tide('T', AT_31_5)]);
    expect(text).toContain('**No Environment Agency monitoring stations were found within 25 km.**');
    expect(text).not.toContain('outside the radius');
  });
});

describe('a damaged station list', () => {
  const at = (sent: Sent[]) => serviceFor(sent, { extra: [null] }).service;

  it('is refused when only a tide station is left, as it is with a borehole', async () => {
    await expect(ask(at([tide('T', AT_17_5)]))).rejects.toThrow('Environment Agency flood-monitoring response is not usable');
  });

  it('is good with a river gauge, and says so under the count', async () => {
    expect(await ask(at([tide('T', AT_17_5), river('A', AT_23_7)]))).toContain(
      "📊 **Found 1 river gauge**\n\n*Note: 1 entry in the Environment Agency's list could not be read, so a nearer river gauge may be missing here.*\n\n"
    );
  });

  it('is not damaged by a list of names that are no river', async () => {
    const { stations, unreadable } = await serviceFor([tide('T', AT_17_5, noLevel, ['Tide', 'Kent Coast'])]).service.getStationsNear(52.5, -1.5, 25);
    expect(stations).toHaveLength(1);
    expect(unreadable).toBeUndefined();
  });
});
