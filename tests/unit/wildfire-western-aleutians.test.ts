/**
 * get_wildfire_info, forced `source: "nifc"`, at Alaska's islands west of 180° (row 372).
 *
 * `isInUS`'s Alaska box stops at −180, so Amchitka, Kiska and Attu were outside it and a
 * forced-NIFC call there with no known country told the caller the point was outside NIFC
 * coverage. The forced branch now composes `isInUS || isInWesternAleutians` for both of its
 * no-country terms, so these islands get the answer the rest of Alaska gets: the unconfirmed
 * disclosure on a failed lookup, and the all-clear on a lookup that answered no country. A
 * known country still decides alone, and the `auto` branch still routes a no-country point
 * there to FIRMS.
 *
 * Fakes copied from wildfire-failed-lookup.test.ts, not imported (they are file-local there).
 * Bodies are compared whole (G62); the meridian is tested in both spellings (G205), and the
 * box's edges are probed just outside (G53). See .devdocs/plan-nifc-antimeridian-coverage.md.
 */

import { describe, it, expect, vi } from 'vitest';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import type { FIRMSService } from '../../src/services/firms.js';
import type { NIFCService } from '../../src/services/nifc.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import { nominatimWithMock as makeNominatimFake } from '../helpers/nominatimFakes.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

type Point = { latitude: number; longitude: number };

/** Rat Islands, west of 180°. */
const AMCHITKA: Point = { latitude: 51.38, longitude: 179.27 };
/** Near Islands, the western extreme of the United States. */
const ATTU: Point = { latitude: 52.9, longitude: 172.9 };
/** The meridian, spelled both ways (G205): +180 is in the western-Aleutians box, −180 in isInUS. */
const MERIDIAN_EAST: Point = { latitude: 51.5, longitude: 180 };
const MERIDIAN_WEST: Point = { latitude: 51.5, longitude: -180 };
/** The reference: mainland Alaska, inside isInUS. */
const ANCHORAGE: Point = { latitude: 61.2, longitude: -149.9 };

/** Just outside the western-Aleutians box on each side it has (G53). */
const OUTSIDE_POINTS: ReadonlyArray<readonly [string, Point]> = [
  ['Commander Islands (Russia)', { latitude: 55.0, longitude: 166.0 }],
  ['west of the box', { latitude: 52.9, longitude: 171.9 }],
  ['north of the box', { latitude: 53.6, longitude: 173.0 }],
  ['south of the box', { latitude: 50.9, longitude: 179.27 }]
];

const ISLANDS: ReadonlyArray<readonly [string, Point]> = [['Amchitka', AMCHITKA], ['Attu', ATTU]];

const LOOKUP_FAILED_NOTE =
  '*Note: the country lookup service was unavailable, so routing fell back to coordinate checks.*';
const UNCONFIRMED_HEADLINE =
  '**No incidents were returned within 100 km, but this location could not be confirmed as inside NIFC coverage.**';
const ALL_CLEAR_LINE = '✅ **No active wildfires found within 100 km**';
const OUTSIDE_SENTENCE =
  '**NIFC/WFIGS tracks wildfire incidents in the United States and its territories only, ' +
  'and this location appears to be outside that coverage.**';
/** The whole outside answer body, as the forced-NIFC empty answer renders it. */
const OUTSIDE_BODY =
  `${OUTSIDE_SENTENCE}\n\n` +
  'No incidents were returned — but that is an absence of coverage, not an all-clear. ' +
  'There may be active fires here that NIFC does not report.\n\n' +
  'Use `source: "firms"` (or omit `source`) for NASA FIRMS satellite fire detections, which are global.';

function makeNifcFake() {
  const queryFirePerimeters = vi.fn(async () => ({ features: [] }));
  const queryIncidentLocations = vi.fn(async () => ({ features: [] }));
  const service = { queryFirePerimeters, queryIncidentLocations } as unknown as NIFCService;
  return { service, queryFirePerimeters, queryIncidentLocations };
}

function makeFirmsFake() {
  const isKeyAvailable = vi.fn(() => false);
  const getDetectionsByBbox = vi.fn(async () => []);
  const getDetectionsByRegion = vi.fn(async () => ({ detections: [], lastModified: undefined }));
  const getProductAvailability = vi.fn(async () => undefined);
  const service = {
    isKeyAvailable, getDetectionsByBbox, getDetectionsByRegion, getProductAvailability
  } as unknown as FIRMSService;
  return { service, getDetectionsByBbox, getDetectionsByRegion };
}

