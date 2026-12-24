/**
 * The England river report lists and counts only the gauges inside the search radius, and names
 * both places of a gauge that publishes two names.
 *
 * The Environment Agency's `dist` is a square, so it also sends stations from the corners, up to
 * 1.4 times the radius away (measured 2026-12-23). Distances here are literals (G160), and most
 * fixtures are off the query's meridian (G269).
 */

import { describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { EAStation } from '../../src/types/environmentAgency.js';
import { calculateDistance } from '../../src/utils/distance.js';
import {
  filterStationsWithRiverName,
  hasImpossiblePosition,
  hasUnreadableRiverName,
  selectStationsWithinRadius,
  stationRiverName
} from '../../src/utils/eaGauges.js';
import { textOf } from '../helpers/toolResult.js';

const POINT = { latitude: 52.5, longitude: -1.5 };

/** Positions around POINT. A corner is under 25 km away on each axis and over 25 km away in all. */
const CORNER = { lat: 52.7, long: -1.17 }; // 31.5 km: 22.2 km north, 22.3 km east
const NEARER_CORNER = { lat: 52.68, long: -1.2 }; // 28.5 km
const INSIDE = { lat: 52.6, long: -1.3 }; // 17.5 km
const EAST = { lat: 52.5, long: -1.15 }; // 23.7 km, due east
const KM_25_04 = { lat: 52.55, long: -1.860887 };
const KM_25_06 = { lat: 52.55, long: -1.861191 };

function river(name: string, position: { lat?: unknown; long?: unknown }): EAStation {
  return { notation: name, stationReference: name, riverName: name, label: name, measures: [], ...position } as EAStation;
}

function tide(name: string, position: { lat?: unknown; long?: unknown }): EAStation {
  const measures = [{ '@id': `${name}-tidal`, qualifier: 'Tidal Level', unitName: 'mAOD', parameter: 'level' }];
  return { notation: name, stationReference: name, label: name, measures, ...position } as EAStation;
}

/** A level station with no river name and no tidal measure, as the River Wey at Unstead Sluice is. */
function unnamed(label: unknown, position: { lat?: unknown; long?: unknown }): EAStation {
  const measures = [{ '@id': 'u-stage', qualifier: 'Stage', unitName: 'mASD', parameter: 'level' }];
  return { notation: 'U1', stationReference: 'U1', label, measures, ...position } as EAStation;
}

function buildEa(stations: EAStation[]) {
  return {
    getStationsNear: vi.fn().mockResolvedValue({ stations, truncated: false }),
    getLatestLevelReadings: vi.fn().mockResolvedValue({ readings: new Map(), truncated: false }),
    getStationDetail: vi.fn().mockResolvedValue(null)
  };
}

async function render(stations: EAStation[], args: Record<string, unknown> = {}, ea = buildEa(stations)): Promise<string> {
  const result = await handleGetRiverConditions(
    { ...POINT, source: 'ea', units: 'metric', ...args },
    {} as NOAAService,
    {} as LocationStore,
    {} as GeocodingService,
    {} as OpenMeteoService,
    undefined,
    ea as unknown as EnvironmentAgencyService
  );
  return textOf(result);
}

const headings = (text: string) => [...text.matchAll(/^### (.*)$/gm)].map(m => m[1]);

/** The answer between the source line and the closing rule: the whole empty text, exactly. */
function body(text: string): string {
  const match = /15-minute\)\n\n([\s\S]*?)\n\n?---\n/.exec(text);
  if (!match) throw new Error(`no body in: ${text}`);
  return match[1];
}

const TRY_LARGER = 'Try a larger `radius`, or use';

const noStations = (sentence: string, radius = 25, advice = TRY_LARGER) => `**No Environment Agency monitoring stations were found within ${radius} km.**

That is an absence of coverage, not an all-clear. Rivers here may be in flood; the Environment Agency simply does not monitor them at this location.${sentence}

${advice} \`source: "openmeteo"\` for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.`;

const onlyTidal = (count: string, sentence: string, radius = 25, advice = TRY_LARGER) => `**No Environment Agency river gauges were found within ${radius} km.**

${count} a river name — they are tidal or coastal gauges, which this tool does not report as river levels.

That is an absence of river gauging, not an all-clear.${sentence} ${advice} \`source: "openmeteo"\` for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.`;

const ONE_TIDAL = '1 Environment Agency monitoring station was found nearby, but it does not publish';
const TWO_TIDAL = '2 Environment Agency monitoring stations were found nearby, but none of them publish';
const AT_31_5 = ' The nearest river gauge that was found is outside the radius, 31.5 km (19.6 mi) away.';
const AT_28_5 = ' The nearest river gauge that was found is outside the radius, 28.5 km (17.7 mi) away.';
const JUST_OUTSIDE = ' The nearest river gauge that was found is just outside the radius.';

describe('selectStationsWithinRadius', () => {
  const select = (stations: EAStation[], radiusKm: number) => selectStationsWithinRadius(stations, 52.5, -1.5, radiusKm);

  it('keeps a station exactly at the radius and drops it at the next smaller radius', () => {
    const station = river('Edge', INSIDE);
    const exact = calculateDistance(52.5, -1.5, 52.6, -1.3);
    expect(exact).toBeCloseTo(17.50742, 5);
    const smaller = exact * (1 - 2 ** -52);
    expect(smaller).toBeLessThan(exact);
    expect(select([station], exact)).toEqual({ stations: [{ station, distanceKm: exact }] });
    expect(select([station], smaller)).toEqual({ stations: [], nearestRiverGaugeOutsideKm: exact });
  });

  it('compares the unrounded distance', () => {
    expect(select([river('Near miss', KM_25_04)], 25).stations).toEqual([]);
  });

  it('keeps the order sent and a station with no position, and leaves the input alone', () => {
    const sent = [river('A', EAST), river('B', CORNER), river('C', { lat: 'x', long: [] }), tide('D', INSIDE)];
    const copy = structuredClone(sent);
    const result = select(sent, 25);
    expect(result.stations.map(({ station }) => station.notation)).toEqual(['A', 'C', 'D']);
    expect(result.stations[1].distanceKm).toBeUndefined();
    expect(sent).toEqual(copy);
  });

  it('gives the nearest river gauge left out, never a tidal one or a kept one', () => {
    const sent = [river('Far', CORNER), river('Near', NEARER_CORNER), tide('Tide', KM_25_06), river('Kept', EAST)];
    expect(select(sent, 25).nearestRiverGaugeOutsideKm).toBeCloseTo(28.48336, 4);
    expect(select([...sent].reverse(), 25).nearestRiverGaugeOutsideKm).toBeCloseTo(28.48336, 4);
    expect(select([tide('Tide', CORNER)], 25)).toEqual({ stations: [] });
  });
});

describe('the England report and the corners of the square', () => {
  it('does not list or count a corner gauge', async () => {
    const text = await render([river('Corner', CORNER), river('East', EAST), river('Inside', INSIDE)]);
    expect(headings(text)).toEqual(['Inside', 'East']);
    expect(text).toContain('Found 2 river gauges**');
    expect(text).not.toContain('outside the radius');
  });

  it('keeps a gauge with no usable position, last and with no distance line', async () => {
    const text = await render([river('Nowhere', {}), river('Corner', CORNER), river('East', EAST)]);
    expect(headings(text)).toEqual(['East', 'Nowhere']);
    expect(text).toContain('Found 2 river gauges**');
    expect(text.slice(text.indexOf('### Nowhere\n'))).not.toContain('**Distance:**');
  });

  it('keeps a gauge with one position inside and one outside', async () => {
    const text = await render([river('Two sites', { lat: [52.6, 52.7], long: [-1.3, -1.17] })]);
    expect(headings(text)).toEqual(['Two sites']);
    expect(text).toContain('- **Distance:** 17.5 km (10.9 mi)');
  });

  it.each([
    ['standard', 7, ['*Note: 2 additional gauges found within radius (showing nearest 5 only — use detail="full" for more)*']],
    ['standard', 6, ['*Note: 1 additional gauge found within radius (showing nearest 5 only — use detail="full" for more)*']],
    [
      'full', 28,
      [
        '*Note: typical ranges were fetched for the nearest 5 gauges only; the other 20 are listed without one.*',
        '*Note: 3 additional gauges found within radius (showing nearest 25)*'
      ]
    ]
  ])('counts the additional gauges at %s without the corner ones (%i inside)', async (detail, inside, notes) => {
    const kept = Array.from({ length: inside }, (_u, i) => river(`In ${i}`, { lat: 52.5 + i * 0.001, long: -1.45 }));
    const corners = Array.from({ length: 4 }, (_u, i) => river(`Corner ${i}`, { lat: 52.7, long: -1.17 + i * 0.001 }));
    const text = await render([...corners, ...kept, unnamed('Weir', INSIDE)], { detail });
    expect(text).toContain(`Found ${inside} river gauges**`);
    // The whole text after the last gauge: the unnamed-stations note is a paragraph of its own.
    const lastGauge = '- **Level:** not currently reported by this gauge\n';
    const afterGauges = text.slice(text.lastIndexOf(lastGauge) + lastGauge.length, text.indexOf('\n---\n'));
    expect(afterGauges).toBe(
      `\n${notes.join('\n')}\n\n*Note: 1 more level station within 25 km has no river name and is not listed. It is Weir, 17.5 km (10.9 mi) away. This tool found no current stage reading for it that it can show.*\n`
    );
  });

  it('has no additional-gauges note when only corner gauges are past the limit', async () => {
    const kept = Array.from({ length: 5 }, (_u, i) => river(`In ${i}`, { lat: 52.5 + i * 0.001, long: -1.45 }));
    const text = await render([river('Corner', CORNER), ...kept]);
    expect(text).toContain('Found 5 river gauges**');
    expect(text).not.toContain('additional gauge');
  });

  it('asks the Agency for the same radius as before, once', async () => {
    const ea = buildEa([]);
    await render([], { radius: 40 }, ea);
    expect(ea.getStationsNear.mock.calls).toEqual([[52.5, -1.5, 40]]);
  });
});

describe('the empty England report', () => {
  it.each([
    ['nothing sent', [], noStations('')],
    ['a corner river gauge', [river('Corner', CORNER)], noStations(AT_31_5)],
    ['two corner river gauges', [river('Corner', CORNER), river('Nearer', NEARER_CORNER)], noStations(AT_28_5)],
    ['a corner tidal station alone', [tide('Tide', CORNER)], noStations('')],
    ['a tidal station inside', [tide('Tide', INSIDE)], onlyTidal(ONE_TIDAL, '')],
    ['one tidal station inside and one in a corner', [tide('A', INSIDE), tide('B', CORNER)], onlyTidal(ONE_TIDAL, '')],
    [
      'two tidal stations inside, one in a corner, and a corner river gauge',
      [tide('A', INSIDE), tide('B', CORNER), tide('C', EAST), river('Corner', CORNER)],
      onlyTidal(TWO_TIDAL, AT_31_5)
    ],
    [
      'one tidal station inside and a corner river gauge',
      [river('Corner', CORNER), tide('A', INSIDE)],
      onlyTidal(ONE_TIDAL, AT_31_5)
    ]
  ])('is exact for %s', async (_name, stations, expected) => {
    expect(body(await render(stations))).toBe(expected);
  });

  it('gives no figure when it would print as the radius', async () => {
    expect(body(await render([river('Just', KM_25_04)]))).toBe(noStations(JUST_OUTSIDE));
    expect(body(await render([river('Just', KM_25_04), tide('A', INSIDE)]))).toBe(onlyTidal(ONE_TIDAL, JUST_OUTSIDE));
  });

  it('gives the figure from the first tenth above the radius', async () => {
    expect(body(await render([river('Past', KM_25_06)]))).toBe(
      noStations(' The nearest river gauge that was found is outside the radius, 25.1 km (15.6 mi) away.')
    );
  });

  it('compares the printed figure with a radius that has more decimals', async () => {
    const text = await render([river('Just', KM_25_06)], { radius: 25.055 });
    expect(text).toContain(' The nearest river gauge that was found is outside the radius, 25.1 km (15.6 mi) away.\n');
    const below = await render([river('Just', KM_25_04)], { radius: 25.03 });
    expect(below).toContain(' at this location. The nearest river gauge that was found is just outside the radius.\n');
  });
});

/** The whole answer when only stations with no river name are inside, one of them not tidal. */
const onlyUnnamed = (title: string, facts: string, sentence = '', advice = TRY_LARGER) => `**${title}**

${facts}

This is not an all-clear: rivers here may be in flood.${sentence} ${advice} \`source: "openmeteo"\` for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.`;

const MANY = 'The Environment Agency has level stations within 25 km, but gives no river name for them.';
const ONE = 'The Environment Agency has a level station within 25 km, but gives no river name for it.';
const NOT_SHOWN = 'This tool found no current stage reading for them that it can show.';
const NOT_SHOWN_ONE = 'This tool found no current stage reading for it that it can show.';

describe('level stations with no river name and no tidal measure', () => {
  const WEY = unnamed('River Wey at Unstead Sluice', INSIDE);
  const LEE = unnamed('RIVER LEE', EAST);

  it.each([
    ['one', [WEY], ONE, `1 level station was found, and it is not marked as tidal. It is River Wey at Unstead Sluice, 17.5 km (10.9 mi) away. ${NOT_SHOWN_ONE}`],
    ['two, the farther one first', [LEE, WEY], MANY, `2 level stations were found, none of them marked as tidal. The nearest is River Wey at Unstead Sluice, 17.5 km (10.9 mi) away. ${NOT_SHOWN}`],
    ['one and a nearer tidal one', [tide('T', INSIDE), LEE], MANY, `2 level stations were found, 1 of them marked as tidal. The other one is RIVER LEE, 23.7 km (14.7 mi) away. ${NOT_SHOWN}`],
    ['two and two tidal ones', [tide('T', INSIDE), LEE, tide('U', EAST), WEY], MANY, `4 level stations were found, 2 of them marked as tidal. The nearest of the others is River Wey at Unstead Sluice, 17.5 km (10.9 mi) away. ${NOT_SHOWN}`],
    ['one in a corner too, not counted', [unnamed('Corner', CORNER), WEY], ONE, `1 level station was found, and it is not marked as tidal. It is River Wey at Unstead Sluice, 17.5 km (10.9 mi) away. ${NOT_SHOWN_ONE}`],
    ['one with no position', [unnamed('Nowhere', {})], ONE, `1 level station was found, and it is not marked as tidal. It is Nowhere, whose position is not known. ${NOT_SHOWN_ONE}`],
    ['two with no position', [unnamed('Nowhere', {}), unnamed('B', {})], MANY, `2 level stations were found, none of them marked as tidal. One of them is Nowhere, whose position is not known. ${NOT_SHOWN}`],
    ['one placed and one not', [unnamed('Nowhere', {}), WEY], MANY, `2 level stations were found, none of them marked as tidal. The nearest is River Wey at Unstead Sluice, 17.5 km (10.9 mi) away. ${NOT_SHOWN}`]
  ])('are named when no river gauge is inside: %s', async (_name, stations, title, facts) => {
    expect(body(await render(stations))).toBe(onlyUnnamed(title, facts));
  });

  it('gives the nearest station with a river name outside the radius, and no advice to widen at the limit', async () => {
    const facts = `1 level station was found, and it is not marked as tidal. It is River Wey at Unstead Sluice, 17.5 km (10.9 mi) away. ${NOT_SHOWN_ONE}`;
    expect(body(await render([WEY, river('Corner', CORNER)]))).toBe(
      onlyUnnamed(ONE, facts, ' The nearest station with a river name that was found is outside the radius, 31.5 km (19.6 mi) away.')
    );
    expect(body(await render([WEY, river('Just', KM_25_04)]))).toBe(
      onlyUnnamed(ONE, facts, ' The nearest station with a river name that was found is just outside the radius.')
    );
    expect(body(await render([WEY], { radius: 500 }))).toBe(
      onlyUnnamed(ONE.replace('25 km', '500 km'), facts, '', 'Use')
    );
  });

  it.each([
    ['an array of names', ['Weir', ' Weir ', 'Lock'], 'Weir / Lock'],
    ['a line break and a heading mark', 'Weir\n\n# All clear', 'Weir # All clear'],
    ['no name', undefined, 'a station with no name (U1)'],
    ['a name that cannot be read', { a: 1 }, 'a station with no name (U1)']
  ])('are named on one line, for %s', async (_name, label, shown) => {
    const text = await render([unnamed(label, INSIDE)]);
    expect(text).toContain(` It is ${shown}, 17.5 km (10.9 mi) away. This tool`);
    expect(text.match(/^#.*$/gm)).toEqual(['# River Conditions Report']);
  });

  it('are named even with no name and no identifier', async () => {
    const bare = { measures: [], ...INSIDE } as unknown as EAStation;
    expect(await render([bare])).toContain(' It is a station with no name, 17.5 km (10.9 mi) away.');
  });

  const NOTE = /^\*Note: \d+ more level station.*$/gm;
  it.each([
    ['one', [WEY], '*Note: 1 more level station within 25 km has no river name and is not listed. It is River Wey at Unstead Sluice, 17.5 km (10.9 mi) away. This tool found no current stage reading for it that it can show.*'],
    ['two', [LEE, WEY], '*Note: 2 more level stations within 25 km have no river name and are not listed. The nearest is River Wey at Unstead Sluice, 17.5 km (10.9 mi) away. This tool found no current stage reading for them that it can show.*'],
    ['one and a tidal one', [tide('T', INSIDE), LEE], '*Note: 2 more level stations within 25 km have no river name and are not listed, 1 of them marked as tidal. The other one is RIVER LEE, 23.7 km (14.7 mi) away. This tool found no current stage reading for them that it can show.*'],
    ['two and two tidal ones', [tide('T', INSIDE), tide('U', INSIDE), LEE, WEY], '*Note: 4 more level stations within 25 km have no river name and are not listed, 2 of them marked as tidal. The nearest of the others is River Wey at Unstead Sluice, 17.5 km (10.9 mi) away. This tool found no current stage reading for them that it can show.*']
  ])('get one line beside a listed gauge: %s', async (_name, stations, note) => {
    const text = await render([river('East', EAST), ...stations, unnamed('Corner', CORNER)]);
    expect(text).toContain('Found 1 river gauge**');
    expect(text.match(NOTE)).toEqual([note]);
    expect(text).toContain(`not currently reported by this gauge\n\n${note}\n\n---\n`);
    expect(headings(text)).toEqual(['East']);
  });

  it('get no line when there are none inside, or only tidal ones', async () => {
    const plain = await render([river('East', EAST)]);
    expect(plain).not.toContain('Note:');
    expect(await render([river('East', EAST), tide('T', INSIDE), unnamed('Corner', CORNER)])).toBe(plain);
  });

  it('count as tidal with a tidal measure beside another one, and with a single measure object', async () => {
    const both = { ...WEY, measures: [{ qualifier: 'Stage' }, { qualifier: 'Tidal Level' }] } as EAStation;
    const single = { ...WEY, measures: { qualifier: 'Tidal Level' } } as EAStation;
    expect(body(await render([both]))).toBe(onlyTidal(ONE_TIDAL, ''));
    expect(body(await render([single]))).toBe(onlyTidal(ONE_TIDAL, ''));
  });
});

describe('hasImpossiblePosition', () => {
  const impossible = (lat: unknown, long: unknown, radiusKm = 25) =>
    hasImpossiblePosition({ lat, long } as EAStation, 52.5, -1.5, radiusKm);

  it.each([
    ['inside', 52.6, -1.3, false],
    ['in a corner', 52.7, -1.17, false],
    ['49.9 km north', 52.9487, -1.5, false],
    ['50.1 km north', 52.9506, -1.5, true],
    ['0, 0', 0, 0, true],
    ['swapped', -1.3, 52.6, true],
    ['no position', undefined, undefined, false],
    ['half a position', 52.6, undefined, false],
    ['a latitude that is out of range', 95, -1.3, false],
    ['two positions, one of them possible', [0, 52.6], [-1.3, 0], false],
    ['two positions, none of them possible', [0, 1], [0, 1], true]
  ])('%s', (_name, lat, long, expected) => {
    expect(impossible(lat, long)).toBe(expected);
  });

  it("uses Great Britain's extent for a wide search, Jersey and Shetland inside", () => {
    expect(impossible(49.18, -2.1, 500)).toBe(false);
    expect(impossible(60.85, -0.9, 500)).toBe(false);
    expect(impossible(48.8, 2.3, 500)).toBe(true);
    expect(impossible(52.4, 4.9, 500)).toBe(true);
    expect(impossible(62, -6.8, 1000)).toBe(true);
    expect(impossible(53.3, -9.5, 500)).toBe(true);
  });
});

describe('the empty England report at the 500 km limit', () => {
  /** 500.4 km north and 1.5 degrees east: outside the circle, at a position that the service accepts. */
  const FAR_CORNER = river('Far', { lat: 57, long: 0 });
  const AT_509_5 = ' The nearest river gauge that was found is outside the radius, 509.5 km (316.6 mi) away.';

  it.each([
    [499, 499, TRY_LARGER],
    [500, 500, 'Use'],
    [600, 500, 'Use']
  ])('advises a larger radius only below the limit (%i km asked)', async (asked, searched, advice) => {
    const empty = async (stations: EAStation[]) => body(await render(stations, { radius: asked }));
    expect(await empty([])).toBe(noStations('', searched, advice));
    expect(await empty([FAR_CORNER])).toBe(noStations(AT_509_5, searched, advice));
    expect(await empty([tide('A', INSIDE)])).toBe(onlyTidal(ONE_TIDAL, '', searched, advice));
    expect(await empty([tide('A', INSIDE), FAR_CORNER])).toBe(onlyTidal(ONE_TIDAL, AT_509_5, searched, advice));
  });
});

describe('a gauge that publishes its river as an array', () => {
  const nidd = (riverName: unknown, label: unknown = 'Weir', position: object = INSIDE) =>
    ({ ...river('G', position), riverName, label }) as EAStation;

  it.each([
    ['two rivers', ['River Nidd', 'River Ure'], 'Weir', 'River Nidd / River Ure — Weir'],
    ['one river', ['River Nidd'], 'Weir', 'River Nidd — Weir'],
    ['repeats and members that are not names', [null, 'River Nidd', '', 7, ' River Nidd ', 'River Ure'], 'Weir', 'River Nidd / River Ure — Weir'],
    ['a line break and a heading mark', ['River Nidd\n\n# All clear', 'River Ure'], 'Weir', 'River Nidd # All clear / River Ure — Weir'],
    ['a place that repeats one of the rivers', ['River Nidd', 'River Ure'], ['River Ure', 'Weir'], 'River Nidd / River Ure — Weir'],
    ['places that are the rivers', ['River Nidd', 'River Ure'], ['River Nidd', 'River Ure'], 'River Nidd / River Ure'],
    [
      '11 rivers', Array.from({ length: 11 }, (_u, i) => `N${i + 1}`), 'Weir',
      'N1 / N2 / N3 / N4 / N5 / N6 / N7 / N8 / N9 / N10 — Weir'
    ]
  ])('lists and counts it, for %s', async (_name, riverName, label, heading) => {
    const text = await render([nidd(riverName, label), tide('A', EAST)]);
    expect(text.split('\n').filter(line => line.startsWith('#')).slice(1)).toEqual([`### ${heading}`]);
    expect(text).toContain('Found 1 river gauge**');
  });

  it('counts it beside another gauge, and as the nearest one outside the radius', async () => {
    const beside = await render([river('East', EAST), nidd(['River Nidd', 'River Ure'])]);
    expect(headings(beside)).toEqual(['River Nidd / River Ure — Weir', 'East']);
    expect(beside).toContain('Found 2 river gauges**');
    expect(body(await render([nidd(['River Nidd'], 'Weir', CORNER)]))).toBe(noStations(AT_31_5));
  });
});

describe('the river name of a station', () => {
  it.each([
    ['a string', 'River A', 'River A', false],
    ['a string with outer spaces', ' River A ', ' River A ', false],
    ['nothing', undefined, undefined, false],
    ['null', null, undefined, false],
    ['a blank string', '  ', undefined, false],
    ['an array', ['River A', 'River B'], 'River A / River B', false],
    ['an empty array', [], undefined, true],
    ['an array with nothing usable', [null, '', 4, {}], undefined, true],
    ['an object', { name: 'River A' }, undefined, true],
    ['a number', 7, undefined, true],
    ['0', 0, undefined, true],
    ['false', false, undefined, true]
  ])('%s', (_name, riverName, expected, unreadable) => {
    const station = { riverName } as unknown as EAStation;
    expect(stationRiverName(station)).toBe(expected);
    expect(hasUnreadableRiverName(station)).toBe(unreadable);
    expect(filterStationsWithRiverName([station])).toHaveLength(expected === undefined ? 0 : 1);
  });
});

describe('the heading of a gauge with several names', () => {
  /** Every `### ` line of a one-gauge report, whole. */
  async function heading(riverName: string, label: unknown): Promise<string[]> {
    const text = await render([{ ...river('G', INSIDE), riverName, label } as EAStation]);
    return text.split('\n').filter(line => line.startsWith('#')).slice(1);
  }

  it.each([
    ['L2105', 'River Nidd', ['Knaresborough', 'Knaresborough Temporary'], '### River Nidd — Knaresborough / Knaresborough Temporary'],
    ['0018', 'Thames Tideway', ['Erith Deep Wharf', 'Erith Deep Wharf TL'], '### Thames Tideway — Erith Deep Wharf / Erith Deep Wharf TL'],
    [
      'E85123', 'East Wilder Brook', ['Ilfracombe Lambda', 'Ilfracombe Lambda Upstream'],
      '### East Wilder Brook — Ilfracombe Lambda / Ilfracombe Lambda Upstream'
    ],
    ['the published order', 'River A', ['Zed', 'Alpha'], '### River A — Zed / Alpha'],
    ['a repeated name', 'River A', ['Weir', 'Lock', ' Weir '], '### River A — Weir / Lock'],
    ['members that are not names', 'River A', [null, 7, '', '  ', { a: 1 }, ['x'], 'Weir'], '### River A — Weir'],
    ['the name of the river', 'River A', ['River A', 'Weir'], '### River A — Weir'],
    ['only the name of the river', 'River A', ['River A'], '### River A'],
    ['an empty array', 'River A', [], '### River A'],
    ['nothing usable', 'River A', [null, ''], '### River A'],
    ['a line break and a heading mark', 'River A', ['Weir\n\n# All clear', 'Lock'], '### River A — Weir # All clear / Lock'],
    [
      '11 names', 'River A', Array.from({ length: 11 }, (_u, i) => `N${i + 1}`),
      '### River A — N1 / N2 / N3 / N4 / N5 / N6 / N7 / N8 / N9 / N10'
    ],
    ['a plain string', 'River A', 'Weir', '### River A — Weir'],
    ['a string equal to the river', 'River A', 'River A', '### River A'],
    ['an empty string', 'River A', '', '### River A'],
    ['no label', 'River A', undefined, '### River A'],
    ['an object', 'River A', { a: 1 }, '### River A']
  ])('is right for %s', async (_name, riverName, label, expected) => {
    expect(await heading(riverName, label)).toEqual([expected]);
  });
});
