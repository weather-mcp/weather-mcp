/**
 * A mapped fire whose nearest point is on a long outline edge, just inside a 500 km search, through
 * the real NIFCService with its GET replaced. The fake answers from the box in the request URL, as
 * the upstream does (G167, G283). Distances are literals; `Date` is frozen (G67).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { NIFCService } from '../../src/services/nifc.js';
import type { FirePerimeterFeature } from '../../src/types/wildfire.js';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-17T12:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

type Ring = number[][];

const rect = (west: number, east: number, south: number, north: number): Ring =>
  [[west, south], [west, north], [east, north], [east, south], [west, south]];

function touches([west, south, east, north]: number[], ring: Ring): boolean {
  const lons = ring.map(v => v[0]);
  const lats = ring.map(v => v[1]);
  return Math.min(...lons) <= east && Math.max(...lons) >= west && Math.min(...lats) <= north && Math.max(...lats) >= south;
}

/** The report body for one outline and an empty incident list, and how often the outline was sent. */
async function search(longitude: number, rings: Ring[], latitude = 65, radius = 500): Promise<{ text: string; sent: number }> {
  const fire: FirePerimeterFeature = {
    attributes: {
      poly_IncidentName: 'Long Edge',
      attr_IncidentTypeCategory: 'WF',
      poly_GISAcres: 1200,
      attr_PercentContained: 10,
      attr_FireDiscoveryDateTime: Date.parse('2026-12-03T20:00:00Z')
    },
    geometry: { rings }
  };
  let sent = 0;
  const service = new NIFCService();
  (service as unknown as { client: { get: (url: string) => Promise<{ data: unknown }> } }).client.get = async url => {
    const box = (new URL(url).searchParams.get('geometry') ?? '').split(',').map(Number);
    if (url.includes('WFIGS_Incident_Locations_Current') || !rings.some(ring => touches(box, ring))) return { data: { features: [] } };
    sent++;
    return { data: structuredClone({ features: [fire] }) };
  };
  const result = await handleGetWildfireInfo(
    { latitude, longitude, radius },
    service, {} as never, {} as never, undefined, { reverseCountry: async () => 'us' } as never
  );
  expect('isError' in result).toBe(false);
  const m = result.content[0].text.match(/\*\*Search Radius:\*\* [^\n]*\n\n([\s\S]*?)\n---\n\*Data source: NIFC/);
  if (!m) throw new Error(`no report body in:\n${result.content[0].text}`);
  return { text: m[1], sent };
}

/** An empty list. 500 km reach over the border from both places, so it is no all-clear. */
const noFire = (place: string): string =>
  '**No wildfire is in NIFC\'s list for the part of this circle that NIFC covers (radius 500 km).**\n\n' +
  `⚠️ This search circle reaches or nearly reaches ${place}. NIFC lists no fires there, so any would be missing from this report. ` +
  'Use `source: "firms"` for satellite fire detections in the whole circle.\n\nThis is not an all-clear.\n\n' +
  '**Note:** This data includes active wildfires and prescribed burns tracked by the National Interagency Fire Center. ' +
  'Small fires or very recent ignitions may not yet be included.\n';

describe.each<[string, number, number, number, string]>([
  ['on the near side of 180 degrees', -150, -160.708, -160.688, 'Canada'],
  ['across 180 degrees', -169.33, 179.962, 179.982, 'Russia']
])('an outline with a long edge, %s', (_label, longitude, west, east, place) => {
  it('is listed when its true nearest point is inside the radius', async () => {
    const { text, sent } = await search(longitude, [rect(west, east, 65.25, 65.55)]);
    expect(sent).toBe(1);
    const lines = text.split('\n');
    expect(lines[0]).toBe('🔥 **Found 1 active fire**');
    expect(lines.filter(l => l.startsWith('**Distance:**'))).toEqual(['**Distance:** 499.9 km (310.62 mi)']);
    expect(text).not.toContain('✅');
    expect(text).not.toContain('currently clear');
  });

  it('is left out when the same outline is 0.3 degrees further north, 500.2 km away', async () => {
    const { text, sent } = await search(longitude, [rect(west, east, 65.55, 65.85)]);
    // The fire was sent, so the distance is what left it out.
    expect(sent).toBe(1);
    expect(text).toBe(noFire(place));
  });
});

describe('an outline with a corner exactly opposite on the Earth', () => {
  const far = rect(60, 60.1, -40.82, -40.72);
  const near = rect(-120.2, -120.1, 40.82, 40.92);
  it.each([['before', [far, near]], ['after', [near, far]]])('does not hide its nearer part, with the far part %s', async (_label, rings) => {
    const { text, sent } = await search(-120, rings, 40.82, 100);
    expect(sent).toBe(1);
    expect(text.split('\n').filter(l => l.startsWith('**Distance:**'))).toEqual(['**Distance:** 8.4 km (5.22 mi)']);
    expect(text).not.toContain('✅');
  });
});