type Lookup = 'fails' | 'null' | 'us' | 'ru' | 'gu';

function makeLookup(lookup: Lookup): { service: NominatimService } {
  switch (lookup) {
    case 'fails':
      return makeNominatimFake(async () => {
        throw new Error('Nominatim unavailable');
      });
    case 'null':
      return makeNominatimFake(async () => null);
    case 'us':
      return makeNominatimFake(async () => 'us');
    case 'ru':
      return makeNominatimFake(async () => 'ru');
    case 'gu':
      return makeNominatimFake(async () => 'gu');
  }
}

const emptyStore = {} as unknown as LocationStore;
const emptyGeocoding = {} as unknown as GeocodingService;

interface Run {
  text: string;
  body: string;
  isErrorPresent: boolean;
  nifc: ReturnType<typeof makeNifcFake>;
  firms: ReturnType<typeof makeFirmsFake>;
}

async function run(point: Point, lookup: Lookup, source: 'nifc' | undefined): Promise<Run> {
  const nifc = makeNifcFake();
  const firms = makeFirmsFake();
  const result = await handleGetWildfireInfo(
    { ...point, ...(source ? { source } : {}) },
    nifc.service,
    emptyStore,
    emptyGeocoding,
    firms.service,
    makeLookup(lookup).service
  );
  const text = result.content[0].text;
  return { text, body: answerBody(text), isErrorPresent: 'isError' in result, nifc, firms };
}

/** The answer between the `**Search Radius:**` line and the `---` footer, trimmed. */
function answerBody(text: string): string {
  const radiusAt = text.indexOf('**Search Radius:**');
  if (radiusAt < 0) throw new Error('no **Search Radius:** line in the answer');
  const bodyStart = text.indexOf('\n', radiusAt);
  if (bodyStart < 0) throw new Error('nothing after the **Search Radius:** line');
  const footerAt = text.indexOf('\n---\n', bodyStart);
  if (footerAt < 0) throw new Error('no --- footer in the answer');
  return text.slice(bodyStart, footerAt).trim();
}

function lines(text: string): string[] {
  return text.split('\n');
}

function expectNifcOnly(r: Run): void {
  expect(r.nifc.queryFirePerimeters).toHaveBeenCalled();
  expect(r.nifc.queryIncidentLocations).toHaveBeenCalled();
  expect(r.firms.getDetectionsByBbox).not.toHaveBeenCalled();
  expect(r.firms.getDetectionsByRegion).not.toHaveBeenCalled();
}

// ---------------------------------------------------------------------------
// Rows 1 and 2: a failed lookup gets Anchorage's unconfirmed answer
// ---------------------------------------------------------------------------

describe('get_wildfire_info, forced nifc, western Aleutians — failed lookup', () => {
  for (const [name, point] of ISLANDS) {
    it(`${name}: the same unconfirmed body as Anchorage, NIFC asked, FIRMS not, no isError`, async () => {
      const reference = await run(ANCHORAGE, 'fails', 'nifc');
      const r = await run(point, 'fails', 'nifc');

      expect(lines(reference.body)[0]).toBe(UNCONFIRMED_HEADLINE);
      expect(r.body).toBe(reference.body);
      expect(lines(r.body)).toContain(UNCONFIRMED_HEADLINE);
      expect(r.text).not.toContain('✅');
      expect(r.text).not.toContain(OUTSIDE_SENTENCE);
      expect(lines(r.text)).toContain(LOOKUP_FAILED_NOTE);
      expect(r.isErrorPresent).toBe(false);
      expectNifcOnly(r);
    });
  }

  for (const [name, point] of [['51.5, 180', MERIDIAN_EAST], ['51.5, −180', MERIDIAN_WEST]] as const) {
    it(`the meridian at ${name}: the same body as Amchitka's`, async () => {
      const amchitka = await run(AMCHITKA, 'fails', 'nifc');
      const r = await run(point, 'fails', 'nifc');

      expect(r.body).toBe(amchitka.body);
      expect(r.text).not.toContain('✅');
      expect(r.text).not.toContain(OUTSIDE_SENTENCE);
      expect(lines(r.text)).toContain(LOOKUP_FAILED_NOTE);
      expect(r.isErrorPresent).toBe(false);
      expectNifcOnly(r);
    });
  }
});

