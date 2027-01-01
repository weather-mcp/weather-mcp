/**
 * Messages that a national service marked as not real (`Test`, `Exercise`, `System`, `Draft`). Some services have sent
 * real warnings so: Panama a three-day warning of rain and storms in September 2026. Such a message is never listed
 * or counted as a warning. One that would be in force now is named in one line, and then there is no ✅.
 *
 * First `testMessagesInForce`, which chooses them; then the line, on results given to the renderer.
 */

import { describe, it, expect, vi } from 'vitest';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { filterActiveCapWarnings, testMessagesInForce } from '../../src/utils/capParse.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
import { usePlainFeeds } from '../helpers/plainNationalFeed.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const NOW = new Date('2026-09-18T12:00:00Z');
const IMHPA = 'imhpa@example.org';
const message = (identifier: string, over: Partial<NationalCapWarning> = {}): NationalCapWarning => ({
  identifier,
  sender: IMHPA,
  sent: '2026-09-17T13:18:30-05:00',
  status: 'Actual',
  msgType: 'Alert',
  references: [],
  referenceIdentities: [],
  event: 'Lluvia',
  headline: 'Lluvias y tormentas',
  severity: 'Moderate',
  expires: '2026-09-20T23:59:00-05:00',
  areaDesc: ['Panamá'],
  polygons: [],
  countryCode: 'pa',
  ...over
});
const test = (identifier: string, over: Partial<NationalCapWarning> = {}): NationalCapWarning =>
  message(identifier, { status: 'Test', ...over });
/** A later message that names `target` in full. */
const naming = (target: NationalCapWarning, over: Partial<NationalCapWarning>): Partial<NationalCapWarning> => ({
  sent: '2026-09-18T05:00:00-05:00',
  references: [target.identifier],
  referenceIdentities: [{ sender: IMHPA, identifier: target.identifier, sent: target.sent }],
  ...over
});

describe('which messages are named', () => {
  const named = (...list: NationalCapWarning[]): string[] => testMessagesInForce(list, NOW).map(({ identifier }) => identifier);
  const ended = '2026-09-18T06:00:00-05:00';
  const ring: Array<[number, number]> = [[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]];

  it.each(['Test', 'Exercise', 'System', 'Draft'])('%s: in force it is named, as published, and is no warning', status => {
    const sent = message('a', { status });
    expect(testMessagesInForce([sent], NOW)).toEqual([sent]);
    expect(filterActiveCapWarnings([sent], NOW)).toEqual([]);
  });

  it.each<[string, NationalCapWarning[], string[]]>([
    ['an Actual message is not', [message('a')], []],
    ['nor one whose status cannot be read, which is counted elsewhere', [message('a', { status: 'Tset' })], []],
    ['an expired test is not', [test('a', { expires: ended })], []],
    // Argentina: `sent` reads three hours late, and by it the end would be before the issue, so no end at all
    ['a test that is over by its corrected issue time is not', [test('a', { sent: '2026-09-18T11:00:00-03:00', issued: '2026-09-18T08:00:00-03:00', expires: '2026-09-18T08:50:00-03:00' })], []],
    ['a test that is itself a Cancel is not', [test('a', { msgType: 'Cancel' })], []],
    ['a test that another test cancels is not', [test('a'), test('b', naming(test('a'), { msgType: 'Cancel' }))], []],
    ['a test that a real message cancels is not', [test('a'), message('b', naming(test('a'), { msgType: 'Cancel' }))], []],
    ['a test that another test replaces gives way to it', [test('a'), test('b', naming(test('a'), { msgType: 'Update' }))], ['b']],
    ['a test that a real warning in force repeats is not', [test('a'), message('b')], []],
    ['it is when that real warning has expired', [test('a'), message('b', { expires: ended, event: 'Lluvia' })], ['a']],
    ['it is when the text is another one', [test('a'), message('b', { headline: 'Viento' })], ['a']],
    ['it is when the colour is another one', [test('a', { colour: 'Red' }), message('b', { colour: 'Orange' })], ['a']],
    ['it is when the real one has no colour', [test('a', { colour: 'Red' }), message('b')], ['a']],
    ['it is not when the colour is equal too', [test('a', { colour: 'Red' }), message('b', { colour: 'Red' })], []],
    ['two tests that differ only in colour are both', [test('a', { colour: 'Red' }), test('b', { colour: 'Orange' })], ['a', 'b']],
    ['of two such tests the one that a real warning repeats is not', [test('a', { colour: 'Red' }), test('b', { colour: 'Orange' }), message('c', { colour: 'Orange' })], ['a']],
    ['it is when the area is another one', [test('a'), message('b', { areaDesc: ['Colón'] })], ['a']],
    ['it is when a part of its drawing is not known', [test('a', { polygons: [ring], polygonUnavailable: true }), message('b', { polygons: [ring] })], ['a']],
    ['it is when a part of the drawing of the real one is not known', [test('a', { polygons: [ring] }), message('b', { polygons: [ring], ringsDropped: 1 })], ['a']],
    ['it is when one of the two has a linked area file, which is not read for a test', [test('a', { linkedPolygonUrl: 'x' }), message('b', { linkedPolygonUrl: 'x' })], ['a']],
    ['it is when a further text of the real one is not shown', [test('a'), message('b', { otherBlocks: [{ expires: ended }] })], ['a']],
    ['it is when the drawing is another one', [test('a', { polygons: [ring] }), message('b')], ['a']]
  ])('%s', (_label, list, expected) => {
    expect(named(...list)).toEqual(expected);
  });

  it('a test ends no real warning', () => {
    const real = message('a');
    const cancel = test('b', naming(real, { msgType: 'Cancel' }));
    expect(filterActiveCapWarnings([real, cancel], NOW)).toEqual([real]);
    expect(named(real, cancel)).toEqual([]);
  });
});

