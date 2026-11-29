import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readFirstKmlEntry } from '../../src/utils/kmz.js';
import {
  NHC_CONE_URL_RE,
  NHC_MAX_RESPONSE_BYTES,
  NHC_MAX_RING_VERTICES,
  NHC_MAX_RINGS,
  KML_MAX_FOLDER_DEPTH,
  NHC_MAX_STORMS,
  coneFileName,
  isNhcConeUrl,
  parseConeKml,
  parseCurrentStorms,
  parseNhcNumber,
  pointInCone
} from '../../src/utils/tropicalCyclones.js';

function fixture(name: string): Buffer {
  return readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)));
}
function jsonFixture(name: string): unknown {
  return JSON.parse(fixture(name).toString('utf8'));
}

const CONE_FILES = [
  'nhc-cone-al092024-016Aadv.kmz',
  'nhc-cone-al102024-006adv.kmz',
  'nhc-cone-ep102024-018Aadv.kmz'
];

function storm(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 'al012024', latitudeNumeric: 20, longitudeNumeric: -60, ...over };
}

function kml(body: string): string {
  return `<?xml version='1.0' encoding='UTF-8'?><kml xmlns='http://earth.google.com/kml/2.1'><Document>${body}</Document></kml>`;
}
function placemark(coords: string, extra = ''): string {
  return `<Placemark><Polygon>${extra}<outerBoundaryIs><LinearRing><coordinates>${coords}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`;
}
const SQUARE = '-60,10,0 -50,10,0 -50,20,0 -60,20,0 -60,10,0';

describe('constants are pinned to literals (G160)', () => {
  it('holds the design values', () => {
    expect(NHC_MAX_RESPONSE_BYTES).toBe(1048576);
    expect(NHC_MAX_STORMS).toBe(30);
    expect(NHC_MAX_RING_VERTICES).toBe(20000);
    expect(NHC_MAX_RINGS).toBe(16);
  });
});

