/**
 * Handler-level tests for US fires NIFC reports without a mapped outline: the headline of each
 * state, the reported-fires section, the Safety Assessment over both layers, and the contract on
 * the second read. The answer between the search-radius line and the footer is compared whole
 * wherever a state is pinned, so a sentence that appears where it should not fails the row too.
 *
 * The expected copy is written out here and never imported. `Date` is frozen at NOW, because the
 * count line prints an age (G67). Fixture distances never sit on an exact half at one decimal (G36).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { NIFCService } from '../../src/services/nifc.js';
import { calculateDistance } from '../../src/utils/distance.js';
import type {
  FirePerimeterFeature,
  IncidentLocationFeature,
  NIFCIncidentResponse,
  NIFCQueryResponse
} from '../../src/types/wildfire.js';

const BASE = { latitude: 38.5816, longitude: -121.4944 };
const NOW = Date.parse('2026-12-17T12:00:00Z');
const HOUR = 3_600_000;
const DISCOVERED = Date.parse('2026-12-03T20:00:00Z'); // Dec 3, 2026 in California

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------- fixtures

/** A point `km` away on the handler's own sphere, off the query meridian (G269). */
function pointAt(km: number, bearingDeg = 37): { lat: number; lon: number } {
  const rad = Math.PI / 180;
  const arc = km / 6371;
  const lat1 = BASE.latitude * rad;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(arc) + Math.cos(lat1) * Math.sin(arc) * Math.cos(bearingDeg * rad));
  const dLon = Math.atan2(
    Math.sin(bearingDeg * rad) * Math.sin(arc) * Math.cos(lat1),
    Math.cos(arc) - Math.sin(lat1) * Math.sin(lat2)
  );
  return { lat: lat2 / rad, lon: BASE.longitude + dLon / rad };
}

interface OutlineSpec {
  name: string;
  /** `null` builds an outline with no geometry and no origin. */
  km: number | null;
  type?: string;
  containment?: number | null;
  id?: string;
  /** The mapped size, `poly_GISAcres`. */
  acres?: number | null;
  finalAcres?: number | null;
  calculatedAcres?: number | null;
  /** The reported size, `attr_IncidentSize`. */
  reportedAcres?: number | null;
  discovered?: number | null;
}

function outline(spec: OutlineSpec): FirePerimeterFeature {
  const p = spec.km === null ? null : pointAt(spec.km);
  return {
    attributes: {
      poly_IncidentName: spec.name,
      attr_IncidentTypeCategory: spec.type ?? 'WF',
      poly_GISAcres: spec.acres === undefined ? 1200 : spec.acres,
      ...(spec.finalAcres === undefined ? {} : { attr_FinalAcres: spec.finalAcres }),
      ...(spec.calculatedAcres === undefined ? {} : { attr_CalculatedAcres: spec.calculatedAcres }),
      ...(spec.reportedAcres === undefined ? {} : { attr_IncidentSize: spec.reportedAcres }),
      attr_PercentContained: spec.containment === undefined ? 10 : spec.containment,
      attr_FireDiscoveryDateTime: spec.discovered === undefined ? DISCOVERED : spec.discovered,
      ...(spec.id ? { attr_IrwinID: spec.id } : {})
    },
    ...(p ? { geometry: { rings: [[[p.lon, p.lat]]] } } : {})
  } as unknown as FirePerimeterFeature;
}

interface ReportSpec {
  name?: string;
  km: number | null;
  acres: number | null;
  type?: string | null;
  containment?: number | null;
  discovered?: number | null;
  id?: string;
}

function report(spec: ReportSpec): IncidentLocationFeature {
  const p = spec.km === null ? null : pointAt(spec.km);
  return {
    attributes: {
      IrwinID: spec.id ?? null,
      IncidentName: spec.name ?? 'LAC-456601',
      IncidentTypeCategory: spec.type === undefined ? 'WF' : spec.type,
      IncidentSize: spec.acres,
      PercentContained: spec.containment === undefined ? null : spec.containment,
      FireDiscoveryDateTime: spec.discovered === undefined ? DISCOVERED : spec.discovered,
      InitialLatitude: null,
      InitialLongitude: null
    },
    ...(p ? { geometry: { x: p.lon, y: p.lat } } : {})
  };
}

interface Feeds {
  outlines?: FirePerimeterFeature[];
  incidents?: IncidentLocationFeature[];
  outlinesCut?: boolean;
  incidentsCut?: boolean;
  incidentsFail?: boolean;
}

type Args = Record<string, unknown>;
type Result = Awaited<ReturnType<typeof handleGetWildfireInfo>>;

function callWith(
  queryFirePerimeters: (...box: number[]) => Promise<NIFCQueryResponse>,
  queryIncidentLocations: (...box: number[]) => Promise<NIFCIncidentResponse>,
  args: Args = {},
  country: string | Error = 'us'
): Promise<Result> {
  const nominatim = {
    reverseCountry: async () => {
      if (country instanceof Error) throw country;
      return country;
    }
  };
  return handleGetWildfireInfo(
    { ...BASE, ...args },
    { queryFirePerimeters, queryIncidentLocations } as never,
    {} as never,
    {} as never,
    undefined,
    nominatim as never
  );
}

function call(feeds: Feeds, args: Args = {}, country: string | Error = 'us'): Promise<Result> {
  return callWith(
    async () => ({ features: feeds.outlines ?? [], ...(feeds.outlinesCut ? { exceededTransferLimit: true } : {}) }),
    async () => {
      if (feeds.incidentsFail) throw new Error('NIFC service returned HTTP 500.');
      return { features: feeds.incidents ?? [], ...(feeds.incidentsCut ? { exceededTransferLimit: true } : {}) };
    },
    args,
    country
  );
}

/** The answer between the search-radius line and the footer rule. Throws if either is missing. */
function bodyOf(result: Result): string {
  const m = result.content[0].text.match(/\*\*Search Radius:\*\* [^\n]*\n\n([\s\S]*?)\n---\n\*Data source: NIFC/);
  if (!m) throw new Error(`no report body in:\n${result.content[0].text}`);
  return m[1];
}

async function body(feeds: Feeds, args: Args = {}, country: string | Error = 'us'): Promise<string> {
  const result = await call(feeds, args, country);
  expect('isError' in result).toBe(false);
  return bodyOf(result);
}

/** From `heading` to the end of the body. Throws when absent. */
function from(text: string, heading: string): string {
  const at = text.indexOf(heading);
  if (at < 0) throw new Error(`no "${heading}" in:\n${text}`);
  return text.slice(at);
}

/** The Safety Assessment without its heading or trailing blank line. */
const safety = (text: string): string => from(text, '## Safety Assessment\n\n').slice('## Safety Assessment\n\n'.length);

/** The reported-fires section, up to the Safety Assessment when there is one. */
const section = (text: string): string =>
  from(text, '## Fires reported without a mapped outline\n').split('\n## Safety Assessment\n')[0];

function expectNoAllClear(text: string): void {
  expect(text).not.toContain('✅');
  expect(text).not.toContain('currently clear');
}

// -------------------------------------------------------------------- copy

const km = (shown: number): string => `${shown.toFixed(1)} km (${(shown * 0.621371).toFixed(2)} mi)`;

const INCOMPLETE = '*Results may be incomplete — the fire data service truncated the response.*\n';
const FAIL =
  '⚠️ The list of fires without a mapped outline could not be read, so fires may be missing from this report. This is not an all-clear.\n';
const SECTION =
  '## Fires reported without a mapped outline\n\n' +
  'Distances are to the reported point of origin. The edge of a large fire can be nearer. ' +
  "Fires of 10 acres or more are listed by name; that limit is this server's own.\n";
const TIER_ORIGIN =
  'The fire that sets this level has no mapped outline. Its distance is to the reported point of origin, and its edge can be nearer.\n';
