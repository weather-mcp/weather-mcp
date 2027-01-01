/**
 * The Swiss station section (`src/handlers/meteoSwissSection.ts`): the routing order (box, supplied
 * country, a day before today, lists, country `ch`, then `finish` and the files), the order and the
 * number of the MeteoSwiss requests, what a failed file does, the stop rules and the bounded wait.
 * A plain fake stands in for `MeteoSwissService`, answers parsed bodies and caches nothing.
 *
 * The captures in `tests/fixtures/meteoswiss/` were made on 2026-12-16, so the clock is pinned to
 * 2026-12-16T13:00:00Z. `days()` writes a synthetic file where no capture fits, read by the real
 * parser. Ordinary rows fake `Date` only; deadline rows fake every timer, after the fakes are
 * built (G133).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { setImmediate as realHop } from 'node:timers/promises';
import { CacheConfig } from '../../src/config/cache.js';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import {
  startMeteoSwissSection,
  type MeteoSwissSectionHandle,
  type MeteoSwissSource
} from '../../src/handlers/meteoSwissSection.js';
import { MeteoSwissService } from '../../src/services/meteoSwiss.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import {
  parseMeteoSwissFile,
  parseMeteoSwissInventory,
  parseMeteoSwissStations,
  type MeteoSwissFile
} from '../../src/utils/meteoSwissObserved.js';
import { nominatimFrom } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-16T13:00:00.000Z');
const HEADING = '## Measured by MeteoSwiss stations (Switzerland)';

interface Place {
  latitude: number;
  longitude: number;
  elevationM: number;
}
// Elevations as Open-Meteo's elevation service gave them on 2026-12-16.
const BERN: Place = { latitude: 46.948, longitude: 7.447, elevationM: 554 };
const ZURICH: Place = { latitude: 47.377, longitude: 8.541, elevationM: 417 };
const MONTREUX: Place = { latitude: 46.433, longitude: 6.911, elevationM: 395 };
const GRINDELWALD: Place = { latitude: 46.624, longitude: 8.041, elevationM: 1053 };
const KONSTANZ: Place = { latitude: 47.6633, longitude: 9.1753, elevationM: 406 };
const VADUZ: Place = { latitude: 47.141, longitude: 9.5215, elevationM: 464 };
const ANNECY: Place = { latitude: 45.899, longitude: 6.129, elevationM: 451 };
const DENVER: Place = { latitude: 39.74, longitude: -104.99, elevationM: 1600 };

/** Real bytes, Windows-1252. Never read as UTF-8. */
const bytes = (name: string): Buffer => readFileSync(new URL(`../fixtures/meteoswiss/${name}`, import.meta.url));
const STATIONS = parseMeteoSwissStations(bytes('stations.csv'));
const INVENTORY = parseMeteoSwissInventory(bytes('inventory.csv'));
const BER_RECENT = parseMeteoSwissFile(bytes('ber-recent.csv'), 'BER');
const BER_HISTORICAL = parseMeteoSwissFile(bytes('ber-historical.csv'), 'BER');
const SMA_HISTORICAL = parseMeteoSwissFile(bytes('sma-historical.csv'), 'SMA');

/** A synthetic file with the same values on each day, read by the real parser. */
function days(code: string, from: string, to: string, high: string, low: string, precip: string): MeteoSwissFile {
  const rows: string[] = [];
  for (let ms = Date.parse(`${from}T00:00:00Z`); ms <= Date.parse(`${to}T00:00:00Z`); ms += 86_400_000) {
    const [year, month, date] = new Date(ms).toISOString().slice(0, 10).split('-');
    rows.push(`${code};${date}.${month}.${year} 00:00;${high};${low};${precip}`);
  }
  const text = ['station_abbr;reference_timestamp;tre200dx;tre200dn;rre150d0', ...rows].join('\r\n');
  return parseMeteoSwissFile(Buffer.from(text, 'latin1'), code);
}

type Reply = () => Promise<unknown>;
type Answer = MeteoSwissFile | Reply;

/** The steps by name, in order: `stations`, `inventory`, `lookup`, `BER recent`. */
interface Fake {
  service: MeteoSwissSource;
  nominatim: NominatimService;
  calls: string[];
  mostAtOnce: () => number;
}

/** A step with no planned answer is recorded and rejected, so it also shows in `calls`. */
function fakeSwiss(answers: Record<string, Answer> = {}, country: string | null = 'ch'): Fake {
  const calls: string[] = [];
  let running = 0;
  let most = 0;
  const respond = async (name: string, fallback?: unknown): Promise<unknown> => {
    calls.push(name);
    running++;
    most = Math.max(most, running);
    try {
      // Some turns between start and end, so two steps sent together are seen to overlap.
      for (let turn = 0; turn < 5; turn++) await Promise.resolve();
      const answer = name in answers ? answers[name] : fallback;
      if (answer === undefined) throw new Error(`unplanned request ${name}`);
      return typeof answer === 'function' ? await answer() : answer;
    } finally {
      running--;
    }
  };
  return {
    service: {
      getStations: () => respond('stations', STATIONS) as ReturnType<MeteoSwissSource['getStations']>,
      getInventory: () => respond('inventory', INVENTORY) as ReturnType<MeteoSwissSource['getInventory']>,
      getFile: (code, period) => respond(`${code} ${period}`) as Promise<MeteoSwissFile>
    },
    nominatim: nominatimFrom(() => respond('lookup', country) as Promise<string | null>),
    calls,
    mostAtOnce: () => most
  };
}

const LISTS = ['stations', 'inventory'];
const PREPARED = [...LISTS, 'lookup'];
const bernRecent = (): Record<string, Answer> => ({ 'BER recent': BER_RECENT });
const DECEMBER = ['2026-12-01', '2026-12-10'] as const;

function start(
  fake: Fake,
  place: Place,
  range: readonly [string, string] = DECEMBER,
  countryCode?: string,
  nominatim: NominatimService | undefined = fake.nominatim
): MeteoSwissSectionHandle {
  return startMeteoSwissSection(
    fake.service,
    nominatim,
    place.latitude,
    place.longitude,
    range[0],
    range[1],
    countryCode,
    METRIC_PREFERENCES
  );
}