describe('parseCurrentStorms', () => {
  it('reads the live empty feed as an honest empty list', () => {
    expect(parseCurrentStorms(jsonFixture('nhc-current-storms-empty.json'))).toEqual({
      storms: [],
      trimmed: false
    });
  });

  it('parses the 2023 sample: four storms, string numbers become numbers, the PTC has no cone', () => {
    const { storms, trimmed } = parseCurrentStorms(jsonFixture('nhc-current-storms-sample-2023.json'));
    expect(trimmed).toBe(false);
    expect(storms.map(s => s.id)).toEqual(['al062023', 'al082023', 'al092023', 'ep092023']);
    const gert = storms[0];
    expect(gert.intensityKt).toBe(25);
    expect(gert.pressureMb).toBe(1008);
    expect(gert.latitude).toBe(17.1);
    expect(gert.longitude).toBe(-58.4);
    expect(gert.movementDir).toBe(285);
    expect(gert.movementSpeedMph).toBe(9);
    expect(gert.advisoryNumber).toBe('011');
    expect(gert.advisoryIssued).toBe('2023-08-22T03:00:00.000Z');
    expect(gert.coneUrl).toBe('https://www.nhc.noaa.gov/storm_graphics/api/AL062023_011adv_CONE.kmz');
    const ptc = storms[3];
    expect(ptc.classification).toBe('PTC');
    expect(ptc.coneUrl).toBeUndefined();
    expect(ptc.longitude).toBe(-115.5);
  });

  it('parses the 2024 Wayback capture', () => {
    const { storms } = parseCurrentStorms(jsonFixture('nhc-current-storms-20240927.json'));
    expect(storms.map(s => s.id)).toEqual(['al092024', 'al102024', 'ep102024']);
    expect(storms[0]).toMatchObject({
      name: 'Helene',
      classification: 'TS',
      intensityKt: 50,
      pressureMb: 972,
      latitude: 34.2,
      longitude: -83,
      movementDir: 360,
      movementSpeedMph: 30,
      lastUpdate: '2024-09-27T12:00:00.000Z',
      advisoryNumber: '016A'
    });
    expect(storms.every(s => isNhcConeUrl(s.coneUrl))).toBe(true);
  });

  it.each([
    ['empty string', ''],
    ['null', null],
    ['undefined', undefined],
    ['empty object', {}],
    ['activeStorms an object', { activeStorms: {} }],
    ['activeStorms a string', { activeStorms: '' }],
    ['an array', []],
    ['an HTML page', '<html></html>']
  ])('throws on %s', (_label, body) => {
    expect(() => parseCurrentStorms(body)).toThrow('NHC storm feed returned an unexpected shape');
  });

  it('skips a record with a string latitude or a missing id and keeps its siblings', () => {
    const { storms } = parseCurrentStorms({
      activeStorms: [
        storm({ id: 'al011111' }),
        storm({ id: 'al022222', latitudeNumeric: '20.0' }),
        storm({ id: undefined }),
        storm({ id: 'al033333', longitudeNumeric: null }),
        storm({ id: 'al044444', latitudeNumeric: 91 }),
        storm({ id: 'al055555', longitudeNumeric: 181 }),
        null,
        'x',
        storm({ id: 'al066666' })
      ]
    });
    expect(storms.map(s => s.id)).toEqual(['al011111', 'al066666']);
  });

  it('leaves an unusable optional number undefined instead of NaN', () => {
    const { storms } = parseCurrentStorms({
      activeStorms: [storm({ intensity: 'NaN', pressure: '', movementDir: {}, movementSpeed: 'Infinity' })]
    });
    expect(storms[0].intensityKt).toBeUndefined();
    expect(storms[0].pressureMb).toBeUndefined();
    expect(storms[0].movementDir).toBeUndefined();
    expect(storms[0].movementSpeedMph).toBeUndefined();
  });

  it('keeps 30 records untrimmed, and trims 31 to 30 with trimmed: true', () => {
    const make = (n: number) =>
      Array.from({ length: n }, (_, i) => storm({ id: `al${String(i).padStart(6, '0')}` }));
    const thirty = parseCurrentStorms({ activeStorms: make(30) });
    expect(thirty.storms).toHaveLength(30);
    expect(thirty.trimmed).toBe(false);
    const thirtyOne = parseCurrentStorms({ activeStorms: make(31) });
    expect(thirtyOne.storms).toHaveLength(30);
    expect(thirtyOne.trimmed).toBe(true);
    expect(thirtyOne.storms[29].id).toBe('al000029');
  });

  it('does not count a skipped record toward the cap', () => {
    const records = [
      ...Array.from({ length: 5 }, () => ({ id: 'bad' })),
      ...Array.from({ length: 30 }, (_, i) => storm({ id: `al${String(i).padStart(6, '0')}` }))
    ];
    const parsed = parseCurrentStorms({ activeStorms: records });
    expect(parsed.storms).toHaveLength(30);
    expect(parsed.trimmed).toBe(false);
  });
});

describe('parseNhcNumber', () => {
  it.each([
    ['50', 50],
    [' 972 ', 972],
    ['-83.5', -83.5],
    ['+3', 3],
    ['.5', 0.5],
    [12, 12],
    [0, 0]
  ])('accepts %j', (input, expected) => {
    expect(parseNhcNumber(input)).toBe(expected);
  });

  it.each([
    [''],
    ['  '],
    ['NaN'],
    ['Infinity'],
    ['-Infinity'],
    ['0x10'],
    ['1e3'],
    ['12abc'],
    [NaN],
    [Infinity],
    [{}],
    [[]],
    [null],
    [undefined],
    [true]
  ])('refuses %j', input => {
    expect(parseNhcNumber(input)).toBeUndefined();
  });
});