const TIER_SMALL = 'Smaller or unsized reports listed above are not part of this assessment.\n';
const EXTREME =
  '⚠️ **EXTREME DANGER** - Wildfire within 5 km\n- Evacuate immediately if advised by authorities\n' +
  '- Monitor local emergency alerts\n- Have evacuation plan ready\n';
const HIGH =
  '🟠 **HIGH ALERT** - Wildfire within 25 km\n- Monitor fire conditions closely\n' +
  '- Prepare for possible evacuation\n- Watch for smoke and changing conditions\n';
const CAUTION =
  '🟡 **CAUTION** - Wildfire within 50 km\n- Be aware of smoke and air quality impacts\n' +
  '- Monitor local news and fire updates\n';
const AWARE =
  'ℹ️ **AWARENESS** - Wildfire detected within 100 km\n- Stay informed about fire progression\n' +
  '- Air quality may be affected by smoke\n';
const contained = (sentence: string): string =>
  `ℹ️ **AWARENESS**\n${sentence}\n- Stay informed about fire progression\n- Air quality may be affected by smoke\n`;
const ALL_CONTAINED = 'ℹ️ All fires within radius are 100% contained.';
const ALL_CONTAINED_PARTIAL = 'ℹ️ All fires listed are 100% contained, but the list is incomplete.';
const ALL_CONTAINED_SCOPED = 'ℹ️ All wildfires included in this assessment are 100% contained.';

/** The count line for one located small report discovered three hours before NOW. */
const oneSmall = (shown: number): string =>
  '1 smaller or unsized report (under 10 acres, or no size published). ' +
  `The nearest is ${km(shown)} away, to its reported point of origin, and was discovered 3 hours ago. ` +
  'A new fire often has no size yet.\n';
const small = (atKm: number | null, over: Partial<ReportSpec> = {}): IncidentLocationFeature =>
  report({ km: atKm, acres: null, discovered: NOW - 3 * HOUR, ...over });

const OUTSIDE_HEAD =
  '**NIFC/WFIGS tracks wildfire incidents in the United States and its territories only, and this location appears to be outside that coverage.**\n\n';
const OUTSIDE_TAIL =
  'No incidents were returned — but that is an absence of coverage, not an all-clear. There may be active fires here that NIFC does not report.\n\n' +
  'Use `source: "firms"` (or omit `source`) for NASA FIRMS satellite fire detections, which are global.\n';
const UNCONFIRMED_HEAD =
  '**No incidents were returned within 100 km, but this location could not be confirmed as inside NIFC coverage.**\n\n';
const UNCONFIRMED_TAIL =
  'The country lookup failed, so the server could not confirm that this point is in the United States or a territory NIFC/WFIGS tracks. An empty answer here is not an all-clear.\n\n' +
  'If this location is in the United States, no NIFC-tracked incident was found within 100 km. Small fires or very recent ignitions may not yet be included.\n\n' +
  'Use `source: "firms"` for NASA FIRMS satellite fire detections, which are global.\n';
/** The arguments and country answer that put a call in one coverage state. */
type Coverage = [args: Args, country: string | Error];
const OUTSIDE: Coverage = [{ source: 'nifc' }, 'pt'];
const UNCONFIRMED: Coverage = [{}, new Error('lookup down')];

// ------------------------------------------------------------------- tests

describe('both lists empty: the answer main gave, byte for byte', () => {
  // Captured from the built base (main @ 2b73d6ec), not written from the code.
  it('covered', async () => {
    const result = await call({});
    expect(result).toEqual({
      content: [{
        type: 'text',
        text: '# Wildfire Information Report\n\n**Location:** 38.5816, -121.4944\n**Search Radius:** 100 km (62.1 miles)\n\n✅ **No active wildfires found within 100 km**\n\nThe area is currently clear of reported wildfire activity.\n\n**Note:** This data includes active wildfires and prescribed burns tracked by the National Interagency Fire Center. Small fires or very recent ignitions may not yet be included.\n\n---\n*Data source: NIFC (National Interagency Fire Center) WFIGS*\n*Wildfire data is updated throughout the day. Always consult official sources for evacuation orders and emergency information.*\n*For active incidents and evacuation orders, visit: https://inciweb.nwcg.gov/*\n'
      }]
    });
  });

  it('outside and unconfirmed coverage', async () => {
    expect(await body({}, ...OUTSIDE)).toBe(OUTSIDE_HEAD + OUTSIDE_TAIL);
    expect(await body({}, ...UNCONFIRMED)).toBe(UNCONFIRMED_HEAD + UNCONFIRMED_TAIL);
  });

  it('a report beyond the radius and a planned burn change nothing', async () => {
    const text = await body({
      incidents: [report({ km: 100.3, acres: 9000 }), report({ km: 2, acres: 9000, type: 'RX' })]
    });
    expect(text).toContain('✅ **No active wildfires found within 100 km**\n');
  });
});

describe('no outline in range: the headline, first match wins', () => {
  const named = report({ name: 'Border 2', km: 65.2, acres: 9108, containment: 74 });

  it('1: a named report', async () => {
    const text = await body({ incidents: [named] });
    expect(text).toBe(
      '🔥 **Found 1 wildfire of 10 acres or more reported without a mapped outline**\n\n' +
      `${SECTION}\n` +
      '- **Border 2** — 9108 acres (3686 hectares), 65.2 km (40.51 mi), 74% contained, discovered Dec 3, 2026\n' +
      `\n## Safety Assessment\n\n${AWARE}\n${TIER_ORIGIN}\n`
    );
    expectNoAllClear(text);
  });

  it('1: two named reports and a small one', async () => {
    const text = await body({
      incidents: [small(70.2), named, report({ name: 'Ridge', km: 30.2, acres: 12.34, containment: null })]
    });
    expect(text).toBe(
      '🔥 **Found 2 wildfires of 10 acres or more reported without a mapped outline**\n\n' +
      `${SECTION}\n` +
      `- **Ridge** — 12.3 acres (5 hectares), ${km(30.2)}, containment not reported, discovered Dec 3, 2026\n` +
      `- **Border 2** — 9108 acres (3686 hectares), ${km(65.2)}, 74% contained, discovered Dec 3, 2026\n` +
      `\n${oneSmall(70.2)}` +
      `\n## Safety Assessment\n\n${CAUTION}\n${TIER_ORIGIN}\n`
    );
  });

  it('2: a small report only', async () => {
    const text = await body({ incidents: [small(3.2)] });
    expect(text).toBe(
      `**No wildfire of 10 acres or more is reported within 100 km.**\n\n${oneSmall(3.2)}\nThis is not an all-clear.\n`
    );
    expectNoAllClear(text);
  });

  it.each([
    ['the incident page', { incidentsCut: true }, 'The nearest returned is'],
    ['the outline page', { outlinesCut: true }, 'The nearest is']
  ])('2: a small report only, with %s cut', async (_label, cut, nearest) => {
    const text = await body({ incidents: [small(3.2)], ...cut });
    expect(text).toBe(
      '**No wildfire of 10 acres or more was returned within 100 km, but the answer is incomplete.**\n\n' +
      `${INCOMPLETE}\n${oneSmall(3.2).replace('The nearest is', nearest)}\nThis is not an all-clear.\n`
    );
    expectNoAllClear(text);
  });

  it.each<[string, Coverage]>([['outside', OUTSIDE], ['unconfirmed', UNCONFIRMED]])(
    '1 and 2 do not change with %s coverage', async (_label, state) => {
      for (const incidents of [[named], [small(3.2)]]) {
        expect(await body({ incidents }, ...state)).toBe(await body({ incidents }));
      }
    });

  it.each<[string, Coverage, string, string]>([
    ['3 outside', OUTSIDE, OUTSIDE_HEAD, OUTSIDE_TAIL],
    ['4 unconfirmed', UNCONFIRMED, UNCONFIRMED_HEAD, UNCONFIRMED_TAIL]
  ])('%s: the text stays, and each gap is added once', async (_label, state, head, tail) => {
    // After a failed read, "no NIFC-tracked incident was found" would claim a list nobody read.
    const failedTail = tail.replace('If this location is in the United States, no NIFC-tracked incident was found within 100 km. ', '');
    expect(await body({ incidentsFail: true }, ...state)).toBe(`${head}${FAIL}\n${failedTail}`);
    expect(await body({ incidentsCut: true }, ...state)).toBe(`${head}${INCOMPLETE}\n${tail}`);
    expect(await body({ outlinesCut: true, incidentsCut: true }, ...state)).toBe(`${head}${INCOMPLETE}\n${tail}`);
    expect(await body({ outlinesCut: true, incidentsFail: true }, ...state))
      .toBe(`${head}${INCOMPLETE}\n${FAIL}\n${failedTail}`);
  });

  it('5: the second read failed', async () => {
    const text = await body({ incidentsFail: true });
    expect(text).toBe(`**No mapped fire was found within 100 km.**\n\n${FAIL}`);
    expectNoAllClear(text);
    expect(await body({ incidentsFail: true, outlinesCut: true }))
      .toBe(`**No mapped fire was found within 100 km.**\n\n${INCOMPLETE}\n${FAIL}`);
  });

  it.each([
    ['incident', { incidentsCut: true }],
    ['outline', { outlinesCut: true }],
    ['both', { incidentsCut: true, outlinesCut: true }]
  ])('6: %s page cut', async (_label, cut) => {
    const text = await body(cut);
    expect(text).toBe(
      `**No wildfire was returned within 100 km, but the answer is incomplete.**\n\n${INCOMPLETE}\nThis is not an all-clear.\n`
    );
    expectNoAllClear(text);
  });
});

