/**
 * US wildfire search near 180 degrees and at the edge of a large circle, through the real
 * NIFCService with its GET replaced. Each fake answers from the box in the request URL, as the
 * upstream does, so a box that misses a fire loses it (G283, G167).
 *
 * Distances are literals. A ring in these fixtures starts at a corner that is not its nearest one:
 * a ring that starts at its nearest corner is measured correctly even with the old date-line fault.
 * `Date` is frozen, because the count line prints an age (G67).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { NIFCService } from '../../src/services/nifc.js';
import type { FirePerimeterFeature, IncidentLocationFeature } from '../../src/types/wildfire.js';

const NOW = Date.parse('2026-12-17T12:00:00Z');
const DISCOVERED = Date.parse('2026-12-03T20:00:00Z');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

const AMCHITKA = { latitude: 51.38, longitude: 179.27 };
/** The mirror of Amchitka, so the fires on its far side are west of 180 degrees. */
const MIRROR = { latitude: 51.38, longitude: -179.27 };
const ADAK = { latitude: 51.88, longitude: -176.65 };

type Layer = 'outlines' | 'incidents';
type Half = 'first' | 'second';
type Box = [west: number, south: number, east: number, north: number];
type Ring = number[][];
type Result = Awaited<ReturnType<typeof handleGetWildfireInfo>>;

// ---------------------------------------------------------------- fixtures

/** The far-side diamond, closed, starting at its far corner. Its nearest corner is 78.44 km from Amchitka. */
const DIAMOND: Ring = [[-179.0, 51.4], [-179.3, 51.2], [-179.6, 51.4], [-179.3, 51.6], [-179.0, 51.4]];
const mirrored = (ring: Ring): Ring => ring.map(([lon, lat]) => [-lon, lat]);
/** A small square around a point. */
const square = (lon: number, lat: number): Ring =>
  [[lon + 0.02, lat], [lon, lat + 0.02], [lon - 0.02, lat], [lon, lat - 0.02], [lon + 0.02, lat]];

function outline(name: string, rings: Ring[], attributes: Record<string, unknown> = {}): FirePerimeterFeature {
  return {
    attributes: {
      poly_IncidentName: name,
      attr_IncidentTypeCategory: 'WF',
      poly_GISAcres: 1200,
      attr_PercentContained: 10,
      attr_FireDiscoveryDateTime: DISCOVERED,
      ...attributes
    },
    geometry: { rings }
  };
}

function report(name: string, lon: number, lat: number, attributes: Record<string, unknown> = {}): IncidentLocationFeature {
  return {
    attributes: {
      IncidentName: name,
      IncidentTypeCategory: 'WF',
      IncidentSize: 500,
      FireDiscoveryDateTime: DISCOVERED,
      ...attributes
    },
    geometry: { x: lon, y: lat }
  };
}

// ------------------------------------------------------------ the upstream

/** True when a point is in the box. 180 and -180 are one line, so both halves hold a point on it. */
function holds([west, south, east, north]: Box, lon: number, lat: number): boolean {
  const spellings = Math.abs(lon) === 180 ? [180, -180] : [lon];
  return lat >= south && lat <= north && spellings.some(x => x >= west && x <= east);
}

/** True when the ring's own bounds overlap the box. */
function touches([west, south, east, north]: Box, ring: Ring): boolean {
  const lons = ring.map(v => v[0]);
  const lats = ring.map(v => v[1]);
  return Math.min(...lons) <= east && Math.max(...lons) >= west && Math.min(...lats) <= north && Math.max(...lats) >= south;
}

interface Upstream {
  outlines?: FirePerimeterFeature[];
  incidents?: IncidentLocationFeature[];
  /** Runs before each answer. It can wait or throw. */
  before?: (layer: Layer, half: Half) => Promise<void> | void;
  /** True when this page is cut. */
  cut?: (layer: Layer, half: Half) => boolean;
}