describe('cone URL allowlist', () => {
  it('accepts the real URLs and the A-suffix form', () => {
    for (const url of [
      'https://www.nhc.noaa.gov/storm_graphics/api/AL092024_016Aadv_CONE.kmz',
      'https://www.nhc.noaa.gov/storm_graphics/api/AL102024_006adv_CONE.kmz',
      'https://www.nhc.noaa.gov/storm_graphics/api/EP102024_018Aadv_CONE.kmz'
    ]) {
      expect(isNhcConeUrl(url)).toBe(true);
      expect(NHC_CONE_URL_RE.test(url)).toBe(true);
    }
  });

  it.each([
    ['http scheme', 'http://www.nhc.noaa.gov/storm_graphics/api/AL092024_016Aadv_CONE.kmz'],
    ['look-alike host', 'https://www.nhc.noaa.gov.evil.example/storm_graphics/api/AL092024_016Aadv_CONE.kmz'],
    ['userinfo host', 'https://www.nhc.noaa.gov@evil.example/storm_graphics/api/AL092024_016Aadv_CONE.kmz'],
    ['query string', 'https://www.nhc.noaa.gov/storm_graphics/api/AL092024_016Aadv_CONE.kmz?x=1'],
    ['lower-case basin', 'https://www.nhc.noaa.gov/storm_graphics/api/al092024_016Aadv_CONE.kmz'],
    ['dot-dot in path', 'https://www.nhc.noaa.gov/storm_graphics/api/../AL092024_016Aadv_CONE.kmz'],
    ['track product', 'https://www.nhc.noaa.gov/storm_graphics/api/AL092024_016Aadv_TRACK.kmz'],
    ['other directory', 'https://www.nhc.noaa.gov/gis/AL092024_016Aadv_CONE.kmz'],
    ['trailing newline', 'https://www.nhc.noaa.gov/storm_graphics/api/AL092024_016Aadv_CONE.kmz\n'],
    ['empty', ''],
    ['not a string', 42]
  ])('refuses %s', (_label, url) => {
    expect(isNhcConeUrl(url)).toBe(false);
  });

  it('derives the file name only from an accepted URL', () => {
    expect(coneFileName('https://www.nhc.noaa.gov/storm_graphics/api/AL092024_016Aadv_CONE.kmz')).toBe(
      'AL092024_016Aadv_CONE.kmz'
    );
    expect(coneFileName('https://evil.example/AL092024_016Aadv_CONE.kmz')).toBeUndefined();
  });
});

describe('parseConeKml on the real cones', () => {
  it.each(CONE_FILES)('%s reads to at least one ring of 4+ [lat, lon] vertices', name => {
    const rings = parseConeKml(readFirstKmlEntry(fixture(name)));
    expect(rings.length).toBeGreaterThanOrEqual(1);
    for (const ring of rings) {
      expect(ring.length).toBeGreaterThanOrEqual(4);
      for (const [lat, lon] of ring) {
        expect(Math.abs(lat)).toBeLessThanOrEqual(90);
        expect(Math.abs(lon)).toBeLessThanOrEqual(180);
      }
    }
  });

  it('puts latitude first: the Helene cone sits in the Atlantic basin, not at lat -83', () => {
    const [ring] = parseConeKml(readFirstKmlEntry(fixture('nhc-cone-al092024-016Aadv.kmz')));
    for (const [lat, lon] of ring) {
      expect(lat).toBeGreaterThan(0);
      expect(lon).toBeLessThan(0);
    }
  });

  it('contains the storm centre, a point at its vertex, and refuses far and just-outside points', () => {
    const rings = parseConeKml(readFirstKmlEntry(fixture('nhc-cone-al092024-016Aadv.kmz')));
    // Helene's published centre in the 2024-09-27 12Z advisory (nhc-current-storms-20240927.json).
    expect(pointInCone(34.2, -83.0, rings)).toBe(true);
    expect(pointInCone(0, 0, rings)).toBe(false);
    expect(pointInCone(-34.2, 83.0, rings)).toBe(false);
    const [vLat, vLon] = rings[0][0];
    expect(pointInCone(vLat, vLon, rings)).toBe(true);
    // A vertex pushed 1 degree away from the ring's own centroid is outside.
    const cLat = rings[0].reduce((a, v) => a + v[0], 0) / rings[0].length;
    const cLon = rings[0].reduce((a, v) => a + v[1], 0) / rings[0].length;
    const dLat = vLat - cLat;
    const dLon = vLon - cLon;
    const norm = Math.hypot(dLat, dLon);
    expect(pointInCone(vLat + (dLat / norm) * 1, vLon + (dLon / norm) * 1, rings)).toBe(false);
  });
});

describe('parseConeKml folder depth (diff-review codex-M1)', () => {
  const nested = (folders: number): string =>
    kml('<Folder>'.repeat(folders) + placemark(SQUARE) + '</Folder>'.repeat(folders));

  it('pins the depth cap to its literal (G160)', () => {
    expect(KML_MAX_FOLDER_DEPTH).toBe(8);
  });

  it('reads a polygon 7 folders under the Document (depth 8)', () => {
    expect(parseConeKml(nested(7))).toHaveLength(1);
  });

  it('refuses a polygon 8 folders under the Document (depth 9), never reads it in part', () => {
    expect(() => parseConeKml(nested(8))).toThrow('NHC cone file is not usable');
  });
});

