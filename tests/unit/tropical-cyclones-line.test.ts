import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  NHC_MAX_RECORD_AGE_MS,
  TROPICAL_CONTEXT_RADIUS_KM,
  formatTropicalCycloneLine,
  isFresh,
  orderTropicalCycloneHits,
  parseCurrentStorms,
  qualifies,
  type TropicalCycloneHit
} from '../../src/utils/tropicalCyclones.js';
import type { NhcStorm } from '../../src/types/nhc.js';
import { calculateDistance } from '../../src/utils/distance.js';

// Frozen clock anchored just after the 2024-09-27 capture's `lastUpdate`
// (2024-09-27T12:00:00.000Z), per G67.
const NOW = Date.parse('2024-09-27T12:05:00.000Z');
const HOUR = 3_600_000;
const KM_PER_DEGREE = 111.19492664455873; // 6371 * PI / 180, as in calculateDistance

function capture(): NhcStorm[] {
  const raw = readFileSync(fileURLToPath(new URL('../fixtures/nhc-current-storms-20240927.json', import.meta.url)), 'utf8');
  return parseCurrentStorms(JSON.parse(raw)).storms;
}

/** A Helene-shaped record with every field present. */
function helene(over: Partial<NhcStorm> = {}): NhcStorm {
  return {
    id: 'al092024',
    name: 'Helene',
    classification: 'TS',
    intensityKt: 50,
    pressureMb: 972,
    latitude: 34.2,
    longitude: -83.0,
    movementDir: 360,
    movementSpeedMph: 30,
    lastUpdate: '2024-09-27T12:00:00.000Z',
    advisoryNumber: '016A',
    advisoryIssued: '2024-09-27T12:00:00.000Z',
    ...over
  };
}

const POINT = { lat: 30.0, lon: -83.0 }; // due south of the centre
const HIT: TropicalCycloneHit = { distanceKm: 467.4, inCone: false };

interface ParsedLine {
  head: string;
  strength: string | undefined;
  position: string;
  cone: boolean;
  advisory: string | undefined;
}

/** Parse the rendered line into its parts; throws when the shape is not the one line (G96). */
function parseLine(line: string): ParsedLine {
  const m =
    /^🌀 \*\*Tropical cyclone:\*\* ([^—\n]+?) — (?:([^—\n]+?) — )?([^—\n]+?)\.( This point is inside its 5-day forecast cone\.)?( NHC advisory[^\n]*\.)?\n$/.exec(
      line
    );
  if (m === null) throw new Error(`line did not parse: ${JSON.stringify(line)}`);
  return {
    head: m[1],
    strength: m[2],
    position: m[3],
    cone: m[4] !== undefined,
    advisory: m[5]?.trim()
  };
}

function render(storm: NhcStorm, hit: TropicalCycloneHit = HIT, zone = 'America/New_York', fmt: '12h' | '24h' = '12h'): string {
  return formatTropicalCycloneLine(storm, hit, zone, fmt, POINT.lat, POINT.lon);
}

describe('constants are pinned to literals (G160)', () => {
  it('holds the design values', () => {
    expect(TROPICAL_CONTEXT_RADIUS_KM).toBe(1000);
    expect(NHC_MAX_RECORD_AGE_MS).toBe(86400000);
  });
});