/** A real service over the fake upstream, and the requests that reached it. */
function upstream(feeds: Upstream): { service: NIFCService; requests: Array<{ layer: Layer; box: Box }> } {
  const service = new NIFCService();
  const requests: Array<{ layer: Layer; box: Box }> = [];
  (service as unknown as { client: { get: (url: string) => Promise<{ data: unknown }> } }).client.get = async url => {
    const box = (new URL(url).searchParams.get('geometry') ?? '').split(',').map(Number) as Box;
    const layer: Layer = url.includes('WFIGS_Incident_Locations_Current') ? 'incidents' : 'outlines';
    const half: Half = box[0] === -180 ? 'second' : 'first';
    requests.push({ layer, box });
    await feeds.before?.(layer, half);
    const rows = layer === 'incidents'
      ? (feeds.incidents ?? []).filter(f => holds(box, f.geometry?.x ?? NaN, f.geometry?.y ?? NaN))
      : (feeds.outlines ?? []).filter(f => (f.geometry?.rings ?? []).some(ring => touches(box, ring)));
    // Each answer is its own copy, as two HTTP bodies are.
    return {
      data: structuredClone({ features: rows, ...(feeds.cut?.(layer, half) ? { exceededTransferLimit: true } : {}) })
    };
  };
  return { service, requests };
}

const ask = (service: NIFCService, args: Record<string, unknown>): Promise<Result> =>
  handleGetWildfireInfo(args, service, {} as never, {} as never, undefined, { reverseCountry: async () => 'us' } as never);

/** The answer between the search-radius line and the footer rule. Throws if either is missing. */
function bodyOf(result: Result): string {
  const m = result.content[0].text.match(/\*\*Search Radius:\*\* [^\n]*\n\n([\s\S]*?)\n---\n\*Data source: NIFC/);
  if (!m) throw new Error(`no report body in:\n${result.content[0].text}`);
  return m[1];
}

async function body(feeds: Upstream, args: Record<string, unknown>): Promise<string> {
  const result = await ask(upstream(feeds).service, args);
  expect('isError' in result).toBe(false);
  return bodyOf(result);
}

const lines = (text: string): string[] => text.split('\n');
const distanceLines = (text: string): string[] => lines(text).filter(l => l.startsWith('**Distance:**'));
const reportLines = (text: string): string[] => lines(text).filter(l => l.startsWith('- **'));

function expectNoAllClear(text: string): void {
  expect(text).not.toContain('✅');
  expect(text).not.toContain('currently clear');
}

// -------------------------------------------------------------------- copy

const allClear = (radius: number): string =>
  `✅ **No active wildfires found within ${radius} km**\n\n` +
  'The area is currently clear of reported wildfire activity.\n\n' +
  '**Note:** This data includes active wildfires and prescribed burns tracked by the National Interagency Fire Center. ' +
  'Small fires or very recent ignitions may not yet be included.\n';
const INCOMPLETE = '*Results may be incomplete — the fire data service truncated the response.*\n';
const INCIDENTS_FAILED =
  '⚠️ The list of fires without a mapped outline could not be read, so fires may be missing from this report. This is not an all-clear.\n';

const LAYER_HALVES: Array<[Layer, Half]> = [
  ['outlines', 'first'], ['outlines', 'second'], ['incidents', 'first'], ['incidents', 'second']
];

// ------------------------------------------------------------------- tests

describe('the outline box holds the whole search circle', () => {
  it('shows an outline that lies only in the strip the old estimate left out', async () => {
    // The estimate's west edge was -160.6586. The whole ring is west of it.
    const strip: Ring = [[-160.684, 65.3], [-160.684, 65.36], [-160.664, 65.36], [-160.664, 65.3], [-160.684, 65.3]];
    const text = await body({ outlines: [outline('Strip', [strip])] }, { latitude: 65, longitude: -150, radius: 500 });
    expect(lines(text)[0]).toBe('🔥 **Found 1 active fire**');
    expect(distanceLines(text)).toEqual(['**Distance:** 498.8 km (309.94 mi)']);
    expectNoAllClear(text);
  });
});