describe('parseConeKml refusals', () => {
  it('accepts a minimal one-ring cone and a Folder-nested one', () => {
    expect(parseConeKml(kml(placemark(SQUARE)))).toHaveLength(1);
    expect(parseConeKml(kml(`<Folder>${placemark(SQUARE)}</Folder>`))).toHaveLength(1);
  });

  it('reads lon,lat as [lat, lon]', () => {
    const [ring] = parseConeKml(kml(placemark(SQUARE)));
    expect(ring[0]).toEqual([10, -60]);
    expect(ring[2]).toEqual([20, -50]);
  });

  it('throws on a DOCTYPE', () => {
    const bad = `<?xml version='1.0'?><!DOCTYPE kml [<!ENTITY a "b">]><kml><Document>${placemark(SQUARE)}</Document></kml>`;
    expect(() => parseConeKml(bad)).toThrow('NHC cone file is not usable');
  });

  it('throws on two roots, including two same-name self-closing roots', () => {
    expect(() => parseConeKml(`<kml><Document>${placemark(SQUARE)}</Document></kml><kml/>`)).toThrow();
    expect(() => parseConeKml('<kml/><kml/>')).toThrow();
    expect(() => parseConeKml(`<kml><Document>${placemark(SQUARE)}</Document></kml><extra/>`)).toThrow();
    expect(() => parseConeKml(`<kml><Document>${placemark(SQUARE)}</Document></kml><extra>x</extra>`)).toThrow();
  });

  it('throws on a wrong root, malformed XML, an HTML page and an empty string', () => {
    expect(() => parseConeKml(`<gpx>${placemark(SQUARE)}</gpx>`)).toThrow();
    expect(() => parseConeKml(`<kml><Document>${placemark(SQUARE)}</kml>`)).toThrow();
    expect(() => parseConeKml('<html><body>maintenance</body></html>')).toThrow();
    expect(() => parseConeKml('')).toThrow();
  });

  it('throws on innerBoundaryIs', () => {
    const hole = `<innerBoundaryIs><LinearRing><coordinates>-58,12,0 -56,12,0 -56,14,0 -58,14,0 -58,12,0</coordinates></LinearRing></innerBoundaryIs>`;
    expect(() => parseConeKml(kml(placemark(SQUARE, hole)))).toThrow('NHC cone file is not usable');
  });

  it.each([
    ['NaN', '-60,NaN,0 -50,10,0 -50,20,0 -60,20,0'],
    ['Infinity', '-60,10,0 Infinity,10,0 -50,20,0 -60,20,0'],
    ['empty field', '-60,,0 -50,10,0 -50,20,0 -60,20,0'],
    ['word', 'a,b,c d,e,f g,h,i j,k,l'],
    ['one field', '-60 -50 -40 -30'],
    ['four fields', '-60,10,0,1 -50,10,0,1 -50,20,0,1 -60,20,0,1'],
    ['latitude 91', '-60,91,0 -50,10,0 -50,20,0 -60,20,0'],
    ['longitude 361', '361,10,0 -50,10,0 -50,20,0 -60,20,0'],
    ['longitude -360', '-360,10,0 -50,10,0 -50,20,0 -60,20,0'],
    ['non-finite altitude', '-60,10,x -50,10,0 -50,20,0 -60,20,0'],
    ['three vertices', '-60,10,0 -50,10,0 -50,20,0'],
    ['no coordinates', '']
  ])('throws on a bad tuple: %s', (_label, coords) => {
    expect(() => parseConeKml(kml(placemark(coords)))).toThrow('NHC cone file is not usable');
  });

  it('accepts longitude 360 and -359.9 (inside the half-open range)', () => {
    expect(() => parseConeKml(kml(placemark('360,10,0 -359.9,10,0 -50,20,0 -60,20,0')))).not.toThrow();
  });

  it('accepts a 20,000-vertex ring and refuses 20,001 (G160 literals)', () => {
    const ring = (n: number) =>
      Array.from({ length: n }, (_, i) => `${-60 + (i % 100) * 0.01},${10 + Math.floor(i / 100) * 0.001},0`).join(' ');
    expect(parseConeKml(kml(placemark(ring(20000)))).at(0)).toHaveLength(20000);
    expect(() => parseConeKml(kml(placemark(ring(20001))))).toThrow('NHC cone file is not usable');
  });

  it('accepts 16 rings and refuses 17 (never trims)', () => {
    const many = (n: number) => Array.from({ length: n }, () => placemark(SQUARE)).join('');
    expect(parseConeKml(kml(many(16)))).toHaveLength(16);
    expect(() => parseConeKml(kml(many(17)))).toThrow('NHC cone file is not usable');
  });

  it('throws when the file holds no polygon', () => {
    expect(() => parseConeKml(kml('<Placemark><name>x</name></Placemark>'))).toThrow();
    expect(() => parseConeKml('<kml/>')).toThrow();
  });
});

