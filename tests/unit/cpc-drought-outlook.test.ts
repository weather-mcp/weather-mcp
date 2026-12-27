/**
 * NOAA CPC drought outlook: the reading of the two maps, the date rules and the exact text of the line.
 * Limits are literals (G160). The point answers are the ones recorded on 2026-12-27.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CPC_DROUGHT_LAYER_PATHS,
  CPC_DROUGHT_MAX_FEATURES,
  CPC_DROUGHT_MAX_RESPONSE_BYTES,
  CPC_DROUGHT_REQUEST_TIMEOUT_MS,
  DROUGHT_OUTLOOK_WAIT_MS,
  MONTHLY_DROUGHT_UNUSABLE_MESSAGE,
  SEASONAL_DROUGHT_UNUSABLE_MESSAGE,
  SEASONAL_MAX_ISSUE_AGE_DAYS,
  SEASONAL_MAX_TARGET_DAYS,
  cpcDroughtQueryParams,
  formatDroughtOutlookLine,
  isDroughtMapCurrent,
  parseMonthlyDroughtOutlook,
  parseSeasonalDroughtOutlook
} from '../../src/utils/cpcDroughtOutlook.js';

type Attributes = Record<string, unknown>;
const body = (...attributes: Attributes[]): Record<string, unknown> => ({
  displayFieldName: 'outlook',
  features: attributes.map((a) => ({ attributes: a }))
});
const monthlyAttributes = (outlook: unknown = 'Persistence', fcst_date: unknown = '11/30/2026', target: unknown = 'Dec 2026'): Attributes =>
  ({ outlook, fcst_date, target });
const seasonalAttributes = (outlook: unknown = 'Improvement', fcst_date: unknown = '12/17/2026', target: unknown = 'March 31'): Attributes =>
  ({ outlook, fcst_date, target });
const monthly = (...args: Parameters<typeof monthlyAttributes>) => parseMonthlyDroughtOutlook(body(monthlyAttributes(...args)));
const seasonal = (...args: Parameters<typeof seasonalAttributes>) => parseSeasonalDroughtOutlook(body(seasonalAttributes(...args)));
const GAP = { kind: 'gap' } as const;
const NOW = Date.parse('2026-12-27T07:15:00Z');
const LABEL = '**Drought outlook (NOAA Climate Prediction Center, at this point, not the whole county):**';

describe('the constants', () => {
  it('has the limits that the design settled', () => {
    expect(CPC_DROUGHT_MAX_RESPONSE_BYTES).toBe(65_536);
    expect(CPC_DROUGHT_MAX_FEATURES).toBe(16);
    expect(CPC_DROUGHT_REQUEST_TIMEOUT_MS).toBe(30_000);
    expect(DROUGHT_OUTLOOK_WAIT_MS).toBe(6_000);
    expect(SEASONAL_MAX_ISSUE_AGE_DAYS).toBe(42);
    expect(SEASONAL_MAX_TARGET_DAYS).toBe(130);
    expect(CPC_DROUGHT_LAYER_PATHS).toEqual({
      monthly: '/vector/rest/services/outlooks/cpc_drought_outlk/MapServer/1/query',
      seasonal: '/vector/rest/services/outlooks/cpc_drought_outlk/MapServer/4/query'
    });
  });

  it('asks for three fields at the 2 dp point, without the geometry', () => {
    expect(cpcDroughtQueryParams(39.7392, -104.9903)).toEqual({
      geometry: '-104.99,39.74',
      geometryType: 'esriGeometryPoint',
      inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects',
      outFields: 'outlook,fcst_date,target',
      returnGeometry: 'false',
      f: 'json'
    });
  });
});

describe.each([
  ['monthly', parseMonthlyDroughtOutlook, monthlyAttributes, MONTHLY_DROUGHT_UNUSABLE_MESSAGE] as const,
  ['seasonal', parseSeasonalDroughtOutlook, seasonalAttributes, SEASONAL_DROUGHT_UNUSABLE_MESSAGE] as const
])('the %s parser', (name, parse, attributes, unusable) => {
  it('names its map in the refusal', () => {
    expect(unusable).toBe(`NOAA ${name} drought outlook returned an unusable response`);
  });

  it.each(['No_Drought', 'Persistence', 'Improvement', 'Removal', 'Development', 'Worsens'])('reads %s', (word) => {
    expect(parse(body(attributes(word)))).toMatchObject({ kind: 'area', word });
  });

  it('never reads the flags: Worsens has 0 in all four', () => {
    const zeros = { fid_persis: 0, fid_improv: 0, fid_remove: 0, fid_dev: 0 };
    expect(parse(body({ ...attributes('Worsens'), ...zeros }))).toMatchObject({ word: 'Worsens' });
    let reads = 0;
    const counted = attributes('Worsens');
    for (const flag of Object.keys(zeros)) {
      Object.defineProperty(counted, flag, { enumerable: true, get: () => { reads++; return 0; } });
    }
    expect(parse(body(counted))).toMatchObject({ word: 'Worsens' });
    expect(reads).toBe(0);
  });

  it('reads an empty list as a gap', () => {
    expect(parse({ features: [] })).toEqual({ kind: 'gap' });
  });

  it('accepts equal features, 16 of them at most', () => {
    const same = (count: number) => body(...Array.from({ length: count }, () => attributes()));
    expect(parse(same(2))).toEqual(parse(same(1)));
    expect(parse(same(16))).toEqual(parse(same(1)));
    expect(() => parse(same(17))).toThrow(unusable);
  });

  const first = attributes();
  it.each<[string, unknown]>([
    ['an empty body', ''],
    ['a cut answer', '{"features":[{"attributes":{"outl'],
    ['null', null],
    ['a list', []],
    ['an error body', { error: { code: 400, message: 'x' } }],
    ['an error beside features', { error: { code: 400 }, features: [] }],
    ['no features', {}],
    ['features that are no list', { features: {} }],
    ['a partial answer', { ...body(first), exceededTransferLimit: true }],
    ['a partial empty answer', { features: [], exceededTransferLimit: true }],
    ['a feature that is null', { features: [null] }],
    ['a feature with no attributes', { features: [{}] }],
    ['a usable feature beside a broken one', { features: [{ attributes: first }, {}] }],
    ['an unknown word', body(attributes('Abnormal'))],
    ['a word in another case', body(attributes('worsens'))],
    ['constructor as the word', body(attributes('constructor'))],
    ['a word that is null', body(attributes(null))],
    ['a list that prints as a word', body(attributes(['Worsens']))],
    ['two words', body(attributes('Persistence'), attributes('Improvement'))],
    ['an unreal issue date', body(attributes('Persistence', '2/30/2026'))],
    ['an ISO issue date', body(attributes('Persistence', '2026-12-17'))],
    ['an issue date as a number', body(attributes('Persistence', 1796342400000))],
    ['no issue date', body(attributes('Persistence', null))],
    ['a target that is null', body({ ...first, target: null })],
    ['a target with an unknown month', body({ ...first, target: name === 'monthly' ? 'Foo 2026' : 'Foo 31' })],
    ['constructor as the month', body({ ...first, target: name === 'monthly' ? 'constructor 2026' : 'constructor 31' })]
  ])('refuses %s', (_name, value) => {
    expect(() => parse(value)).toThrow(new Error(unusable));
  });
});

describe('the monthly dates', () => {
  it.each<[string, string, { issued: string; validTo: string; month: string; year: number }]>([
    ['11/30/2026', 'Dec 2026', { issued: '2026-11-30', validTo: '2026-12-31', month: 'December', year: 2026 }],
    ['12/31/2026', 'Jan 2027', { issued: '2026-12-31', validTo: '2027-01-31', month: 'January', year: 2027 }],
    ['1/31/2028', 'February 2028', { issued: '2028-01-31', validTo: '2028-02-29', month: 'February', year: 2028 }],
    ['2/28/2027', 'Feb 2027', { issued: '2027-02-28', validTo: '2027-02-28', month: 'February', year: 2027 }],
    ['5/1/2027', 'May 2027', { issued: '2027-05-01', validTo: '2027-05-31', month: 'May', year: 2027 }]
  ])('issued %s for %s', (issued, target, expected) => {
    expect(monthly('Removal', issued, target)).toEqual({ kind: 'area', word: 'Removal', ...expected });
  });

  it.each([
    ['two months after the issue', '11/30/2026', 'Jan 2027'],
    ['the month before the issue', '11/30/2026', 'Oct 2026'],
    ['the right month of another year', '11/30/2026', 'Dec 2027'],
    ['January of the issue year', '12/31/2026', 'Jan 2026'],
    ['no year', '11/30/2026', 'December']
  ])('refuses a target of %s', (_name, issued, target) => {
    expect(() => monthly('Removal', issued, target)).toThrow(MONTHLY_DROUGHT_UNUSABLE_MESSAGE);
  });

  it('refuses the same word with two issue dates or two targets', () => {
    expect(() => parseMonthlyDroughtOutlook(body(monthlyAttributes(), monthlyAttributes('Persistence', '11/29/2026')))).toThrow();
    expect(() => parseMonthlyDroughtOutlook(body(monthlyAttributes(), monthlyAttributes('Persistence', '11/30/2026', 'Nov 2026')))).toThrow();
  });
});

describe('the seasonal dates', () => {
  it.each([
    ['12/17/2026', 'March 31', '2027-03-31'],
    ['7/16/2026', 'October 31', '2026-10-31'],
    ['7/16/2026', 'Oct 31', '2026-10-31'],
    // The day of issue itself is still "on or after".
    ['3/31/2027', 'March 31', '2027-03-31'],
    ['11/16/2027', 'February 29', '2028-02-29'],
    // 130 days after the issue.
    ['1/1/2027', 'May 11', '2027-05-11']
  ])('issued %s through %s', (issued, target, validTo) => {
    expect(seasonal('Worsens', issued, target)).toMatchObject({ validTo });
  });

  it.each([
    ['131 days after the issue', '1/1/2027', 'May 12'],
    ['the day before the issue, so a year later', '12/17/2026', 'December 16'],
    ['a day that no near year has', '12/17/2026', 'February 29'],
    ['a day that no year has', '12/17/2026', 'February 30'],
    ['a year', '12/17/2026', 'March 2027']
  ])('refuses a target of %s', (_name, issued, target) => {
    expect(() => seasonal('Worsens', issued, target)).toThrow(SEASONAL_DROUGHT_UNUSABLE_MESSAGE);
  });

  it('refuses the same word with two issue dates or two targets', () => {
    expect(() => parseSeasonalDroughtOutlook(body(seasonalAttributes(), seasonalAttributes('Improvement', '12/16/2026')))).toThrow();
    expect(() => parseSeasonalDroughtOutlook(body(seasonalAttributes(), seasonalAttributes('Improvement', '12/17/2026', 'March 30')))).toThrow();
  });
});

describe('isDroughtMapCurrent', () => {
  const at = (iso: string): number => Date.parse(iso);
  const month = monthly();
  const season = seasonal();
  if (month.kind !== 'area' || season.kind !== 'area') throw new Error('fixture');

  it('uses the monthly map through its last UTC day, with no age limit', () => {
    expect(isDroughtMapCurrent(month, 'monthly', at('2026-12-31T23:59:59Z'))).toBe(true);
    expect(isDroughtMapCurrent(month, 'monthly', at('2027-01-01T00:00:00Z'))).toBe(false);
    expect(isDroughtMapCurrent({ ...month, issued: '2026-11-01' }, 'monthly', at('2026-12-31T12:00:00Z'))).toBe(true);
  });

  it('uses the seasonal map for 42 days after its issue', () => {
    expect(isDroughtMapCurrent(season, 'seasonal', at('2027-01-28T23:59:59Z'))).toBe(true);
    expect(isDroughtMapCurrent(season, 'seasonal', at('2027-01-29T00:00:00Z'))).toBe(false);
  });

  it('uses a seasonal map through its last day', () => {
    const late = { ...season, issued: '2027-03-18' };
    expect(isDroughtMapCurrent(late, 'seasonal', at('2027-03-31T23:59:59Z'))).toBe(true);
    expect(isDroughtMapCurrent(late, 'seasonal', at('2027-04-01T00:00:00Z'))).toBe(false);
  });

  it.each([['monthly', month], ['seasonal', season]] as const)('does not use a %s map issued tomorrow', (map, area) => {
    expect(isDroughtMapCurrent({ ...area, issued: '2026-12-28' }, map, NOW)).toBe(false);
    expect(isDroughtMapCurrent({ ...area, issued: '2026-12-27' }, map, NOW)).toBe(true);
  });
});

describe('formatDroughtOutlookLine', () => {
  it('Denver: both maps with a drought word', () => {
    expect(formatDroughtOutlookLine(monthly(), seasonal(), NOW)).toBe(
      `${LABEL} Forecast for December 2026: drought unchanged (issued 2026-11-30). Forecast through 2027-03-31: drought improves (issued 2026-12-17).`
    );
  });

  it('Chicago: the newer map says No drought, and the line says so', () => {
    expect(formatDroughtOutlookLine(monthly(), seasonal('No_Drought'), NOW)).toBe(
      `${LABEL} Forecast for December 2026: drought unchanged (issued 2026-11-30). Forecast through 2027-03-31: marked "No drought" on the seasonal map (issued 2026-12-17).`
    );
  });

  it('Honolulu: drought develops after a month with none', () => {
    expect(formatDroughtOutlookLine(monthly('No_Drought'), seasonal('Development'), NOW)).toBe(
      `${LABEL} Forecast for December 2026: marked "No drought" on the monthly map (issued 2026-11-30). Forecast through 2027-03-31: drought develops (issued 2026-12-17).`
    );
  });

  it.each([
    ['Persistence', 'drought unchanged'],
    ['Improvement', 'drought improves'],
    ['Removal', 'drought removed'],
    ['Development', 'drought develops'],
    ['Worsens', 'drought worsens']
  ])('%s reads "%s" on both maps', (word, text) => {
    expect(formatDroughtOutlookLine(monthly(word), seasonal(word), NOW)).toBe(
      `${LABEL} Forecast for December 2026: ${text} (issued 2026-11-30). Forecast through 2027-03-31: ${text} (issued 2026-12-17).`
    );
  });

  const none = { m: monthly('No_Drought'), s: seasonal('No_Drought') };
  it.each([
    ['both No drought', none.m, none.s],
    ['both gaps', GAP, GAP],
    ['a gap and No drought', GAP, none.s],
    ['No drought and a gap', none.m, GAP],
    ['both failed', 'failed', 'failed'],
    ['a failure and No drought', 'failed', none.s],
    ['No drought and a failure', none.m, 'failed'],
    ['an old drought word and No drought', monthly('Worsens', '10/31/2026', 'Nov 2026'), none.s]
  ] as const)('gives no line for %s', (_name, m, s) => {
    expect(formatDroughtOutlookLine(m, s, NOW)).toBe('');
  });

  it.each([
    ['failed', 'failed'],
    ['a gap', GAP],
    ['out of date', monthly('No_Drought', '10/31/2026', 'Nov 2026')]
  ] as const)('a monthly map that is %s is "not available here", never "No drought"', (_name, m) => {
    const line = formatDroughtOutlookLine(m, seasonal(), NOW);
    expect(line).toBe(`${LABEL} Monthly outlook: not available here. Forecast through 2027-03-31: drought improves (issued 2026-12-17).`);
    expect(line).not.toMatch(/no drought/i);
  });

  it.each([
    ['failed', 'failed'],
    ['a gap', GAP],
    ['out of date', seasonal('No_Drought', '11/14/2026', 'February 28')]
  ] as const)('a seasonal map that is %s is "not available here", never "No drought"', (_name, s) => {
    const line = formatDroughtOutlookLine(monthly(), s, NOW);
    expect(line).toBe(`${LABEL} Forecast for December 2026: drought unchanged (issued 2026-11-30). Seasonal outlook: not available here.`);
    expect(line).not.toMatch(/no drought/i);
  });
});

describe('the whole answers of the map service for Denver, recorded on 2026-12-27', () => {
  const recorded = (map: string): unknown =>
    JSON.parse(readFileSync(new URL(`../fixtures/cpc-drought-outlook/denver-${map}.json`, import.meta.url), 'utf8'));

  it('the monthly map', () => {
    expect(parseMonthlyDroughtOutlook(recorded('monthly'))).toEqual({
      kind: 'area', word: 'Persistence', issued: '2026-11-30', validTo: '2026-12-31', month: 'December', year: 2026
    });
  });

  it('the seasonal map', () => {
    expect(parseSeasonalDroughtOutlook(recorded('seasonal'))).toEqual({
      kind: 'area', word: 'Improvement', issued: '2026-12-17', validTo: '2027-03-31'
    });
  });

  it('together they give the line', () => {
    expect(formatDroughtOutlookLine(parseMonthlyDroughtOutlook(recorded('monthly')), parseSeasonalDroughtOutlook(recorded('seasonal')), NOW)).toBe(
      `${LABEL} Forecast for December 2026: drought unchanged (issued 2026-11-30). Forecast through 2027-03-31: drought improves (issued 2026-12-17).`
    );
  });
});

describe('in a zone far from UTC (G162)', () => {
  const saved = process.env.TZ;
  afterEach(() => {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  });

  it.each([['Pacific/Kiritimati', 28], ['Pacific/Pago_Pago', 27]])('the text and the limits are the same in %s', (zone, hostDay) => {
    process.env.TZ = zone;
    const lastInstant = Date.parse('2026-12-27T23:59:59Z');
    expect(new Date(lastInstant).getDate()).toBe(hostDay);
    expect(new Date('2026-12-27T00:00:00Z').getDate()).toBe(zone === 'Pacific/Pago_Pago' ? 26 : 27);
    expect(formatDroughtOutlookLine(monthly(), seasonal(), Date.parse('2026-12-31T23:59:59Z'))).toBe(
      `${LABEL} Forecast for December 2026: drought unchanged (issued 2026-11-30). Forecast through 2027-03-31: drought improves (issued 2026-12-17).`
    );
    expect(formatDroughtOutlookLine(monthly(), seasonal(), Date.parse('2027-01-01T00:00:00Z'))).toBe(
      `${LABEL} Monthly outlook: not available here. Forecast through 2027-03-31: drought improves (issued 2026-12-17).`
    );
  });
});
