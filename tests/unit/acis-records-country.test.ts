/**
 * Records station filtered to the point's country class (design D2).
 *
 * The `/StnMeta` fixtures are trimmed from a live probe on 2026-12-06 with
 * `meta: name,sids,ll,valid_daterange,state` and the 0.25° box at each point (G48): the `state`
 * values below are what ACIS returns, including the two-space blank on Mexican stations.
 *
 * Every helper takes the country explicitly, with no default (G95), so an "undefined" row is
 * really the no-country path.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock the axios instance AcisService posts through (G70: the seam findRecordsStation uses).
const { mockPost, mockUse } = vi.hoisted(() => ({
  mockPost: vi.fn(),
  mockUse: vi.fn()
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      post: mockPost,
      defaults: { headers: { common: {} as Record<string, string> } },
      interceptors: { response: { use: mockUse } }
    }))
  }
}));

import { AcisService } from '../../src/services/acis.js';
import { getRecordsLine } from '../../src/utils/records.js';
import { IMPERIAL_PREFERENCES } from '../../src/config/units.js';
import type { AcisSmryEntry } from '../../src/types/acis.js';

interface StnMetaBody {
  meta: unknown[];
}

const fixture = (name: string): StnMetaBody =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8')) as StnMetaBody;

const DETROIT = { lat: 42.3314, lon: -83.0458 };
const FORT_ERIE = { lat: 42.9018, lon: -78.9727 };
const TIJUANA = { lat: 32.5149, lon: -117.0382 };

const DETROIT_META = fixture('acis-stnmeta-detroit-state.json').meta;
const FORT_ERIE_META = fixture('acis-stnmeta-fort-erie-state.json').meta;
const TIJUANA_META = fixture('acis-stnmeta-tijuana-state.json').meta;

const NO_STATE_LONGEST = {
  name: 'NO STATE STATION',
  sids: ['USC00999999 6'],
  ll: [-83.0, 42.3],
  valid_daterange: [
    ['1800-01-01', '2026-12-01'],
    ['1800-01-01', '2026-12-01']
  ]
};

const NON_STRING_STATE_LONGEST = { ...NO_STATE_LONGEST, name: 'NULL STATE STATION', state: null };

const PR_STATION = {
  name: 'SAN JUAN L M MARIN INTL AP',
  sids: ['11641 1', 'SJU 3'],
  ll: [-66.0, 18.43],
  state: 'PR',
  valid_daterange: [
    ['1955-01-01', '2026-12-01'],
    ['1955-01-01', '2026-12-01']
  ]
};

const LONGER_ON_STATION = {
  name: 'LONGER ONTARIO STATION',
  sids: ['CA000000001 6'],
  ll: [-66.0, 18.43],
  state: 'ON',
  valid_daterange: [
    ['1850-01-01', '2026-12-01'],
    ['1850-01-01', '2026-12-01']
  ]
};

/** 366 "M" entries with one override. */
function smryTable(index: number, entry: AcisSmryEntry): AcisSmryEntry[] {
  const table: AcisSmryEntry[] = [];
  for (let i = 0; i < 366; i++) {
    table.push(i === index ? entry : ['M', '1900-01-01']);
  }
  return table;
}

const AUG_12_INDEX = 224;

/**
 * Answer `/StnMeta` with `narrow` on the 0.25° box and `wide` on the 0.5° box (told apart by the
 * bbox width), and `/StnData` with a fixed Aug 12 table.
 */
function stubAcis(narrow: unknown[], wide: unknown[]): void {
  mockPost.mockImplementation((url: string, body?: Record<string, unknown>) => {
    if (url === '/StnMeta') {
      const bbox = String(body?.bbox ?? '').split(',').map(Number);
      const halfExtent = (bbox[2] - bbox[0]) / 2;
      return Promise.resolve({ data: { meta: halfExtent < 0.3 ? narrow : wide } });
    }
    if (url === '/StnData') {
      return Promise.resolve({
        data: {
          smry: [
            smryTable(AUG_12_INDEX, ['96', '1977-08-12']),
            smryTable(AUG_12_INDEX, ['49', '1953-08-12'])
          ]
        }
      });
    }
    return Promise.reject(new Error(`Unexpected URL in test: ${url}`));
  });
}

function stnMetaBodies(): Record<string, unknown>[] {
  return mockPost.mock.calls
    .filter(call => call[0] === '/StnMeta')
    .map(call => call[1] as Record<string, unknown>);
}

