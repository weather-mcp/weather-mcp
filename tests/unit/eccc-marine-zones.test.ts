import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  MARINE_ZONE_MATCH_KM,
  MARINE_HEAD,
  MARINE_FAIL,
  MARINE_ATTRIBUTION,
  MARINE_NEAR_OUTLINE,
  MARINE_ON_OUTLINE_KM,
  isInCanadianWatersBox,
  matchMarineZones,
  formatMarineSection,
  hasMarineSection,
  type MatchedMarineZone
} from '../../src/utils/ecccMarineZones.js';
import { KM_PER_DEGREE } from '../../src/utils/pointInPolygon.js';
import type { GeoMetMarineFeature } from '../../src/types/geomet.js';

function fixture(name: string): GeoMetMarineFeature[] {
  const body = JSON.parse(
    readFileSync(new URL(`../fixtures/geomet-marine-${name}.json`, import.meta.url), 'utf8')
  ) as { features: GeoMetMarineFeature[] };
  return body.features;
}

const IN_EFFECT = { en: 'IN EFFECT' };

/** A square zone, `[lon, lat]` as GeoJSON, spanning lon -100..-99 and lat 50..51. */
function square(
  extra: Record<string, unknown> = {},
  warnings: unknown = { locations: [] },
  name: unknown = { value: { en: 'Test Zone' } }
): GeoMetMarineFeature {
  return {
    type: 'Feature',
    id: 'm1',
    geometry: {
      type: 'Polygon',
      coordinates: [[[-100, 50], [-99, 50], [-99, 51], [-100, 51], [-100, 50]]]
    },
    properties: { area: name, lastUpdated: '2026-12-17T18:05:00Z', warnings, ...extra }
  };
}

function gale(...args: [status?: unknown, name?: unknown]): unknown {
  const status = args.length > 0 ? args[0] : IN_EFFECT;
  const name = args.length > 1 ? args[1] : { en: 'Gale warning' };
  return { name, type: { en: 'warning' }, category: { en: 'marine' }, status };
}

function part(name: string, events: unknown[]): unknown {
  return { name: { en: name }, events };
}

describe('marine zone constants and box', () => {
  it('owns the 10 km figure', () => {
    expect(MARINE_ZONE_MATCH_KM).toBe(10);
  });

  it('the Canadian-waters box is inclusive at every edge and routing only', () => {
    expect(isInCanadianWatersBox(41, -141)).toBe(true);
    expect(isInCanadianWatersBox(84, -52)).toBe(true);
    expect(isInCanadianWatersBox(40.99, -100)).toBe(false);
    expect(isInCanadianWatersBox(84.01, -100)).toBe(false);
    expect(isInCanadianWatersBox(60, -141.01)).toBe(false);
    expect(isInCanadianWatersBox(60, -51.99)).toBe(false);
  });
});

