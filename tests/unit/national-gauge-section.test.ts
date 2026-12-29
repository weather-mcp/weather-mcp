/**
 * The section of the national river and lake gauges (`src/handlers/nationalGaugeSection.ts`) on its own: routing, the
 * wait and the log lines. Plain fakes stand in for the services and for Nominatim. Ordinary rows fake `Date` only;
 * deadline rows fake every timer (G133).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import {
  buildNationalGaugeSection,
  fetchNationalGaugeSection,
  nationalGaugeSectionText
} from '../../src/handlers/nationalGaugeSection.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import {
  formatNationalGaugeSection,
  nationalStationsToAsk,
  selectNationalGauges,
  type NationalGauge,
  type NationalGaugeCountry,
  type NationalGaugeSource,
  type NationalReadings,
  type NationalStation
} from '../../src/utils/nationalGauges.js';
import {
  ANNEMASSE, BERN, DAUGAVPILS, KONSTANZ, LATVIAN_GAUGES, RIGA, SWISS_GAUGES, SWISS_NOW, TUKUMS, ZERMATT, madeGauge, splitGauges
} from '../helpers/nationalGaugeFixtures.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

const MIN = 60_000;
type Point = readonly [latitude: number, longitude: number];
/** The Swiss clock serves both: the Latvian hour then ended 76 minutes ago. */
const NOW = SWISS_NOW;
const EXPIRED = ['Swiss river gauge section omitted: wait expired', { service: 'FoenRivers' }];

function fakeSource(
  country: NationalGaugeCountry,
  over: { list?: () => Promise<NationalStation[]>; values?: () => Promise<NationalReadings>; gauges?: readonly NationalGauge[] } = {}
) {
  const { stations, readings } = splitGauges(over.gauges ?? (country === 'ch' ? SWISS_GAUGES : LATVIAN_GAUGES));
  const getStations = vi.fn(over.list ?? (async () => stations));
  const getReadings = vi.fn(over.values ?? (async () => readings));
  const source: NationalGaugeSource = { country, getStations, getReadings };
  return { source, getStations, getReadings };
}
const both = () => {
  const ch = fakeSource('ch');
  const lv = fakeSource('lv');
  return { ch, lv, sources: [ch.source, lv.source] };
};
const expected = (country: NationalGaugeCountry, point: Point): string =>
  formatNationalGaugeSection(
    selectNationalGauges(country === 'ch' ? SWISS_GAUGES : LATVIAN_GAUGES, country, ...point, 3, NOW), country, METRIC_PREFERENCES, 'standard'
  );

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);
/** One whole turn of the event loop, twice, so that every late handler has run. */
const settled = async (): Promise<void> => {
  for (let i = 0; i < 2; i++) await new Promise(resolve => setImmediate(resolve));
};

let warn: MockInstance;
let info: MockInstance;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const build = (
  sources: readonly NationalGaugeSource[],
  point: Point,
  country?: unknown,
  lookup?: ReturnType<typeof nominatimWithMock>
): Promise<string> =>
  buildNationalGaugeSection(sources, lookup?.service, ...point, country as string | undefined, METRIC_PREFERENCES, 'standard');