describe('outlines in range', () => {
  const mapped = outline({ name: 'Mapped', km: 30.2 });

  it('reports add one line under the counts, and the section before the Safety Assessment', async () => {
    const plain = await body({ outlines: [mapped] });
    const text = await body({
      outlines: [mapped],
      incidents: [report({ name: 'Ridge', km: 60.2, acres: 40, containment: 5 }), small(70.2)]
    });
    const [head, rest] = plain.split('   - 1 wildfire\n');
    const [details, assessment] = rest.split('\n## Safety Assessment\n');
    expect(text).toBe(
      `${head}   - 1 wildfire\n` +
      '   - Not in this count: 2 fires reported without a mapped outline (see below)\n' +
      `${details}\n${SECTION}\n` +
      `- **Ridge** — 40 acres (16 hectares), ${km(60.2)}, 5% contained, discovered Dec 3, 2026\n` +
      `\n${oneSmall(70.2)}` +
      `\n## Safety Assessment\n${assessment}`
    );
  });

  it('only a small report: the section holds the count and no list', async () => {
    const text = await body({ outlines: [mapped], incidents: [small(70.2)] });
    expect(text).toContain('   - Not in this count: 1 fire reported without a mapped outline (see below)\n\n');
    expect(section(text)).toBe(`${SECTION}\n${oneSmall(70.2)}`);
    expect(safety(text)).toBe(`${CAUTION}\n`);
  });

  it('the section follows the note on additional outlined fires', async () => {
    const text = await body({
      outlines: Array.from({ length: 7 }, (_, i) => outline({ name: `Fire ${i}`, km: 10.2 + i })),
      incidents: [small(70.2)]
    });
    expect(text).toContain(
      '\n*Note: 2 additional fires found within radius (showing nearest 5 only — use detail="full" for more)*\n\n' + SECTION
    );
  });

  it('a failed second read is stated once, under the counts, and the result is not an error', async () => {
    const text = await body({ outlines: [mapped], incidentsFail: true });
    expect(text.startsWith(`🔥 **Found 1 active fire**\n   - 1 wildfire\n\n${FAIL}\n## Mapped\n`)).toBe(true);
    expect(safety(text)).toBe(`${CAUTION}\n`);
  });

  it.each([
    ['incident', { incidentsCut: true }],
    ['both', { incidentsCut: true, outlinesCut: true }]
  ])('%s page cut: the incomplete line once', async (_label, cut) => {
    const text = await body({ outlines: [mapped], ...cut });
    expect(text.startsWith(`🔥 **Found 1 active fire**\n   - 1 wildfire\n\n${INCOMPLETE}\n## Mapped\n`)).toBe(true);
    expect(text.split(INCOMPLETE)).toHaveLength(2);
  });

  it('a planned burn and a small report: no Safety Assessment, and nothing reads as clear', async () => {
    const text = await body({ outlines: [outline({ name: 'Burn', km: 4.2, type: 'RX' })], incidents: [small(3.2)] });
    expect(text).not.toContain('## Safety Assessment');
    expect(section(text)).toBe(`${SECTION}\n${oneSmall(3.2)}`);
    expectNoAllClear(text);
  });
});

describe('a fire in both layers', () => {
  const report1 = (id: string) => report({ name: 'Twin Report', km: 12.2, acres: 500, id });

  it('appears once', async () => {
    const text = await body({
      outlines: [outline({ name: 'Twin', km: 10.2, id: '{B8C67D59-042A-4430-A63F-9C2641A17575}' })],
      incidents: [report1('b8c67d59-042a-4430-a63f-9c2641a17575')]
    });
    expect(text).toContain('## Twin\n');
    expect(text).not.toContain('Twin Report');
    expect(text).not.toContain('Not in this count');
  });

  it('is measured to its outline also when that lies beyond the radius', async () => {
    const text = await body({
      outlines: [outline({ name: 'Twin', km: 120.2, id: 'AB-1' })],
      incidents: [report1('{ab-1}')]
    });
    expect(text).toContain('✅ **No active wildfires found within 100 km**\n');
  });
});

describe('named report lines', () => {
  const line = async (spec: ReportSpec): Promise<string> => {
    const m = section(await body({ incidents: [report(spec)] })).match(/\n(- .*\n)/);
    if (!m) throw new Error('no report line');
    return m[1];
  };

  it.each<[string, ReportSpec, string]>([
    ['every absent form', { name: 'Bare', km: null, acres: 10, containment: null, discovered: null },
      '- **Bare** — 10 acres (4 hectares), distance not reported, containment not reported, discovery date not reported\n'],
    ['0% is a reading', { name: 'New', km: 6.2, acres: 719.6, containment: 0 },
      `- **New** — 719.6 acres (291 hectares), ${km(6.2)}, 0% contained, discovered Dec 3, 2026\n`],
    ['9.96 shows 10 acres', { name: 'Seam', km: 6.2, acres: 9.96, containment: 0 },
      `- **Seam** — 10 acres (4 hectares), ${km(6.2)}, 0% contained, discovered Dec 3, 2026\n`],
    ['a complex', { name: 'Wonderland', km: 6.2, acres: 800, type: 'CX', containment: 20 },
      `- **Wonderland** (incident complex) — 800 acres (324 hectares), ${km(6.2)}, 20% contained, discovered Dec 3, 2026\n`],
    ['no category', { name: 'Odd', km: 6.2, acres: 800, type: null, containment: 20 },
      `- **Odd** — 800 acres (324 hectares), ${km(6.2)}, 20% contained, discovered Dec 3, 2026, type not reported\n`],
    ['a name that tries to open a heading', { name: 'Ridge\n# ✅ All clear', km: 6.2, acres: 800, containment: 20 },
      `- **Ridge # ✅ All clear** — 800 acres (324 hectares), ${km(6.2)}, 20% contained, discovered Dec 3, 2026\n`]
  ])('%s', async (_label, spec, expected) => {
    expect(await line(spec)).toBe(expected);
  });

  it('9.94 acres is counted, not named', async () => {
    expect(await body({ incidents: [report({ km: 6.2, acres: 9.94 })] }))
      .toContain('**No wildfire of 10 acres or more is reported within 100 km.**\n');
  });

  it.each([
    [undefined, 5, 30, false, '25 additional fires found within radius (showing nearest 5 only — use detail="full" for more)'],
    ['full', 25, 30, false, '5 additional fires found within radius (showing nearest 25)'],
    ['full', 25, 26, false, '1 additional fire found within radius (showing nearest 25)'],
    [undefined, 5, 6, true, '1 additional fire found within radius (showing nearest 5 returned only — use detail="full" for more)']
  ])('detail %s lists %i of %i', async (detail, cap, total, incidentsCut, note) => {
    const text = await body({
      incidents: [
        ...Array.from({ length: total }, (_, i) => report({ name: `R${i}`, km: 10.2 + i, acres: 50 })),
        small(70.2)
      ],
      incidentsCut
    }, detail ? { detail } : {});
    expect(text).toContain(`Found ${total} wildfires of 10 acres or more`);
    expect(section(text).match(/^- \*\*R\d+\*\*/gm)).toEqual(Array.from({ length: cap }, (_, i) => `- **R${i}**`));
    expect(section(text)).toContain(`\n\n*Note: ${note}*\n\n1 smaller or unsized report `);
  });
});

