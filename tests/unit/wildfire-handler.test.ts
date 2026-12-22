/**
 * Handler-level tests for get_wildfire_info: the detail="full" cap lift (D2) and the
 * ArcGIS exceededTransferLimit caveat (D3). Coordinates are passed directly so
 * resolveLocationAsync short-circuits on the coordinate branch and never touches
 * locationStore/geocodingService — both are inert stubs here, mirroring
 * tests/unit/riverConditions.test.ts's handleGetRiverConditions block.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { calculateDistance } from '../../src/utils/distance.js';
import type { FirePerimeterFeature, NIFCQueryResponse } from '../../src/types/wildfire.js';

const BASE_LAT = 38.5816;
const BASE_LON = -121.4944;

const queryFirePerimetersMock = vi.fn();
const nifcService = { queryFirePerimeters: queryFirePerimetersMock, queryIncidentLocations: async () => ({ features: [] }) } as never;
const locationStore = {} as never;
const geocodingService = {} as never;

beforeEach(() => {
  vi.clearAllMocks();
});

/**
 * Build `n` fires with strictly increasing distance from BASE_LAT/BASE_LON (small
 * increasing latitude offsets), so sort-by-nearest ordering is deterministic: fire
 * index 0 is nearest, index n-1 is farthest.
 */
function buildFires(n: number): FirePerimeterFeature[] {
  return Array.from({ length: n }, (_, i) => ({
    attributes: {
      poly_IncidentName: `Fire ${i}`,
      attr_IncidentTypeCategory: 'WF',
      poly_GISAcres: 100 + i,
      attr_PercentContained: 25,
      attr_FireDiscoveryDateTime: Date.parse('2026-07-10T00:00:00Z'),
      attr_InitialLatitude: BASE_LAT + i * 0.001,
      attr_InitialLongitude: BASE_LON,
      attr_POOState: 'CA'
    },
    geometry: {
      rings: [[[BASE_LON, BASE_LAT + i * 0.001]]]
    }
  }));
}

/**
 * Build a single wildfire feature at a given latitude offset (degrees) from
 * BASE_LAT/BASE_LON with an explicit containment percentage, for the F3
 * containment-aware safety assessment tests below. Distance to this fire is
 * `distanceFor(latOffsetDeg)`.
 */
function buildFire(overrides: { name: string; latOffsetDeg: number; containment: number }): FirePerimeterFeature {
  const lat = BASE_LAT + overrides.latOffsetDeg;
  return {
    attributes: {
      poly_IncidentName: overrides.name,
      attr_IncidentTypeCategory: 'WF',
      poly_GISAcres: 100,
      attr_PercentContained: overrides.containment,
      attr_FireDiscoveryDateTime: Date.parse('2026-07-10T00:00:00Z'),
      attr_InitialLatitude: lat,
      attr_InitialLongitude: BASE_LON,
      attr_POOState: 'CA'
    },
    geometry: {
      rings: [[[BASE_LON, lat]]]
    }
  };
}

/** Distance (km) from BASE_LAT/BASE_LON to a fire built with the given latOffsetDeg. */
function distanceFor(latOffsetDeg: number): number {
  return calculateDistance(BASE_LAT, BASE_LON, BASE_LAT + latOffsetDeg, BASE_LON);
}

function buildResponse(n: number, exceededTransferLimit = false): NIFCQueryResponse {
  return {
    features: buildFires(n),
    exceededTransferLimit
  };
}

function callHandler(args: Record<string, unknown>) {
  return handleGetWildfireInfo(
    { latitude: BASE_LAT, longitude: BASE_LON, ...args },
    nifcService,
    locationStore,
    geocodingService
  );
}