describe('a search circle that crosses 180 degrees', () => {
  it.each<[string, Record<string, unknown>, number]>([
    ['Amchitka at the default radius', AMCHITKA, 100],
    ['Adak at 500 km', { ...ADAK, radius: 500 }, 500]
  ])('%s: two empty lists give the all-clear, from four requests', async (_label, args, radius) => {
    const { service, requests } = upstream({});
    const result = await ask(service, args);
    expect('isError' in result).toBe(false);
    expect(bodyOf(result)).toBe(allClear(radius));
    expect(requests.map(r => r.layer)).toEqual(['outlines', 'outlines', 'incidents', 'incidents']);
    const [first, second] = requests.slice(0, 2).map(r => r.box);
    expect(requests.slice(2).map(r => r.box)).toEqual([first, second]);
    expect(first[2]).toBe(180);
    expect(second[0]).toBe(-180);
  });

  it('a point at mid-latitude still makes two requests', async () => {
    const { service, requests } = upstream({});
    expect(bodyOf(await ask(service, { latitude: 38.5816, longitude: -121.4944 }))).toBe(allClear(100));
    expect(requests.map(r => r.layer)).toEqual(['outlines', 'incidents']);
  });

  it.each<[string, typeof AMCHITKA, (ring: Ring) => Ring, number]>([
    ['east of a point west of the line', AMCHITKA, ring => ring, 1],
    ['west of a point east of the line', MIRROR, mirrored, -1]
  ])('lists an outline and a report on the far side, %s, at their true distances', async (_label, point, place, sign) => {
    const text = await body({
      outlines: [outline('Diamond', [place(DIAMOND)])],
      incidents: [report('Faraway', sign * -179.5, 51.5)]
    }, point);
    expect(lines(text)[0]).toBe('🔥 **Found 1 active fire**');
    expect(distanceLines(text)).toEqual(['**Distance:** 78.4 km (48.72 mi)']);
    expect(text).toContain('**Measured to:** nearest edge of the mapped fire perimeter\n');
    expect(reportLines(text).filter(l => l.includes('Faraway'))).toEqual([
      '- **Faraway** — 500 acres (202 hectares), 86.3 km (53.62 mi), containment not reported, discovered Dec 3, 2026'
    ]);
    expectNoAllClear(text);
  });
});