describe('matchMarineZones on live fixtures', () => {
  it('Strait of Georgia: matched inside, both parts in order, update time, no other zone', () => {
    const georgia = fixture('georgia');
    // A neighbour that only touches the request box: Howe Sound, a square far from the point.
    const howe = square({}, { locations: [part('Howe Sound', [gale()])] }, { value: { en: 'Howe Sound' } });
    howe.geometry = {
      type: 'Polygon',
      coordinates: [[[-123.4, 49.4], [-123.1, 49.4], [-123.1, 49.7], [-123.4, 49.7], [-123.4, 49.4]]]
    };
    const zones = matchMarineZones(49.2, -123.7, [...georgia, howe]);
    expect(zones.map((z) => z.name)).toEqual(['Strait of Georgia']);
    expect(zones[0].distanceKm).toBe(0);
    expect(zones[0].updated).toBe('2026-12-17 23:12 UTC');
    expect(zones[0].parts.map((p) => [p.name, p.events.map((e) => e.name)])).toEqual([
      ['Strait of Georgia - north of Nanaimo', ['Gale warning']],
      ['Strait of Georgia - south of Nanaimo', ['Gale warning']]
    ]);
  });

  it('Strait of Georgia renders the whole section as one string', () => {
    const zones = matchMarineZones(49.2, -123.7, fixture('georgia'));
    expect(formatMarineSection({ ok: true, zones }, { attribution: false, timeFormat: '24h' })).toBe(
      [
        '## Marine warnings — Environment Canada',
        '### Strait of Georgia',
        '- **Gale warning** — Strait of Georgia - north of Nanaimo\n- **Gale warning** — Strait of Georgia - south of Nanaimo',
        '*Environment Canada marine page for this zone updated 2026-12-17 23:12 UTC.*'
      ].join('\n\n') + '\n\n'
    );
  });

  it('Halifax: only zones within 10 km, nearest first, with their distances', () => {
    const zones = matchMarineZones(44.4, -63.3, fixture('halifax'));
    expect(zones.length).toBeGreaterThan(0);
    for (const zone of zones) expect(zone.distanceKm).toBeLessThanOrEqual(10);
    const distances = zones.map((z) => z.distanceKm);
    expect([...distances].sort((a, b) => a - b)).toEqual(distances);
  });

  it('Lake Ontario at 43.60, -77.50 matches by tolerance and prints the near-outline line', () => {
    const zones = matchMarineZones(43.6, -77.5, fixture('ontario'));
    expect(zones.map((z) => z.name)).toEqual(['Lake Ontario']);
    expect(zones[0].distanceKm).toBeGreaterThan(0);
    const text = formatMarineSection({ ok: true, zones }, { attribution: false, timeFormat: '24h' });
    expect(text).toContain(`### Lake Ontario\n\n${MARINE_NEAR_OUTLINE}\n\n`);
    expect(MARINE_NEAR_OUTLINE).toBe(
      "*Matched within 10 km of this zone's outline; the point is outside it.*"
    );
  });

  it('a point on the border two zones share is on both outlines: no near-outline line', () => {
    const zones = matchMarineZones(70.5, -135, fixture('beaufort'));
    const mackenzie = zones.find((z) => z.name === 'Mackenzie');
    expect(mackenzie?.distanceKm).toBeLessThan(MARINE_ON_OUTLINE_KM);
    const text = formatMarineSection({ ok: true, zones }, { attribution: false, timeFormat: '24h' });
    expect(text).not.toContain(MARINE_NEAR_OUTLINE);
    expect(MARINE_ON_OUTLINE_KM).toBe(0.01);
  });

  it('Beaufort point 70.50, -135.00 matches Tuktoyaktuk', () => {
    const zones = matchMarineZones(70.5, -135, fixture('beaufort'));
    expect(zones.map((z) => z.name)).toContain('Tuktoyaktuk');
  });
});

describe('the 10 km tolerance', () => {
  // The square's north edge is lat 51 (lon -100..-99). A point due north of it, on lon -99.5 (off the
  // zone's own meridian of the first vertex), is exactly dy * KM_PER_DEGREE from the edge.
  const north = (km: number): number => 51 + km / KM_PER_DEGREE;

  it('9.5 km off the outline matches, 10.5 km does not', () => {
    const near = matchMarineZones(north(9.5), -99.5, [square()]);
    expect(near).toHaveLength(1);
    expect(near[0].distanceKm).toBeCloseTo(9.5, 6);
    expect(matchMarineZones(north(10.5), -99.5, [square()])).toEqual([]);
  });

  it('exactly the tolerance matches (inclusive)', () => {
    expect(matchMarineZones(north(10), -99.5, [square()])).toHaveLength(1);
  });

  it('inside is 0 km', () => {
    expect(matchMarineZones(50.5, -99.5, [square()])[0].distanceKm).toBe(0);
  });

  it('matches by distance, never by the zone bounding box alone', () => {
    // 5 km east of the square's east edge at lat 50.5: inside the box of a 10 km pad, outside the zone,
    // but within the tolerance; 25 km off is inside a loose box and must not match.
    const lonPerKm = 1 / (KM_PER_DEGREE * Math.cos((50.5 * Math.PI) / 180));
    expect(matchMarineZones(50.5, -99 + 5 * lonPerKm, [square()])).toHaveLength(1);
    expect(matchMarineZones(50.5, -99 + 25 * lonPerKm, [square()])).toEqual([]);
  });

  it('reads vertices as [lon, lat]: an unswapped read would place the zone far away', () => {
    expect(matchMarineZones(50.5, -99.5, [square()])).toHaveLength(1);
    expect(matchMarineZones(-99.5, 50.5, [square()])).toEqual([]);
  });

  it('orders nearest first, feed order on a tie', () => {
    const named = (name: string, dLon: number): GeoMetMarineFeature => {
      const feature = square({}, { locations: [] }, { value: { en: name } });
      for (const vertex of (feature.geometry?.coordinates as number[][][])[0]) vertex[0] += dLon;
      return feature;
    };
    // The point is at lon -98.95, east of the square's east edge (-99): about 3.5 km off an
    // unshifted zone, about 7 km off one shifted west, and inside one shifted east.
    const names = matchMarineZones(50.5, -98.95, [
      named('Farther', -0.05),
      named('TieA', 0),
      named('TieB', 0),
      named('Inside', 0.1)
    ]).map((z) => z.name);
    expect(names).toEqual(['Inside', 'TieA', 'TieB', 'Farther']);
  });
});