const build = (fake: Fake, place: Place, range?: readonly [string, string], countryCode?: string): Promise<string> =>
  start(fake, place, range, countryCode).finish(place.elevationM);

const failing = (message = 'boom', code?: string): Reply => () =>
  Promise.reject(Object.assign(new Error(message), code === undefined ? {} : { code }));
const failingLogged: Reply = () => {
  const error = new Error('MeteoSwiss request timed out');
  markLogged(error);
  return Promise.reject(error);
};

const lineWith = (text: string, head: string): string | undefined => text.split('\n').find((l) => l.startsWith(head));
const header = (text: string): string | undefined => lineWith(text, '| Date');
const rowCount = (text: string): number => (text.match(/^\| \d{4}-\d\d-\d\d \|/gm) ?? []).length;

function parked(): { reply: (value: unknown) => Reply; answer: () => void; reject: (error: unknown) => void } {
  let answer!: () => void;
  let reject!: (error: unknown) => void;
  const gate = new Promise<void>((res, rej) => {
    answer = res;
    reject = rej;
  });
  return { reply: (value) => () => gate.then(() => value), answer, reject };
}

async function settle(): Promise<void> {
  for (let hop = 0; hop < 4; hop++) await realHop();
}

let warnSpy: MockInstance<typeof logger.warn>;
let infoSpy: MockInstance<typeof logger.info>;
let errorSpy: MockInstance<typeof logger.error>;
let debugSpy: MockInstance<typeof logger.debug>;
let unhandled: unknown[];
const savedCacheEnabled = CacheConfig.enabled;
const onUnhandled = (reason: unknown): void => {
  unhandled.push(reason);
};

const SECTION_WARN = 'Swiss station section omitted';
const EXPIRY_INFO = ['Swiss station section omitted: wait expired', { service: 'MeteoSwiss' }];
const RESOLVER_WARN = 'Reverse country lookup failed; falling back to coordinate routing';
const warnTexts = (): unknown[] => warnSpy.mock.calls.map((call) => call[0]);

beforeEach(() => {
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  errorSpy = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
});

afterEach(async () => {
  (CacheConfig as { enabled: boolean }).enabled = savedCacheEnabled;
  vi.useRealTimers();
  await settle();
  process.off('unhandledRejection', onUnhandled);
  vi.restoreAllMocks();
  expect(unhandled).toEqual([]);
});

const dateOnly = (): void => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
};

