/**
 * The normals cascade reads the resolved country (D1): a point inside the `isInUS` box
 * that resolved to a country NWS does not serve (Toronto, `ca`) is never given a US
 * station's normals. NCEI and ACIS are not asked; Open-Meteo answers, with the reason
 * 'Resolved country outside US'. A US country, an empty code, or no country (raw
 * coordinates, the deliberate residual D3) keeps today's cascade.
 *
 * Every helper takes the country and the NCEI availability explicitly, with no default
 * parameters (G95): `undefined` must reach the code as "no country".
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

import { renderNormalsSection } from '../../src/utils/normals.js';
import { isUsStationPoint } from '../../src/utils/nwsJurisdiction.js';
import { NceiTokenRejectedError } from '../../src/services/ncei.js';
import { logger } from '../../src/utils/logger.js';
import {
  parseNormalsStationList,
  parseNormalsTable
} from '../../src/utils/acisNormals.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { IMPERIAL_PREFERENCES } from '../../src/config/units.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AcisService } from '../../src/services/acis.js';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));
const STATIONS = parseNormalsStationList(fixture('acis-multistn-boulder-normals.json'));
const TABLE = parseNormalsTable(fixture('acis-stndata-boulder-normals-2024.json'));

interface Point { latitude: number; longitude: number }
const TORONTO: Point = { latitude: 43.6532, longitude: -79.3832 };
const PARIS: Point = { latitude: 48.8566, longitude: 2.3522 };
const WINDSOR: Point = { latitude: 42.3149, longitude: -83.0364 };
const BOULDER: Point = { latitude: 40.015, longitude: -105.27 };
const DEC = 12;
const DAY = 4;

const OM_NORMALS = { tempHigh: 44, tempLow: 18, precipitation: 0.05, source: 'Open-Meteo', month: DEC, day: DAY };
const NCEI_NORMALS = { ...OM_NORMALS, source: 'NCEI' };

const OM_SECTION =
  '\n## 📊 Climate Context\n\n' +
  '**Normal High:** 44°F\n' +
  '**Normal Low:** 18°F\n' +
  '**Normal Precipitation:** 0.05 in (for one day)\n' +
  '\n*Climate normals based on 1991-2020 data*\n' +
  '\n*Source: Open-Meteo*\n';

function omFake() {
  return { getClimateNormals: vi.fn(() => Promise.resolve(OM_NORMALS)) };
}
function nceiFake(impl: () => Promise<unknown>, available: boolean) {
  return { isAvailable: () => available, getClimateNormals: vi.fn(impl) };
}
function acisFake() {
  return {
    findNormalsStations: vi.fn(() => Promise.resolve(STATIONS)),
    getNormalsTable: vi.fn(() => Promise.resolve(TABLE))
  };
}

async function render(
  om: ReturnType<typeof omFake>,
  ncei: ReturnType<typeof nceiFake> | undefined,
  acis: ReturnType<typeof acisFake>,
  pt: Point,
  countryCode: string | undefined
): Promise<string> {
  return renderNormalsSection(
    om as unknown as OpenMeteoService,
    ncei as unknown as NCEIService | undefined,
    pt.latitude, pt.longitude, DEC, DAY, {}, IMPERIAL_PREFERENCES,
    acis as unknown as AcisService,
    countryCode
  );
}

let spies: Record<'info' | 'warn', { mock: { calls: unknown[][] } }>;
beforeEach(() => {
  spies = {
    info: vi.spyOn(logger, 'info').mockImplementation(() => {}),
    warn: vi.spyOn(logger, 'warn').mockImplementation(() => {})
  };
  vi.spyOn(logger, 'debug').mockImplementation(() => {});
  vi.spyOn(logger, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

const messages = (level: 'info' | 'warn'): unknown[] => spies[level].mock.calls.map(c => c[0]);
const omReason = (): unknown =>
  (spies.info.mock.calls.find(c => c[0] === 'Using Open-Meteo for climate normals')?.[1] as
    { reason?: unknown } | undefined)?.reason;

describe('isUsStationPoint', () => {
  const rows: Array<{ name: string; pt: Point; code: string | undefined; expected: boolean }> = [
    { name: "Toronto 'ca'", pt: TORONTO, code: 'ca', expected: false },
    { name: "Toronto 'CA'", pt: TORONTO, code: 'CA', expected: false },
    { name: "Toronto 'us'", pt: TORONTO, code: 'us', expected: true },
    { name: "Toronto 'US'", pt: TORONTO, code: 'US', expected: true },
    { name: "Toronto 'pr'", pt: TORONTO, code: 'pr', expected: true },
    { name: "Toronto ''", pt: TORONTO, code: '', expected: true },
    { name: "Toronto '  ' (whitespace is no country)", pt: TORONTO, code: '  ', expected: true },
    { name: "Toronto ' ca ' (padded)", pt: TORONTO, code: ' ca ', expected: false },
    { name: "Toronto ' US ' (padded)", pt: TORONTO, code: ' US ', expected: true },
    { name: "Boulder ' US ' (padded)", pt: BOULDER, code: ' US ', expected: true },
    { name: "Boulder '  ' (whitespace is no country)", pt: BOULDER, code: '  ', expected: true },
    { name: 'Toronto undefined', pt: TORONTO, code: undefined, expected: true },
    { name: 'Paris undefined (box)', pt: PARIS, code: undefined, expected: false },
    { name: "Paris 'us' (box)", pt: PARIS, code: 'us', expected: false },
    { name: 'Windsor undefined (the residual)', pt: WINDSOR, code: undefined, expected: true }
  ];
  for (const r of rows) {
    it(r.name, () => {
      expect(isUsStationPoint(r.pt.latitude, r.pt.longitude, r.code)).toBe(r.expected);
    });
  }
});

describe("a point resolved to Canada inside the box (Toronto, 'ca')", () => {
  for (const keyed of [true, false]) {
    it(`${keyed ? 'keyed' : 'keyless'}: no NCEI, no ACIS, Open-Meteo once, reason 'Resolved country outside US'`, async () => {
      const om = omFake();
      const ncei = nceiFake(() => Promise.resolve(NCEI_NORMALS), keyed);
      const acis = acisFake();
      const text = await render(om, ncei, acis, TORONTO, 'ca');
      expect(ncei.getClimateNormals).not.toHaveBeenCalled();
      expect(acis.findNormalsStations).not.toHaveBeenCalled();
      expect(acis.getNormalsTable).not.toHaveBeenCalled();
      expect(om.getClimateNormals).toHaveBeenCalledTimes(1);
      expect(omReason()).toBe('Resolved country outside US');
      expect(text).toBe(OM_SECTION);
      expect(text).not.toContain('**Normals station:**');
    });
  }

  it('keyed with a token NCEI would reject: no rejected-token note, NCEI never asked', async () => {
    const om = omFake();
    const ncei = nceiFake(() => Promise.reject(new NceiTokenRejectedError()), true);
    const text = await render(om, ncei, acisFake(), TORONTO, 'ca');
    expect(ncei.getClimateNormals).not.toHaveBeenCalled();
    expect(text).not.toContain('NCEI_API_TOKEN was rejected');
    expect(text).toBe(OM_SECTION);
  });

  it('under a tight tool budget: no ACIS budget-skip line is logged', async () => {
    const acis = acisFake();
    const om = omFake();
    const text = await runWithToolBudget(
      20_000,
      () => render(om, undefined, acis, TORONTO, 'ca'),
      { now: () => 1_000 }
    );
    expect(acis.findNormalsStations).not.toHaveBeenCalled();
    expect(text).toBe(OM_SECTION);
    expect(messages('info')).not.toContain('Skipping ACIS climate normals; too little tool budget left');
    expect(omReason()).toBe('Resolved country outside US');
  });
});

describe('a US point keeps today\'s cascade', () => {
  it('Boulder with every US-or-absent code renders the no-country ACIS section exactly', async () => {
    const baseline = await render(omFake(), undefined, acisFake(), BOULDER, undefined);
    expect(baseline).toContain('**Normals station:** BOULDER');
    for (const code of ['us', 'US', '']) {
      const acis = acisFake();
      const om = omFake();
      const text = await render(om, undefined, acis, BOULDER, code);
      expect(acis.findNormalsStations).toHaveBeenCalledTimes(1);
      expect(om.getClimateNormals).not.toHaveBeenCalled();
      expect(text).toBe(baseline);
    }
    expect(messages('warn')).toEqual([]);
  });

  it("Boulder keyed with 'us': NCEI is asked", async () => {
    const ncei = nceiFake(() => Promise.resolve(NCEI_NORMALS), true);
    const acis = acisFake();
    const text = await render(omFake(), ncei, acis, BOULDER, 'us');
    expect(ncei.getClimateNormals).toHaveBeenCalledTimes(1);
    expect(acis.findNormalsStations).not.toHaveBeenCalled();
    expect(text).toContain('*Source: NCEI 1981-2010 station normals*\n');
  });

  it('Windsor by raw coordinates: ACIS is asked (the deliberate residual)', async () => {
    const acis = acisFake();
    await render(omFake(), undefined, acis, WINDSOR, undefined);
    expect(acis.findNormalsStations).toHaveBeenCalledTimes(1);
    expect(omReason()).not.toBe('Resolved country outside US');
  });
});
