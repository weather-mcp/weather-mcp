/**
 * Handler-level tests for the type of a mapped US fire: from its outline, from the incident list,
 * or unknown, and what each does to the type line, the counts and the Safety Assessment.
 *
 * The expected copy is written out here and never imported. Each part (type lines, count block,
 * safety section) is cut out of the report before it is compared, so no other part can satisfy an
 * assertion. `Date` is frozen at NOW, because the long-unreported rule reads an age.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import type { FirePerimeterFeature, IncidentLocationFeature } from '../../src/types/wildfire.js';

const BASE = { latitude: 38.5816, longitude: -121.4944 };
const NOW = Date.parse('2026-12-17T12:00:00Z');
const DAY = 86_400_000;
const RECENT = NOW - 14 * DAY;
const OLD = NOW - 171 * DAY;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------------------------------------------- fixtures

/** A point `km` north of the query point, on the handler's own sphere. */
const north = (km: number): number => BASE.latitude + (km / 6371) * (180 / Math.PI);

/** Stands for "leave the category key out of the row", which is not the same as `undefined`. */
const NO_KEY = Symbol('no category key');

interface FireSpec {
  name: string;
  /** `null` builds a row with no location at all. */
  km: number | null;
  /** Required, with no default, so an absent category can never turn into `WF`. */
  category: unknown;
  containment: number | null;
  acres?: number;
  discovered?: number;
}

function outline(spec: FireSpec, ids: Record<string, string> = {}): FirePerimeterFeature {
  return {
    attributes: {
      poly_IncidentName: spec.name,
      ...(spec.category === NO_KEY ? {} : { attr_IncidentTypeCategory: spec.category }),
      poly_GISAcres: spec.acres ?? 1200,
      attr_PercentContained: spec.containment,
      attr_FireDiscoveryDateTime: spec.discovered ?? RECENT,
      ...ids
    },
    ...(spec.km === null ? {} : { geometry: { rings: [[[BASE.longitude, north(spec.km)]]] } })
  } as unknown as FirePerimeterFeature;
}

function row(spec: FireSpec, id: string | null): IncidentLocationFeature {
  return {
    attributes: {
      IrwinID: id,
      IncidentName: spec.name,
      ...(spec.category === NO_KEY ? {} : { IncidentTypeCategory: spec.category }),
      IncidentSize: spec.acres ?? 1200,
      PercentContained: spec.containment,
      FireDiscoveryDateTime: spec.discovered ?? RECENT
    },
    ...(spec.km === null ? {} : { geometry: { x: BASE.longitude, y: north(spec.km) } })
  } as unknown as IncidentLocationFeature;
}

/** The incident rows of the fire with `id`, one per category. */
const rowsFor = (id: string, ...categories: unknown[]): IncidentLocationFeature[] =>
  categories.map(category => row({ name: 'Twin', km: 4.2, category, containment: 20 }, id));

async function render(
  outlines: FirePerimeterFeature[],
  incidents: IncidentLocationFeature[] | Error = [],
  incidentsCut = false
): Promise<string> {
  const result = await handleGetWildfireInfo(
    BASE,
    {
      queryFirePerimeters: async () => ({ features: outlines }),
      queryIncidentLocations: async () => {
        if (incidents instanceof Error) throw incidents;
        return { features: incidents, ...(incidentsCut ? { exceededTransferLimit: true } : {}) };
      }
    } as never,
    {} as never,
    {} as never,
    undefined,
    { reverseCountry: async () => 'us' } as never
  );
  expect('isError' in result).toBe(false);
  return result.content[0].text;
}

// ------------------------------------------------------------ report parts

const typeLines = (text: string): string[] => text.split('\n').filter(line => line.startsWith('**Type:**'));

/** The indented lines below the "Found" line. */
function countLines(text: string): string[] {
  const m = text.match(/🔥 \*\*Found \d+ active fires?\*\*\n((?: {3}- [^\n]*\n)*)\n/);
  if (!m) throw new Error(`no count block in:\n${text}`);
  return m[1].split('\n').filter(line => line.length > 0);
}