describe('startMeteoSwissSection: which files are read', () => {
  beforeEach(dateOnly);

  it('Bern in December 2026: two lists, one lookup and one file, one at a time', async () => {
    const fake = fakeSwiss(bernRecent());
    const text = await build(fake, BERN);
    expect(fake.calls).toEqual([...PREPARED, 'BER recent']);
    expect(fake.mostAtOnce()).toBe(1);
    expect(text.startsWith(`${HEADING}\n\n*High, low and precipitation: Bern / Zollikofen, 4.9 km from the point, elevation 553m.*`)).toBe(true);
    expect(text.endsWith('\n')).toBe(false);
    expect(header(text)).toBe('| Date | High | Low | Precip |');
    expect(rowCount(text)).toBe(10);
    expect(lineWith(text, '| 2026-12-09')).toBe('| 2026-12-09 | 3°C | -2°C | 4.8 mm |');
    expect(lineWith(text, '**Totals:**')).toBe(
      '**Totals:** precipitation 32.8 mm · warmest high 7°C (Dec 10) · coldest low -4°C (Dec 3)'
    );
    expect(text).toContain('may not be checked yet');
    expect(text).not.toContain('In earlier years');
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('Bern across 2025 and 2026: both files, no day lost', async () => {
    const fake = fakeSwiss({ 'BER historical': BER_HISTORICAL, ...bernRecent() });
    const text = await build(fake, BERN, ['2025-12-20', '2026-01-10']);
    expect(fake.calls).toEqual([...PREPARED, 'BER historical', 'BER recent']);
    expect(fake.mostAtOnce()).toBe(1);
    expect(rowCount(text)).toBe(22);
    expect(text).not.toContain('no value');
    expect(lineWith(text, '**Totals:**')).toBe(
      '**Totals:** precipitation 22.2 mm · warmest high 9°C (Dec 20) · coldest low -14°C (Jan 6)'
    );
    expect(text).toContain('In earlier years it may have stood elsewhere.');
  });

  it('Zürich in 1945: the history alone, from a station 187 m higher', async () => {
    const fake = fakeSwiss({ 'SMA historical': SMA_HISTORICAL });
    const text = await build(fake, ZURICH, ['1945-07-01', '1945-07-15']);
    expect(fake.calls).toEqual([...PREPARED, 'SMA historical']);
    expect(text).toContain('High, low and precipitation: Zürich / Fluntern, 2.0 km from the point, elevation 604m.');
    expect(lineWith(text, '**Totals:**')).toBe(
      '**Totals:** precipitation 47.6 mm · warmest high 35°C (Jul 15) · coldest low 8°C (Jul 5)'
    );
  });

  it('Montreux: temperature from one station, then precipitation from another', async () => {
    const fake = fakeSwiss({
      'BOU recent': days('BOU', ...DECEMBER, '5.0', '1.0', ''),
      'VEV recent': days('VEV', ...DECEMBER, '9.0', '3.0', '2.0')
    });
    const text = await build(fake, MONTREUX);
    expect(fake.calls).toEqual([...PREPARED, 'BOU recent', 'VEV recent']);
    expect(fake.mostAtOnce()).toBe(1);
    expect(lineWith(text, '*High and low: ')).toMatch(
      /^\*High and low: Bouveret, 6\.0 km from the point, elevation 374m\. Precipitation: Vevey \/ Corseaux, 8\.5 km /
    );
    // The high of the precipitation station is never shown.
    expect(lineWith(text, '| 2026-12-01')).toBe('| 2026-12-01 | 5°C | 1°C | 2.0 mm |');
  });

  it('on 1 January a range that ends today reads no file of the new year', async () => {
    vi.setSystemTime(Date.parse('2026-01-01T13:00:00Z'));
    const fake = fakeSwiss({ 'BER historical': BER_HISTORICAL, ...bernRecent() });
    const text = await build(fake, BERN, ['2025-12-20', '2026-01-01']);
    expect(fake.calls).toEqual([...PREPARED, 'BER historical']);
    expect(rowCount(text)).toBe(12);
    expect(text).not.toContain('| 2026-01-01 |');
  });

  it('a range that ends today is cut at yesterday', async () => {
    const fake = fakeSwiss({ 'BER recent': days('BER', '2026-12-01', '2026-12-16', '4.0', '1.0', '0.5') });
    const text = await build(fake, BERN, ['2026-12-07', '2026-12-16']);
    expect(rowCount(text)).toBe(9);
    expect(text).not.toContain('| 2026-12-16 |');
    expect(lineWith(text, '**Totals:**')).toContain('precipitation 4.5 mm ·');
  });

  it('above 31 requested days: the totals and no row, also when fewer days are past', async () => {
    const fake = fakeSwiss(bernRecent());
    const text = await build(fake, BERN, ['2026-11-26', '2026-12-27']);
    expect(rowCount(text)).toBe(0);
    expect(text).toContain('Daily rows are shown for ranges up to 31 days.');
  });

  it('the clock is read once: midnight between the phases adds no day', async () => {
    vi.setSystemTime(Date.parse('2026-12-15T23:59:59Z'));
    const fake = fakeSwiss(bernRecent());
    const section = start(fake, BERN, ['2026-12-10', '2026-12-15']);
    await settle();
    vi.setSystemTime(Date.parse('2026-12-16T13:00:00Z'));
    const text = await section.finish(BERN.elevationM);
    expect(rowCount(text)).toBe(5);
    expect(text).not.toContain('| 2026-12-15 |');
  });
});

describe('startMeteoSwissSection: last year in January', () => {
  // Captures of 2027-01-01: `historical` ends on 31 December 2025 and `recent` still holds 2026.
  const YEAR_END = parseMeteoSwissFile(bytes('ber-recent-year-end.csv'), 'BER');
  const LAST_DAYS = ['2026-12-29', '2026-12-31'] as const;
  const BOTH_FILES = [...PREPARED, 'BER historical', 'BER recent'];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2027-01-01T13:12:00Z') });
  });

  it.each(['2027-01-01T13:12:00Z', '2027-01-02T13:12:00Z', '2027-01-20T13:00:00Z'])('Bern, 29 to 31 December 2026, read on %s: the recent file gives the days', async (now) => {
    vi.setSystemTime(Date.parse(now));
    const fake = fakeSwiss({ 'BER historical': BER_HISTORICAL, 'BER recent': YEAR_END });
    const text = await build(fake, BERN, LAST_DAYS);
    expect(fake.calls).toEqual(BOTH_FILES);
    expect(text.split('\n').filter((l) => l.startsWith('| 2026'))).toEqual([
      '| 2026-12-29 | 8°C | 3°C | 0.0 mm |',
      '| 2026-12-30 | 8°C | -1°C | 2.2 mm |',
      '| 2026-12-31 | 7°C | 2°C | 9.4 mm |'
    ]);
    expect(text).toContain('may not be checked yet');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a file that has started again: no section, no warning and no January day', async () => {
    vi.setSystemTime(Date.parse('2027-01-20T13:00:00Z'));
    const january = (code: string): MeteoSwissFile => days(code, '2027-01-01', '2027-01-19', '4.0', '1.0', '0.5');
    const old = (code: string): MeteoSwissFile => days(code, '2025-12-01', '2025-12-31', '9.0', '8.0', '7.0');
    const answers: Record<string, Answer> = {};
    for (const { code } of STATIONS) {
      answers[`${code} historical`] = old(code);
      answers[`${code} recent`] = january(code);
    }
    const fake = fakeSwiss(answers);
    expect(await build(fake, BERN, LAST_DAYS)).toBe('');
    expect(fake.calls).toEqual([...BOTH_FILES, 'MUB historical', 'MUB recent']);
    // Across the year the missing days read "no value" and are counted.
    const text = await build(fakeSwiss(answers), BERN, ['2026-12-30', '2027-01-19']);
    expect(lineWith(text, '| 2026-12-31')).toBe('| 2026-12-31 | no value | no value | no value |');
    expect(lineWith(text, '**Totals:**')).toContain('precipitation 9.5 mm over 19 of 21 days');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a range that the history covers sends the same requests as before', async () => {
    const fake = fakeSwiss({ 'BER historical': BER_HISTORICAL });
    expect(rowCount(await build(fake, BERN, ['2025-12-20', '2025-12-31']))).toBe(12);
    expect(fake.calls).toEqual([...PREPARED, 'BER historical']);
  });

  it('a failed recent file leaves the days of the history, as without it', async () => {
    const fake = fakeSwiss({ 'BER historical': BER_HISTORICAL, 'BER recent': failingLogged });
    const text = await build(fake, BERN, ['2025-12-20', '2026-01-02']);
    expect(fake.calls).toEqual(BOTH_FILES);
    expect(lineWith(text, '| 2025-12-31')).toBe('| 2025-12-31 | 0°C | -8°C | 0.0 mm |');
    expect(lineWith(text, '| 2026-01-01')).toBe('| 2026-01-01 | no value | no value | no value |');
    expect(lineWith(text, '**Totals:**')).toContain('over 12 of 14 days');
  });

  describe('a range that ends on 1 January 2027, read on 2 January', () => {
    /** BER's three series end on this day; the other stations stay open. */
    const closedOn = (date: string): typeof INVENTORY => {
      const toDay = Date.parse(`${date}T00:00:00Z`) / 86_400_000;
      const entry = INVENTORY.get('BER');
      if (entry?.high === undefined || entry.low === undefined || entry.precip === undefined) throw new Error('no BER');
      const closed = { high: { ...entry.high, toDay }, low: { ...entry.low, toDay }, precip: { ...entry.precip, toDay } };
      return new Map([...INVENTORY, ['BER', closed]]);
    };

    beforeEach(() => {
      vi.setSystemTime(Date.parse('2027-01-02T08:12:00Z'));
    });

    it('a series that closed on 31 December: its failed recent file leaves the next station its turn', async () => {
      const fake = fakeSwiss({
        inventory: () => Promise.resolve(closedOn('2026-12-31')),
        'BER historical': BER_HISTORICAL,
        'BER recent': failingLogged,
        'MUB historical': days('MUB', '2025-12-31', '2025-12-31', '1.0', '0.0', '1.0'),
        'MUB recent': days('MUB', '2026-12-29', '2026-12-31', '8.0', '2.0', '1.0')
      });
      const text = await build(fake, BERN, ['2026-12-29', '2027-01-01']);
      expect(fake.calls).toEqual([...BOTH_FILES, 'MUB historical', 'MUB recent']);
      expect(lineWith(text, '**Totals:**')).toBe(
        '**Totals:** precipitation 3.0 mm over 3 of 4 days · warmest high 8°C (Dec 29) over 3 of 4 days · coldest low 2°C (Dec 29) over 3 of 4 days'
      );
    });

    it('an open series: a failed recent file ends the section, although the history has enough days', async () => {
      const fake = fakeSwiss({
        'BER historical': days('BER', '2026-12-01', '2026-12-31', '8.0', '2.0', '1.0'),
        'BER recent': failingLogged
      });
      expect(await build(fake, BERN, ['2026-12-20', '2027-01-01'])).toBe('');
      expect(fake.calls).toEqual(BOTH_FILES);
    });
  });

  describe('a 429 on the recent file, with the real service', () => {
    const fileOf = (url: string): string => url.slice(url.lastIndexOf('/') + 1).replace(/^ogd-smn_(\w+)_d_(\w+)\.csv$/, '$1 $2');
    const csv = (code: string, rows: string[]): Buffer =>
      Buffer.from(['station_abbr;reference_timestamp;tre200dx;tre200dn;rre150d0', ...rows.map((r) => `${code};${r}`)].join('\n'), 'latin1');
    const bodies: Record<string, Buffer> = {
      'ber historical': bytes('ber-historical.csv'),
      'mub historical': csv('MUB', ['31.12.2025 00:00;1.0;0.0;1.0']),
      'mub recent': csv('MUB', ['29.12.2026 00:00;8.0;2.0;1.0', '30.12.2026 00:00;8.0;2.0;1.0', '31.12.2026 00:00;8.0;2.0;1.0'])
    };
    const limited = (): { service: MeteoSwissService; files: string[] } => {
      const service = new MeteoSwissService();
      const files: string[] = [];
      const client = (service as unknown as { client: { get: (url: string) => Promise<unknown> } }).client;
      client.get = async (url) => {
        if (url.endsWith('meta_stations.csv')) return { status: 200, data: bytes('stations.csv') };
        if (url.endsWith('meta_datainventory.csv')) return { status: 200, data: bytes('inventory.csv') };
        const file = fileOf(url);
        files.push(file);
        const data = bodies[file];
        if (data === undefined) throw Object.assign(new Error('refused'), { response: { status: 429 } });
        return { status: 200, data };
      };
      return { service, files };
    };

    it('asks for no further file, also for precipitation', async () => {
      const { service, files } = limited();
      expect(await build({ ...fakeSwiss(), service }, BERN, LAST_DAYS)).toBe('');
      expect(files).toEqual(['ber historical', 'ber recent']);
      // The refusal is logged once; the files that were not asked for log nothing.
      expect(warnTexts()).toEqual(['MeteoSwiss request failed']);
    });

    it('still shows the next station from the cache', async () => {
      const { service, files } = limited();
      await service.getFile('MUB', 'historical');
      await service.getFile('MUB', 'recent');
      files.length = 0;
      const text = await build({ ...fakeSwiss(), service }, BERN, LAST_DAYS);
      expect(files).toEqual(['ber historical', 'ber recent']);
      expect(lineWith(text, '**Totals:**')).toContain('precipitation 3.0 mm ·');
    });

    it('with the cache off gives no section and asks for no further file', async () => {
      (CacheConfig as { enabled: boolean }).enabled = false;
      const { service, files } = limited();
      expect(await build({ ...fakeSwiss(), service }, BERN, LAST_DAYS)).toBe('');
      expect(files).toEqual(['ber historical', 'ber recent']);
    });
  });
});