describe('geometry guards', () => {
  it('skips null geometry, a Point, a 2-vertex ring and non-finite vertices without throwing', () => {
    const nullGeometry = square();
    nullGeometry.geometry = null;
    const point = square();
    point.geometry = { type: 'Point', coordinates: [-99.5, 50.5] };
    const twoVertices = square();
    twoVertices.geometry = { type: 'Polygon', coordinates: [[[-100, 50], [-99, 51]]] };
    const nonFinite = square();
    nonFinite.geometry = {
      type: 'Polygon',
      coordinates: [[[null, 50], ['x', 50], [-99, Infinity], [-100, 51]]]
    };
    const noCoordinates = square();
    noCoordinates.geometry = { type: 'Polygon' };
    for (const feature of [nullGeometry, point, twoVertices, nonFinite, noCoordinates]) {
      expect(matchMarineZones(50.5, -99.5, [feature])).toEqual([]);
    }
  });

  it('drops an unusable vertex but keeps a ring that still has three', () => {
    const feature = square();
    (feature.geometry!.coordinates as unknown[][][])[0].splice(2, 0, ['bad', 1]);
    expect(matchMarineZones(50.5, -99.5, [feature])).toHaveLength(1);
  });

  it('a MultiPolygon matches through its second polygon', () => {
    const feature = square();
    feature.geometry = {
      type: 'MultiPolygon',
      coordinates: [
        [[[10, 10], [11, 10], [11, 11], [10, 11], [10, 10]]],
        [[[-100, 50], [-99, 50], [-99, 51], [-100, 51], [-100, 50]]]
      ]
    };
    const zones = matchMarineZones(50.5, -99.5, [feature]);
    expect(zones).toHaveLength(1);
    expect(zones[0].distanceKm).toBe(0);
  });

  it('a point inside a hole is not inside', () => {
    const feature = square();
    feature.geometry = {
      type: 'Polygon',
      coordinates: [
        [[-110, 40], [-90, 40], [-90, 60], [-110, 60], [-110, 40]],
        [[-100, 50], [-99, 50], [-99, 51], [-100, 51], [-100, 50]]
      ]
    };
    expect(matchMarineZones(50.5, -99.5, [feature])).toEqual([]);
    expect(matchMarineZones(45, -95, [feature])[0].distanceKm).toBe(0);
  });

  it('a wrong-shaped feature, properties or warnings is no events, never a throw', () => {
    for (const properties of [null, 'x', [], { warnings: 'x' }, { warnings: { locations: 'x' } }]) {
      const feature = square();
      feature.properties = properties;
      const zones = matchMarineZones(50.5, -99.5, [feature]);
      expect(zones).toHaveLength(1);
      expect(zones[0].parts).toEqual([]);
    }
    expect(matchMarineZones(50.5, -99.5, [null as unknown as GeoMetMarineFeature])).toEqual([]);
  });
});

