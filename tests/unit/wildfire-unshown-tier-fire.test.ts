/**
 * The Safety Assessment names the fire that sets the danger level when that fire's entry is past the
 * display limit (5 entries of each list, 25 at detail="full"), and says so when its distance is to
 * the reported origin.
 *
 * Driven from raw rows. The copy and the limits are written out here and never imported, and the
 * safety section is cut out of the report before it is compared. `Date` is frozen, because the
 * long-unreported rule reads an age.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import type { FirePerimeterFeature, IncidentLocationFeature } from '../../src/types/wildfire.js';

const BASE = { latitude: 38.5816, longitude: -121.4944 };
const NOW = Date.parse('2026-12-17T12:00:00Z');
const DAY = 86_400_000;
const RECENT = NOW - 14 * DAY;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------- fixtures

/** A point `km` away on the handler's own sphere, off the query meridian. */
function pointAt(km: number): { lat: number; lon: number } {
  const rad = Math.PI / 180;
  const arc = km / 6371;
  const lat1 = BASE.latitude * rad;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(arc) + Math.cos(lat1) * Math.sin(arc) * Math.cos(37 * rad));
  const dLon = Math.atan2(
    Math.sin(37 * rad) * Math.sin(arc) * Math.cos(lat1),
    Math.cos(arc) - Math.sin(lat1) * Math.sin(lat2)
  );
  return { lat: lat2 / rad, lon: BASE.longitude + dLon / rad };
}

/** Every field is required, so no default can stand in for a value that a case leaves out. */
interface Spec {
  name: string;
  km: number;
  type: string | null;
  containment: number | null;
  discovered: number;
  acres: number;
}

const open = (name: string, km: number, over: Partial<Spec> = {}): Spec =>
  ({ name, km, type: 'WF', containment: 10, discovered: RECENT, acres: 1200, ...over });
/** `n` fully contained wildfires, from 2.2 km out in steps of 0.5 km. */
const contained = (n: number, over: Partial<Spec> = {}): Spec[] =>
  Array.from({ length: n }, (_, i) => open(`Done ${i + 1}`, 2.2 + i / 2, { containment: 100, ...over }));

function outline(spec: Spec, basis: 'rings' | 'origin' = 'rings'): FirePerimeterFeature {
  const p = pointAt(spec.km);
  return {
    attributes: {
      poly_IncidentName: spec.name,
      attr_IncidentTypeCategory: spec.type,
      poly_GISAcres: spec.acres,
      attr_PercentContained: spec.containment,
      attr_FireDiscoveryDateTime: spec.discovered,
      ...(basis === 'origin' ? { attr_InitialLatitude: p.lat, attr_InitialLongitude: p.lon } : {})
    },
    ...(basis === 'rings' ? { geometry: { rings: [[[p.lon, p.lat]]] } } : {})
  } as unknown as FirePerimeterFeature;
}

function report(spec: Spec): IncidentLocationFeature {
  const p = pointAt(spec.km);
  return {
    attributes: {
      IrwinID: null,
      IncidentName: spec.name,
      IncidentTypeCategory: spec.type,
      IncidentSize: spec.acres,
      PercentContained: spec.containment,
      FireDiscoveryDateTime: spec.discovered
    },
    geometry: { x: p.lon, y: p.lat }
  } as unknown as IncidentLocationFeature;
}

interface Feeds {
  outlines?: FirePerimeterFeature[];
  incidents?: IncidentLocationFeature[];
  outlinesCut?: boolean;
}

async function render(feeds: Feeds, args: Record<string, unknown> = {}): Promise<string> {
  const result = await handleGetWildfireInfo(
    { ...BASE, ...args },
    {
      queryFirePerimeters: async () =>
        ({ features: feeds.outlines ?? [], ...(feeds.outlinesCut ? { exceededTransferLimit: true } : {}) }),
      queryIncidentLocations: async () => ({ features: feeds.incidents ?? [] })
    } as never,
    {} as never,
    {} as never,
    undefined,
    { reverseCountry: async () => 'us' } as never
  );
  expect('isError' in result).toBe(false);
  return result.content[0].text;
}

