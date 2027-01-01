/**
 * What the fire answer must not leave unsaid: no NIFC coverage in two US territories whatever the country code, the
 * detections that the time window left out, two different sizes, and values that are missing (review findings D1, D2,
 * D5, D8, D9 and D10).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { isInTerritoryWithoutNifc } from '../../src/utils/nwsJurisdiction.js';
import { clusterDetections, olderDetections, parseFIRMSCsv } from '../../src/utils/firmsHotspots.js';
import { logger } from '../../src/utils/logger.js';
import type { FIRMSDetection } from '../../src/types/firms.js';

const NOW = Date.parse('2027-01-01T14:05:00Z');
const HOUR = 3_600_000;
const FRESH = new Date(NOW - 600_000).toUTCString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  for (const level of ['info', 'warn'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const seen = (latitude: number, longitude: number, hoursAgo: number, extra: Partial<FIRMSDetection> = {}): FIRMSDetection => ({
  latitude, longitude, frp: 10, confidence: 'nominal',
  acquiredAt: new Date(NOW - hoursAgo * HOUR).toISOString(), daynight: 'D', satellite: 'N20', ...extra
});

interface Setup {
  code?: string | null | Error;
  rows?: FIRMSDetection[];
  keyed?: boolean;
  outlines?: Array<Record<string, unknown>>;
  reports?: Array<Record<string, unknown>>;
  noFirms?: boolean;
}

async function ask(args: Record<string, unknown>, setup: Setup = {}): Promise<{ text: string; nifcAsked: boolean; countryAsked: boolean }> {
  const queryFirePerimeters = vi.fn().mockResolvedValue({
    features: (setup.outlines ?? []).map((attributes) => ({ attributes }))
  });
  const nifc = { queryFirePerimeters, queryIncidentLocations: vi.fn().mockResolvedValue({ features: (setup.reports ?? []).map((attributes) => ({ attributes })) }) };
  const rows = setup.rows ?? [];
  let product = 0;
  const firms = {
    isKeyAvailable: () => setup.keyed === true,
    getProductAvailability: vi.fn().mockResolvedValue(new Map()),
    // The rows come from the first satellite alone, so each is counted once.
    getDetectionsByBbox: vi.fn(async () => (product++ === 0 ? rows : [])),
    getDetectionsByRegion: vi.fn(async () => ({ detections: product++ === 0 ? rows : [seen(0, 0, 1)], lastModified: FRESH })),
    hasGlobalDetections: vi.fn().mockResolvedValue(true)
  };
  const { code } = setup;
  const nominatim = {
    reverseCountry: vi.fn(async () => {
      if (code instanceof Error) throw code;
      return code ?? null;
    })
  };
  const result = await handleGetWildfireInfo(
    args, nifc as never, {} as never, {} as never, setup.noFirms ? undefined : (firms as never), nominatim as never
  );
  return {
    text: result.content[0].text,
    nifcAsked: queryFirePerimeters.mock.calls.length > 0,
    countryAsked: nominatim.reverseCountry.mock.calls.length > 0
  };
}

const OUTSIDE = '⚠️ This location appears to be outside the area that NIFC covers, so fires near it can be missing from this report. ' +
  'Use `source: "firms"` for satellite fire detections in the whole circle.\n';
const onGuam = (acres: number): Record<string, unknown> => ({
  IncidentName: 'Probe', IncidentTypeCategory: 'WF', IncidentSize: acres, InitialLatitude: 13.65, InitialLongitude: 144.86, PercentContained: 10
});
const outlineOnGuam = (containment: number): Record<string, unknown> => ({
  poly_IncidentName: 'Probe', attr_IncidentTypeCategory: 'WF', poly_GISAcres: 600, attr_PercentContained: containment,
  attr_InitialLatitude: 13.65, attr_InitialLongitude: 144.86
});
const WITHOUT: Array<[string, number, number, string]> = [
  ['Saipan', 15.18, 145.75, 'mp'],
  ['Rota', 14.15, 145.2, 'mp'],
  ['Farallon de Pajaros', 20.55, 144.9, 'mp'],
  ['Pago Pago', -14.28, -170.7, 'as'],
  ['Rose Atoll', -14.55, -168.15, 'as'],
  ['Swains Island', -11.06, -171.08, 'as']
];
/** With the first words of an empty answer: 100 km from Guam reach Rota, and from St. Thomas the British Virgin Islands. */
const WITH: Array<[string, number, number, string, string]> = [
  ['Guam, Hagåtña', 13.47, 144.75, 'gu', '**No wildfire is in NIFC\'s list'],
  ['Guam, north tip', 13.65, 144.86, 'gu', '**No wildfire is in NIFC\'s list'],
  ['San Juan', 18.4655, -66.1057, 'pr', '✅ **No active wildfires found within 100 km**'],
  ['St. Thomas', 18.34, -64.93, 'vi', '**No wildfire is in NIFC\'s list'],
  ['Honolulu', 21.31, -157.86, 'us', '✅ **No active wildfires found within 100 km**'],
  ['Sacramento', 38.5816, -121.4944, 'us', '✅ **No active wildfires found within 100 km**']
];