describe('qualifies', () => {
  const centre = { lat: 25, lon: -70 };
  const storm = helene({ latitude: centre.lat, longitude: centre.lon });

  /** A point due north of the centre, `km` away on the meridian. */
  function northOf(km: number): { lat: number; lon: number } {
    return { lat: centre.lat + km / KM_PER_DEGREE, lon: centre.lon };
  }

  it('qualifies a point 999 km away and refuses one 1,001 km away, without a cone', () => {
    const near = northOf(999);
    const far = northOf(1001);
    expect(calculateDistance(near.lat, near.lon, centre.lat, centre.lon)).toBeCloseTo(999, 6);
    expect(calculateDistance(far.lat, far.lon, centre.lat, centre.lon)).toBeCloseTo(1001, 6);
    const hit = qualifies(storm, near.lat, near.lon, 'unknown');
    expect(hit).not.toBeNull();
    expect(hit?.inCone).toBe(false);
    expect(hit?.distanceKm).toBeCloseTo(999, 6);
    expect(qualifies(storm, far.lat, far.lon, 'unknown')).toBeNull();
    expect(qualifies(storm, far.lat, far.lon, 'outside')).toBeNull();
  });

  it('is inclusive at exactly 1000 km', () => {
    // On the equator, 8.993216059187306 degrees of longitude measures exactly 1000 km
    // under this haversine (found by scanning adjacent doubles; no such double exists on most meridians).
    const equatorial = helene({ latitude: 0, longitude: 0 });
    expect(calculateDistance(0, 8.993216059187306, 0, 0)).toBe(1000);
    const hit = qualifies(equatorial, 0, 8.993216059187306, 'unknown');
    expect(hit).not.toBeNull();
    expect(hit?.distanceKm).toBe(1000);
    const justPast = 8.993216059187306 + 1e-9;
    expect(calculateDistance(0, justPast, 0, 0)).toBeGreaterThan(1000);
    expect(qualifies(equatorial, 0, justPast, 'unknown')).toBeNull();
  });

  it('qualifies a point 2,000 km away only inside the cone', () => {
    const far = northOf(2000);
    const hit = qualifies(storm, far.lat, far.lon, 'inside');
    expect(hit).not.toBeNull();
    expect(hit?.inCone).toBe(true);
    expect(qualifies(storm, far.lat, far.lon, 'outside')).toBeNull();
    expect(qualifies(storm, far.lat, far.lon, 'unknown')).toBeNull();
  });

  it('orders nearest first and breaks ties by id', () => {
    const items = [
      { storm: helene({ id: 'ep012024' }), hit: { distanceKm: 300, inCone: false } },
      { storm: helene({ id: 'al022024' }), hit: { distanceKm: 100, inCone: false } },
      { storm: helene({ id: 'al012024' }), hit: { distanceKm: 300, inCone: true } }
    ];
    expect(orderTropicalCycloneHits(items).map(i => i.storm.id)).toEqual(['al022024', 'al012024', 'ep012024']);
    expect(items[0].storm.id).toBe('ep012024');
  });
});

describe('isFresh', () => {
  const at = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString();

  it('keeps 23 h 59 min and 24 h exactly, drops 24 h 1 min', () => {
    expect(isFresh(helene({ lastUpdate: at(23 * 60 + 59) }), NOW)).toBe(true);
    expect(isFresh(helene({ lastUpdate: at(24 * 60) }), NOW)).toBe(true);
    expect(isFresh(helene({ lastUpdate: at(24 * 60 + 1) }), NOW)).toBe(false);
  });

  it('drops a missing, unparseable or zone-less lastUpdate', () => {
    expect(isFresh(helene({ lastUpdate: undefined }), NOW)).toBe(false);
    expect(isFresh(helene({ lastUpdate: 'yesterday' }), NOW)).toBe(false);
    expect(isFresh(helene({ lastUpdate: '2024-09-27T12:00:00' }), NOW)).toBe(false);
    expect(isFresh(helene({ lastUpdate: '2024-09-27T12:00:00+00:00' }), NOW)).toBe(true);
  });

  it('reads the real capture as fresh against the frozen clock', () => {
    const storms = capture();
    expect(storms.length).toBeGreaterThan(0);
    for (const s of storms) expect(isFresh(s, NOW)).toBe(true);
    expect(isFresh(storms[0], NOW + NHC_MAX_RECORD_AGE_MS + 1 * HOUR)).toBe(false);
  });
});