describe('handleGetWildfireInfo detail cap (D2)', () => {
  it('defaults to showing the nearest 5 of 30 fires with a detail="full" pointer', async () => {
    queryFirePerimetersMock.mockResolvedValue(buildResponse(30));

    const result = await callHandler({});
    const text = result.content[0].text;

    for (let i = 0; i < 5; i++) {
      expect(text).toContain(`Fire ${i}`);
    }
    expect(text).not.toContain('Fire 5\n');
    expect(text).toContain(
      '*Note: 25 additional fires found within radius (showing nearest 5 only — use detail="full" for more)*'
    );
  });

  it('shows the nearest 25 of 30 fires at detail="full" with an accurate, pointer-free note', async () => {
    queryFirePerimetersMock.mockResolvedValue(buildResponse(30));

    const result = await callHandler({ detail: 'full' });
    const text = result.content[0].text;

    for (let i = 0; i < 25; i++) {
      expect(text).toContain(`Fire ${i}`);
    }
    expect(text).not.toContain('Fire 25\n');
    expect(text).toContain('*Note: 5 additional fires found within radius (showing nearest 25)*');
    expect(text).not.toContain('use detail="full" for more');
  });

  it('omits the remainder note at any detail level when fire count is at or below the cap', async () => {
    queryFirePerimetersMock.mockResolvedValue(buildResponse(5));

    const summaryResult = await callHandler({ detail: 'summary' });
    const fullResult = await callHandler({ detail: 'full' });

    expect(summaryResult.content[0].text).not.toContain('additional fire');
    expect(fullResult.content[0].text).not.toContain('additional fire');
  });

  it('rejects an invalid detail value', async () => {
    queryFirePerimetersMock.mockResolvedValue(buildResponse(1));

    await expect(callHandler({ detail: 'bogus' })).rejects.toThrow(
      'Invalid detail: "bogus". Must be one of "summary", "standard", or "full".'
    );
  });
});

describe('handleGetWildfireInfo exceededTransferLimit caveat (D3)', () => {
  const CAVEAT = '*Results may be incomplete — the fire data service truncated the response.*';

  it.each(['summary', 'standard', 'full'] as const)(
    'renders the caveat at detail="%s" when the upstream response was truncated',
    async (detail) => {
      queryFirePerimetersMock.mockResolvedValue(buildResponse(3, true));

      const result = await callHandler({ detail });

      expect(result.content[0].text).toContain(CAVEAT);
    }
  );

  it('omits the caveat when exceededTransferLimit is false', async () => {
    queryFirePerimetersMock.mockResolvedValue(buildResponse(3, false));

    const result = await callHandler({});

    expect(result.content[0].text).not.toContain(CAVEAT);
  });

  it('omits the caveat when exceededTransferLimit is absent', async () => {
    const response: NIFCQueryResponse = { features: buildFires(3) };
    queryFirePerimetersMock.mockResolvedValue(response);

    const result = await callHandler({});

    expect(result.content[0].text).not.toContain(CAVEAT);
  });

  it('renders the caveat in the zero-fires branch if the flag is set with no features', async () => {
    const response: NIFCQueryResponse = { features: [], exceededTransferLimit: true };
    queryFirePerimetersMock.mockResolvedValue(response);

    const result = await callHandler({});

    const text = result.content[0].text;
    expect(text).toContain(`**No wildfire was returned within 100 km, but the answer is incomplete.**\n\n${CAVEAT}\n`);
    expect(text).not.toContain('✅');
    expect(text).not.toContain('currently clear');
  });
});

describe('handleGetWildfireInfo containment-aware safety assessment (F3)', () => {
  it('does not escalate a 100%-contained fire to EXTREME DANGER (Boise repro)', async () => {
    // A fire ~2.5 km away, 100% contained: should render an AWARENESS-level
    // assessment with the all-contained note, never the EXTREME DANGER tier
    // the old distance-only picker produced for anything under 5 km.
    const fire = buildFire({ name: 'Contained Fire', latOffsetDeg: 0.0225, containment: 100 });
    queryFirePerimetersMock.mockResolvedValue({ features: [fire] });

    const result = await callHandler({});
    const text = result.content[0].text;

    expect(text).toContain('## Safety Assessment');
    expect(text).toContain('ℹ️ **AWARENESS**');
    expect(text).toContain('ℹ️ All fires within radius are 100% contained.');
    expect(text).not.toContain('EXTREME DANGER');
    expect(text).not.toContain('Evacuate immediately');
  });

  it('chooses the tier from the farther active wildfire and notes the excluded nearer contained one', async () => {
    const nearOffsetDeg = 0.01; // ~1.1 km, 100% contained — excluded from tier selection
    const farOffsetDeg = 0.15; // ~16.7 km, active — drives the tier instead
    const nearFire = buildFire({ name: 'Nearby Contained Fire', latOffsetDeg: nearOffsetDeg, containment: 100 });
    const farFire = buildFire({ name: 'Active Fire', latOffsetDeg: farOffsetDeg, containment: 40 });
    queryFirePerimetersMock.mockResolvedValue({ features: [nearFire, farFire] });

    const nearDist = distanceFor(nearOffsetDeg);

    const result = await callHandler({});
    const text = result.content[0].text;

    expect(text).toContain(
      `ℹ️ Nearest fire (Nearby Contained Fire, ${nearDist.toFixed(1)} km) is 100% contained and excluded from the danger assessment.`
    );
    expect(text).toContain('🟠 **HIGH ALERT**');
    expect(text).not.toContain('EXTREME DANGER');
  });

  it('is byte-identical to the pre-F3 tier selection when the nearest wildfire is uncontained', async () => {
    // Nearest (and only) wildfire is uncontained, so the picker excludes
    // nothing: no exclusion note, no all-contained note, same EXTREME DANGER
    // tier the distance-only picker would have produced.
    const fire = buildFire({ name: 'Active Fire', latOffsetDeg: 0.01, containment: 20 });
    queryFirePerimetersMock.mockResolvedValue({ features: [fire] });

    const result = await callHandler({});
    const text = result.content[0].text;

    expect(text).toContain('⚠️ **EXTREME DANGER** - Wildfire within 5 km');
    expect(text).not.toContain('is 100% contained and excluded');
    expect(text).not.toContain('All fires within radius are 100% contained');
  });
});