describe('US territories that NIFC does not cover (D1)', () => {
  const cases = WITHOUT.flatMap(([name, latitude, longitude, own]) =>
    (['us', 'US', own, null, new Error('down')] as const).map((code) => ({ name, latitude, longitude, code, label: String(code) })));

  it.each(cases)('$name with $label: auto asks the satellites', async ({ latitude, longitude, code }) => {
    const { text, nifcAsked } = await ask({ latitude, longitude }, { code, rows: [seen(latitude, longitude, 2)] });
    expect(nifcAsked).toBe(false);
    expect(text).toContain('**EXTREME DANGER** - Satellite fire detections within 5 km');
    expect(text).not.toContain('✅');
  });

  it.each(cases)('$name with $label: a forced nifc says that there is no coverage', async ({ latitude, longitude, code }) => {
    const { text } = await ask({ latitude, longitude, source: 'nifc' }, { code });
    expect(text).toContain('this location appears to be outside that coverage');
    expect(text).not.toContain('✅');
  });

  it.each(['auto', 'nifc'])('%s: the country is not looked up, because the place decides', async (source) => {
    for (const [, latitude, longitude] of WITHOUT) {
      const { text, countryAsked } = await ask({ latitude, longitude, source }, { code: new Error('down') });
      expect(countryAsked).toBe(false);
      expect(text).not.toContain('country lookup');
    }
    expect((await ask({ latitude: 13.47, longitude: 144.75, source }, { code: 'us' })).countryAsked).toBe(true);
  });

  it('gives no all-clear without a satellite service either', async () => {
    const { text } = await ask({ latitude: 15.18, longitude: 145.75 }, { code: 'us', noFirms: true });
    expect(text).not.toContain('✅');
  });

  it.each<[string, Setup]>([
    ['a report of 2 acres', { reports: [onGuam(2)] }],
    ['a report of 40 acres', { reports: [onGuam(40)] }],
    ['an outline of 600 acres', { outlines: [outlineOnGuam(10)] }]
  ])('Rota: %s on Guam stays, beside a line that Rota is not covered', async (_name, setup) => {
    const { text } = await ask({ latitude: 14.15, longitude: 145.2, source: 'nifc' }, { code: 'us', ...setup });
    expect(text.split(OUTSIDE)).toHaveLength(2);
    expect(text).toMatch(/Found 1|1 smaller or unsized report/);
    expect(text).not.toContain('No incidents were returned');
    expect(text).not.toContain('✅');
  });

  it('Rota: all contained speaks only for the fires of the list', async () => {
    const { text } = await ask({ latitude: 14.15, longitude: 145.2, source: 'nifc' }, { code: 'us', outlines: [outlineOnGuam(100)] });
    expect(text).toContain('All wildfires included in this assessment are 100% contained.');
    expect(text).not.toContain('All fires within radius');
  });

  it.each(WITH)('%s stays with NIFC', async (_name, latitude, longitude, own, first) => {
    for (const code of ['us', own]) {
      const { text, nifcAsked } = await ask({ latitude, longitude }, { code });
      expect(nifcAsked).toBe(true);
      expect(text).toContain(first);
    }
    expect(isInTerritoryWithoutNifc(latitude, longitude)).toBe(false);
  });
});