async function pickName(
  service: AcisService,
  point: { lat: number; lon: number },
  countryCode: string | undefined
): Promise<string> {
  const station = await service.findRecordsStation(point.lat, point.lon, countryCode);
  return station.name;
}

describe('AcisService.findRecordsStation — country class (D2)', () => {
  let service: AcisService;

  beforeEach(() => {
    mockPost.mockReset();
    mockUse.mockClear();
    service = new AcisService();
  });

  describe('Detroit (live fixture: MI and ON stations)', () => {
    beforeEach(() => stubAcis(DETROIT_META, []));

    it('no country keeps today\'s pick, the Windsor station', async () => {
      expect(await pickName(service, DETROIT, undefined)).toBe('WINDSOR RIVERSIDE');
      expect(mockPost).toHaveBeenCalled();
    });

    it("'us' picks DETROIT CITY AP", async () => {
      expect(await pickName(service, DETROIT, 'us')).toBe('DETROIT CITY AP');
      expect(mockPost).toHaveBeenCalled();
    });

    it("'US' (a saved location's case) picks DETROIT CITY AP", async () => {
      expect(await pickName(service, DETROIT, 'US')).toBe('DETROIT CITY AP');
    });

    it("'ca' keeps the Canadian station", async () => {
      expect(await pickName(service, DETROIT, 'ca')).toBe('WINDSOR RIVERSIDE');
    });

    it("'' is no country: today's pick and today's body", async () => {
      expect(await pickName(service, DETROIT, '')).toBe('WINDSOR RIVERSIDE');
      expect(stnMetaBodies().map(b => b.meta)).toEqual(['name,sids,ll,valid_daterange']);
    });
  });

  describe('Detroit with a padded or blank code', () => {
    beforeEach(() => stubAcis(DETROIT_META, []));

    it("' US ' is trimmed: class us, DETROIT CITY AP", async () => {
      expect(await pickName(service, DETROIT, ' US ')).toBe('DETROIT CITY AP');
    });

    it("'  ' is no country: today's pick, body without state, no-country key", async () => {
      expect(await pickName(service, DETROIT, '  ')).toBe('WINDSOR RIVERSIDE');
      expect(stnMetaBodies().map(b => b.meta)).toEqual(['name,sids,ll,valid_daterange']);
      expect(await pickName(service, DETROIT, undefined)).toBe('WINDSOR RIVERSIDE');
      expect(stnMetaBodies()).toHaveLength(1);
    });
  });

  describe('Fort Erie (live fixture: NY and ON stations)', () => {
    beforeEach(() => stubAcis(FORT_ERIE_META, []));

    it("'ca' picks FORT ERIE", async () => {
      expect(await pickName(service, FORT_ERIE, 'ca')).toBe('FORT ERIE');
      expect(mockPost).toHaveBeenCalled();
    });

    it('no country keeps today\'s pick, Buffalo', async () => {
      expect(await pickName(service, FORT_ERIE, undefined)).toBe(
        'BUFFALO NIAGARA INTERNATIONAL AIRPOR'
      );
    });
  });

  describe('Tijuana (live fixture: CA stations and blank-state Mexican stations)', () => {
    beforeEach(() => stubAcis(TIJUANA_META, []));

    it("'mx' picks the Mexican station over a longer US one", async () => {
      expect(await pickName(service, TIJUANA, 'mx')).toBe('PRESA RODRIGUEZ');
    });

    it("'us' picks the longer US station", async () => {
      expect(await pickName(service, TIJUANA, 'us')).toBe('CHULA VISTA');
    });

    it('no country keeps today\'s pick', async () => {
      expect(await pickName(service, TIJUANA, undefined)).toBe('CHULA VISTA');
    });
  });

  describe('stations with no readable state', () => {
    it.each([
      ['a missing state key', NO_STATE_LONGEST],
      ['a non-string state', NON_STRING_STATE_LONGEST]
    ])('%s is ineligible for us and other, and picked with no country', async (_label, odd) => {
      stubAcis([...DETROIT_META, odd], []);
      expect(await pickName(service, DETROIT, 'us')).toBe('DETROIT CITY AP');
      expect(await pickName(service, DETROIT, 'ca')).toBe('WINDSOR RIVERSIDE');
      expect(await pickName(service, DETROIT, undefined)).toBe(odd.name);
    });
  });

  it.each(['pr', 'PR'])("'%s' is class us: a PR station is eligible", async code => {
    stubAcis([LONGER_ON_STATION, PR_STATION], []);
    expect(await pickName(service, { lat: 18.4655, lon: -66.1057 }, code)).toBe(PR_STATION.name);
  });

  it('a narrow box with only ineligible stations widens to the eligible wide-box station', async () => {
    stubAcis([LONGER_ON_STATION], [LONGER_ON_STATION, PR_STATION]);
    expect(await pickName(service, { lat: 18.4655, lon: -66.1057 }, 'us')).toBe(PR_STATION.name);
    expect(stnMetaBodies()).toHaveLength(2);
  });

  it('nothing eligible in either box rejects with the existing message; the records line is omitted', async () => {
    stubAcis([LONGER_ON_STATION], [LONGER_ON_STATION]);
    await expect(service.findRecordsStation(DETROIT.lat, DETROIT.lon, 'us')).rejects.toThrow(
      'No ACIS station with a usable period of record found near this location'
    );
    expect(stnMetaBodies()).toHaveLength(2);

    stubAcis([PR_STATION], [PR_STATION]);
    const line = await getRecordsLine(
      new AcisService(),
      DETROIT.lat,
      DETROIT.lon,
      8,
      12,
      IMPERIAL_PREFERENCES,
      'ca'
    );
    expect(line).toBeUndefined();
    expect(mockPost).toHaveBeenCalled();
  });

  it.each([
    ['us', 'name,sids,ll,valid_daterange,state'],
    ['ca', 'name,sids,ll,valid_daterange,state'],
    ['', 'name,sids,ll,valid_daterange'],
    [undefined, 'name,sids,ll,valid_daterange']
  ])('request body meta for country %j is %s', async (code, meta) => {
    stubAcis(DETROIT_META, []);
    await service.findRecordsStation(DETROIT.lat, DETROIT.lon, code);
    expect(stnMetaBodies().map(b => b.meta)).toEqual([meta]);
  });

  describe('cache key carries the class', () => {
    beforeEach(() => stubAcis(DETROIT_META, []));

    it("'us' twice is one StnMeta round", async () => {
      expect(await pickName(service, DETROIT, 'us')).toBe('DETROIT CITY AP');
      expect(await pickName(service, DETROIT, 'us')).toBe('DETROIT CITY AP');
      expect(stnMetaBodies()).toHaveLength(1);
    });

    it("'us' then 'ca' then no country are three rounds with three picks", async () => {
      expect(await pickName(service, DETROIT, 'us')).toBe('DETROIT CITY AP');
      expect(await pickName(service, DETROIT, 'ca')).toBe('WINDSOR RIVERSIDE');
      expect(await pickName(service, DETROIT, undefined)).toBe('WINDSOR RIVERSIDE');
      expect(stnMetaBodies()).toHaveLength(3);
    });

    it('no country twice is one round (today)', async () => {
      await pickName(service, DETROIT, undefined);
      await pickName(service, DETROIT, undefined);
      expect(stnMetaBodies()).toHaveLength(1);
    });
  });
});