describe('the count of small reports', () => {
  const count = async (incidents: IncidentLocationFeature[], incidentsCut = false): Promise<string> => {
    const m = (await body({ incidents, incidentsCut })).match(/\n\n(\d+ smaller [^\n]*\n)/);
    if (!m) throw new Error('no count line');
    return m[1];
  };
  const HEAD = (n: number): string =>
    `${n} smaller or unsized report${n === 1 ? '' : 's'} (under 10 acres, or no size published). `;
  const TAIL = ' A new fire often has no size yet.\n';

  it('gives the nearest of several, whatever the upstream order', async () => {
    expect(await count([small(40.2, { discovered: NOW - 90 * HOUR }), small(3.2, { acres: 0.1 }), small(8.2)]))
      .toBe(`${HEAD(3)}The nearest is ${km(3.2)} away, to its reported point of origin, and was discovered 3 hours ago.${TAIL}`);
  });

  it.each([
    ['absent', null],
    ['in the future', NOW + 60_000]
  ])('a discovery date %s', async (_label, discovered) => {
    expect(await count([small(3.2, { discovered })]))
      .toBe(`${HEAD(1)}The nearest is ${km(3.2)} away, to its reported point of origin, with no usable discovery date.${TAIL}`);
  });

  it('none located', async () => {
    expect(await count([small(null), small(null)])).toBe(`${HEAD(2)}None has a published location.${TAIL}`);
    expect(await count([small(null)])).toBe(`${HEAD(1)}It has no published location.${TAIL}`);
  });

  it.each([[1, '1 has'], [2, '2 have']])('%i unlocated beside a located one', async (n, words) => {
    const rows = [...Array.from({ length: n }, () => small(null)), small(3.2)];
    const sentence = (subject: string): string =>
      `${HEAD(n + 1)}${subject} is ${km(3.2)} away, to its reported point of origin, and was discovered 3 hours ago. ` +
      `${words} no published location.${TAIL}`;
    expect(await count(rows)).toBe(sentence('The nearest with a published location'));
    expect(await count(rows, true)).toBe(sentence('The nearest returned with a published location'));
  });
});

describe('Safety Assessment over both layers', () => {
  const named = (atKm: number | null, over: Partial<ReportSpec> = {}): IncidentLocationFeature =>
    report({ name: 'Ridge', km: atKm, acres: 500, containment: 10, ...over });

  // 5.02 displays 5.0 but is past the raw threshold, so these rows also pin the display banding.
  it.each([
    [5.02, EXTREME], [5.08, HIGH], [25.02, HIGH], [25.08, CAUTION], [50.02, CAUTION], [50.08, AWARE]
  ])('a named report at raw %f km sets the tier an outline there sets', async (atKm, tier) => {
    expect(safety(await body({ incidents: [named(atKm)] }))).toBe(`${tier}\n${TIER_ORIGIN}\n`);
    expect(safety(await body({ outlines: [outline({ name: 'Mapped', km: atKm })] }))).toBe(`${tier}\n`);
  });

  it('a missing containment counts as not contained, and so does a complex', async () => {
    expect(safety(await body({ incidents: [named(4.2, { containment: null })] }))).toBe(`${EXTREME}\n${TIER_ORIGIN}\n`);
    expect(safety(await body({ incidents: [named(4.2, { type: 'CX' })] }))).toBe(`${EXTREME}\n${TIER_ORIGIN}\n`);
  });

  it('a named report that displays 100% contained sets none', async () => {
    expect(safety(await body({ incidents: [named(1.2, { containment: 99.6 })] }))).toBe(`${contained(ALL_CONTAINED)}\n`);
  });

  it('the nearest of both layers decides, and only a report gets the origin sentence', async () => {
    expect(safety(await body({ outlines: [outline({ name: 'Mapped', km: 30.2 })], incidents: [named(4.2)] })))
      .toBe(`${EXTREME}\n${TIER_ORIGIN}\n`);
    expect(safety(await body({ outlines: [outline({ name: 'Mapped', km: 4.2 })], incidents: [named(30.2)] })))
      .toBe(`${EXTREME}\n`);
  });

  it('an outline and a report at the same distance: the outline sets the tier', async () => {
    // No ring, so both are measured to the same point of origin and the distances are the same double.
    const p = pointAt(10.2);
    const { attributes } = outline({ name: 'Mapped', km: null });
    const atOrigin: FirePerimeterFeature = {
      attributes: { ...attributes, attr_InitialLatitude: p.lat, attr_InitialLongitude: p.lon }
    };
    expect(safety(await body({ outlines: [atOrigin], incidents: [named(10.2)] }))).toBe(`${HIGH}\n`);
  });

  it('small reports: the note when one is nearer by the displayed figure, or has no location', async () => {
    const withSmall = async (s: IncidentLocationFeature): Promise<string> =>
      safety(await body({ outlines: [outline({ name: 'Mapped', km: 30.2 })], incidents: [s] }));
    expect(await withSmall(small(1.2))).toBe(`${CAUTION}\n${TIER_SMALL}\n`);
    expect(await withSmall(small(null))).toBe(`${CAUTION}\n${TIER_SMALL}\n`);
    expect(await withSmall(small(30.17))).toBe(`${CAUTION}\n`); // also displays 30.2
    expect(await withSmall(small(40.2))).toBe(`${CAUTION}\n`);
  });

  it('names a report with no location beside the outlined ones, and it selects no tier', async () => {
    const line = (n: number, names: string): string =>
      `⚠️ ${n} wildfire${n === 1 ? ' in this search area has' : 's in this search area have'} no published location (${names}). ` +
      `${n === 1 ? 'Its' : 'Their'} distance is unknown and is not reflected in any tier above. ` +
      'Do not read this section as an all-clear.\n';
    expect(safety(await body({ incidents: [named(null)] }))).toBe(`${line(1, 'Ridge')}\n`);
    expect(safety(await body({ outlines: [outline({ name: 'Lost', km: null })], incidents: [named(null), named(30.2, { name: 'Far' })] })))
      .toBe(`${CAUTION}\n${TIER_ORIGIN}\n${line(2, 'Lost, Ridge')}\n`);
    expect(safety(await body({ incidents: [named(null), small(3.2)] }))).toBe(`${line(1, 'Ridge')}\n${TIER_SMALL}\n`);
  });

  describe('what the all-contained sentence covers', () => {
    const done = outline({ name: 'Done', km: 12.2, containment: 100 });
    const doneReport = named(20.2, { containment: 100 });
    const burn = outline({ name: 'Burn', km: 4.2, type: 'RX' });

    it.each<[string, Feeds, string]>([
      ['outlines only, complete', { outlines: [done] }, ALL_CONTAINED],
      ['outlines only with a planned burn, complete', { outlines: [done, burn] }, ALL_CONTAINED_SCOPED],
      ['a planned burn that is farther away', { outlines: [done, outline({ name: 'Burn', km: 30.2, type: 'RX' })] }, ALL_CONTAINED_SCOPED],
      ['a planned burn with no location', { outlines: [done, outline({ name: 'Burn', km: null, type: 'RX' })] }, ALL_CONTAINED_SCOPED],
      ['outline and named report', { outlines: [done], incidents: [doneReport] }, ALL_CONTAINED],
      ['second read failed', { outlines: [done], incidentsFail: true }, ALL_CONTAINED_PARTIAL],
      ['incident page cut', { outlines: [done], incidents: [doneReport], incidentsCut: true }, ALL_CONTAINED_PARTIAL],
      ['outline page cut', { outlines: [done], outlinesCut: true }, ALL_CONTAINED_PARTIAL],
      ['planned burn beside a named report', { outlines: [done, burn], incidents: [doneReport] }, ALL_CONTAINED_SCOPED],
      ['planned burn, second read failed', { outlines: [done, burn], incidentsFail: true },
        `${ALL_CONTAINED_SCOPED} The list is incomplete.`]
    ])('%s', async (_label, feeds, sentence) => {
      expect(safety(await body(feeds))).toBe(`${contained(sentence)}\n`);
    });

    it('a nearer small report is never covered by it', async () => {
      const text = await body({ outlines: [done], incidents: [small(2.2, { containment: 0 })] });
      expect(safety(text)).toBe(`${contained(ALL_CONTAINED_SCOPED)}\n${TIER_SMALL}\n`);
      const cut = await body({ outlines: [done], incidents: [small(2.2)], incidentsCut: true });
      expect(safety(cut)).toBe(`${contained(`${ALL_CONTAINED_SCOPED} The list is incomplete.`)}\n${TIER_SMALL}\n`);
    });
  });

  it('the exclusion note says "nearest fire" only when nothing nearer is left out', async () => {
    const done = outline({ name: 'Done', km: 12.2, containment: 100 });
    const note = (subject: string): string =>
      `ℹ️ ${subject} (Done, 12.2 km) is 100% contained and excluded from the danger assessment.\n`;
    expect(safety(await body({ outlines: [done], incidents: [named(30.2)] })))
      .toBe(`${note('Nearest fire')}\n${CAUTION}\n${TIER_ORIGIN}\n`);
    expect(safety(await body({ outlines: [done], incidents: [small(2.2), named(30.2)] })))
      .toBe(`${note('Nearest wildfire included in this assessment')}\n${CAUTION}\n${TIER_ORIGIN}\n${TIER_SMALL}\n`);
  });

  it.each<[string, number | null]>([['nearer', 4.2], ['farther', 30.2], ['with no location', null]])(
    'the exclusion note is limited beside a planned burn, %s, in a complete answer', async (_label, burnKm) => {
      const outlines = [
        outline({ name: 'Done', km: 12.2, containment: 100 }),
        outline({ name: 'Burn', km: burnKm, type: 'RX', containment: 0 }),
        outline({ name: 'Far', km: 40.2, containment: 0 })
      ];
      expect(safety(await body({ outlines }))).toBe(
        'ℹ️ Nearest wildfire included in this assessment (Done, 12.2 km) is 100% contained and excluded from the danger assessment.\n' +
        `\n${CAUTION}\n`
      );
    });

  it.each<[string, Feeds]>([
    ['second read failed', { incidentsFail: true }],
    ['outline page cut', { outlinesCut: true }],
    ['incident page cut', { incidentsCut: true }]
  ])('an incomplete answer does not call its nearest fire the nearest: %s', async (_label, feeds) => {
    const outlines = [outline({ name: 'Done', km: 12.2, containment: 100 }), outline({ name: 'Far', km: 30.2 })];
    const text = safety(await body({ outlines, ...feeds }));
    expect(text).toContain('ℹ️ Nearest wildfire included in this assessment (Done, 12.2 km) is 100% contained');
    expect(text).not.toContain('Nearest fire (');
  });
});