describe('detections that the 24-hour limit leaves out (D2)', () => {
  const POINT = { latitude: 9.5, longitude: 20, radius: 50 };
  const OLDER = '⚠️ **Not counted here:** 2 older detections within 50 km, the newest 26 hours ago. They are past the limit of 24 hours, ' +
    'but the next satellite pass may not be in the data yet. A fire there can still be burning.';
  const old = [seen(9.5, 20.01, 26), seen(9.5, 20.02, 27), seen(12, 20, 25)];

  it('are named beside an empty answer, which keeps its own words and sets no level', async () => {
    const { text } = await ask(POINT, { code: 'td', rows: old });
    expect(text).toContain(`**No satellite fire detections in the last 24 h within 50 km.**\n\n${OLDER}\n\n*Note: absence`);
    expect(text).not.toContain('## Safety Assessment');
  });

  it('are named beside newer ones, and change neither the count nor the level', async () => {
    const { text } = await ask(POINT, { code: 'td', rows: [...old, seen(9.8, 20, 2)] });
    expect(text).toContain('🔥 **1 satellite fire detection in the last 24 h');
    expect(text).toContain(OLDER);
    expect(text).toContain('**CAUTION**');
  });

  it('one alone, and none', async () => {
    expect((await ask(POINT, { code: 'td', rows: old.slice(0, 1) })).text).toContain(
      '1 older detection within 50 km, seen 26 hours ago. It is past the limit of 24 hours, but'
    );
    expect((await ask(POINT, { code: 'td', rows: [seen(9.5, 20, 24), old[2]!] })).text).not.toContain('Not counted here');
  });

  it('with a key and two days, the limit named is two days', async () => {
    const { text } = await ask({ ...POINT, day_range: 2 }, { code: 'td', rows: [seen(9.5, 20, 50)], keyed: true });
    expect(text).toContain('It is past the limit of 2 days');
  });

  it.each([
    [1, 24.04, 'more than 24 hours ago. It is past the limit of 24 hours'],
    [1, 24.1, 'seen 24.1 hours ago. It is past the limit of 24 hours'],
    [2, 48.2, 'more than 2 days ago. It is past the limit of 2 days'],
    [2, 59, 'more than 2 days ago. It is past the limit of 2 days']
  ])('day_range %s: an age of %s hours never reads as the limit itself', async (day_range, age, words) => {
    const { text } = await ask({ ...POINT, day_range }, { code: 'td', rows: [seen(9.5, 20, age)], keyed: true });
    expect(text).toContain(words);
  });

  it('finds the newest in any order', () => {
    const rows = [seen(9.5, 20, 30), seen(9.5, 20, 26), seen(9.5, 20, 40)];
    expect(olderDetections(rows, NOW - 24 * HOUR, 9.5, 20, 50)).toEqual({ count: 3, newestAcquiredAt: rows[1]!.acquiredAt });
  });
});

describe('the days of a five-day answer (D8)', () => {
  const NOTE = '*Note: these data come in whole UTC days, so they can cover up to a day less than the 5 days asked for.*';
  it('can be up to a day short, and no date is promised', async () => {
    const { text } = await ask({ latitude: 9.5, longitude: 20, day_range: 5 }, { code: 'td', keyed: true });
    expect(text).toContain(NOTE);
    expect(text).not.toContain('Dec 28');
  });
  it('is not named for fewer days, nor without a key', async () => {
    const four = (await ask({ latitude: 9.5, longitude: 20, day_range: 4 }, { code: 'td', keyed: true })).text;
    expect(four).toContain('**No satellite fire detections in the last 4 days within');
    const keyless = (await ask({ latitude: 9.5, longitude: 20, day_range: 5 }, { code: 'td' })).text;
    expect(keyless).toContain('**No satellite fire detections in the last 24 h within');
    for (const text of [four, keyless]) {
      expect(text).toContain('**Source:** NASA FIRMS');
      expect(text).not.toContain('whole UTC days');
    }
  });
});