describe('the routing', () => {
  it.each<[string, NationalGaugeCountry, Point]>([['ch', 'ch', BERN], ['CH', 'ch', BERN], ['lv', 'lv', DAUGAVPILS], ['LV', 'lv', DAUGAVPILS]])(
    'a place saved with %s: its own service alone, no lookup, nothing about the place sent',
    async (code, country, point) => {
      const { ch, lv, sources } = both();
      const lookup = nominatimWithMock(async () => 'de');
      const text = await build(sources, point, code, lookup);
      expect(text).toBe(expected(country, point));
      expect(text).not.toBe('');
      const [asked, quiet] = country === 'ch' ? [ch, lv] : [lv, ch];
      expect(asked.getStations.mock.calls).toEqual([[]]);
      expect(asked.getReadings.mock.calls).toEqual([[]]);
      expect(quiet.getStations).not.toHaveBeenCalled();
      expect(quiet.getReadings).not.toHaveBeenCalled();
      expect(lookup.reverseCountry).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(info).not.toHaveBeenCalled();
    }
  );

  it.each<[string, unknown]>([['no code', undefined], ['null', null], ['an empty code', ''], ['a code that is no text', 5]])(
    '%s: one lookup, then the section',
    async (_name, code) => {
      const lookup = nominatimWithMock(async () => 'ch');
      expect(await build(both().sources, BERN, code, lookup)).toBe(expected('ch', BERN));
      expect(lookup.reverseCountry.mock.calls).toEqual([[...BERN]]);
    }
  );

  it.each<[string, Point, string | undefined]>([
    ['Konstanz, de', KONSTANZ, 'de'], ['Annemasse, FR', ANNEMASSE, 'FR'], ['Riga, lt', RIGA, 'lt'],
    // The box decides before a saved code does (G99).
    ['Berlin, ch', [52.52, 13.4], 'ch'], ['Berlin', [52.52, 13.4], undefined], ['Tallinn, lv', [59.437, 24.7536], 'lv']
  ])('%s: no read, no timer, no lookup, no log', async (_name, point, code) => {
    const { ch, lv, sources } = both();
    const lookup = nominatimWithMock(async () => 'ch');
    const timer = vi.spyOn(globalThis, 'setTimeout');
    expect(await build(sources, point, code, lookup)).toBe('');
    for (const { getStations, getReadings } of [ch, lv]) {
      expect(getStations).not.toHaveBeenCalled();
      expect(getReadings).not.toHaveBeenCalled();
    }
    expect(timer).not.toHaveBeenCalled();
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it.each<[string, Point, string | null]>([['Konstanz', KONSTANZ, 'de'], ['Annemasse', ANNEMASSE, 'fr'], ['Konstanz, no country', KONSTANZ, null]])(
    '%s has Swiss stations in reach, and only the country keeps the section away',
    async (_name, point, answer) => {
      expect(await build(both().sources, point, 'ch')).toContain('## Measured Rivers and Lakes (Switzerland)');
      const lookup = nominatimWithMock(async () => answer);
      expect(await build(both().sources, point, undefined, lookup)).toBe('');
      expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalled();
      expect(info).not.toHaveBeenCalled();
    }
  );

  it.each<[string, Point]>([['Zermatt', ZERMATT], ['Tukums', TUKUMS]])(
    '%s, no station in reach: no lookup, and nothing is said', async (_name, point) => {
      const lookup = nominatimWithMock(async () => 'ch');
      expect(await build(both().sources, point, undefined, lookup)).toBe('');
      expect(lookup.reverseCountry).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(info).not.toHaveBeenCalled();
    });

  it('only stations with nothing to show in reach: no lookup', async () => {
    const lookup = nominatimWithMock(async () => 'ch');
    const { source } = fakeSource('ch', { gauges: [madeGauge('ch', { id: '1' }, 500, NOW - 6 * 60 * MIN - 1)] });
    expect(await build([source], BERN, undefined, lookup)).toBe('');
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });

  it('a failed lookup, or no lookup service, is not Switzerland', async () => {
    const lookup = nominatimWithMock(async () => { throw new Error('down'); });
    expect(await build(both().sources, BERN, undefined, lookup)).toBe('');
    // The resolver's own line, and none of this section (G244).
    expect(warn.mock.calls.map(([line]) => String(line))).toEqual([expect.stringContaining('Reverse country lookup failed')]);
    expect(await build(both().sources, BERN)).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('the handler\'s lookup is used when it is given', async () => {
    const lookup = nominatimWithMock(async () => 'ch');
    const shared = vi.fn(async () => ({ countryCode: 'ch', lookupFailed: false }));
    expect(await fetchNationalGaugeSection(both().sources, lookup.service, ...BERN, undefined, shared)).not.toBeNull();
    expect(shared).toHaveBeenCalledTimes(1);
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
  });

  it('both reads are open at the same time', async () => {
    const { source, getStations, getReadings } = fakeSource('ch', { list: () => never(), values: () => never() });
    vi.useFakeTimers({ now: NOW });
    const pending = fetchNationalGaugeSection([source], undefined, ...BERN, 'ch');
    await vi.advanceTimersByTimeAsync(0);
    expect([getStations.mock.calls.length, getReadings.mock.calls.length]).toEqual([1, 1]);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await pending).toBeNull();
  });
});

describe('a failure', () => {
  it.each(['list', 'values'] as const)('of the %s: one warn with class and code only, and none when the service logged it', async step => {
    const boom = Object.assign(new Error('Bern at 46.948, 7.4474'), { code: 'EBOOM' });
    const failing = (error: Error) => [fakeSource('ch', { [step]: async () => { throw error; } }).source];
    expect(await build(failing(boom), BERN, 'ch')).toBe('');
    expect(warn.mock.calls).toEqual([
      ['Swiss river gauge section omitted', { service: 'FoenRivers', reason: 'section', errorClass: 'Error', code: 'EBOOM' }]
    ]);
    warn.mockClear();
    const logged = new Error('logged');
    markLogged(logged);
    expect(await build(failing(logged), BERN, 'ch')).toBe('');
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('in the text: one warn and no section, and no parts give no text', () => {
    const broken = { country: 'lv', gauges: [null] } as never;
    expect(nationalGaugeSectionText(broken, ...RIGA, METRIC_PREFERENCES, 'standard', NOW)).toBe('');
    expect(warn.mock.calls.map(([line]) => line)).toEqual(['Latvian river gauge section omitted']);
    expect(nationalGaugeSectionText(null, ...RIGA, METRIC_PREFERENCES, 'standard', NOW)).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('the wait', () => {
  it.each(['list', 'values', 'country'])('parked at the %s: no section at 6,000 ms, not before', async parked => {
    const { source } = fakeSource('ch', {
      ...(parked === 'list' ? { list: () => never<NationalStation[]>() } : {}),
      ...(parked === 'values' ? { values: () => never<NationalReadings>() } : {})
    });
    const lookup = nominatimWithMock(parked === 'country' ? () => never() : async () => 'ch');
    vi.useFakeTimers({ now: NOW });
    let answer: unknown = 'pending';
    void fetchNationalGaugeSection([source], lookup.service, ...BERN, undefined).then(parts => { answer = parts; });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(answer).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBeNull();
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(parked === 'country' ? 1 : 0);
    expect(info.mock.calls).toEqual([EXPIRED]);
    expect(vi.getTimerCount()).toBe(0);
  });

  // No timer fires here: each fake moves the clock, as synchronous work does (G293).
  it.each<[string, number, number, boolean]>([
    ['list', 5_999, 1, true], ['list', 6_000, 0, false],
    ['search', 5_999, 1, true], ['search', 6_000, 0, false],
    ['country', 5_999, 1, true], ['country', 6_000, 1, false]
  ])('the step %s takes %i ms: %i lookups, section %s', async (step, takes, lookups, shown) => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const pass = (name: string): void => {
      if (name === step) { now += takes; step = 'done'; }
    };
    const { stations, readings } = splitGauges(SWISS_GAUGES);
    // The first look at a station's place is the search.
    const watched = stations.map(({ latitude, ...rest }) => ({ ...rest, get latitude() { return latitude; } }));
    const searched: NationalReadings = new Map(readings);
    const getReading = searched.get.bind(searched);
    vi.spyOn(searched as Map<string, object>, 'get').mockImplementation(id => { pass('search'); return getReading(id); });
    const { source } = fakeSource('ch', { list: async () => { pass('list'); return watched; }, values: async () => searched });
    const lookup = nominatimWithMock(async () => { pass('country'); return 'ch'; });
    const parts = await fetchNationalGaugeSection([source], lookup.service, ...BERN, undefined);
    expect(parts !== null).toBe(shown);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(lookups);
    expect(info.mock.calls).toEqual(shown ? [] : [EXPIRED]);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(['list', 'values', 'country'])('a %s that fails after the wait is handled and adds no line of this section', async step => {
    let fail!: (error: Error) => void;
    const late = <T>(): Promise<T> => new Promise<T>((_resolve, reject) => { fail = reject; });
    const { source } = fakeSource('ch', {
      ...(step === 'list' ? { list: () => late<NationalStation[]>() } : {}),
      ...(step === 'values' ? { values: () => late<NationalReadings>() } : {})
    });
    const lookup = nominatimWithMock(step === 'country' ? () => late() : async () => 'ch');
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'], now: NOW });
      const pending = fetchNationalGaugeSection([source], lookup.service, ...BERN, undefined);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await pending).toBeNull();
      fail(new Error('late'));
      await settled();
      expect(unhandled).not.toHaveBeenCalled();
      // The resolver owns the line about its own failure (G244).
      expect(warn.mock.calls.map(([line]) => String(line).includes('Reverse country lookup failed'))).toEqual(step === 'country' ? [true] : []);
      expect(info.mock.calls).toEqual([EXPIRED]);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('the ages are those of the clock that is handed over', async () => {
    const parts = await fetchNationalGaugeSection(both().sources, undefined, ...DAUGAVPILS, 'lv');
    const text = (nowMs: number): string => nationalGaugeSectionText(parts, ...DAUGAVPILS, METRIC_PREFERENCES, 'standard', nowMs);
    expect(text(NOW)).toContain('ended 1.3 hours ago)');
    expect(text(NOW + 2 * 60 * MIN)).toContain('ended 3.3 hours ago — stale, older than 3 hours)');
    expect(text(NOW + 5 * 60 * MIN)).toBe('');
  });
});

describe('a source that is asked by station number', () => {
  /** As the service: only the stations that were asked for. */
  function numbered(over: { list?: () => Promise<NationalStation[]>; values?: () => Promise<NationalReadings>; gauges?: readonly NationalGauge[] } = {}) {
    const { stations, readings } = splitGauges(over.gauges ?? SWISS_GAUGES);
    const getStations = vi.fn(over.list ?? (async () => stations));
    const getReadings = vi.fn(over.values
      ?? (async (ids: readonly string[]) => new Map([...readings].filter(([id]) => ids.includes(id)))));
    const source: NationalGaugeSource = { country: 'ch', byStation: true, getStations, getReadings };
    return { source, stations, getStations, getReadings };
  }

  it('Bern: the list, then the country, then one request for the stations in reach; the text of a national read', async () => {
    const { source, stations, getStations, getReadings } = numbered();
    const lookup = nominatimWithMock(async () => {
      expect(getStations).toHaveBeenCalledTimes(1);
      expect(getReadings).not.toHaveBeenCalled();
      return 'ch';
    });
    expect(await build([source], BERN, undefined, lookup)).toBe(expected('ch', BERN));
    const asked = nationalStationsToAsk(stations, ...BERN);
    expect(asked.length).toBeGreaterThan(3);
    expect(asked.length).toBeLessThanOrEqual(12);
    expect(getReadings.mock.calls).toEqual([[asked]]);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
  });

  it.each<[string, string | null]>([['fr', 'fr'], ['no country', null]])('%s at Annemasse: no number is sent', async (_name, answer) => {
    const { source, getReadings } = numbered();
    const lookup = nominatimWithMock(async () => answer);
    expect(await build([source], ANNEMASSE, undefined, lookup)).toBe('');
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(1);
    expect(getReadings).not.toHaveBeenCalled();
  });

  it('no station in reach: no lookup and no request for values', async () => {
    const { source, getReadings } = numbered();
    const lookup = nominatimWithMock(async () => 'ch');
    expect(await build([source], ZERMATT, undefined, lookup)).toBe('');
    expect(lookup.reverseCountry).not.toHaveBeenCalled();
    expect(getReadings).not.toHaveBeenCalled();
  });

  it('a failure of the values: one warn, no section', async () => {
    const { source } = numbered({ values: async () => { throw new Error('down'); } });
    expect(await build([source], BERN, 'ch')).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  // No timer fires here: each fake moves the clock, as synchronous work does (G293).
  it.each<[string, number, number, number, boolean]>([
    ['list', 5_999, 1, 1, true], ['list', 6_000, 0, 0, false],
    ['country', 5_999, 1, 1, true], ['country', 6_000, 1, 0, false],
    ['values', 5_999, 1, 1, true], ['values', 6_000, 1, 1, false]
  ])('the step %s takes %i ms: %i lookups, %i requests for values, section %s', async (step, takes, lookups, asked, shown) => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const pass = (name: string): void => { if (name === step) now += takes; };
    const { stations, readings } = splitGauges(SWISS_GAUGES);
    const { source, getReadings } = numbered({
      list: async () => { pass('list'); return stations; },
      values: async () => { pass('values'); return readings; }
    });
    const lookup = nominatimWithMock(async () => { pass('country'); return 'ch'; });
    expect((await fetchNationalGaugeSection([source], lookup.service, ...BERN, undefined)) !== null).toBe(shown);
    expect(lookup.reverseCountry).toHaveBeenCalledTimes(lookups);
    expect(getReadings).toHaveBeenCalledTimes(asked);
    expect(info.mock.calls).toEqual(shown ? [] : [EXPIRED]);
  });
});