describe('getRecordsLine — country code reaches the station pick', () => {
  beforeEach(() => {
    mockPost.mockReset();
    mockUse.mockClear();
    stubAcis(DETROIT_META, []);
    // The fixture's DETROIT CITY AP ends 2026-12-05 and WINDSOR RIVERSIDE 2024-04-27; the clock is
    // pinned so the open/closed period rule reads them the same in every year (G67).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T12:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("'us' at Detroit renders from DETROIT CITY AP (records since 1934)", async () => {
    const line = await getRecordsLine(
      new AcisService(),
      DETROIT.lat,
      DETROIT.lon,
      8,
      12,
      IMPERIAL_PREFERENCES,
      'us'
    );
    expect(line).toContain('**Records for Aug 12:** High 96°F (1977) · Low 49°F (1953) — records since 1934');
    const stnData = mockPost.mock.calls.filter(call => call[0] === '/StnData');
    expect(stnData).toHaveLength(1);
  });

  it('no country at Detroit renders from the closed Windsor station (records 1866–2024)', async () => {
    const line = await getRecordsLine(
      new AcisService(),
      DETROIT.lat,
      DETROIT.lon,
      8,
      12,
      IMPERIAL_PREFERENCES,
      undefined
    );
    expect(line).toContain('— records 1866\u20132024');
    expect(line).toContain('**Records station:** WINDSOR RIVERSIDE — ');
  });
});