describe('a fire power that is missing (D9)', () => {
  const HEADER = 'latitude,longitude,acq_date,acq_time,satellite,confidence,frp,daynight';
  const row = (frp: string): string => `9.5,20,2027-01-01,1200,N20,nominal,${frp},D`;
  const peak = async (...frp: string[]): Promise<string | undefined> => {
    const { text } = await ask({ latitude: 9.5, longitude: 20 }, { code: 'td', rows: parseFIRMSCsv([HEADER, ...frp.map(row)].join('\n')) });
    return text.split('\n').find((line) => line.startsWith('**Peak intensity:**'));
  };

  it.each(['', 'n/a'])('"%s" alone is not reported', async (frp) => {
    expect(await peak(frp)).toBe('**Peak intensity:** not reported');
  });
  it('a negative value is no reading', async () => {
    for (const frp of [['-1'], ['', '-1'], ['-1', '']]) expect(await peak(...frp)).toBe('**Peak intensity:** not reported');
    for (const frp of [['-1', '0'], ['0', '-1'], ['0', '']]) expect(await peak(...frp)).toBe('**Peak intensity:** 0.0 MW (fire radiative power)');
  });
  it('beside a reading, the reading stands, also a real 0', async () => {
    expect(await peak('', '3.2')).toBe('**Peak intensity:** 3.2 MW (fire radiative power)');
    expect(await peak('', '0')).toBe('**Peak intensity:** 0.0 MW (fire radiative power)');
  });
  it('a cluster with a reading has no mark', () => {
    expect(clusterDetections([seen(9.5, 20, 1)], 9.5, 20)[0]).not.toHaveProperty('frpMissing');
  });
});