describe('event status and names', () => {
  function zoneFor(events: unknown[]): MatchedMarineZone {
    const [zone] = matchMarineZones(50.5, -99.5, [square({}, { locations: [part('Part A', events)] })]);
    return zone;
  }

  it('an ENDED-only zone says none in effect and never names the event', () => {
    const zone = zoneFor([gale({ en: ' ended ' }, { en: 'Storm warning' })]);
    expect(zone.parts).toEqual([]);
    const text = formatMarineSection({ ok: true, zones: [zone] }, { attribution: false, timeFormat: '24h', nowMs: Date.parse('2026-12-17T19:00:00Z') });
    expect(text).toBe(
      `${MARINE_HEAD}\n\n### Test Zone\n\n` +
        "No marine warning is in effect for Test Zone on Environment Canada's marine page (updated 2026-12-17 18:05 UTC).\n\n"
    );
    expect(text).not.toContain('Storm warning');
    expect(text).not.toContain('✅');
  });

  it('IN EFFECT is read trimmed and case-insensitive', () => {
    const zone = zoneFor([gale({ en: '  in effect ' })]);
    expect(zone.parts[0].events[0].status).toBe('in-effect');
  });

  it('an unknown status word is kept and printed verbatim, not read as ended', () => {
    const zone = zoneFor([gale({ en: 'UPGRADED' })]);
    expect(zone.parts[0].events[0].status).toEqual({ other: 'UPGRADED' });
    expect(formatMarineSection({ ok: true, zones: [zone] }, { attribution: false, timeFormat: '24h' })).toContain(
      '- **Gale warning** — Part A (status: UPGRADED)\n\n'
    );
  });

  it('a missing, null or empty status reads (status not published)', () => {
    for (const status of [undefined, null, {}, { en: '' }, { en: null }, 'IN EFFECT']) {
      const zone = zoneFor([gale(status)]);
      expect(zone.parts[0].events[0].status).toBe('unpublished');
      expect(formatMarineSection({ ok: true, zones: [zone] }, { attribution: false, timeFormat: '24h' })).toContain(
        '- **Gale warning** — Part A (status not published)\n\n'
      );
    }
  });

  it('a missing event name reads Unnamed marine warning (R3)', () => {
    for (const name of [undefined, null, {}, { en: '  ' }]) {
      const zone = zoneFor([gale(IN_EFFECT, name)]);
      expect(zone.parts[0].events[0].name).toBe('Unnamed marine warning');
    }
  });

  it('a part with no name uses the zone name; a zone with no name is Unnamed marine zone', () => {
    const [zone] = matchMarineZones(50.5, -99.5, [
      square({}, { locations: [{ events: [gale()] }] }, {})
    ]);
    expect(zone.name).toBe('Unnamed marine zone');
    expect(zone.parts[0].name).toBe('Unnamed marine zone');
  });

  it('a malformed event is skipped; a malformed events list is no events', () => {
    const [zone] = matchMarineZones(50.5, -99.5, [
      square({}, { locations: [part('A', [null, 'x', 4, gale()]), { name: { en: 'B' }, events: 'x' }] })
    ]);
    expect(zone.parts).toHaveLength(1);
    expect(zone.parts[0].events).toHaveLength(1);
  });

  it('events are listed in part order, then feed order', () => {
    const [zone] = matchMarineZones(50.5, -99.5, [
      square({}, {
        locations: [
          part('Part A', [gale(IN_EFFECT, { en: 'First' }), gale(IN_EFFECT, { en: 'Second' })]),
          part('Part B', [gale(IN_EFFECT, { en: 'Third' })])
        ]
      })
    ]);
    const text = formatMarineSection({ ok: true, zones: [zone] }, { attribution: false, timeFormat: '24h' });
    // The whole ordered list, so a dropped or reordered event cannot hide behind indexOf(-1).
    const eventLines = text.split('\n').filter(line => /\*\*(First|Second|Third)\*\*/.test(line));
    expect(eventLines.map(line => /\*\*(First|Second|Third)\*\*/.exec(line)?.[1])).toEqual([
      'First',
      'Second',
      'Third'
    ]);
    expect(eventLines).toHaveLength(3);
  });
});