describe('formatTropicalCycloneLine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders the full line with unit figures derived in node (G36)', () => {
    const p = parseLine(render(helene(), { distanceKm: 467.4, inCone: true }));
    expect(p.head).toBe('Tropical Storm Helene (TS)');
    // 50 kt: 57.539 mph -> 58, 92.6 km/h -> 93; 30 mph -> 48.28 km/h -> 48; 467.4 km -> 290.4 mi -> 290
    expect(p.strength).toBe('50 kt (58 mph, 93 km/h), 972 mb');
    expect(p.position).toBe('467 km (290 mi) N of this point, moving N at 30 mph (48 km/h)');
    expect(p.cone).toBe(true);
    expect(p.advisory).toMatch(/^NHC advisory 016A, issued Sep 27, 2024, 8:00\sAM EDT\.$/);
  });

  it('converts knots with the exact factors (77 kt separates 1.852 from 1.85 and 1.15078 from 1.15)', () => {
    // 77 kt: 88.61 mph -> 89; 142.604 km/h -> 143 (1.85 would give 142). Derived in node (G36).
    expect(parseLine(render(helene({ intensityKt: 77 }))).strength).toBe('77 kt (89 mph, 143 km/h), 972 mb');
    // 14 mph -> 22.53 km/h -> 23 (a 1.6 factor gives 22).
    expect(parseLine(render(helene({ movementSpeedMph: 14 }))).position).toMatch(/at 14 mph \(23 km\/h\)$/);
  });

  it('puts the compass of the centre from the point, and of the movement, in the line', () => {
    const p = parseLine(
      formatTropicalCycloneLine(helene({ movementDir: 225 }), HIT, 'America/New_York', '12h', 40, -90)
    );
    // The centre (34.2, -83) lies south-east of (40, -90).
    expect(p.position).toMatch(/^\d+ km \(\d+ mi\) SE of this point, moving SW at 30 mph \(48 km\/h\)$/);
  });

  it('renders outside and unknown identically, without the cone sentence or any outside claim', () => {
    // 500 km due north of the centre's latitude band: the point is south of the centre by 4.5 degrees.
    const hitFor = (outcome: 'outside' | 'unknown'): TropicalCycloneHit => {
      const hit = qualifies(helene({ latitude: POINT.lat + 500 / KM_PER_DEGREE, longitude: POINT.lon }), POINT.lat, POINT.lon, outcome);
      if (hit === null) throw new Error('expected the 500 km storm to qualify');
      return hit;
    };
    const storm500 = helene({ latitude: POINT.lat + 500 / KM_PER_DEGREE, longitude: POINT.lon });
    const outside = render(storm500, hitFor('outside'));
    const unknown = render(storm500, hitFor('unknown'));
    expect(outside).toBe(unknown);
    const p = parseLine(outside);
    expect(p.cone).toBe(false);
    // Assert on the parsed parts, not on vocabulary of the whole string (G62, G96).
    expect(p.position).toBe('500 km (311 mi) N of this point, moving N at 30 mph (48 km/h)');
    expect(p.advisory).toMatch(/^NHC advisory 016A, issued /);
  });

  it('drops the issued clause for a missing or zone-less issuance and keeps the rest', () => {
    for (const advisoryIssued of [undefined, '2024-09-27T12:00:00', 'noon', '']) {
      const p = parseLine(render(helene({ advisoryIssued })));
      expect(p.advisory).toBe('NHC advisory 016A.');
      expect(p.position).toContain('km');
    }
    const noAdv = parseLine(render(helene({ advisoryNumber: undefined })));
    expect(noAdv.advisory).toMatch(/^NHC advisory issued Sep 27, 2024, 8:00\sAM EDT\.$/);
    const neither = parseLine(render(helene({ advisoryNumber: undefined, advisoryIssued: undefined })));
    expect(neither.advisory).toBeUndefined();
  });

  it('drops every absent numeric clause whole and never prints undefined or NaN', () => {
    const bare: NhcStorm = { id: 'al012024', latitude: 34.2, longitude: -83.0 };
    const line = render(bare);
    const p = parseLine(line);
    expect(p.head).toBe('Tropical cyclone AL012024');
    expect(p.strength).toBeUndefined();
    expect(p.position).toBe('467 km (290 mi) N of this point');
    expect(p.advisory).toBeUndefined();
    expect(line).not.toMatch(/undefined|NaN|Infinity/);

    const noKt = parseLine(render(helene({ intensityKt: undefined })));
    expect(noKt.strength).toBe('972 mb');
    const noMb = parseLine(render(helene({ pressureMb: undefined })));
    expect(noMb.strength).toBe('50 kt (58 mph, 93 km/h)');
    const nanKt = render(helene({ intensityKt: Number.NaN, pressureMb: Number.POSITIVE_INFINITY, movementSpeedMph: Number.NaN }));
    expect(nanKt).not.toMatch(/undefined|NaN|Infinity/);
    expect(parseLine(nanKt).strength).toBeUndefined();
  });

  it('handles movement: zero speed is nearly stationary; no direction keeps the speed; no speed drops the clause', () => {
    expect(parseLine(render(helene({ movementSpeedMph: 0 }))).position).toMatch(/, nearly stationary$/);
    expect(parseLine(render(helene({ movementDir: undefined }))).position).toMatch(/, moving at 30 mph \(48 km\/h\)$/);
    expect(parseLine(render(helene({ movementSpeedMph: undefined }))).position).toBe(
      '467 km (290 mi) N of this point'
    );
    expect(parseLine(render(helene({ movementDir: 450 }))).position).toMatch(/moving E at 30 mph/);
  });

  it('labels each classification code, and falls back safely (G117)', () => {
    const head = (classification: string | undefined): string =>
      parseLine(render(helene({ classification }))).head;
    expect(head('HU')).toBe('Hurricane Helene (HU)');
    expect(head('PTC')).toBe('Post-Tropical Cyclone Helene (PTC)');
    expect(head('TD')).toBe('Tropical Depression Helene (TD)');
    expect(head('STD')).toBe('Subtropical Depression Helene (STD)');
    expect(head('STS')).toBe('Subtropical Storm Helene (STS)');
    expect(head('PC')).toBe('Potential Tropical Cyclone Helene (PC)');
    expect(head('XX')).toBe('Tropical cyclone Helene (XX)');
    expect(head('__proto__')).toBe('Tropical cyclone Helene');
    expect(head('constructor')).toBe('Tropical cyclone Helene');
    expect(head('hu')).toBe('Tropical cyclone Helene');
    expect(head('<b>')).toBe('Tropical cyclone Helene');
    expect(head(undefined)).toBe('Tropical cyclone Helene');
  });

  it('falls back to the upper-cased id for a name with markdown characters, and drops an unsafe id', () => {
    expect(parseLine(render(helene({ name: 'Hel*ene' }))).head).toBe('Tropical Storm AL092024 (TS)');
    expect(parseLine(render(helene({ name: '[x](http://e)' }))).head).toBe('Tropical Storm AL092024 (TS)');
    expect(parseLine(render(helene({ name: 'Line\nbreak' }))).head).toBe('Tropical Storm AL092024 (TS)');
    expect(parseLine(render(helene({ name: "Mary-Ann O'Neil" }))).head).toBe("Tropical Storm Mary-Ann O'Neil (TS)");
    expect(parseLine(render(helene({ name: undefined, id: 'a*b' }))).head).toBe('Tropical Storm (TS)');
  });

  it('renders the issue time in the point zone, 12 h and 24 h, with any whitespace around AM/PM (G75, G130, G176)', () => {
    const issued = (zone: string, fmt: '12h' | '24h'): string =>
      parseLine(render(helene(), HIT, zone, fmt)).advisory as string;
    expect(issued('America/New_York', '12h')).toMatch(/issued Sep 27, 2024, 8:00\sAM EDT\.$/);
    expect(issued('America/New_York', '24h')).toMatch(/issued Sep 27, 2024, 08:00 EDT\.$/);
    expect(issued('Pacific/Honolulu', '12h')).toMatch(/issued Sep 27, 2024, 2:00\sAM HST\.$/);
    expect(issued('Pacific/Honolulu', '24h')).toMatch(/issued Sep 27, 2024, 02:00 HST\.$/);
    expect(issued('Pacific/Guam', '12h')).toMatch(/issued Sep 27, 2024, 10:00\sPM GMT\+10\.$/);
    expect(issued('Pacific/Guam', '24h')).toMatch(/issued Sep 27, 2024, 22:00 GMT\+10\.$/);
    // The rendered separator before AM/PM is an ordinary space in every zone (normalised at the source).
    expect(issued('UTC', '12h')).toMatch(/12:00 PM UTC\.$/);
  });

  describe('under a different process zone', () => {
    const saved = process.env.TZ;
    afterEach(() => {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    });

    it('does not move the issue time or the freshness (G162)', () => {
      const before = render(helene());
      process.env.TZ = 'Asia/Tokyo';
      // Sentinel: the switch took effect (Tokyo is UTC+9, so local midnight UTC+0 reads 09:00).
      expect(new Date('2024-09-27T00:00:00Z').getHours()).toBe(9);
      expect(render(helene())).toBe(before);
      expect(isFresh(helene({ lastUpdate: '2024-09-27T12:00:00Z' }), NOW)).toBe(true);
    });
  });
});

describe('the real capture, end to end', () => {
  it('renders every storm of the 2024-09-27 capture without leaking a missing value', () => {
    for (const s of capture()) {
      const line = formatTropicalCycloneLine(s, { distanceKm: 250, inCone: false }, 'America/New_York', '12h', 30, -83);
      expect(line).not.toMatch(/undefined|NaN/);
      parseLine(line);
    }
  });
});