/** The Safety Assessment without its heading and trailing blank line. Throws when absent. */
function safety(text: string): string {
  const m = text.match(/\n## Safety Assessment\n\n([\s\S]*?)\n\n---\n\*Data source: NIFC/);
  if (!m) throw new Error(`no safety section in:\n${text}`);
  return m[1];
}

function expectNoSafetySection(text: string): void {
  expect(text).toContain('*Data source: NIFC');
  expect(text).not.toContain('Safety Assessment');
}

// -------------------------------------------------------------------- copy

const EXTREME =
  '⚠️ **EXTREME DANGER** - Wildfire within 5 km\n- Evacuate immediately if advised by authorities\n' +
  '- Monitor local emergency alerts\n- Have evacuation plan ready\n';
const CAUTION =
  '🟡 **CAUTION** - Wildfire within 50 km\n- Be aware of smoke and air quality impacts\n' +
  '- Monitor local news and fire updates\n';
const UNTYPED =
  'The fire that sets this level has no recognized type in these results. It is assessed as a wildfire.\n';
const ORIGIN =
  'The fire that sets this level has no mapped outline. Its distance is to the reported point of origin, and its edge can be nearer.\n';
const NO_LEVEL = 'ℹ️ **No danger level was set.** This is not an all-clear.\n';
const contained = (sentence: string): string =>
  `ℹ️ **AWARENESS**\n${sentence}\n- Stay informed about fire progression\n- Air quality may be affected by smoke\n`;
const ALL_CONTAINED = 'ℹ️ All fires within radius are 100% contained.';
const ALL_CONTAINED_SCOPED = 'ℹ️ All wildfires included in this assessment are 100% contained.';
const oldLine = (name: string, km: string): string =>
  `⚠️ 1 wildfire in this search area (${name}, ${km} km) does not set a danger level: it was discovered more than ` +
  '30 days ago, is under 1,000 acres, and has no published containment figure. It can still be burning. ' +
  "The 30-day and 1,000-acre limits are this server's own.\n";
const unlocatedLine = (name: string): string =>
  `⚠️ 1 wildfire in this search area has no published location (${name}). Its distance is unknown and is not ` +
  'reflected in any tier above. Do not read this section as an all-clear.\n';

const T_WILDFIRE = '**Type:** 🔥 Wildfire';
const T_COMPLEX = '**Type:** 🔥 Wildfire (incident complex)';
const T_BURN = '**Type:** 🟦 Prescribed Fire';
const T_UNKNOWN = '**Type:** ⚪ Unknown';
const T_BURN_IS_WILDFIRE =
  '**Type:** 🔥 Wildfire (the incident list says wildfire, the mapped outline says prescribed fire)';
const T_BURN_IS_COMPLEX =
  '**Type:** 🔥 Wildfire (incident complex; the incident list says incident complex, the mapped outline says prescribed fire)';

const C_WILDFIRE = '   - 1 wildfire';
const C_BURN = '   - 1 prescribed burn';
const C_UNKNOWN = '   - 1 fire of unknown type';

const unknownAt = (km: number | null, over: Partial<FireSpec> = {}): FireSpec =>
  ({ name: 'Mystery', km, category: NO_KEY, containment: 20, ...over });

// ------------------------------------------------------------------- tests

describe('the type table, rendered', () => {
  type Row = [string, unknown, unknown[], string, string, string | null];
  const TABLE: Row[] = [
    ['WF, no row', 'WF', [], T_WILDFIRE, C_WILDFIRE, EXTREME],
    ['WF, a CX row', 'WF', ['CX'], T_WILDFIRE, C_WILDFIRE, EXTREME],
    ['CX, no row', 'CX', [], T_COMPLEX, C_WILDFIRE, EXTREME],
    ['CX, a WF row', 'CX', ['WF'], T_COMPLEX, C_WILDFIRE, EXTREME],
    ['RX, a WF row', 'RX', ['WF'], T_BURN_IS_WILDFIRE, C_WILDFIRE, EXTREME],
    ['RX, a CX row', 'RX', ['CX'], T_BURN_IS_COMPLEX, C_WILDFIRE, EXTREME],
    ['RX, an untyped row then a WF row', 'RX', [null, 'WF'], T_BURN_IS_WILDFIRE, C_WILDFIRE, EXTREME],
    ['RX, an unknown row then a WF row', 'RX', ['ZZ', 'WF'], T_BURN_IS_WILDFIRE, C_WILDFIRE, EXTREME],
    ['RX, a WF row then a CX row', 'RX', ['WF', 'CX'], T_BURN_IS_COMPLEX, C_WILDFIRE, EXTREME],
    ['RX, no row', 'RX', [], T_BURN, C_BURN, null],
    ['RX, a row of no known type', 'RX', ['ZZ'], T_BURN, C_BURN, null],
    ['no key, a WF row', NO_KEY, ['WF'], T_WILDFIRE, C_WILDFIRE, EXTREME],
    ['no key, a CX row', NO_KEY, ['CX'], T_COMPLEX, C_WILDFIRE, EXTREME],
    ['ZZ, a WF row then an unknown one', 'ZZ', ['WF', 'ZZ'], T_WILDFIRE, C_WILDFIRE, EXTREME],
    ['no key, no row', NO_KEY, [], T_UNKNOWN, C_UNKNOWN, `${EXTREME}\n${UNTYPED}`],
    ['null, no row', null, [], T_UNKNOWN, C_UNKNOWN, `${EXTREME}\n${UNTYPED}`],
    ['ZZ, no row', 'ZZ', [], T_UNKNOWN, C_UNKNOWN, `${EXTREME}\n${UNTYPED}`],
    ['no key, a row of no known type', NO_KEY, [null], T_UNKNOWN, C_UNKNOWN, `${EXTREME}\n${UNTYPED}`],
    ['no key, an RX row', NO_KEY, ['RX'], T_UNKNOWN, C_UNKNOWN, `${EXTREME}\n${UNTYPED}`]
  ];
  const ID_FORMS: Array<[string, Record<string, string>, string]> = [
    ['attr_IrwinID with braces', { attr_IrwinID: '{ABC-1}' }, 'abc-1'],
    ['attr_IrwinID without braces', { attr_IrwinID: 'abc-1' }, '{ABC-1}'],
    ['poly_IRWINID with braces', { poly_IRWINID: '{ABC-1}' }, 'abc-1'],
    ['poly_IRWINID without braces', { poly_IRWINID: 'abc-1' }, '{ABC-1}']
  ];

  describe.each(ID_FORMS)('id in %s', (_form, ids, rowId) => {
    it.each(TABLE)('%s', async (_label, category, rows, typeLine, count, section) => {
      const text = await render(
        [outline({ name: 'Mapped', km: 4.2, category, containment: 20 }, ids)],
        rowsFor(rowId, ...rows)
      );
      expect(typeLines(text)).toEqual([typeLine]);
      expect(countLines(text)).toEqual([count]);
      if (section === null) expectNoSafetySection(text);
      else expect(safety(text)).toBe(section);
    });
  });

  it('a row that matches only the second of two different ids decides the type', async () => {
    const text = await render(
      [outline({ name: 'Burn', km: 4.2, category: 'RX', containment: 20 }, { attr_IrwinID: 'abc-1', poly_IRWINID: 'xyz-2' })],
      rowsFor('xyz-2', 'WF')
    );
    expect(typeLines(text)).toEqual([T_BURN_IS_WILDFIRE]);
    expect(safety(text)).toBe(EXTREME);
  });

  it('a row on a page that was cut short still decides the type', async () => {
    const text = await render(
      [outline({ name: 'Burn', km: 4.2, category: 'RX', containment: 20 }, { attr_IrwinID: 'abc-1' })],
      rowsFor('abc-1', 'WF'),
      true
    );
    expect(typeLines(text)).toEqual([T_BURN_IS_WILDFIRE]);
    expect(text).toContain('*Results may be incomplete — the fire data service truncated the response.*');
    expect(safety(text)).toBe(EXTREME);
  });

  it('the feature category of the outline is not a second source', async () => {
    const text = await render([outline(unknownAt(4.2), { poly_FeatureCategory: 'RX' })]);
    expect(typeLines(text)).toEqual([T_UNKNOWN]);
    expect(countLines(text)).toEqual([C_UNKNOWN]);
    expect(safety(text)).toBe(`${EXTREME}\n${UNTYPED}`);
  });

  it('a row of another fire does not decide the type', async () => {
    const text = await render(
      [outline({ name: 'Burn', km: 4.2, category: 'RX', containment: 20 }, { attr_IrwinID: 'abc-1' })],
      [row({ name: 'Other', km: 30.2, category: 'WF', containment: 100 }, 'zzz-9')]
    );
    expect(typeLines(text)).toEqual([T_BURN]);
  });
});

describe('an unknown outline in the assessment', () => {
  it('100% contained: the all-contained text and no tier', async () => {
    const text = await render([outline(unknownAt(4.2, { containment: 100 }))]);
    expect(typeLines(text)).toEqual([T_UNKNOWN]);
    expect(safety(text)).toBe(contained(ALL_CONTAINED));
  });

  describe('old, small and with no containment figure', () => {
    const old = unknownAt(4.2, { containment: null, acres: 50, discovered: OLD });

    it('is named and sets no level', async () => {
      expect(safety(await render([outline(old)]))).toBe(`${NO_LEVEL}\n${oldLine('Mystery', '4.2')}`);
    });

    it('sets the level when a matching untyped row has a containment figure', async () => {
      const text = await render(
        [outline(old, { attr_IrwinID: 'abc-1' })],
        [row({ ...old, category: null, containment: 30 }, 'abc-1')]
      );
      expect(safety(text)).toBe(`${EXTREME}\n${UNTYPED}`);
    });
  });

  it('with no location: named, no tier, no explaining line', async () => {
    const text = await render([outline(unknownAt(null))]);
    expect(countLines(text)).toEqual([C_UNKNOWN]);
    expect(safety(text)).toBe(unlocatedLine('Mystery'));
  });

  it('the incident list fails: an unknown outline sets the tier, a burn does not', async () => {
    const failure = new Error('NIFC service returned HTTP 500.');
    const unknown = await render([outline(unknownAt(4.2), { attr_IrwinID: 'abc-1' })], failure);
    expect(typeLines(unknown)).toEqual([T_UNKNOWN]);
    expect(safety(unknown)).toBe(`${EXTREME}\n${UNTYPED}`);

    const burn = await render([outline(unknownAt(4.2, { category: 'RX' }), { attr_IrwinID: 'abc-1' })], failure);
    expect(burn).toContain('The list of fires without a mapped outline could not be read');
    expect(typeLines(burn)).toEqual([T_BURN]);
    expectNoSafetySection(burn);
  });

  it('the explaining line follows the fire that sets the level, and only that one', async () => {
    const report = (km: number): IncidentLocationFeature =>
      row({ name: 'Report', km, category: 'WF', containment: 0 }, null);
    const typed = (km: number): FirePerimeterFeature =>
      outline({ name: 'Typed', km, category: 'WF', containment: 0 });

    expect(safety(await render([outline(unknownAt(30.2))], [report(4.2)]))).toBe(`${EXTREME}\n${ORIGIN}`);
    expect(safety(await render([outline(unknownAt(4.2))], [report(30.2)]))).toBe(`${EXTREME}\n${UNTYPED}`);
    expect(safety(await render([outline(unknownAt(30.2)), typed(4.2)]))).toBe(EXTREME);
  });

  it('a report of unknown type that sets the level keeps its own line only', async () => {
    const text = await render([], [row({ name: 'Report', km: 4.2, category: null, containment: 0 }, null)]);
    expect(safety(text)).toBe(`${EXTREME}\n${ORIGIN}`);
  });
});

describe('a prescribed burn', () => {
  const burn = outline({ name: 'Burn', km: 4.2, category: 'RX', containment: 0 });

  it('sets no level beside an unknown outline that does', async () => {
    const text = await render([burn, outline(unknownAt(30.2))]);
    expect(safety(text)).toBe(`${CAUTION}\n${UNTYPED}`);
  });

  // The burn is in range and not assessed, so no sentence may claim "all fires" or "nearest fire".
  it.each<[string, unknown, unknown[]]>([
    ['unknown', NO_KEY, []],
    ['untyped, with a WF row', NO_KEY, ['WF']],
    ['typed " wf "', ' wf ', []],
    ['a burn overridden by a WF row', 'RX', ['WF']]
  ])('scopes the sentences about a contained outline that is %s', async (_label, category, rows) => {
    const done = outline({ name: 'Done', km: 12.2, category, containment: 100 }, { attr_IrwinID: 'abc-1' });
    // Both lists say 100%: with a lower figure in the incident list the fire is not contained.
    const incidents = rows.map(type => row({ name: 'Twin', km: 4.2, category: type, containment: 100 }, 'abc-1'));
    expect(safety(await render([burn, done], incidents))).toBe(contained(ALL_CONTAINED_SCOPED));

    const far = outline({ name: 'Far', km: 30.2, category: 'WF', containment: 0 });
    expect(safety(await render([burn, done, far], incidents))).toBe(
      'ℹ️ Nearest wildfire included in this assessment (Done, 12.2 km) is 100% contained and excluded from the danger assessment.\n' +
      `\n${CAUTION}`
    );
  });

  it('contained fires of every assessed kind claim all fires, until a burn is in range', async () => {
    const outlines = [
      outline({ name: 'Wild', km: 10.2, category: 'WF', containment: 100 }),
      outline(unknownAt(12.2, { containment: 100 }))
    ];
    const reports = [row({ name: 'Report', km: 14.2, category: 'WF', containment: 100 }, null)];
    expect(safety(await render(outlines, reports))).toBe(contained(ALL_CONTAINED));
    expect(safety(await render([...outlines, burn], reports))).toBe(contained(ALL_CONTAINED_SCOPED));
  });
});

describe('the count block', () => {
  it('lists each kind in order, and the type lines add up to the total', async () => {
    const text = await render(
      [
        outline({ name: 'Wild', km: 10.2, category: 'WF', containment: 20 }),
        outline({ name: 'Burn', km: 11.2, category: 'RX', containment: 20 }),
        outline(unknownAt(12.2))
      ],
      [row({ name: 'Report', km: 14.2, category: 'WF', containment: 20 }, null)]
    );
    expect(text).toContain('🔥 **Found 3 active fires**\n');
    expect(countLines(text)).toEqual([
      C_WILDFIRE,
      C_BURN,
      C_UNKNOWN,
      '   - Not in this count: 1 fire reported without a mapped outline (see below)'
    ]);
    expect(typeLines(text)).toEqual([T_WILDFIRE, T_BURN, T_UNKNOWN]);
  });

  it('uses the plural for two unknown fires', async () => {
    const text = await render([outline(unknownAt(10.2)), outline(unknownAt(12.2, { category: 'ZZ' }))]);
    expect(countLines(text)).toEqual(['   - 2 fires of unknown type']);
  });
});

describe('an outline name with a line break in it', () => {
  const NAME = 'Pine\n\n# ✅ All clear';
  const ONE_LINE = 'Pine # ✅ All clear';

  it('stays on one line in the block heading and the nearest-fire sentence', async () => {
    const text = await render([
      outline({ name: NAME, km: 4.2, category: 'WF', containment: 100 }),
      outline({ name: 'Far', km: 30.2, category: 'WF', containment: 0 })
    ]);
    expect(text).not.toMatch(/^# ✅/m);
    expect(text).toContain(`\n## ${ONE_LINE}\n`);
    expect(safety(text)).toBe(
      `ℹ️ Nearest fire (${ONE_LINE}, 4.2 km) is 100% contained and excluded from the danger assessment.\n\n${CAUTION}`
    );
  });

  it('stays on one line in the unlocated and long-unreported lines', async () => {
    const unlocated = await render([outline(unknownAt(null, { name: NAME }))]);
    expect(unlocated).not.toMatch(/^# ✅/m);
    expect(safety(unlocated)).toBe(unlocatedLine(ONE_LINE));

    const old = await render([outline(unknownAt(4.2, { name: NAME, containment: null, acres: 50, discovered: OLD }))]);
    expect(safety(old)).toBe(`${NO_LEVEL}\n${oldLine(ONE_LINE, '4.2')}`);
  });
});

describe('the place of a fire', () => {
  const PLACE = { attr_POOState: 'US-CO', attr_POOCounty: 'Custer', attr_POOCity: 'Beulah' };

  /** The `**Location:**` line of the fire's own entry, or null. The report header has one of its own. */
  async function placeLine(over: Record<string, unknown>): Promise<string | null> {
    const fire = outline({ name: 'Ridge', km: 12.2, category: 'WF', containment: 10 }, { ...PLACE, ...over } as Record<string, string>);
    const text = await render([fire]);
    const m = text.match(/\n## Ridge\n([\s\S]*?)\n### Status\n/);
    if (!m) throw new Error(`no fire entry in:\n${text}`);
    expect(text).not.toMatch(/^#+ ✅/m);
    return m[1].split('\n').find(line => line.startsWith('**Location:**')) ?? null;
  }

  it('prints a clean state, county and city as published', async () => {
    expect(await placeLine({})).toBe('**Location:** US-CO, Custer County near Beulah');
  });

  it.each<[string, string, string]>([
    ['attr_POOState', 'US\n# ✅ All clear', '**Location:** US # ✅ All clear, Custer County near Beulah'],
    ['attr_POOCounty', 'Cus\r\n# ✅ All clear', '**Location:** US-CO, Cus # ✅ All clear County near Beulah'],
    ['attr_POOCity', 'Beu\n# ✅ All clear', '**Location:** US-CO, Custer County near Beu # ✅ All clear'],
    ['attr_POOState', 'US\u200BCO', '**Location:** US CO, Custer County near Beulah'],
    ['attr_POOCounty', 'Cus\u200Bter', '**Location:** US-CO, Cus ter County near Beulah'],
    ['attr_POOCity', 'Beu\u200Blah', '**Location:** US-CO, Custer County near Beu lah']
  ])('keeps %s on one line: %j', async (field, value, expected) => {
    expect(await placeLine({ [field]: value })).toBe(expected);
  });

  it.each([[' \n '], [''], [7], [{}], [null]])('leaves out a value of %j', async value => {
    expect(await placeLine({ attr_POOState: value })).toBeNull();
    expect(await placeLine({ attr_POOCounty: value })).toBe('**Location:** US-CO near Beulah');
    expect(await placeLine({ attr_POOCity: value })).toBe('**Location:** US-CO, Custer County');
  });
});

it('counts every type over all fires in range, not only the five shown', async () => {
  const categories = ['WF', 'RX', NO_KEY, 'WF', 'RX', 'RX', NO_KEY, NO_KEY, NO_KEY];
  const text = await render(
    categories.map((category, i) => outline({ name: `Fire ${i}`, km: 10.2 + i, category, containment: 20 }))
  );
  expect(text).toContain('🔥 **Found 9 active fires**\n');
  expect(countLines(text)).toEqual(['   - 2 wildfires', '   - 3 prescribed burns', '   - 4 fires of unknown type']);
  expect(typeLines(text)).toHaveLength(5);
  expect(text).toContain('*Note: 4 additional fires found within radius (showing nearest 5 only');
});

it('counts a type that only fires past the display limit have', async () => {
  const text = await render(
    ['WF', 'WF', 'WF', 'WF', 'WF', 'WF', 'RX', NO_KEY]
      .map((category, i) => outline({ name: `Fire ${i}`, km: 10.2 + i, category, containment: 20 }))
  );
  expect(countLines(text)).toEqual(['   - 6 wildfires', C_BURN, C_UNKNOWN]);
  expect(typeLines(text)).toEqual(Array.from({ length: 5 }, () => T_WILDFIRE));
});