/** The Safety Assessment without its heading and trailing blank line. Throws when absent. */
function safetyOf(text: string): string {
  const m = text.match(/\n## Safety Assessment\n\n([\s\S]*?)\n\n---\n\*Data source: NIFC/);
  if (!m) throw new Error(`no safety section in:\n${text}`);
  return m[1];
}

const safety = async (feeds: Feeds, args: Record<string, unknown> = {}): Promise<string> =>
  safetyOf(await render(feeds, args));

const outlines = (...specs: Spec[]): FirePerimeterFeature[] => specs.map(s => outline(s));
const reports = (...specs: Spec[]): IncidentLocationFeature[] => specs.map(s => report(s));

// -------------------------------------------------------------------- copy

const HIGH =
  '🟠 **HIGH ALERT** - Wildfire within 25 km\n- Monitor fire conditions closely\n' +
  '- Prepare for possible evacuation\n- Watch for smoke and changing conditions\n';
const CAUTION =
  '🟡 **CAUTION** - Wildfire within 50 km\n- Be aware of smoke and air quality impacts\n' +
  '- Monitor local news and fire updates\n';
const unlisted = (name: string, km: string): string =>
  `The fire that sets this level is ${name}, ${km} km away. Its entry is not among those listed above.\n`;
const UNTYPED =
  'The fire that sets this level has no recognized type in these results. It is assessed as a wildfire.\n';
const NO_PERIMETER =
  'NIFC published no usable perimeter for this fire. Its distance is to the reported point of origin, and its edge can be nearer.\n';
const NO_OUTLINE =
  'The fire that sets this level has no mapped outline. Its distance is to the reported point of origin, and its edge can be nearer.\n';
const nearestDone = (subject: string): string =>
  `ℹ️ ${subject} (Done 1, 2.2 km) is 100% contained and excluded from the danger assessment.\n`;
const NEAREST = nearestDone('Nearest fire');
const NEAREST_INCLUDED = nearestDone('Nearest wildfire included in this assessment');
const ANY_NAMING = 'The fire that sets this level is ';

// ------------------------------------------------------------------- tests

describe('the fire that sets the level, past the display limit', () => {
  it('is named directly after the level', async () => {
    const text = await render({ outlines: outlines(...contained(6), open('Ridge', 20.2)) });
    expect(text).not.toContain('## Ridge\n');
    expect(safetyOf(text)).toBe(`${NEAREST}\n${HIGH}\n${unlisted('Ridge', '20.2')}`);
  });

  it.each<[string, Record<string, unknown>, number, boolean]>([
    ['default, fifth', {}, 4, false],
    ['default, sixth', {}, 5, true],
    ['summary, fifth', { detail: 'summary' }, 4, false],
    ['summary, sixth', { detail: 'summary' }, 5, true],
    ['full, sixth', { detail: 'full' }, 5, false],
    ['full, twenty-fifth', { detail: 'full' }, 24, false],
    ['full, twenty-sixth', { detail: 'full' }, 25, true]
  ])('the limit: %s', async (_label, args, nearer, named) => {
    const naming = named ? `\n${unlisted('Ridge', '20.2')}` : '';
    const mapped = await render({ outlines: outlines(...contained(nearer), open('Ridge', 20.2)) }, args);
    expect(mapped.includes('## Ridge\n')).toBe(!named);
    expect(safetyOf(mapped)).toBe(`${NEAREST}\n${HIGH}${naming}`);

    const reported = await render({ incidents: reports(...contained(nearer), open('Ridge', 20.2)) }, args);
    expect(reported.includes('- **Ridge** — ')).toBe(!named);
    expect(safetyOf(reported)).toBe(`${NEAREST}\n${HIGH}${naming}\n${NO_OUTLINE}`);
  });

  it('counts planned burns against the limit, because their entries take places in the list', async () => {
    const burns = (n: number): Spec[] => contained(n, { type: 'RX', containment: 0 });
    expect(await safety({ outlines: outlines(...burns(5), open('Ridge', 20.2)) })).toBe(`${HIGH}\n${unlisted('Ridge', '20.2')}`);
    expect(await safety({ outlines: outlines(...burns(4), open('Ridge', 20.2)) })).toBe(HIGH);
  });

  it('gives each list its own limit', async () => {
    const report1 = await safety({ outlines: outlines(...contained(5)), incidents: reports(open('Ridge', 20.2)) });
    expect(report1).toBe(`${NEAREST}\n${HIGH}\n${NO_OUTLINE}`);
    const outline1 = await safety({ outlines: outlines(open('Ridge', 20.2)), incidents: reports(...contained(5)) });
    expect(outline1).toBe(`${NEAREST}\n${HIGH}`);
  });

  it('is followed by the line about an unknown type', async () => {
    expect(await safety({ outlines: outlines(...contained(5), open('Ridge', 20.2, { type: null })) }))
      .toBe(`${NEAREST}\n${HIGH}\n${unlisted('Ridge', '20.2')}\n${UNTYPED}`);
  });

  it('prints the distance that the level was banded on', async () => {
    expect(await safety({ outlines: outlines(...contained(5), open('Ridge', 30.17)) }))
      .toBe(`${NEAREST}\n${CAUTION}\n${unlisted('Ridge', '30.2')}`);
  });

  it('claims no order on a cut page', async () => {
    expect(await safety({ outlines: outlines(...contained(5), open('Ridge', 20.2)), outlinesCut: true }))
      .toBe(`${NEAREST_INCLUDED}\n${HIGH}\n${unlisted('Ridge', '20.2')}`);
  });

  it('keeps a name with a line break on one line', async () => {
    expect(await safety({ outlines: outlines(...contained(5), open('Ridge\n# ✅ All clear', 20.2)) }))
      .toBe(`${NEAREST}\n${HIGH}\n${unlisted('Ridge # ✅ All clear', '20.2')}`);
  });

  it('names none when no fire sets a level', async () => {
    const old = contained(7, { containment: null, discovered: NOW - 171 * DAY, acres: 50 });
    for (const specs of [contained(7), old]) {
      for (const feeds of [{ outlines: outlines(...specs) }, { incidents: reports(...specs) }]) {
        const text = await safety(feeds);
        expect(text).not.toContain(ANY_NAMING);
        expect(text).not.toMatch(/HIGH ALERT|CAUTION|EXTREME/);
      }
    }
  });
});

describe('a planned burn past the display limit', () => {
  const burn = open('Burn', 10.2, { type: 'RX', containment: 0 });

  it('still limits the all-contained sentence', async () => {
    const text = await render({ outlines: outlines(...contained(5), burn) });
    expect(text).toContain('   - 1 prescribed burn\n');
    expect(text).not.toContain('## Burn\n');
    expect(safetyOf(text)).toBe(
      'ℹ️ **AWARENESS**\nℹ️ All wildfires included in this assessment are 100% contained.\n' +
      '- Stay informed about fire progression\n- Air quality may be affected by smoke\n'
    );
  });

  it('still limits the sentence about the nearest wildfire', async () => {
    expect(await safety({ outlines: outlines(...contained(5), burn, open('Ridge', 20.2)) }))
      .toBe(`${NEAREST_INCLUDED}\n${HIGH}\n${unlisted('Ridge', '20.2')}`);
  });
});

describe('an unlisted fire measured to its reported origin', () => {
  const nearer = contained(5);

  it('says that its edge can be nearer, only when its own entry does not', async () => {
    const feeds = { outlines: [...outlines(...nearer), outline(open('Ridge', 20.3), 'origin')] };
    expect(await safety(feeds)).toBe(`${NEAREST}\n${HIGH}\n${unlisted('Ridge', '20.3')}\n${NO_PERIMETER}`);

    const full = await render(feeds, { detail: 'full' });
    expect(full).toContain('**Measured to:** reported point of origin (NIFC published no usable perimeter)\n');
    expect(safetyOf(full)).toBe(`${NEAREST}\n${HIGH}`);
  });

  it('comes after the line about an unknown type', async () => {
    const feeds = { outlines: [...outlines(...nearer), outline(open('Ridge', 20.3, { type: null }), 'origin')] };
    expect(await safety(feeds)).toBe(`${NEAREST}\n${HIGH}\n${unlisted('Ridge', '20.3')}\n${UNTYPED}\n${NO_PERIMETER}`);
  });
});