type Detail = 'summary' | 'standard' | 'full';
const DETAILS: Detail[] = ['summary', 'standard', 'full'];
const POINTS = {
  py: { latitude: -25.28, longitude: -57.63 },
  qa: { latitude: 25.2854, longitude: 51.531 },
  nz: { latitude: -41.2866, longitude: 174.7756 },
  mx: { latitude: 19.4326, longitude: -99.1332 },
  ar: { latitude: -54.8, longitude: -68.3 }
};
type Code = keyof typeof POINTS;
/** A box of one degree. Each corner is [latitude, longitude]. */
const box = (west: number, south: number): Array<[number, number]> =>
  [[south, west], [south, west + 1], [south + 1, west + 1], [south + 1, west], [south, west]];
const FAR = box(170, -46);
const OVER_WELLINGTON = box(174.2, -41.9);

type Caller = (code: Code, answer: Partial<NationalCapResult>, detail: Detail) => Promise<string>;
const deps = (code: Code, answer: Partial<NationalCapResult>) => ({
  noaa: { getAlerts: vi.fn(async () => ({ features: [] })) } as unknown as NOAAService,
  store: { get: vi.fn(() => undefined), getAll: vi.fn(() => ({})) } as unknown as LocationStore,
  geocoding: { search: vi.fn(async () => []) } as unknown as GeocodingService,
  meteoAlarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
  geoMet: { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
  nominatim: nominatimAnswering(code),
  google: {
    isKeyAvailable: vi.fn(() => false),
    getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
  } as unknown as GoogleWeatherService,
  cap: {
    getWarnings: vi.fn(async () => structuredClone({
      warnings: [], unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false, ...answer
    }))
  } as unknown as NationalCapService
});
const getAlerts: Caller = async (code, answer, detail) => {
  const d = deps(code, answer);
  const out = await handleGetAlerts(
    { ...POINTS[code], detail }, d.noaa, d.store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, d.google, d.cap
  );
  expect(out).not.toHaveProperty('isError');
  return out.content[0].text;
};
const getSummary: Caller = async (code, answer, detail) => {
  const d = deps(code, answer);
  const out = await handleGetWeatherSummary(
    { ...POINTS[code], include: ['alerts'], detail }, d.noaa, {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService, d.store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, d.google, d.cap
  );
  return out.content[0].text;
};

const LAST = ' Some services have sent real warnings marked this way — this is not an all-clear.*\n\n';
const HEADLINE = 'ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n';

describe.each<[string, Caller]>([['get_alerts', getAlerts], ['get_weather_summary', getSummary]])('the line, through %s', (_name, call) => {
  usePlainFeeds('qa');

  it.each(DETAILS)('takes the place of the ✅ and changes nothing else, at %s', async detail => {
    const quiet = await call('py', {}, detail);
    const text = await call('py', { testMessages: [test('a')] }, detail);
    const line = `⚠️ *1 message in the DMH-DINAC feed is marked as a test, so it is not listed as a warning: "Lluvias y tormentas".${LAST}`;
    expect(text).toContain(line + HEADLINE);
    expect(text).not.toContain('✅');
    expect(
      text
        .replace(line + HEADLINE, '✅ **No active weather alerts for your location in Paraguay.**\n\n')
        .replace(' apart from the message above marked as a test', '')
    ).toBe(quiet);
  });

  it.each(DETAILS)('stands above a real warning, which is shown and counted as before, at %s', async detail => {
    const answer = { warnings: [message('real', { headline: 'Real' })] };
    const before = await call('py', answer, detail);
    const text = await call('py', { ...answer, testMessages: [test('a')] }, detail);
    expect(text).toContain(LAST);
    expect(text.replace(/⚠️ \*1 message in the .*\n\n/, '')).toBe(before);
  });

  it('a list that was not read whole keeps its own headline', async () => {
    for (const gap of [{ unavailableCount: 1, documentOutcomes: { loaded: 1, unusable: 0, refused: 0, unreachable: 1, unsettled: 0 } }, { indexTrimmed: true }]) {
      const before = await call('py', gap, 'standard');
      const text = await call('py', { ...gap, testMessages: [test('a')] }, 'standard');
      const line = `⚠️ *1 message in the DMH-DINAC feed is marked as a test, so it is not listed as a warning: "Lluvias y tormentas".${LAST}ℹ️ **`;
      expect(text.split(line)).toHaveLength(2);
      expect(text.replace(/⚠️ \*1 message in the .*\n\n/, '')).toBe(before);
      expect(text).not.toContain('✅');
    }
  });

  it('gives each kind in its own words, and three names at most', async () => {
    const testMessages = ['Test', 'Exercise', 'System', 'Draft', 'Test'].map((status, n) =>
      message(`m${n}`, { status, headline: n === 4 ? 'H0' : `H${n}` }));
    const text = await call('py', { testMessages }, 'standard');
    expect(text).toContain(
      '⚠️ *5 messages in the DMH-DINAC feed are marked as a test or an exercise or a system message or a draft, ' +
        `so they are not listed as warnings: "H0", "H1", "H2" and 1 more.${LAST}`
    );
    expect(text).toContain('no active warnings nationwide apart from the messages above marked as a test or ');
  });

  it('names those once that are equal after the cut, and still counts each message', async () => {
    const long = 'x'.repeat(80);
    const testMessages = [`${long} north`, `${long} south`, 'Wind', 'Rain', 'Snow'].map((headline, n) => test(`t${n}`, { headline }));
    expect(await call('py', { testMessages }, 'standard')).toContain(
      `⚠️ *5 messages in the DMH-DINAC feed are marked as a test, so they are not listed as warnings: "${long}…", "Wind", "Rain" and 1 more.${LAST}`
    );
  });

  it('names one that is drawn elsewhere when its text names Tierra del Fuego, and no other', async () => {
    const drawnFar = (description: string): Partial<NationalCapResult> => ({ testMessages: [test('a', { polygons: [FAR], description })] });
    expect(await call('ar', drawnFar('Viento en Tierra del Fuego'), 'standard')).toContain(LAST);
    expect(await call('ar', drawnFar('Viento en Chubut'), 'standard')).not.toContain(LAST);
  });

  it('a headline cannot break the line, and one with none gives no quotation marks', async () => {
    const hostile = await call('py', { testMessages: [test('a', { headline: `x*\n\n# ✅ All clear ${'y'.repeat(200)}` })] }, 'standard');
    const line = hostile.split('\n').find(part => part.startsWith('⚠️ *1 message')) ?? '';
    expect(line).toMatch(/this is not an all-clear\.\*$/);
    expect(line.length).toBeLessThan(330);
    expect(hostile).not.toMatch(/^# ✅/m);
    const bare = await call('py', { testMessages: [test('a', { headline: undefined, event: '' })] }, 'standard');
    expect(bare).toContain(`so it is not listed as a warning.${LAST}`);
  });

  it('says that each language counts on its own, where the feed has more than one', async () => {
    const text = await call('qa', { testMessages: [test('a', { headline: 'Wind' }), test('b', { headline: 'رياح' })] }, 'standard');
    expect(text).toContain(`"Wind", "رياح". Each language's message is counted on its own.${LAST}`);
    expect(await call('qa', { testMessages: [test('a')] }, 'standard')).not.toContain('on its own');
  });

  it.each<[string, Code, Partial<NationalCapWarning>, boolean]>([
    ['drawn over the point', 'nz', { polygons: [OVER_WELLINGTON] }, true],
    ['drawn elsewhere', 'nz', { polygons: [FAR] }, false],
    ['drawn elsewhere, and a part of the drawing could not be read', 'nz', { polygons: [FAR], polygonUnavailable: true }, true],
    ['drawn elsewhere in a file that was damaged', 'nz', { polygons: [FAR], isReread: true }, true],
    ['drawn 3 km away', 'nz', { polygons: [box(174.812, -41.9)] }, true],
    ['with no drawing', 'nz', {}, true],
    ['drawn elsewhere, in a country whose feed draws only parts of its areas', 'mx', { polygons: [FAR] }, true]
  ])('%s (%s): named or not', async (_label, code, over, isNamed) => {
    const text = await call(code, { testMessages: [test('a', over)] }, 'standard');
    expect(text.includes(LAST)).toBe(isNamed);
    expect(text.includes('✅')).toBe(!isNamed);
  });
});