describe('handleGetWildfireInfo incident complexes', () => {
  const NEAR_OFFSET_DEG = 0.036; // ~4.0 km

  /** One outline ~4 km away with the given incident category. */
  function buildCategoryFire(category: string | undefined, containment: number): FirePerimeterFeature {
    const fire = buildFire({ name: 'Category Fire', latOffsetDeg: NEAR_OFFSET_DEG, containment });
    fire.attributes.attr_IncidentTypeCategory = category;
    return fire;
  }

  async function render(features: FirePerimeterFeature[]): Promise<string> {
    queryFirePerimetersMock.mockResolvedValue({ features });
    return (await callHandler({})).content[0].text;
  }

  /** The `**Type:**` lines alone, so no other part of the report can satisfy an assertion. */
  function typeLines(text: string): string[] {
    return text.split('\n').filter(line => line.startsWith('**Type:**'));
  }

  /** The count block: the "Found" line and the indented lines below it. */
  function countLines(text: string): string[] {
    const lines = text.split('\n');
    const start = lines.findIndex(line => line.startsWith('🔥 **Found '));
    expect(start).toBeGreaterThanOrEqual(0);
    return lines.slice(start, lines.indexOf('', start));
  }

  it('counts an uncontained complex as a wildfire and gives EXTREME DANGER at 4 km', async () => {
    const text = await render([buildCategoryFire('CX', 20)]);

    expect(distanceFor(NEAR_OFFSET_DEG).toFixed(1)).toBe('4.0');
    expect(typeLines(text)).toEqual(['**Type:** 🔥 Wildfire (incident complex)']);
    expect(countLines(text)).toEqual(['🔥 **Found 1 active fire**', '   - 1 wildfire']);
    expect(text).toContain('⚠️ **EXTREME DANGER** - Wildfire within 5 km');
  });

  it('gives a contained complex the all-contained text and no danger tier', async () => {
    const text = await render([buildCategoryFire('CX', 100)]);

    expect(typeLines(text)).toEqual(['**Type:** 🔥 Wildfire (incident complex)']);
    expect(text).toContain('ℹ️ All fires within radius are 100% contained.');
    expect(text).not.toContain('EXTREME DANGER');
  });

  it('counts a complex beside a wildfire, and labels only the complex', async () => {
    const wildfire = buildFire({ name: 'Plain Fire', latOffsetDeg: 0.15, containment: 20 });
    const text = await render([buildCategoryFire('CX', 20), wildfire]);

    expect(typeLines(text)).toEqual(['**Type:** 🔥 Wildfire (incident complex)', '**Type:** 🔥 Wildfire']);
    expect(countLines(text)).toEqual(['🔥 **Found 2 active fires**', '   - 2 wildfires']);
  });

  it.each([
    ['a category the server does not know', 'ZZ'],
    ['a missing category', undefined]
  ])('assesses %s as a wildfire', async (_label, category) => {
    const text = await render([buildCategoryFire(category, 20)]);

    expect(typeLines(text)).toEqual(['**Type:** ⚪ Unknown']);
    expect(countLines(text)).toEqual(['🔥 **Found 1 active fire**', '   - 1 fire of unknown type']);
    expect(text).toContain('⚠️ **EXTREME DANGER** - Wildfire within 5 km');
  });

  it.each([
    ['a prescribed burn', 'RX', '**Type:** 🟦 Prescribed Fire', ['   - 1 prescribed burn']]
  ])('leaves %s as it was, with no tier', async (_label, category, typeLine, counts) => {
    const text = await render([buildCategoryFire(category, 20)]);

    expect(typeLines(text)).toEqual([typeLine]);
    expect(countLines(text)).toEqual(['🔥 **Found 1 active fire**', ...counts]);
    expect(text).not.toContain('## Safety Assessment');
  });
});