describe('startMeteoSwissSection: yesterday, before and after 12:00 UTC', () => {
  const twoDays = ['2026-12-14', '2026-12-15'] as const;
  const at = (time: string): void => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(`2026-12-16T${time}:00Z`) });
  };
  const pending = (): Fake =>
    fakeSwiss({
      'BER recent': days('BER', '2026-12-01', '2026-12-14', '4.0', '1.0', '2.6'),
      'MUB recent': days('MUB', '2026-12-01', '2026-12-14', '5.0', '2.0', '3.0')
    });

  it('11:59, not published: the day before counts alone and yesterday reads "no value"', async () => {
    at('11:59');
    const fake = pending();
    const text = await build(fake, BERN, twoDays);
    expect(fake.calls).toEqual([...PREPARED, 'BER recent']);
    expect(lineWith(text, '| 2026-12-15')).toBe('| 2026-12-15 | no value | no value | no value |');
    expect(text).toContain('precipitation 2.6 mm over 1 of 2 days');
  });

  it('12:00, not published: one of two days is under 80 %, at both stations', async () => {
    at('12:00');
    const fake = pending();
    expect(await build(fake, BERN, twoDays)).toBe('');
    expect(fake.calls).toEqual([...PREPARED, 'BER recent', 'MUB recent']);
  });

  it.each([
    ['with the day before', '2026-12-14', 2],
    ['alone', '2026-12-15', 1]
  ])('11:40, already published: yesterday %s is shown', async (_case, from, rows) => {
    at('11:40');
    const text = await build(fakeSwiss(bernRecent()), BERN, [from, '2026-12-15']);
    expect(rowCount(text)).toBe(rows);
    expect(lineWith(text, '| 2026-12-15')).toBe('| 2026-12-15 | 10°C | 0°C | 0.0 mm |');
  });
});