describe('pointInCone', () => {
  const rings = parseConeKml(kml(placemark(SQUARE)));

  it('classifies inside, outside, and near a vertex', () => {
    expect(pointInCone(15, -55, rings)).toBe(true);
    expect(pointInCone(25, -55, rings)).toBe(false);
    expect(pointInCone(15, -45, rings)).toBe(false);
    expect(pointInCone(10, -60, rings)).toBe(true);
    expect(pointInCone(9.999, -60, rings)).toBe(false);
    expect(pointInCone(10.001, -59.999, rings)).toBe(true);
  });

  it('is false for no rings', () => {
    expect(pointInCone(15, -55, [])).toBe(false);
  });

  it('is true when any one of several rings holds the point', () => {
    const two = parseConeKml(
      kml(placemark(SQUARE) + placemark('100,-10,0 110,-10,0 110,0,0 100,0,0 100,-10,0'))
    );
    expect(pointInCone(-5, 105, two)).toBe(true);
    expect(pointInCone(15, -55, two)).toBe(true);
    expect(pointInCone(5, 105, two)).toBe(false);
  });

  describe('a Central Pacific cone crossing 180 degrees', () => {
    // lon,lat: 178E to 178W (a 4-degree-wide box), 10N to 20N.
    const crossing = parseConeKml(kml(placemark('178,10,0 -178,10,0 -178,20,0 178,20,0 178,10,0')));

    it('holds a point at 179.5 and at -179.5', () => {
      expect(pointInCone(15, 179.5, crossing)).toBe(true);
      expect(pointInCone(15, -179.5, crossing)).toBe(true);
      expect(pointInCone(15, 180, crossing)).toBe(true);
      expect(pointInCone(15, -180, crossing)).toBe(true);
    });

    it('does not hold a point at 170, at -170, or north of the box', () => {
      expect(pointInCone(15, 170, crossing)).toBe(false);
      expect(pointInCone(15, -170, crossing)).toBe(false);
      expect(pointInCone(25, 179.5, crossing)).toBe(false);
      expect(pointInCone(25, -179.5, crossing)).toBe(false);
    });

    it('also works when the ring is published west of -180 and the point is east of it', () => {
      const west = parseConeKml(kml(placemark('-182,10,0 -178,10,0 -178,20,0 -182,20,0 -182,10,0')));
      expect(pointInCone(15, 179.5, west)).toBe(true);
      expect(pointInCone(15, -179.5, west)).toBe(true);
      expect(pointInCone(15, 170, west)).toBe(false);
    });

    it('also works when the same ring is published in 0..360 form', () => {
      const unwrapped = parseConeKml(kml(placemark('178,10,0 182,10,0 182,20,0 178,20,0 178,10,0')));
      expect(pointInCone(15, 179.5, unwrapped)).toBe(true);
      expect(pointInCone(15, -179.5, unwrapped)).toBe(true);
      expect(pointInCone(15, 170, unwrapped)).toBe(false);
    });
  });

  it('does not unwrap a ring that merely spans 180 degrees of longitude', () => {
    // 90 degrees wide, no crossing: a point on the far side of the globe stays outside.
    const wide = parseConeKml(kml(placemark('-100,10,0 -10,10,0 -10,20,0 -100,20,0 -100,10,0')));
    expect(pointInCone(15, -55, wide)).toBe(true);
    expect(pointInCone(15, 125, wide)).toBe(false);
  });
});