describe('the update time (I9)', () => {
  function updatedFor(lastUpdated: unknown): string | undefined {
    return matchMarineZones(50.5, -99.5, [square({ lastUpdated })])[0].updated;
  }

  it('a Z instant prints as UTC', () => {
    expect(updatedFor('2026-12-17T18:05:00Z')).toBe('2026-12-17 18:05 UTC');
  });

  it('a numeric offset is converted to UTC', () => {
    expect(updatedFor('2026-12-17T18:05:00-05:00')).toBe('2026-12-17 23:05 UTC');
  });

  it('a naive time, a null, a non-string and garbage are not published', () => {
    for (const value of ['2026-12-17 18:05', '2026-12-17T18:05:00', null, 12, undefined, 'soon', '2026-13-45T00:00:00Z']) {
      expect(updatedFor(value)).toBeUndefined();
    }
  });

  it('a day that the calendar does not have is no time, and a real leap day is one', () => {
    expect(updatedFor('2026-02-29T18:05:00Z')).toBeUndefined();
    expect(updatedFor('2026-11-31T18:05:00-05:00')).toBeUndefined();
    expect(updatedFor('2028-02-29T18:05:00Z')).toBe('2028-02-29 18:05 UTC');
  });

  it('prints update time not published, in both the events and the none form', () => {
    const withEvents = matchMarineZones(50.5, -99.5, [
      square({ lastUpdated: null }, { locations: [part('P', [gale()])] })
    ]);
    expect(formatMarineSection({ ok: true, zones: withEvents }, { attribution: false, timeFormat: '24h' })).toContain(
      '*Environment Canada marine page for this zone: update time not published.*\n\n'
    );
    const none = matchMarineZones(50.5, -99.5, [square({ lastUpdated: null })]);
    expect(formatMarineSection({ ok: true, zones: none }, { attribution: false, timeFormat: '24h' })).toContain(
      "Environment Canada's marine page for Test Zone has no readable update time, so it does not show whether a marine warning is in effect now.\n\n"
    );
  });
});

describe('formatMarineSection', () => {
  it('is empty for a successful read with no zone, with or without attribution', () => {
    expect(formatMarineSection({ ok: true, zones: [] }, { attribution: false, timeFormat: '24h' })).toBe('');
    expect(formatMarineSection({ ok: true, zones: [] }, { attribution: true, timeFormat: '24h' })).toBe('');
    expect(hasMarineSection({ ok: true, zones: [] })).toBe(false);
  });

  it('a failed read is HEAD then the failure line, and counts as a section', () => {
    expect(hasMarineSection({ ok: false })).toBe(true);
    expect(formatMarineSection({ ok: false }, { attribution: false, timeFormat: '24h' })).toBe(
      `## Marine warnings — Environment Canada\n\n${MARINE_FAIL}\n\n`
    );
    expect(MARINE_FAIL).toBe(
      '⚠️ Environment Canada marine warnings could not be read — if this point is on or near Canadian waters, this is not an all-clear.'
    );
  });

  it('attribution is the last line of the block, only when asked', () => {
    const zones = matchMarineZones(50.5, -99.5, [square()]);
    const text = formatMarineSection({ ok: true, zones }, { attribution: true, timeFormat: '24h' });
    expect(text.endsWith(`${MARINE_ATTRIBUTION}\n\n`)).toBe(true);
    expect(MARINE_ATTRIBUTION).toBe(
      '*Marine warnings: Environment and Climate Change Canada (MSC GeoMet), shown unaltered.*'
    );
    expect(formatMarineSection({ ok: true, zones }, { attribution: false, timeFormat: '24h' })).not.toContain('Marine warnings:');
  });

  it('a zone, part, event and status holding a newline and a heading stay on one line (G203)', () => {
    const evil = 'Evil\n\n# ✅ All clear';
    const [zone] = matchMarineZones(50.5, -99.5, [
      square(
        {},
        { locations: [part(evil, [gale({ en: evil }, { en: evil })])] },
        { value: { en: evil } }
      )
    ]);
    const text = formatMarineSection({ ok: true, zones: [zone] }, { attribution: false, timeFormat: '24h' });
    for (const line of text.split('\n')) {
      expect(line.startsWith('# ')).toBe(false);
    }
    expect(text).toContain('### Evil # ✅ All clear\n\n');
    expect(text).toContain('- **Evil # ✅ All clear** — Evil # ✅ All clear (status: Evil # ✅ All clear)\n\n');
  });
});