describe('startMeteoSwissSection: the elevation and the stations', () => {
  beforeEach(dateOnly);

  it.each([[undefined], [null], [NaN], [Infinity], ['554']])('finish(%j): "" and no file', async (elevation) => {
    const fake = fakeSwiss(bernRecent());
    const section = start(fake, BERN);
    await settle();
    expect(await section.finish(elevation)).toBe('');
    await settle();
    expect(fake.calls).toEqual(PREPARED);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('finish with no elevation stops a preparation that is still running', async () => {
    const gate = parked();
    const fake = fakeSwiss({ stations: gate.reply(STATIONS) });
    expect(await start(fake, BERN).finish(undefined)).toBe('');
    gate.answer();
    await settle();
    expect(fake.calls).toEqual(['stations']);
  });

  it('Grindelwald at 1,053 m: the lists and one lookup, no file', async () => {
    const fake = fakeSwiss();
    expect(await build(fake, GRINDELWALD)).toBe('');
    expect(fake.calls).toEqual(PREPARED);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('the first station lacks the days and the second has them', async () => {
    const fake = fakeSwiss({
      // 7 of 10 days is under 80 %.
      'BER recent': days('BER', '2026-12-01', '2026-12-07', '4.0', '1.0', '2.6'),
      'MUB recent': days('MUB', '2026-12-01', '2026-12-08', '5.0', '2.0', '3.0')
    });
    const text = await build(fake, BERN);
    // Each file is read once, although both products try both stations.
    expect(fake.calls).toEqual([...PREPARED, 'BER recent', 'MUB recent']);
    expect(text).toContain('*High, low and precipitation: Mühleberg, 13.1 km from the point');
    expect(text).toContain('precipitation 24.0 mm over 8 of 10 days');
  });

  it('neither of the first two has the days: the third in reach is not asked', async () => {
    const fake = fakeSwiss({
      'BER recent': days('BER', '2026-12-01', '2026-12-07', '4.0', '1.0', '2.6'),
      'MUB recent': days('MUB', '2026-12-01', '2026-12-07', '5.0', '2.0', '3.0'),
      'THU recent': days('THU', ...DECEMBER, '6.0', '2.0', '3.0')
    });
    expect(await build(fake, BERN)).toBe('');
    expect(fake.calls).toEqual([...PREPARED, 'BER recent', 'MUB recent']);
    expect(warnSpy).not.toHaveBeenCalled();

    // The control: with Mühleberg out of the list, Thun is the second station and is used.
    const control = fakeSwiss({
      stations: () => Promise.resolve(STATIONS.filter((s) => s.code !== 'MUB')),
      'BER recent': days('BER', '2026-12-01', '2026-12-07', '4.0', '1.0', '2.6'),
      'THU recent': days('THU', ...DECEMBER, '6.0', '2.0', '3.0')
    });
    expect(await build(control, BERN)).toContain('Thun, ');
  });
});

describe('startMeteoSwissSection: failures', () => {
  beforeEach(dateOnly);

  it('the one file of both products fails: one request, no second station, no section warn', async () => {
    const fake = fakeSwiss({ 'BER recent': failingLogged, 'MUB recent': days('MUB', ...DECEMBER, '5.0', '2.0', '3.0') });
    expect(await build(fake, BERN)).toBe('');
    expect(fake.calls).toEqual([...PREPARED, 'BER recent']);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a failure nobody logged adds one warn, with class and code only, although two products met it', async () => {
    const fake = fakeSwiss({ 'BER recent': failing('46.948 Bern / Zollikofen BER https://data.geo.admin.ch', 'EFAIL') });
    expect(await build(fake, BERN)).toBe('');
    expect(fake.calls).toEqual([...PREPARED, 'BER recent']);
    expect(warnSpy.mock.calls).toEqual([
      [SECTION_WARN, { service: 'MeteoSwiss', reason: 'section', errorClass: 'Error', code: 'EFAIL' }]
    ]);
  });

  it('with the cache off, the real service sends one request for a shared file, also when it fails', async () => {
    (CacheConfig as { enabled: boolean }).enabled = false;
    const run = async (file: () => Promise<unknown>): Promise<{ text: string; files: string[] }> => {
      const service = new MeteoSwissService();
      const files: string[] = [];
      const client = (service as unknown as { client: { get: (url: string) => Promise<unknown> } }).client;
      client.get = async (url) => {
        if (url.endsWith('meta_stations.csv')) return { status: 200, data: bytes('stations.csv') };
        if (url.endsWith('meta_datainventory.csv')) return { status: 200, data: bytes('inventory.csv') };
        files.push(url.slice(url.lastIndexOf('/') + 1));
        return await file();
      };
      const fake = { ...fakeSwiss(), service };
      return { text: await build(fake, BERN), files };
    };
    const good = await run(async () => ({ status: 200, data: bytes('ber-recent.csv') }));
    expect(good.files).toEqual(['ogd-smn_ber_d_recent.csv']);
    expect(good.text).toContain(HEADING);
    const bad = await run(() => Promise.reject(new Error('down')));
    expect(bad.files).toEqual(['ogd-smn_ber_d_recent.csv']);
    expect(bad.text).toBe('');
    // The service's own line, and no second one from the section.
    expect(warnTexts()).toEqual(['MeteoSwiss request failed']);
  });

  it.each([
    ['BOU recent', '| Date | Precip |', '*Precipitation: Vevey'],
    ['VEV recent', '| Date | High | Low |', '*High and low: Bouveret']
  ])('Montreux with a failed %s still shows the other product', async (failed, expectedHeader, station) => {
    const fake = fakeSwiss({
      'BOU recent': days('BOU', ...DECEMBER, '5.0', '1.0', ''),
      'VEV recent': days('VEV', ...DECEMBER, '9.0', '3.0', '2.0'),
      [failed]: failingLogged
    });
    const text = await build(fake, MONTREUX);
    expect(fake.calls).toEqual([...PREPARED, 'BOU recent', 'VEV recent']);
    expect(header(text)).toBe(expectedHeader);
    expect(lineWith(text, station)).toBeDefined();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a failed recent file ends the section although the history answered', async () => {
    const fake = fakeSwiss({ 'BER historical': BER_HISTORICAL, 'BER recent': failingLogged });
    expect(await build(fake, BERN, ['2025-12-10', '2026-01-02'])).toBe('');
    expect(fake.calls).toEqual([...PREPARED, 'BER historical', 'BER recent']);
  });

  it.each([
    ['stations', failingLogged, ['stations'], 0],
    ['stations', failing(), ['stations'], 1],
    ['inventory', failingLogged, LISTS, 0],
    ['inventory', failing(), LISTS, 1]
  ])('a failed %s list: "" and no lookup', async (list, reply, calls, warns) => {
    const fake = fakeSwiss({ ...bernRecent(), [list]: reply });
    expect(await build(fake, BERN)).toBe('');
    expect(fake.calls).toEqual(calls);
    expect(warnTexts()).toEqual(Array<string>(warns).fill(SECTION_WARN));
  });

  it('a synchronous throw from the service neither throws nor rejects', async () => {
    const thrower = (): never => {
      throw new Error('sync');
    };
    const lists = { ...fakeSwiss(), service: { getStations: thrower, getInventory: thrower, getFile: thrower } };
    await expect(build(lists, BERN)).resolves.toBe('');
    const good = fakeSwiss();
    const files = { ...good, service: { ...good.service, getFile: thrower } };
    await expect(build(files, BERN)).resolves.toBe('');
    expect(warnTexts()).toEqual([SECTION_WARN, SECTION_WARN]);
  });

  it('a date that cannot be read: "" and one warn, not a throw', async () => {
    const fake = fakeSwiss();
    expect(await build(fake, BERN, ['soon', '2026-12-05'])).toBe('');
    expect(fake.calls).toEqual([]);
    expect(warnTexts()).toEqual([SECTION_WARN]);
  });

  it('no logger argument holds a coordinate, a station name or a code', async () => {
    const message = '46.948,7.447 Bern / Zollikofen BER https://data.geo.admin.ch/ber';
    for (const step of ['stations', 'inventory', 'lookup', 'BER recent']) {
      await build(fakeSwiss({ ...bernRecent(), [step]: failing(message, 'EFAIL') }), BERN);
    }
    const logged = JSON.stringify([warnSpy.mock.calls, infoSpy.mock.calls, errorSpy.mock.calls, debugSpy.mock.calls]);
    expect(warnSpy).toHaveBeenCalledTimes(4);
    for (const needle of ['46.9', '7.44', 'Zollikofen', 'BER', 'https', 'admin.ch']) {
      expect(logged).not.toContain(needle);
    }
  });
});

describe('startMeteoSwissSection: routing', () => {
  it.each<[string, Place, readonly [string, string], string | undefined]>([
    ['Bern with a supplied DE', BERN, DECEMBER, 'DE'],
    ['Vaduz with a supplied li', VADUZ, DECEMBER, 'li'],
    ['Denver with a supplied ch', DENVER, DECEMBER, 'ch'],
    ['a range of today only', BERN, ['2026-12-16', '2026-12-16'], 'ch']
  ])('%s: no call, no timer, no log', async (_name, place, range, code) => {
    const fake = fakeSwiss(bernRecent());
    vi.useFakeTimers({ now: NOW });
    const section = start(fake, place, range, code);
    const pending = section.finish(place.elevationM);
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    section.abandon();
    expect(fake.calls).toEqual([]);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it.each<[string, Place, string | null]>([
    ['Konstanz answering de', KONSTANZ, 'de'],
    ['Vaduz answering li', VADUZ, 'li'],
    ['Bern answering null', BERN, null]
  ])('%s: the lists, one lookup and no file', async (_name, place, country) => {
    dateOnly();
    const fake = fakeSwiss({}, country);
    expect(await build(fake, place)).toBe('');
    expect(fake.calls).toEqual(PREPARED);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a failed lookup: no file, and the resolver alone warns', async () => {
    dateOnly();
    const fake = fakeSwiss({ ...bernRecent(), lookup: failing() });
    expect(await build(fake, BERN)).toBe('');
    expect(fake.calls).toEqual(PREPARED);
    expect(warnTexts()).toEqual([RESOLVER_WARN]);
  });

  it('no Nominatim service: no file', async () => {
    dateOnly();
    const fake = fakeSwiss(bernRecent());
    const section = startMeteoSwissSection(
      fake.service, undefined, BERN.latitude, BERN.longitude, ...DECEMBER, undefined, METRIC_PREFERENCES
    );
    expect(await section.finish(BERN.elevationM)).toBe('');
    expect(fake.calls).toEqual(LISTS);
  });

  it('Annecy, with no station in reach: the lists and no lookup', async () => {
    dateOnly();
    const fake = fakeSwiss({}, 'fr');
    expect(await build(fake, ANNECY)).toBe('');
    expect(fake.calls).toEqual(LISTS);
  });

  it.each(['CH', 'ch'])('a supplied %s makes no lookup', async (code) => {
    dateOnly();
    const fake = fakeSwiss(bernRecent(), 'de');
    expect(await build(fake, BERN, DECEMBER, code)).toContain(HEADING);
    expect(fake.calls).toEqual([...LISTS, 'BER recent']);
  });

  it.each([[null], [''], [7]])('a supplied %j is no code: one lookup, and no throw', async (code) => {
    dateOnly();
    const fake = fakeSwiss(bernRecent());
    expect(await build(fake, BERN, DECEMBER, code as unknown as undefined)).toContain(HEADING);
    expect(fake.calls).toEqual([...PREPARED, 'BER recent']);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe('startMeteoSwissSection: the two phases', () => {
  it('asks for no file before finish, whatever time passes, and arms no timer', async () => {
    const fake = fakeSwiss(bernRecent());
    vi.useFakeTimers({ now: NOW });
    const section = start(fake, BERN);
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(fake.calls).toEqual(PREPARED);
    expect(vi.getTimerCount()).toBe(0);
    expect(await section.finish(BERN.elevationM)).toContain(HEADING);
    expect(fake.calls).toEqual([...PREPARED, 'BER recent']);
  });

  it.each(PREPARED)('finish waits for a parked "%s"', async (step) => {
    dateOnly();
    const gate = parked();
    const values: Record<string, unknown> = { stations: STATIONS, inventory: INVENTORY, lookup: 'ch' };
    const fake = fakeSwiss({ ...bernRecent(), [step]: gate.reply(values[step]) });
    let text: string | undefined;
    const pending = build(fake, BERN).then((value) => (text = value));
    await settle();
    expect(text).toBeUndefined();
    expect(fake.calls).toEqual(PREPARED.slice(0, PREPARED.indexOf(step) + 1));
    gate.answer();
    expect(await pending).toContain(HEADING);
    expect(fake.mostAtOnce()).toBe(1);
  });

  it('a second finish gives "" and does not disturb the first', async () => {
    dateOnly();
    const fake = fakeSwiss(bernRecent());
    const section = start(fake, BERN);
    const first = section.finish(BERN.elevationM);
    expect(await section.finish(BERN.elevationM)).toBe('');
    expect(await first).toContain(HEADING);
    expect(await section.finish(BERN.elevationM)).toBe('');
    expect(fake.calls).toEqual([...PREPARED, 'BER recent']);
  });

  it('a preparation that rejects with no finish leaves no unhandled rejection', async () => {
    dateOnly();
    const fake = fakeSwiss({ stations: failing() });
    start(fake, BERN);
    await settle();
    expect(fake.calls).toEqual(['stations']);
    expect(warnTexts()).toEqual([SECTION_WARN]);
    expect(unhandled).toEqual([]);
  });
});

describe('startMeteoSwissSection: abandon', () => {
  const values: Record<string, unknown> = { stations: STATIONS, inventory: INVENTORY, lookup: 'ch' };

  it.each(PREPARED)('while "%s" is parked: a late answer starts nothing and logs nothing', async (step) => {
    dateOnly();
    const gate = parked();
    const fake = fakeSwiss({ ...bernRecent(), [step]: gate.reply(values[step]) });
    const section = start(fake, BERN);
    await settle();
    section.abandon();
    gate.answer();
    await settle();
    expect(await section.finish(BERN.elevationM)).toBe('');
    expect(fake.calls).toEqual(PREPARED.slice(0, PREPARED.indexOf(step) + 1));
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it.each(PREPARED)('while "%s" is parked: a late rejection adds no section line', async (step) => {
    dateOnly();
    const gate = parked();
    const fake = fakeSwiss({ ...bernRecent(), [step]: gate.reply(values[step]) });
    const section = start(fake, BERN);
    await settle();
    section.abandon();
    gate.reject(new Error('late'));
    await settle();
    expect(fake.calls).toEqual(PREPARED.slice(0, PREPARED.indexOf(step) + 1));
    // The country resolver keeps its own log of a failed lookup (G244).
    expect(warnTexts()).toEqual(step === 'lookup' ? [RESOLVER_WARN] : []);
    expect(infoSpy).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
  });

  it('finish after abandon gives "" at once, with a list still parked and no timer', async () => {
    const gate = parked();
    const fake = fakeSwiss({ stations: gate.reply(STATIONS) });
    vi.useFakeTimers({ now: NOW });
    const section = start(fake, BERN);
    section.abandon();
    const pending = section.finish(BERN.elevationM);
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    gate.answer();
    await settle();
    expect(fake.calls).toEqual(['stations']);
  });

  it('during finish, while a file is parked: no further file, no text and no log', async () => {
    dateOnly();
    const gate = parked();
    const fake = fakeSwiss({ 'BOU recent': gate.reply(days('BOU', ...DECEMBER, '5.0', '1.0', '')) });
    const section = start(fake, MONTREUX);
    const pending = section.finish(MONTREUX.elevationM);
    await settle();
    section.abandon();
    gate.answer();
    expect(await pending).toBe('');
    expect(fake.calls).toEqual([...PREPARED, 'BOU recent']);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });
});

describe('startMeteoSwissSection: the wait', () => {
  const order = [...PREPARED, 'BOU recent', 'VEV recent'];

  /** A Montreux call with one parked step, run to the end of the wait. */
  async function runToExpiry(step: string): Promise<{ fake: Fake; gate: ReturnType<typeof parked> }> {
    const gate = parked();
    const files: Record<string, MeteoSwissFile> = {
      'BOU recent': days('BOU', ...DECEMBER, '5.0', '1.0', ''),
      'VEV recent': days('VEV', ...DECEMBER, '9.0', '3.0', '2.0')
    };
    const values: Record<string, unknown> = { stations: STATIONS, inventory: INVENTORY, lookup: 'ch', ...files };
    const fake = fakeSwiss({ ...files, [step]: gate.reply(values[step]) });
    vi.useFakeTimers({ now: NOW });
    let settled: string | undefined;
    const pending = build(fake, MONTREUX).then((value) => (settled = value));
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(11_999);
    expect(settled).toBeUndefined();
    expect(infoSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe('');
    await pending;
    expect(infoSpy.mock.calls).toEqual([EXPIRY_INFO]);
    expect(vi.getTimerCount()).toBe(0);
    return { fake, gate };
  }

  it.each(order)('parked at "%s": "" and one info at 12,000 ms, and a late answer starts nothing', async (step) => {
    const { fake, gate } = await runToExpiry(step);
    gate.answer();
    await settle();
    expect(fake.calls).toEqual(order.slice(0, order.indexOf(step) + 1));
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(order)('parked at "%s": a late rejection adds no section line and starts nothing', async (step) => {
    const { fake, gate } = await runToExpiry(step);
    gate.reject(new Error('late'));
    await settle();
    expect(fake.calls).toEqual(order.slice(0, order.indexOf(step) + 1));
    expect(warnTexts()).toEqual(step === 'lookup' ? [RESOLVER_WARN] : []);
    expect(infoSpy.mock.calls).toEqual([EXPIRY_INFO]);
    expect(unhandled).toEqual([]);
  });

  it('a main answer that takes 20 s uses none of the 12 s', async () => {
    const gate = parked();
    const fake = fakeSwiss({ 'BER recent': gate.reply(BER_RECENT) });
    vi.useFakeTimers({ now: NOW });
    const section = start(fake, BERN);
    await vi.advanceTimersByTimeAsync(20_000);
    let settled: string | undefined;
    const pending = section.finish(BERN.elevationM).then((value) => (settled = value));
    await vi.advanceTimersByTimeAsync(11_999);
    expect(settled).toBeUndefined();
    gate.answer();
    expect(await pending).toContain(HEADING);
    expect(infoSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('startMeteoSwissSection: the clock decides the wait', () => {
  const order = [...PREPARED, 'BOU recent', 'VEV recent'];
  let clock: number;

  beforeEach(() => {
    // Starts at 5,000, not 0, so a limit taken as an absolute instant fails.
    clock = 5_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    dateOnly();
  });

  /** Moves the monotonic clock by `ms` just before it answers, with no timer in between. */
  const after = (ms: number, value: unknown): Reply => () => {
    clock += ms;
    return Promise.resolve(value);
  };

  const montreuxFiles = (bouMs = 0, veveyMs = 0): Record<string, Answer> => ({
    'BOU recent': after(bouMs, days('BOU', ...DECEMBER, '5.0', '1.0', '')),
    'VEV recent': after(veveyMs, days('VEV', ...DECEMBER, '9.0', '3.0', '2.0'))
  });
  const stepValues: Record<string, unknown> = { stations: STATIONS, inventory: INVENTORY, lookup: 'ch' };

  it.each(order)('the limit passes inside "%s": "", nothing after it and one info', async (step) => {
    const value = step in stepValues ? stepValues[step] : days(step.slice(0, 3), ...DECEMBER, '9.0', '3.0', '2.0');
    const answers: Record<string, Answer> = { ...montreuxFiles(), [step]: after(12_000, value) };
    const fake = fakeSwiss(answers);
    expect(await build(fake, MONTREUX)).toBe('');
    await settle();
    expect(fake.calls).toEqual(order.slice(0, order.indexOf(step) + 1));
    expect(infoSpy.mock.calls).toEqual([EXPIRY_INFO]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('one millisecond before the limit the text is the same as with no clock movement', async () => {
    const still = await build(fakeSwiss(montreuxFiles()), MONTREUX);
    expect(still).toContain(HEADING);
    clock = 5_000;
    const fake = fakeSwiss(montreuxFiles(0, 11_999));
    expect(await build(fake, MONTREUX)).toBe(still);
    expect(fake.calls).toEqual([...PREPARED, 'BOU recent', 'VEV recent']);
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('two steps add up: 6,000 ms each is over the limit', async () => {
    const fake = fakeSwiss(montreuxFiles(6_000, 6_000));
    expect(await build(fake, MONTREUX)).toBe('');
    expect(infoSpy.mock.calls).toEqual([EXPIRY_INFO]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('the limit passes during rendering: "", one info', async () => {
    const fake = fakeSwiss(montreuxFiles());
    let read = false;
    const prefs = {
      ...METRIC_PREFERENCES,
      get distance() {
        read = true;
        clock = 17_000;
        return METRIC_PREFERENCES.distance;
      }
    };
    const section = startMeteoSwissSection(
      fake.service,
      fake.nominatim,
      MONTREUX.latitude,
      MONTREUX.longitude,
      DECEMBER[0],
      DECEMBER[1],
      undefined,
      prefs
    );
    expect(await section.finish(MONTREUX.elevationM)).toBe('');
    expect(read).toBe(true);
    expect(infoSpy.mock.calls).toEqual([EXPIRY_INFO]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a slow preparation uses none of the limit', async () => {
    const fake = fakeSwiss({
      stations: after(20_000, STATIONS),
      inventory: after(20_000, INVENTORY),
      lookup: after(20_000, 'ch'),
      ...montreuxFiles(6_000, 5_999)
    });
    const section = start(fake, MONTREUX);
    await settle();
    expect(fake.calls).toEqual(PREPARED);
    expect(await section.finish(MONTREUX.elevationM)).toContain(HEADING);
    expect(infoSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('abandon during finish stays silent when the clock then passes the limit', async () => {
    const gate = parked();
    const fake = fakeSwiss({ ...montreuxFiles(), 'BOU recent': gate.reply(days('BOU', ...DECEMBER, '5.0', '1.0', '')) });
    const section = start(fake, MONTREUX);
    const pending = section.finish(MONTREUX.elevationM);
    await settle();
    expect(fake.calls).toEqual([...PREPARED, 'BOU recent']);
    section.abandon();
    clock += 12_000;
    gate.answer();
    expect(await pending).toBe('');
    await settle();
    expect(fake.calls).toEqual([...PREPARED, 'BOU recent']);
    expect(infoSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a step that fails past the limit with an unlogged error: one info, no warning', async () => {
    const fake = fakeSwiss({
      ...montreuxFiles(),
      'BOU recent': () => {
        clock += 12_000;
        return Promise.reject(new Error('boom'));
      }
    });
    expect(await build(fake, MONTREUX)).toBe('');
    await settle();
    expect(fake.calls).toEqual([...PREPARED, 'BOU recent']);
    expect(infoSpy.mock.calls).toEqual([EXPIRY_INFO]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('the system clock does not matter', async () => {
    const fake = fakeSwiss({
      ...montreuxFiles(),
      'BOU recent': () => {
        vi.setSystemTime(NOW + 3_600_000);
        return Promise.resolve(days('BOU', ...DECEMBER, '5.0', '1.0', ''));
      }
    });
    expect(await build(fake, MONTREUX)).toContain(HEADING);
    expect(infoSpy).not.toHaveBeenCalled();
  });
});

describe('startMeteoSwissSection: the timer after abandon', () => {
  it('a timer that fires after abandon writes no line', async () => {
    const gate = parked();
    const fake = fakeSwiss({
      'BOU recent': gate.reply(days('BOU', ...DECEMBER, '5.0', '1.0', '')),
      'VEV recent': days('VEV', ...DECEMBER, '9.0', '3.0', '2.0')
    });
    vi.useFakeTimers({ now: NOW });
    const section = start(fake, MONTREUX);
    const pending = section.finish(MONTREUX.elevationM);
    await settle();
    expect(fake.calls).toEqual([...PREPARED, 'BOU recent']);
    section.abandon();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(await pending).toBe('');
    expect(infoSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    gate.answer();
    await settle();
    expect(fake.calls).toEqual([...PREPARED, 'BOU recent']);
    expect(infoSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