describe('the two halves are joined', () => {
  it('lists an outline that both halves return once, at its nearer ring', async () => {
    const both = outline('Split', [DIAMOND, square(179.9, 51.4)], { OBJECTID: 7, attr_IrwinID: '{AB-1}' });
    const text = await body({ outlines: [both] }, AMCHITKA);
    expect(lines(text)[0]).toBe('🔥 **Found 1 active fire**');
    expect(distanceLines(text)).toEqual(['**Distance:** 42.4 km (26.35 mi)']);
  });

  it('lists an incident that both halves return once', async () => {
    const text = await body({ incidents: [report('Online', 180, 51.4, { IrwinID: '{AB-1}' })] }, AMCHITKA);
    expect(lines(text)[0]).toBe('🔥 **Found 1 wildfire of 10 acres or more reported without a mapped outline**');
    expect(reportLines(text).filter(l => l.includes('Online'))).toHaveLength(1);
  });

  it('counts a small incident that both halves return once', async () => {
    const text = await body({ incidents: [report('Online', 180, 51.4, { IrwinID: '{AB-1}', IncidentSize: 2 })] }, AMCHITKA);
    expect(text).toContain('\n1 smaller or unsized report (under 10 acres, or no size published). ');
  });

  it('lists two outlines with one OBJECTID and different names, one in each half', async () => {
    const text = await body({
      outlines: [
        outline('Near Side', [square(179.5, 51.5)], { OBJECTID: 7 }),
        outline('Far Side', [DIAMOND], { OBJECTID: 7 })
      ]
    }, AMCHITKA);
    expect(lines(text)[0]).toBe('🔥 **Found 2 active fires**');
    expect(lines(text).filter(l => /^#+ .*(Near|Far) Side/.test(l))).toHaveLength(2);
    expect(distanceLines(text)).toEqual(['**Distance:** 19.4 km (12.05 mi)', '**Distance:** 78.4 km (48.72 mi)']);
  });

  it('lists two incident rows with one IRWIN id and different sizes, one in each half', async () => {
    const text = await body({
      incidents: [
        report('Ridge', 179.9, 51.4, { IrwinID: '{AB-1}', IncidentSize: 50 }),
        report('Ridge', -179.9, 51.4, { IrwinID: '{AB-1}', IncidentSize: 900 })
      ]
    }, AMCHITKA);
    expect(lines(text)[0]).toBe('🔥 **Found 2 wildfires of 10 acres or more reported without a mapped outline**');
    expect(reportLines(text).filter(l => l.startsWith('- **Ridge** — ')).map(l => l.split(' acres')[0]))
      .toEqual(['- **Ridge** — 50', '- **Ridge** — 900']);
  });

  it('names the unlisted row that sets the level when another version of the incident is listed', async () => {
    const done = { PercentContained: 100 };
    const text = await body({
      incidents: [
        ...[1, 2, 3, 4].map(i => report(`Done ${i}`, 179.27 + i / 50, 51.4, { IrwinID: `{D-${i}}`, ...done })),
        report('Ridge', 179.6, 51.4, { IrwinID: '{AB-1}', ...done }),
        report('Ridge', -179.9, 51.4, { IrwinID: '{AB-1}', PercentContained: 10 })
      ]
    }, AMCHITKA);
    expect(reportLines(text).filter(l => l.startsWith('- **Ridge** — '))).toHaveLength(1);
    expect(reportLines(text).find(l => l.startsWith('- **Ridge** — '))).toContain('100% contained');
    expect(text).toContain(
      '\nThe fire that sets this level is Ridge, 57.6 km away. Its entry is not among those listed above.\n'
    );
  });

  it.each<[string, number]>([['far', 179.8], ['near', -179.8]])(
    'shows a fire once, with its outline, when its incident row is in the other half (outline %s)',
    async (side, originLon) => {
      const ring = side === 'far' ? DIAMOND : square(179.5, 51.5);
      const text = await body({
        outlines: [outline('Ridge', [ring], { attr_IrwinID: '{AB-1}' })],
        incidents: [report('Ridge', originLon, 51.4, { IrwinID: 'ab-1' })]
      }, AMCHITKA);
      expect(lines(text)[0]).toBe('🔥 **Found 1 active fire**');
      expect(distanceLines(text)).toHaveLength(1);
      expect(text).not.toContain('reported without a mapped outline');
    }
  );
});

describe('half an answer is never read as a whole one', () => {
  const failing = (layer: Layer, half: Half): Upstream => ({
    before: (l, h) => {
      if (l === layer && h === half) throw new Error('down');
    }
  });

  it.each<[Half]>([['first'], ['second']])('a failed %s outline half is the error block', async half => {
    const result = await ask(upstream(failing('outlines', half)).service, AMCHITKA);
    expect(result.isError).toBe(true);
    const text = bodyOf(result);
    expect(text).toContain('❌ **Error retrieving wildfire data**\n');
    expect(text).toContain('Error details: Failed to query NIFC fire perimeters.\n');
    expectNoAllClear(text);
  });

  it.each<[Half]>([['first'], ['second']])('a failed %s incident half is stated, with no all-clear', async half => {
    expect(await body(failing('incidents', half), AMCHITKA))
      .toBe(`**No mapped fire was found within 100 km.**\n\n${INCIDENTS_FAILED}`);
  });

  it.each(LAYER_HALVES)('a cut page (%s, %s half) is stated, with no all-clear', async (layer, half) => {
    expect(await body({ cut: (l, h) => l === layer && h === half }, AMCHITKA))
      .toBe(
        '**No wildfire was returned within 100 km, but the answer is incomplete.**\n\n' +
        `${INCOMPLETE}\nThis is not an all-clear.\n`
      );
  });

  it('both outline halves and an incident half that fail at different times leave no unhandled rejection', async () => {
    const wait = (ms: number): Promise<void> => new Promise(resolve => { setTimeout(resolve, ms); });
    const seen: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { seen.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    let failures = 0;
    try {
      // The incident half fails before the outlines in the first run and after them in the second.
      for (const incidentMs of [0, 30]) {
        const result = await ask(upstream({
          before: async (layer, half) => {
            if (layer === 'incidents' && half === 'first') return;
            await wait(layer === 'incidents' ? incidentMs : half === 'first' ? 10 : 20);
            failures++;
            throw new Error('down');
          }
        }).service, AMCHITKA);
        expect(result.isError).toBe(true);
        await wait(60);
      }
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    expect(failures).toBe(6);
    expect(seen).toEqual([]);
  });

  it.each<[string, boolean]>([
    ['incident half fails first', true],
    ['outline halves fail first', false]
  ])('all four requests start before any answer (%s)', async (_label, incidentFirst) => {
    const waiting: Array<{ layer: Layer; fail: () => void }> = [];
    const failed: Layer[] = [];
    const { service, requests } = upstream({
      before: layer => new Promise<void>((_resolve, reject) => {
        waiting.push({ layer, fail: () => { failed.push(layer); reject(new Error('down')); } });
      })
    });
    const turn = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });
    const answer = ask(service, AMCHITKA);
    await turn();
    // Nothing has been answered yet. A read that waits for the other layer has not started.
    expect(requests.map(r => `${r.layer} ${r.box[0] === -180 ? 'second' : 'first'}`).sort())
      .toEqual(['incidents first', 'incidents second', 'outlines first', 'outlines second']);

    const order: Layer[] = incidentFirst ? ['incidents', 'outlines'] : ['outlines', 'incidents'];
    for (const layer of order) {
      for (const request of waiting.filter(w => w.layer === layer)) request.fail();
      await turn();
    }
    expect((await answer).isError).toBe(true);
    expect(failed).toEqual([order[0], order[0], order[1], order[1]]);
  });
});

describe('two halves from different refreshes', () => {
  // One fire split at 180 degrees. At first only its far part exists, 100.8 km away. Then it grows to 98.3 km.
  const box = (west: number, east: number, south: number): Ring =>
    [[west, south], [west, 52.19], [east, 52.19], [east, south], [west, south]];
  const ID = { OBJECTID: 7, attr_IrwinID: '{AB-1}' };
  const small = outline('Ridge', [box(179.99, 180, 52.17)], ID);
  const grown = outline('Ridge', [box(179.99, 180, 52.17), box(-180, -179.99, 52.14)], ID);
  const flip = (fire: FirePerimeterFeature): FirePerimeterFeature =>
    ({ ...fire, geometry: { rings: (fire.geometry?.rings ?? []).map(mirrored) } });

  // The old copy is in the cache from the half that answered. It is the first page, then the second.
  it.each<[string, typeof AMCHITKA, Half, (fire: FirePerimeterFeature) => FirePerimeterFeature]>([
    ['the first page', AMCHITKA, 'second', fire => fire],
    ['the second page', MIRROR, 'first', flip]
  ])('a fire that grew into the radius is listed when the old copy is %s', async (_label, point, downHalf, side) => {
    const feeds: Upstream = {
      outlines: [side(small)],
      before: (layer, half) => { if (layer === 'outlines' && half === downHalf) throw new Error('down'); }
    };
    const { service } = upstream(feeds);
    expect((await ask(service, point)).isError).toBe(true);

    feeds.outlines = [side(grown)];
    feeds.before = undefined;
    const retried = await ask(service, point);
    const cold = await ask(upstream(feeds).service, point);
    for (const result of [retried, cold]) {
      const text = bodyOf(result);
      expect(lines(text)[0]).toBe('🔥 **Found 1 active fire**');
      expect(distanceLines(text)).toEqual(['**Distance:** 98.3 km (61.08 mi)']);
      expectNoAllClear(text);
    }
  });
});