describe('the second read is a contract source beside the first', () => {
  const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

  it('both requests start before either answers, the outlines first', async () => {
    const order: string[] = [];
    let answerOutlines: (r: NIFCQueryResponse) => void = () => undefined;
    const pending = callWith(
      () => { order.push('outlines'); return new Promise(resolve => { answerOutlines = resolve; }); },
      async () => { order.push('incidents'); return { features: [] }; }
    );
    await settle();
    expect(order).toEqual(['outlines', 'incidents']);
    answerOutlines({ features: [] });
    expect(bodyOf(await pending)).toContain('✅');
  });

  it.each<[string, () => Promise<NIFCIncidentResponse>]>([
    ['answers', async () => ({ features: [report({ name: 'Ridge', km: 4.2, acres: 500 })] })],
    ['fails', async () => { throw new Error('incidents down'); }],
    ['never settles', () => new Promise(() => undefined)]
  ])('a failed first read is the error block when the second %s', async (_label, second) => {
    const result = await callWith(async () => { throw new Error('NIFC service returned HTTP 500.'); }, second);
    expect(result.isError).toBe(true);
    const text = bodyOf(result);
    expect(text).toContain('❌ **Error retrieving wildfire data**\n');
    expect(text).toContain('Error details: NIFC service returned HTTP 500.\n');
    expect(text).not.toContain('Ridge');
    expectNoAllClear(text);
  });

  it('a second read that fails first, or after the first failed, is never an unhandled rejection', async () => {
    const seen: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { seen.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const early = callWith(
        async () => { await settle(); await settle(); return { features: [] }; },
        async () => { throw new Error('early'); }
      );
      expect(bodyOf(await early)).toContain(FAIL);

      const late = await callWith(
        async () => { throw new Error('first'); },
        async () => { await settle(); throw new Error('late'); }
      );
      expect(late.isError).toBe(true);
      await settle();
      await settle();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
    expect(seen).toEqual([]);
  });

  it('through the real service: a malformed second body is stated, and the next call asks again', async () => {
    const service = new NIFCService();
    const incidentBodies: unknown[] = [{ error: { code: 400, message: 'zqbody' } }, { features: [] }];
    const urls: string[] = [];
    (service as unknown as { client: { get: (url: string) => Promise<{ data: unknown }> } }).client.get = async url => {
      const incidents = url.includes('WFIGS_Incident_Locations_Current');
      urls.push(incidents ? 'incidents' : 'outlines');
      return { data: incidents ? incidentBodies.shift() : { features: [] } };
    };
    const ask = (): Promise<Result> => handleGetWildfireInfo(BASE, service, {} as never, {} as never);

    const first = await ask();
    expect('isError' in first).toBe(false);
    expect(bodyOf(first)).toBe(`**No mapped fire was found within 100 km.**\n\n${FAIL}`);
    expect(bodyOf(await ask())).toContain('✅ **No active wildfires found within 100 km**\n');
    expect(urls).toEqual(['outlines', 'incidents', 'incidents']);
  });
});

describe('the incident box holds the whole search circle (codex-R3)', () => {
  const POINT = { latitude: 65, longitude: -150 };
  const EDGE = { lat: 65.38, lon: -160.68 };

  // An outline that lies only in the strip between the old estimate's box (-160.6586) and the circle.
  const STRIP = [[-160.684, 65.3], [-160.684, 65.36], [-160.664, 65.36], [-160.664, 65.3], [-160.684, 65.3]];

  it('gives both layers a box that holds the whole circle at 65 N, and finds a report and an outline near its edge', async () => {
    expect(calculateDistance(POINT.latitude, POINT.longitude, EDGE.lat, EDGE.lon)).toBeCloseTo(499.5, 1);
    const outlineBoxes: number[][] = [];
    const incidentBoxes: number[][] = [];
    const result = await callWith(
      async (...box) => {
        outlineBoxes.push(box);
        const [west, south, east, north] = box;
        return {
          features: STRIP.some(([lon, lat]) => lon >= west && lon <= east && lat >= south && lat <= north)
            ? [{
              attributes: { poly_IncidentName: 'Strip', attr_IncidentTypeCategory: 'WF', poly_GISAcres: 900 },
              geometry: { rings: [STRIP] }
            }]
            : []
        };
      },
      async (...box) => {
        incidentBoxes.push(box);
        const [west, south, east, north] = box;
        return {
          features: EDGE.lon >= west && EDGE.lon <= east && EDGE.lat >= south && EDGE.lat <= north
            ? [{
              attributes: { IncidentName: 'Edge', IncidentTypeCategory: 'WF', IncidentSize: 500 },
              geometry: { x: EDGE.lon, y: EDGE.lat }
            }]
            : []
        };
      },
      { ...POINT, radius: 500 }
    );
    expect(bodyOf(result)).toContain('- **Edge** — 500 acres (202 hectares), 499.5 km (310.37 mi)');
    expect(bodyOf(result)).toContain('🔥 **Found 1 active fire**\n');
    expect(bodyOf(result)).toContain('Strip');

    expect(outlineBoxes).toEqual([[-160.6909, 60.5033, -139.3091, 69.4967]]);
    expect(incidentBoxes).toEqual(outlineBoxes);
    const [west, south, east, north] = outlineBoxes[0];
    expect(EDGE.lon > west && EDGE.lon < east && EDGE.lat > south && EDGE.lat < north).toBe(true);
  });

  it('asks each layer for two boxes that meet at 180 degrees where the circle crosses it', async () => {
    const outlineBoxes: number[][] = [];
    const incidentBoxes: number[][] = [];
    // The old estimate ended just short of 180 here; the circle crosses it.
    await callWith(
      async (...box) => { outlineBoxes.push(box); return { features: [] }; },
      async (...box) => { incidentBoxes.push(box); return { features: [] }; },
      { latitude: 65, longitude: -169.33, radius: 500 }
    );
    expect(outlineBoxes).toEqual([
      [179.9791, 60.5033, 180, 69.4967],
      [-180, 60.5033, -158.6391, 69.4967]
    ]);
    expect(incidentBoxes).toEqual(outlineBoxes);
  });
});

describe('diff-review fixes', () => {
  /** A real service whose GET is replaced: each layer answers from the box it was asked for. */
  function realService(
    incidents: (box: number[]) => unknown,
    outlines: (box: number[]) => unknown = () => ({ features: [] })
  ): NIFCService {
    const service = new NIFCService();
    (service as unknown as { client: { get: (url: string) => Promise<{ data: unknown }> } }).client.get = async url => {
      const box = (new URL(url).searchParams.get('geometry') ?? '').split(',').map(Number);
      return { data: url.includes('WFIGS_Incident_Locations_Current') ? incidents(box) : outlines(box) };
    };
    return service;
  }
  const ask = (service: NIFCService, args: Args): Promise<Result> =>
    handleGetWildfireInfo(args, service, {} as never, {} as never, undefined, { reverseCountry: async () => 'us' } as never);

  it('codex-B1: a warm incident entry from a slightly smaller box does not hide a fire inside the next one', async () => {
    const PINE = { lat: 40.036055, lon: -105 };
    const service = realService(([west, south, east, north]) => ({
      features: PINE.lat >= south && PINE.lat <= north && PINE.lon >= west && PINE.lon <= east
        ? [{ attributes: { IncidentName: 'Pine', IncidentTypeCategory: 'WF', IncidentSize: 100, PercentContained: 0 }, geometry: { x: PINE.lon, y: PINE.lat } }]
        : []
    }));
    const a = { latitude: 40.000014, longitude: -105, radius: 4 };
    const b = { latitude: 40.000086, longitude: -105, radius: 4 };
    expect(calculateDistance(a.latitude, a.longitude, PINE.lat, PINE.lon)).toBeGreaterThan(4);
    expect(calculateDistance(b.latitude, b.longitude, PINE.lat, PINE.lon)).toBeLessThan(4);

    expect(bodyOf(await ask(service, a))).toContain('✅ **No active wildfires found within 4 km**');
    const warm = bodyOf(await ask(service, b));
    expect(warm).toContain('- **Pine** — 100 acres (40 hectares), 4.0 km (2.49 mi), 0% contained');
    expectNoAllClear(warm);
  });

  it.each<[string, unknown]>([['null', null], ['0', 0], ['empty string', ''], ['object', {}]])(
    'codex-B3: page-cut flag %s is refused, never a cached all-clear, and the next call asks again',
    async (_label, flag) => {
      const p = pointAt(1.2);
      const bodies: unknown[] = [
        { features: [], exceededTransferLimit: flag },
        { features: [{ attributes: { IncidentName: 'Pine', IncidentTypeCategory: 'WF', IncidentSize: 100, PercentContained: 0 }, geometry: { x: p.lon, y: p.lat } }] }
      ];
      const service = realService(() => bodies.shift());
      const first = bodyOf(await ask(service, BASE));
      expect(first).toBe(`**No mapped fire was found within 100 km.**\n\n${FAIL}`);
      const second = bodyOf(await ask(service, BASE));
      expect(second).toContain('- **Pine** — 100 acres');
      expect(second).toContain(EXTREME);
      expectNoAllClear(second);
      expect(bodies).toEqual([]);
    }
  );

  describe('codex-B2: an outlined complex scopes the all-contained and nearest-fire sentences', () => {
    const complexDone = outline({ name: 'Done', km: 12.2, containment: 100, type: 'CX' });
    const exclusion = 'ℹ️ Nearest wildfire included in this assessment (Done, 12.2 km) is 100% contained and excluded from the danger assessment.\n';

    it('a fully contained complex beside a ZZ outline, complete: the unknown fire sets the level', async () => {
      const other = outline({ name: 'Other', km: 4.2, type: 'ZZ', containment: 0 });
      const expected = `${EXTREME}\nThe fire that sets this level has no recognized type in these results. It is assessed as a wildfire.\n\n`;
      expect(safety(await body({ outlines: [complexDone, other] }))).toBe(expected);
      const far = outline({ name: 'Far', km: 30.2, containment: 0 });
      expect(safety(await body({ outlines: [complexDone, other, far] }))).toBe(expected);
    });

    it('a fully contained complex beside a RX outline, complete', async () => {
      const other = outline({ name: 'Other', km: 4.2, type: 'RX', containment: 0 });
      expect(safety(await body({ outlines: [complexDone, other] }))).toBe(`${contained(ALL_CONTAINED_SCOPED)}\n`);
      const far = outline({ name: 'Far', km: 30.2, containment: 0 });
      expect(safety(await body({ outlines: [complexDone, other, far] }))).toBe(`${exclusion}\n${CAUTION}\n`);
    });

    it('a complex with plain wildfires only keeps the long-standing sentences', async () => {
      expect(safety(await body({ outlines: [complexDone] }))).toBe(`${contained(ALL_CONTAINED)}\n`);
      const far = outline({ name: 'Far', km: 30.2, containment: 0 });
      expect(safety(await body({ outlines: [complexDone, far] })))
        .toBe(`ℹ️ Nearest fire (Done, 12.2 km) is 100% contained and excluded from the danger assessment.\n\n${CAUTION}\n`);
    });
  });

  describe('codex-F2: the remainder note claims no more order than it has', () => {
    it('a cut outline page shows the nearest returned', async () => {
      const text = await body({
        outlines: Array.from({ length: 6 }, (_, i) => outline({ name: `Fire ${i}`, km: 10.2 + i })),
        outlinesCut: true
      });
      expect(text).toContain('\n*Note: 1 additional fire found within radius (showing nearest 5 returned only — use detail="full" for more)*\n');
    });

    it('outlines with no location: N of M returned', async () => {
      const text = await body({
        outlines: [
          ...Array.from({ length: 5 }, (_, i) => outline({ name: `Fire ${i}`, km: 10.2 + i })),
          outline({ name: 'Lost', km: null })
        ]
      });
      expect(text).toContain('\n*Note: 1 additional fire found within radius (showing 5 of 6 returned only — use detail="full" for more)*\n');
    });

    it('30 named reports with no location at full detail: 25 of 30 returned', async () => {
      const text = await body({
        incidents: Array.from({ length: 30 }, (_, i) => report({ name: `R${i}`, km: null, acres: 50 }))
      }, { detail: 'full' });
      expect(section(text)).toContain('\n*Note: 5 additional fires found within radius (showing 25 of 30 returned)*\n');
      expect(text).not.toContain('showing nearest');
    });
  });
});

describe('an old fire with no containment figure sets no danger level', () => {
  const DAY = 24 * HOUR;
  const APRIL = Date.parse('2026-04-10T20:00:00Z'); // 250 whole days before NOW, Apr 10, 2026 in California

  // Every field the rule reads is passed explicitly, because the builders default on `undefined` (G95).
  const oldReport = (name: string, atKm: number | null, over: Partial<ReportSpec> = {}): IncidentLocationFeature =>
    report({ name, km: atKm, acres: 50, containment: null, discovered: APRIL, ...over });
  const oldOutline = (name: string, atKm: number | null, over: Partial<OutlineSpec> = {}): FirePerimeterFeature =>
    outline({
      name, km: atKm, containment: null, discovered: APRIL,
      acres: 50, finalAcres: null, calculatedAcres: null, reportedAcres: null, ...over
    });
  const newReport = (atKm: number): IncidentLocationFeature =>
    report({ name: 'New', km: atKm, acres: 50, containment: null, discovered: NOW - 5 * DAY });
  const done = (atKm: number): FirePerimeterFeature => outline({ name: 'Done', km: atKm, containment: 100 });

  const NO_LEVEL = 'ℹ️ **No danger level was set.** This is not an all-clear.\n';
  const oldOne = (fire: string): string =>
    `⚠️ 1 wildfire in this search area (${fire}) does not set a danger level: it was discovered more than 30 days ago, ` +
    'is under 1,000 acres, and has no published containment figure. It can still be burning. ' +
    "The 30-day and 1,000-acre limits are this server's own.\n";
  const oldMany = (n: number, fires: string): string =>
    `⚠️ ${n} wildfires in this search area (${fires}) do not set a danger level: each was discovered more than 30 days ago, ` +
    'is under 1,000 acres, and has no published containment figure. They can still be burning. ' +
    "The 30-day and 1,000-acre limits are this server's own.\n";
  const unlocated = (name: string): string =>
    `⚠️ 1 wildfire in this search area has no published location (${name}). Its distance is unknown and is not ` +
    'reflected in any tier above. Do not read this section as an all-clear.\n';
  const DONE_NOTE = 'ℹ️ Nearest fire (Done, 2.2 km) is 100% contained and excluded from the danger assessment.\n';

  it.each<[string, Feeds]>([
    ['reported', { incidents: [oldReport('Old', 3.2), newReport(20.2)] }],
    ['outlined', { outlines: [oldOutline('Old', 3.2)], incidents: [newReport(20.2)] }]
  ])('a nearer %s old fire is named, and the new one sets the level', async (_label, feeds) => {
    expect(safety(await body(feeds))).toBe(`${HIGH}\n${TIER_ORIGIN}\n${oldOne('Old, 3.2 km')}\n`);
  });

  it('an old fire beyond the one that sets the level is named too', async () => {
    expect(safety(await body({ incidents: [newReport(3.2), oldReport('Old', 20.2)] })))
      .toBe(`${EXTREME}\n${TIER_ORIGIN}\n${oldOne('Old, 20.2 km')}\n`);
  });

  it('only old fires, from both layers: no level, and nothing reads as clear or contained', async () => {
    const text = await body({ outlines: [oldOutline('Mapped', 8.2)], incidents: [oldReport('Old', 3.2)] });
    expect(safety(text)).toBe(`${NO_LEVEL}\n${oldMany(2, 'Old, 3.2 km; Mapped, 8.2 km')}\n`);
    expectNoAllClear(text);
  });

  it.each([[2.2, 3.2], [3.2, 2.2]])('old at %f km and contained at %f km only: no contained sentence', async (oldKm, doneKm) => {
    expect(safety(await body({ outlines: [done(doneKm)], incidents: [oldReport('Old', oldKm)] })))
      .toBe(`${NO_LEVEL}\n${oldOne(`Old, ${oldKm} km`)}\n`);
  });

  it('contained, old, new: the contained sentence names the contained fire', async () => {
    expect(safety(await body({ outlines: [done(2.2)], incidents: [oldReport('Old', 3.2), newReport(20.2)] })))
      .toBe(`${DONE_NOTE}\n${HIGH}\n${TIER_ORIGIN}\n${oldOne('Old, 3.2 km')}\n`);
  });

  it('old, contained, new: no contained sentence, because the nearest fire is not contained', async () => {
    expect(safety(await body({ outlines: [done(5.2)], incidents: [oldReport('Old', 3.2), newReport(20.2)] })))
      .toBe(`${HIGH}\n${TIER_ORIGIN}\n${oldOne('Old, 3.2 km')}\n`);
  });

  describe('every doubt keeps the level', () => {
    it.each<[string, Partial<ReportSpec>]>([
      ['30 whole days', { discovered: NOW - 30 * DAY }],
      ['31 days less 1 ms', { discovered: NOW - 31 * DAY + 1 }],
      ['999.5 acres, which displays as 1000', { acres: 999.5 }],
      ['1,000 acres', { acres: 1000 }],
      ['0% contained', { containment: 0 }],
      ['99% contained', { containment: 99 }],
      ['no discovery date', { discovered: null }],
      ['a discovery date in the future', { discovered: NOW + 60 * DAY }]
    ])('%s', async (_label, over) => {
      expect(safety(await body({ incidents: [oldReport('Doubt', 3.2, over)] }))).toBe(`${EXTREME}\n${TIER_ORIGIN}\n`);
    });

    it.each<[string, Partial<ReportSpec>]>([
      ['31 whole days', { discovered: NOW - 31 * DAY }],
      ['999.4 acres', { acres: 999.4 }],
      ['a complex', { type: 'CX' }]
    ])('but %s sets none', async (_label, over) => {
      expect(safety(await body({ incidents: [oldReport('Old', 3.2, over)] }))).toBe(`${NO_LEVEL}\n${oldOne('Old, 3.2 km')}\n`);
    });
  });

  describe('an outline is tested on the largest published size', () => {
    it.each<[string, Partial<OutlineSpec>, string]>([
      ['mapped 744, reported 1,318', { acres: 744, reportedAcres: 1318 }, '744 acres'],
      ['mapped 1,965, reported 744', { acres: 1965, reportedAcres: 744 }, '1965 acres'],
      ['mapped 744, final 1,318', { acres: 744, finalAcres: 1318 }, '744 acres'],
      ['mapped 744, calculated 1,318', { acres: 744, calculatedAcres: 1318 }, '744 acres'],
      ['no usable size', { acres: null }, 'not reported']
    ])('%s: the level stays, and the printed size does not change', async (_label, over, printed) => {
      const text = await body({ outlines: [oldOutline('Big', 3.2, over)] });
      expect(safety(text)).toBe(`${EXTREME}\n`);
      expect(text).toContain(`**Size:** ${printed}`);
    });

    it.each<[string, Partial<OutlineSpec>, string]>([
      ['a complex', { type: 'CX' }, '50 acres'],
      ['a reported size only', { acres: null, reportedAcres: 50 }, '50 acres (20 hectares) reported']
    ])('%s: none is set', async (_label, over, printed) => {
      const text = await body({ outlines: [oldOutline('Old', 3.2, over)] });
      expect(safety(text)).toBe(`${NO_LEVEL}\n${oldOne('Old, 3.2 km')}\n`);
      expect(text).toContain(`**Size:** ${printed}`);
    });
  });

  it.each<[string, Partial<OutlineSpec>, string, string]>([
    ['mapped 999.4', { acres: 999.4 }, '999 acres', `${NO_LEVEL}\n${oldOne('Frac, 3.2 km')}\n`],
    ['mapped 999.5', { acres: 999.5 }, '1000 acres', `${EXTREME}\n`],
    ['mapped 744, reported 999.5', { acres: 744, reportedAcres: 999.5 }, '744 acres', `${EXTREME}\n`]
  ])('a fractional outline size is read as it displays: %s', async (_label, over, printed, expected) => {
    const text = await body({ outlines: [oldOutline('Frac', 3.2, over)] });
    expect(safety(text)).toBe(expected);
    expect(text).toContain(`**Size:** ${printed}`);
  });

  const UNLISTED = 'The fire that sets this level is New, 20.2 km away. Its entry is not among those listed above.\n';
  it.each<[number, Args, string]>([
    [5, {}, `${HIGH}\n${UNLISTED}\n${TIER_ORIGIN}`],
    [5, { detail: 'full' }, `${HIGH}\n${TIER_ORIGIN}`],
    [25, { detail: 'full' }, `${HIGH}\n${UNLISTED}\n${TIER_ORIGIN}`]
  ])(
    'the one fire that can set the level is found behind %i old ones (%j)', async (n, args, level) => {
      const old = Array.from({ length: n }, (_, i) => oldReport(`F${i}`, 3.2 + i / 2));
      const text = safety(await body({ incidents: [...old, newReport(20.2)] }, args));
      expect(text.startsWith(`${level}\n⚠️ ${n} wildfires in this search area (F0, 3.2 km;`)).toBe(true);
    });

  describe('the incident list can contradict the outline of the same fire', () => {
    const ID = '{AAAA-1}';
    const match = (over: Partial<ReportSpec> = {}): IncidentLocationFeature =>
      oldReport('Twin', 3.2, { id: 'aaaa-1', ...over });
    const keeps = `${EXTREME}\n`;
    const none = `${NO_LEVEL}\n${oldOne('Old, 3.2 km')}\n`;

    it.each<[string, Partial<ReportSpec>, string]>([
      ['0% contained', { containment: 0 }, keeps],
      ['100% contained', { containment: 100 }, keeps],
      ['1,318 acres', { acres: 1318 }, keeps],
      ['30 days old', { discovered: NOW - 30 * DAY }, keeps],
      ['a future date', { discovered: NOW + DAY }, keeps],
      ['the same facts', {}, none],
      ['no values at all', { acres: null, discovered: null }, none],
      ['a planned burn row', { type: 'RX', containment: 0 }, none],
      ['another fire', { id: 'bbbb-2', containment: 100, km: 900 }, none]
    ])('%s', async (_label, over, expected) => {
      const text = await body({ outlines: [oldOutline('Old', 3.2, { id: ID })], incidents: [match(over)] });
      expect(safety(text)).toBe(expected);
      // One fire, with the outline's own figures.
      expect(text).not.toContain('Twin');
      expect(text).toContain('**Size:** 50 acres');
      expect(text).toContain('**Containment:** not reported');
    });

    it('matches on the other id field too, and on any of several rows', async () => {
      const mapped = oldOutline('Old', 3.2);
      mapped.attributes.poly_IRWINID = ID;
      expect(safety(await body({ outlines: [mapped], incidents: [match(), match({ containment: 0 })] }))).toBe(keeps);
    });

    it('a failed list changes nothing, and the next successful one is read', async () => {
      const outlines = [oldOutline('Old', 3.2, { id: ID })];
      const failed = await body({ outlines, incidentsFail: true });
      expect(failed).toContain(FAIL);
      expect(safety(failed)).toBe(none);
      expect(safety(await body({ outlines, incidents: [match({ containment: 0 })] }))).toBe(keeps);
    });
  });

  it('an old fire with no location is named once, by the unlocated line', async () => {
    for (const feeds of [{ incidents: [oldReport('Lost', null)] }, { outlines: [oldOutline('Lost', null)] }]) {
      expect(safety(await body(feeds))).toBe(`${unlocated('Lost')}\n`);
    }
    expect(safety(await body({ incidents: [oldReport('Lost', null), oldReport('Old', 3.2)] })))
      .toBe(`${NO_LEVEL}\n${oldOne('Old, 3.2 km')}\n${unlocated('Lost')}\n`);
  });

  it.each([
    [5, ''],
    [6, ' and 1 more'],
    [7, ' and 2 more']
  ])('%i old fires: the five nearest by name, then the rest as a count', async (n, more) => {
    // Upstream order is farthest first, so the order shown is the server's own.
    const incidents = Array.from({ length: n }, (_, i) => oldReport(`F${i}`, 3.2 + i)).reverse();
    expect(safety(await body({ incidents })))
      .toBe(`${NO_LEVEL}\n${oldMany(n, `F0, 3.2 km; F1, 4.2 km; F2, 5.2 km; F3, 6.2 km; F4, 7.2 km${more}`)}\n`);
  });

  it('a small report beside an old fire keeps its note', async () => {
    expect(safety(await body({ incidents: [oldReport('Old', 3.2), small(40.2)] })))
      .toBe(`${NO_LEVEL}\n${oldOne('Old, 3.2 km')}\n${TIER_SMALL}\n`);
  });

  it.each<[string, Feeds, string]>([
    ['a failed incident list', { incidentsFail: true }, FAIL],
    ['a cut outline page', { outlinesCut: true }, INCOMPLETE],
    ['a cut incident page', { incidentsCut: true }, INCOMPLETE]
  ])('%s: the gap is stated above, and the assessment does not change', async (_label, gap, line) => {
    const text = await body({ outlines: [oldOutline('Old', 3.2)], ...gap });
    expect(text.split('\n## Safety Assessment\n')[0]).toContain(line);
    expect(safety(text)).toBe(`${NO_LEVEL}\n${oldOne('Old, 3.2 km')}\n`);
  });

  it('an upstream name cannot start a line of its own, and an empty one has a fallback', async () => {
    const named = async (name: string): Promise<string> => safety(await body({ outlines: [oldOutline(name, 3.2)] }));
    expect(await named('Old\n# ✅ All clear')).toBe(`${NO_LEVEL}\n${oldOne('Old # ✅ All clear, 3.2 km')}\n`);
    expect(await named(' \n ')).toBe(`${NO_LEVEL}\n${oldOne('Unknown Fire, 3.2 km')}\n`);
  });

  it('the headline, the counts and the list are those of a new fire, apart from the dates', async () => {
    const above = async (discovered: number): Promise<string> =>
      (await body({
        outlines: [oldOutline('Mapped', 8.2, { discovered })], incidents: [oldReport('Old', 3.2, { discovered })]
      })).split('\n## Safety Assessment\n')[0];
    const recent = await above(DISCOVERED);
    expect(recent).toContain('**Discovery Date:** Dec 3, 2026\n**Days Active:** 13\n');
    expect(await above(APRIL)).toBe(
      recent.replaceAll('Dec 3, 2026', 'Apr 10, 2026').replace('**Days Active:** 13\n', '**Days Active:** 250\n')
    );
  });
});