// ---------------------------------------------------------------------------
// Row 3: a lookup that answered no country gets Anchorage's answer, which is no all-clear
// ---------------------------------------------------------------------------

describe('get_wildfire_info, forced nifc, western Aleutians — lookup answered no country', () => {
  // The boxes also hold foreign sea, so a box alone backs no all-clear. The lookup did not fail, and is not blamed.
  for (const [name, point] of ISLANDS) {
    it(`${name}: the same body as Anchorage with no ✅, no lookup-failed note`, async () => {
      const reference = await run(ANCHORAGE, 'null', 'nifc');
      const r = await run(point, 'null', 'nifc');

      expect(reference.body).toContain('⚠️ No country is known for this location,');
      expect(reference.body).not.toContain('✅');
      expect(r.body).toBe(reference.body);
      expect(r.text).not.toContain(OUTSIDE_SENTENCE);
      expect(r.text).not.toContain(LOOKUP_FAILED_NOTE);
      expect(r.isErrorPresent).toBe(false);
      expectNifcOnly(r);
    });
  }
});

// ---------------------------------------------------------------------------
// Row 4: just outside the box, the outside answer stands
// ---------------------------------------------------------------------------

describe('get_wildfire_info, forced nifc — just outside the western-Aleutians box', () => {
  for (const [name, point] of OUTSIDE_POINTS) {
    for (const lookup of ['fails', 'null'] as const) {
      it(`${name} (${point.latitude}, ${point.longitude}), lookup ${lookup}: the outside answer, no ✅`, async () => {
        const r = await run(point, lookup, 'nifc');

        expect(r.body).toBe(OUTSIDE_BODY);
        expect(r.text).not.toContain('✅');
        expect(r.isErrorPresent).toBe(false);
      });
    }
  }
});

// ---------------------------------------------------------------------------
// Row 5: a known country decides alone
// ---------------------------------------------------------------------------

describe('get_wildfire_info, forced nifc, Amchitka — a known country decides alone', () => {
  it("'us': the all-clear", async () => {
    const r = await run(AMCHITKA, 'us', 'nifc');

    expect(lines(r.body)[0]).toBe(ALL_CLEAR_LINE);
    expect(r.text).not.toContain(OUTSIDE_SENTENCE);
    expect(r.text).not.toContain(UNCONFIRMED_HEADLINE);
  });

  it("'ru': the outside answer", async () => {
    const r = await run(AMCHITKA, 'ru', 'nifc');

    expect(r.body).toBe(OUTSIDE_BODY);
    expect(r.text).not.toContain('✅');
  });
});

describe('get_wildfire_info, forced nifc — a known covered country outside both boxes decides alone', () => {
  it.each<[string, Point, Lookup, string]>([
    // 100 km from Guam reach Rota, which NIFC does not cover.
    ["Guam, 'gu'", { latitude: 13.44, longitude: 144.79 }, 'gu', "**No wildfire is in NIFC's list for the part of this circle that NIFC covers (radius 100 km).**"],
    ["53.6 N, 173.0 E, 'us'", { latitude: 53.6, longitude: 173.0 }, 'us', ALL_CLEAR_LINE],
  ])('%s: the answer of a covered place, never the outside answer', async (_label, point, lookup, first) => {
    const r = await run(point, lookup, 'nifc');

    expect(lines(r.body)[0]).toBe(first);
    expect(r.text).not.toContain(OUTSIDE_SENTENCE);
  });
});

// ---------------------------------------------------------------------------
// Row 6: auto still routes a no-country western-Aleutians point to FIRMS
// ---------------------------------------------------------------------------

describe('get_wildfire_info, auto, western Aleutians — FIRMS answers a no-country point', () => {
  for (const [name, point] of ISLANDS) {
    for (const lookup of ['fails', 'null'] as const) {
      it(`${name}, lookup ${lookup}: FIRMS asked, NIFC never`, async () => {
        const r = await run(point, lookup, undefined);

        const firmsCalls = r.firms.getDetectionsByBbox.mock.calls.length +
          r.firms.getDetectionsByRegion.mock.calls.length;
        expect(firmsCalls).toBeGreaterThan(0);
        expect(r.nifc.queryFirePerimeters).not.toHaveBeenCalled();
        expect(r.nifc.queryIncidentLocations).not.toHaveBeenCalled();
      });
    }
  }
});