describe('the size and the age of a mapped fire (D5, D10)', () => {
  const fire = async (attributes: Record<string, unknown>): Promise<string> => (await ask(
    { latitude: 38.5816, longitude: -121.4944 },
    { code: 'us', outlines: [{
      poly_IncidentName: 'Test', attr_IncidentTypeCategory: 'WF', attr_PercentContained: 10,
      attr_InitialLatitude: 38.6, attr_InitialLongitude: -121.5, attr_FireDiscoveryDateTime: NOW - 48 * HOUR, ...attributes
    }] }
  )).text;
  const IRWIN = '{ABC}';
  /** The size line with the incident list beside the outline; `field` is the id field of the outline. */
  const listed = async (
    mapped: number | null, own: number | null, incident: number | null, field = 'attr_IrwinID', detail = 'standard',
    sizes: Record<string, number> = {}
  ): Promise<string | undefined> => {
    const { text } = await ask({ latitude: 38.5816, longitude: -121.4944, source: 'nifc', detail }, {
      code: 'us',
      outlines: [{
        poly_IncidentName: 'Probe', [field]: IRWIN, attr_IncidentTypeCategory: 'WF', attr_InitialLatitude: 38.6,
        attr_InitialLongitude: -121.5, attr_PercentContained: 10, poly_GISAcres: mapped, attr_IncidentSize: own, ...sizes
      }],
      reports: [{
        IncidentName: 'Probe', IrwinID: 'abc', IncidentTypeCategory: 'WF', InitialLatitude: 38.6, InitialLongitude: -121.5,
        PercentContained: 5, IncidentSize: incident
      }]
    });
    return text.split('\n').find((line) => line.startsWith('**Size:**'));
  };
  const BOTH = '**Size:** 2346 acres (949 hectares) mapped, 13648 acres (5523 hectares) reported';

  it.each(['attr_IrwinID', 'poly_IRWINID'])('the size in the incident list counts too, matched by %s', async (field) => {
    for (const detail of ['summary', 'standard', 'full']) expect(await listed(2346, null, 13648, field, detail)).toBe(BOTH);
    expect(await listed(2346, 2346, 13648, field)).toBe(BOTH);
    expect(await listed(2346, 13648, 2346, field)).toBe(BOTH);
    expect(await listed(2346, null, null, field)).toBe('**Size:** 2346 acres (949 hectares)');
    expect(await listed(2346, null, 2400, field)).toBe('**Size:** 2346 acres (949 hectares)');
  });
  it.each(['attr_CalculatedAcres', 'attr_FinalAcres'])('without a mapped size in the outline, %s is compared', async (size) => {
    const other = (acres: number | null, own: number | null, incident: number | null): Promise<string | undefined> =>
      listed(null, own, incident, 'attr_IrwinID', 'standard', acres === null ? {} : { [size]: acres });
    expect(await other(2346, 13648, null)).toBe(BOTH);
    expect(await other(2346, null, 13648)).toBe(BOTH);
    expect(await other(2346, 2400, null)).toBe('**Size:** 2346 acres (949 hectares)');
  });
  it('a size that is only reported is printed as reported', async () => {
    const REPORTED = '**Size:** 13648 acres (5523 hectares) reported';
    expect(await listed(null, 13648, null)).toBe(REPORTED);
    expect(await listed(null, null, 13648)).toBe(REPORTED);
    expect(await listed(0, 2346, 13648)).toBe(REPORTED);
    expect(await listed(null, null, null)).toBe('**Size:** not reported');
  });
  it('a tenth exactly is not more than a tenth', async () => {
    expect(await size(9.04, 9.944)).toBe('**Size:** 9 acres (4 hectares)');
    expect(await size(9.944, 9.04)).toBe('**Size:** 10 acres (4 hectares)');
    expect(await size(9.04, 9.95)).toBe('**Size:** 9 acres (4 hectares) mapped, 10 acres (4 hectares) reported');
  });
  it('sizes that read the same in whole acres get a decimal', async () => {
    expect(await size(3.6, 4.4)).toBe('**Size:** 3.6 acres (1.5 hectares) mapped, 4.4 acres (1.8 hectares) reported');
    expect(await size(4.4, 3.6)).toBe('**Size:** 4.4 acres (1.8 hectares) mapped, 3.6 acres (1.5 hectares) reported');
    expect(await size(0.02, 0.3)).toBe('**Size:** under 0.1 acre (under 0.1 hectare) mapped, 0.3 acres (0.1 hectares) reported');
    expect(await size(0.3, 0.34)).toBe('**Size:** under 1 acre (under 1 hectare)');
  });
  const size = async (mapped: number, reported?: number): Promise<string | undefined> =>
    (await fire({ poly_GISAcres: mapped, attr_IncidentSize: reported })).split('\n').find((line) => line.startsWith('**Size:**'));

  it('prints both sizes when they differ by more than a tenth, whichever is larger', async () => {
    expect(await size(2346, 13648)).toBe('**Size:** 2346 acres (949 hectares) mapped, 13648 acres (5523 hectares) reported');
    expect(await size(1965, 744)).toBe('**Size:** 1965 acres (795 hectares) mapped, 744 acres (301 hectares) reported');
  });
  it('prints one size otherwise', async () => {
    expect(await size(1000, 1100)).toBe('**Size:** 1000 acres (405 hectares)');
    expect(await size(1000)).toBe('**Size:** 1000 acres (405 hectares)');
    expect(await size(20.6, 21.4)).toBe('**Size:** 21 acres (8 hectares)');
  });
  it('never prints a size of 0', async () => {
    expect(await size(0.3)).toBe('**Size:** under 1 acre (under 1 hectare)');
    expect(await size(1)).toBe('**Size:** 1 acres (under 1 hectare)');
  });
  it('gives no day count for a discovery ahead of the clock', async () => {
    const text = await fire({ poly_GISAcres: 50, attr_FireDiscoveryDateTime: NOW + HOUR });
    expect(text).toContain('**Discovery Date:** Jan 1, 2027');
    expect(text).not.toContain('**Days Active:**');
    expect(await fire({ poly_GISAcres: 50 })).toContain('**Days Active:** 2');
  });
});
