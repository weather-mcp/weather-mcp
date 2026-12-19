/**
 * The Swedish station section (`src/handlers/smhiSection.ts`): the routing order (box, supplied
 * country, ended days, lists, country `se`, files), the order and the number of the SMHI requests,
 * what a failed or missing file does, the failure posture and the bounded wait. A plain fake
 * stands in for `SmhiService` and answers parsed bodies; no axios.
 *
 * The captures in `tests/fixtures/smhi/` were made early on 2026-12-16, so the clock is pinned to
 * 2026-12-16T09:00:00Z. `csv()` writes a synthetic file where no capture is saved, and it goes
 * through the real parser. Ordinary rows fake `Date` only; deadline rows fake every timer, after
 * the fakes are built (G133).
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';
import { setImmediate as realHop } from 'node:timers/promises';
import { buildSmhiSection, type SmhiSource } from '../../src/handlers/smhiSection.js';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';
import {
  chooseSmhiCandidates,
  parseSmhiFile,
  parseSmhiStationList,
  type SmhiElement,
  type SmhiFile,
  type SmhiStation
} from '../../src/utils/smhiObserved.js';
import {
  nominatimAnswering,
  nominatimFailing,
  nominatimFrom,
  nominatimWithMock
} from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-16T09:00:00.000Z');
const HEADING = '## Measured by SMHI stations (Sweden)';

type Point = { latitude: number; longitude: number };
const STOCKHOLM: Point = { latitude: 59.3293, longitude: 18.0686 };
const LUND: Point = { latitude: 55.6932, longitude: 13.2251 };
const UPPSALA: Point = { latitude: 59.8586, longitude: 17.6389 };
const HELSINGOR: Point = { latitude: 56.0361, longitude: 12.6136 };
const COPENHAGEN: Point = { latitude: 55.6761, longitude: 12.5683 };
const DENVER: Point = { latitude: 39.74, longitude: -104.99 };

const read = (name: string): string => readFileSync(new URL(`../fixtures/smhi/${name}`, import.meta.url), 'utf8');

const LISTS: Record<'high' | 'precip', SmhiStation[]> = {
  high: parseSmhiStationList(JSON.parse(read('stations-high.json'))),
  precip: parseSmhiStationList(JSON.parse(read('stations-precip.json')))
};
const capture = (name: string, element: SmhiElement, station: number): SmhiFile =>
  parseSmhiFile(read(`${name}-${element}-${station}.csv`), element, station);

/** A synthetic file in SMHI's shape, read by the real parser. */
function csv(
  element: SmhiElement,
  station: number,
  from: string,
  to: string,
  value: number,
  at: Point = { latitude: 59.34, longitude: 18.05 }
): SmhiFile {
  const name = element === 'precip' ? 'Nederbördsmängd' : 'Lufttemperatur';
  const start = element === 'precip' ? '06:00:01' : '18:00:01';
  const rows: string[] = [];
  for (let ms = Date.parse(`${from}T00:00:00Z`); ms <= Date.parse(`${to}T00:00:00Z`); ms += 86_400_000) {
    const date = new Date(ms).toISOString().slice(0, 10);
    rows.push(`${date} ${start};${date} 23:00:00;${date};${value.toFixed(1)};G`);
  }
  const what = { high: 'max, 1 gång per dygn;celsius', low: 'min, 1 gång per dygn;celsius', precip: 'summa 1 dygn;millimeter' };
  const text = [
    'Stationsnamn;Stationsnummer;Stationsnät;Mäthöjd (meter över marken)',
    `Synthetic;${station};SMHIs stationsnät;2.0`,
    '',
    'Parameternamn;Beskrivning;Enhet',
    `${name};${what[element]}`,
    '',
    'Tidsperiod (fr.o.m);Tidsperiod (t.o.m);Höjd (meter över havet);Latitud (decimalgrader);Longitud (decimalgrader)',
    `1900-01-01 00:00:00;2026-12-16 03:00:00;20.0;${at.latitude};${at.longitude}`,
    '',
    `Från Datum Tid (UTC);Till Datum Tid (UTC);Representativt dygn;${name};Kvalitet`,
    ...rows
  ].join('\n');
  return parseSmhiFile(text, element, station);
}

/** The answer for one request: a value, `null` for a 404, or a function that rejects or parks. */
type Answer = SmhiFile | null | (() => Promise<SmhiFile | SmhiStation[] | null>);

/** The requests by name, such as `list high` and `high 98230 latest-months`. */
interface Fake {
  service: SmhiSource;
  calls: string[];
  mostAtOnce: () => number;
}

/** Any request with no planned answer is recorded and rejected, so it also shows in `calls`. */
function fakeSmhi(answers: Record<string, Answer>): Fake {
  const calls: string[] = [];
  let running = 0;
  let most = 0;
  const respond = async (name: string, fallback?: SmhiStation[]): Promise<unknown> => {
    calls.push(name);
    running++;
    most = Math.max(most, running);
    try {
      // Some turns between start and end, so two requests sent together are seen to overlap.
      for (let turn = 0; turn < 5; turn++) await Promise.resolve();
      const answer = name in answers ? answers[name] : fallback;
      if (answer === undefined) throw new Error(`unplanned request ${name}`);
      return typeof answer === 'function' ? await answer() : answer;
    } finally {
      running--;
    }
  };
  const service: SmhiSource = {
    getStations: (element) => respond(`list ${element}`, LISTS[element]) as Promise<SmhiStation[]>,
    getFile: (element, id, period) => respond(`${element} ${id} ${period}`) as Promise<SmhiFile | null>
  };
  return { service, calls, mostAtOnce: () => most };
}

/** Two places of one station, 1.2 km and 6.8 km from the Stockholm point. */
const NEAR: Point = { latitude: 59.34, longitude: 18.0686 };
const FAR: Point = { latitude: 59.39, longitude: 18.0686 };

const LIST_CALLS = ['list high', 'list precip'];
const RECENT = ['high 98230 latest-months', 'low 98230 latest-months', 'precip 98230 latest-months'];

const stockholmRecent = (): Record<string, Answer> => ({
  'high 98230 latest-months': capture('recent', 'high', 98230),
  'low 98230 latest-months': capture('recent', 'low', 98230),
  'precip 98230 latest-months': capture('recent', 'precip', 98230)
});

function build(
  fake: Fake,
  nominatim: NominatimService | undefined,
  point: Point,
  startDate: string,
  endDate: string,
  countryCode?: string
): Promise<string> {
  return buildSmhiSection(
    fake.service,
    nominatim,
    point.latitude,
    point.longitude,
    startDate,
    endDate,
    countryCode,
    METRIC_PREFERENCES
  );
}

/** Stockholm, 1 to 10 December 2026, with the country supplied. */
const stockholm = (fake: Fake, countryCode = 'se', nominatim?: NominatimService): Promise<string> =>
  build(fake, nominatim, STOCKHOLM, '2026-12-01', '2026-12-10', countryCode);

/** The same call by raw coordinates: no country is known. */
const stockholmRaw = (fake: Fake, nominatim: NominatimService | undefined): Promise<string> =>
  build(fake, nominatim, STOCKHOLM, '2026-12-01', '2026-12-10');

const failing = (message = 'boom', code?: string): (() => Promise<never>) => async () => {
  throw Object.assign(new Error(message), code === undefined ? {} : { code });
};
const failingLogged = (): Promise<never> => {
  const error = new Error('SMHI request timed out');
  markLogged(error);
  return Promise.reject(error);
};

const lineWith = (text: string, start: string): string | undefined => text.split('\n').find((l) => l.startsWith(start));
const header = (text: string): string | undefined => lineWith(text, '| Date');

function parked<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let warnSpy: MockInstance<typeof logger.warn>;
let infoSpy: MockInstance<typeof logger.info>;

const SECTION_WARN = 'Swedish station section omitted';
const EXPIRY_INFO = [`${SECTION_WARN}: wait expired`, { service: 'SMHI' }];
const sectionWarns = (): unknown[][] => warnSpy.mock.calls.filter((call) => call[0] === SECTION_WARN);

beforeEach(() => {
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('buildSmhiSection: which files are read', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('early December 2026 at Stockholm: the latest months only, one request at a time', async () => {
    const fake = fakeSmhi(stockholmRecent());
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'se');
    const text = await stockholmRaw(fake, nominatim);
    expect(fake.calls).toEqual([...LIST_CALLS, ...RECENT]);
    expect(fake.mostAtOnce()).toBe(1);
    expect(reverseCountry).toHaveBeenCalledTimes(1);
    expect(text.startsWith(`${HEADING}\n\n*High, low and precipitation: Stockholm-Observatoriekullen A, 1.6 km`)).toBe(true);
    expect(text.endsWith('\n')).toBe(false);
    expect(header(text)).toBe('| Date | High | Low | Precip |');
    expect(text.match(/^\| 2026-12-\d\d /gm)).toHaveLength(10);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  });

  it('a range across the end of the archive: both files of each product, no day lost', async () => {
    const fake = fakeSmhi({
      ...stockholmRecent(),
      'high 98230 corrected-archive': capture('archive', 'high', 98230),
      'low 98230 corrected-archive': capture('archive', 'low', 98230),
      'precip 98230 corrected-archive': capture('archive', 'precip', 98230)
    });
    const text = await build(fake, undefined, STOCKHOLM, '2026-08-20', '2026-09-10', 'se');
    expect(fake.calls).toEqual([
      ...LIST_CALLS,
      'high 98230 corrected-archive',
      'high 98230 latest-months',
      'low 98230 corrected-archive',
      'low 98230 latest-months',
      'precip 98230 corrected-archive',
      'precip 98230 latest-months'
    ]);
    expect(fake.mostAtOnce()).toBe(1);
    expect(text.match(/^\| 2026-0[89]-\d\d /gm)).toHaveLength(22);
    expect(text).not.toContain('no value');
  });

  it('a range that ends with the archive reads the archive only', async () => {
    const fake = fakeSmhi({
      'high 98230 corrected-archive': capture('archive', 'high', 98230),
      'low 98230 corrected-archive': capture('archive', 'low', 98230),
      'precip 98230 corrected-archive': capture('archive', 'precip', 98230)
    });
    const text = await build(fake, undefined, STOCKHOLM, '2026-08-01', '2026-08-31', 'se');
    expect(fake.calls.filter((call) => call.endsWith('latest-months'))).toEqual([]);
    expect(text.match(/^\| 2026-08-\d\d /gm)).toHaveLength(31);
  });

  it('Lund in December 1992: the archive only, measured from where the station stood', async () => {
    const range = ['1992-11-25', '1992-12-20'] as const;
    for (const list of [LISTS.high, LISTS.precip]) {
      expect(chooseSmhiCandidates(list, LUND.latitude, LUND.longitude, ...range)[0]?.station.id).toBe(53430);
    }
    const fake = fakeSmhi({
      'high 53430 corrected-archive': capture('archive', 'high', 53430),
      'low 53430 corrected-archive': csv('low', 53430, '1992-11-01', '1992-12-31', -1, LUND),
      'precip 53430 corrected-archive': csv('precip', 53430, '1992-11-01', '1992-12-31', 1, LUND)
    });
    const text = await build(fake, undefined, LUND, ...range, 'se');
    expect(fake.calls).toEqual([
      ...LIST_CALLS,
      'high 53430 corrected-archive',
      'low 53430 corrected-archive',
      'precip 53430 corrected-archive'
    ]);
    expect(lineWith(text, '*High and low: Lund')).toBe(
      '*High and low: Lund, 0.2 km from the point, elevation 25m. Precipitation: Lund, 0.0 km from the point, elevation 20m.*'
    );
    expect(lineWith(text, '*Moved')).toBe('*Moved during this range: Lund. The distance is for its last place.*');
  });

  it('a range that ends today is cut at the last day whose window has ended', async () => {
    const fake = fakeSmhi(stockholmRecent());
    const text = await build(fake, undefined, STOCKHOLM, '2026-12-07', '2026-12-16', 'se');
    // The rows run through yesterday. The precipitation file ends a day earlier: 8 of 9 days.
    expect(text.match(/^\| 2026-12-\d\d /gm)).toHaveLength(9);
    expect(lineWith(text, '| 2026-12-15')).toMatch(/\| no value \|$/);
  });

  it('before 08:00 UTC, shows the precipitation of yesterday when the file already has it', async () => {
    vi.setSystemTime(Date.parse('2026-12-16T07:10:00Z'));
    const published = fakeSmhi({
      ...stockholmRecent(),
      'precip 98230 latest-months': csv('precip', 98230, '2026-12-01', '2026-12-15', 2.6)
    });
    const text = await build(published, nominatimAnswering('se'), STOCKHOLM, '2026-12-12', '2026-12-15');
    expect(text.split('\n').find((line) => line.startsWith('| 2026-12-15 '))).toMatch(/\| 2\.6 mm \|$/);

    // Not published yet: the day has no value, and the three days that are due still qualify.
    const pending = fakeSmhi({
      ...stockholmRecent(),
      'precip 98230 latest-months': csv('precip', 98230, '2026-12-01', '2026-12-14', 2.6)
    });
    const without = await build(pending, nominatimAnswering('se'), STOCKHOLM, '2026-12-12', '2026-12-15');
    expect(without.split('\n').find((line) => line.startsWith('| 2026-12-15 '))).toMatch(/\| no value \|$/);
    expect(without).toContain('precipitation 7.8 mm over 3 of 4 days');
  });

  it('before 08:00 UTC, yesterday alone shows its precipitation when the file already has it', async () => {
    vi.setSystemTime(Date.parse('2026-12-16T07:59:00Z'));
    const fake = fakeSmhi({
      ...stockholmRecent(),
      'precip 98230 latest-months': csv('precip', 98230, '2026-12-01', '2026-12-15', 2.6)
    });
    const text = await build(fake, undefined, STOCKHOLM, '2026-12-15', '2026-12-15', 'se');
    expect(header(text)).toBe('| Date | High | Low | Precip |');
    expect(lineWith(text, '| 2026-12-15 ')).toMatch(/\| 2\.6 mm \|$/);
  });

  it('before 08:00 UTC, yesterday alone has no precipitation column when no station has it yet', async () => {
    vi.setSystemTime(Date.parse('2026-12-16T07:59:00Z'));
    const { precip } = LISTS;
    const second = chooseSmhiCandidates(precip, STOCKHOLM.latitude, STOCKHOLM.longitude, '2026-12-15', '2026-12-15')[1];
    const id = second?.station.id as number;
    const fake = fakeSmhi({
      ...stockholmRecent(),
      'precip 98230 latest-months': csv('precip', 98230, '2026-12-01', '2026-12-14', 2.6),
      [`precip ${id} latest-months`]: csv('precip', id, '2026-12-01', '2026-12-14', 2.6)
    });
    const text = await build(fake, undefined, STOCKHOLM, '2026-12-15', '2026-12-15', 'se');
    expect(header(text)).toBe('| Date | High | Low |');
    expect(fake.calls.filter((call) => call.startsWith('precip '))).toHaveLength(2);
  });

  it.each([
    ['the high after the move and the low before it', '2026-12-02', '2026-12-05', '2026-12-01', '2026-12-01', NEAR, FAR, '1.2 km'],
    ['the low after the move and the high before it', '2026-12-01', '2026-12-04', '2026-12-05', '2026-12-05', FAR, NEAR, '1.2 km']
  ])('one station with %s: the move is named, at the last place', async (_case, hFrom, hTo, lFrom, lTo, hAt, lAt, km) => {
    const fake = fakeSmhi({
      ...stockholmRecent(),
      'high 98230 latest-months': csv('high', 98230, hFrom, hTo, 5, hAt),
      'low 98230 latest-months': csv('low', 98230, lFrom, lTo, -1, lAt)
    });
    const text = await build(fake, undefined, STOCKHOLM, '2026-12-01', '2026-12-05', 'se');
    expect(text).toContain('Moved during this range: Stockholm-Observatoriekullen A.');
    expect(text).toContain(`${km} from the point`);
  });

  it('the clock is read once: midnight in the middle of a call adds no day', async () => {
    vi.setSystemTime(Date.parse('2026-12-15T23:59:59Z'));
    const fake = fakeSmhi({
      ...stockholmRecent(),
      'list high': async () => {
        vi.setSystemTime(Date.parse('2026-12-16T09:00:00Z'));
        return LISTS.high;
      }
    });
    const text = await build(fake, undefined, STOCKHOLM, '2026-12-10', '2026-12-15', 'se');
    expect(text.match(/^\| 2026-12-\d\d /gm)).toHaveLength(5);
    expect(text).not.toContain('| 2026-12-15 |');
  });
});

describe('buildSmhiSection: which station', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('Uppsala in July 1945: the first station is listed but its file starts in 1961, so the second is used', async () => {
    const fake = fakeSmhi({
      'high 97520 corrected-archive': capture('archive', 'high', 97520),
      'high 97490 corrected-archive': csv('high', 97490, '1945-07-01', '1945-08-31', 22, { latitude: 59.82, longitude: 17.66 }),
      'low 97490 corrected-archive': csv('low', 97490, '1945-07-01', '1945-08-31', 11, { latitude: 59.82, longitude: 17.66 }),
      'precip 97520 corrected-archive': csv('precip', 97520, '1945-07-01', '1945-08-31', 2, UPPSALA)
    });
    const text = await build(fake, undefined, UPPSALA, '1945-07-01', '1945-07-10', 'se');
    expect(fake.calls).toEqual([
      ...LIST_CALLS,
      'high 97520 corrected-archive',
      'high 97490 corrected-archive',
      'low 97490 corrected-archive',
      'precip 97520 corrected-archive'
    ]);
    expect(lineWith(text, '*High and low: ')).toMatch(/^\*High and low: Ultuna, .* Precipitation: Uppsala, /);
  });

  it('two stations without the days end a product, a third in reach is not asked, and the other product shows', async () => {
    const inReach = chooseSmhiCandidates(
      LISTS.precip.filter((s) => s.id !== 98230 && s.id !== 97160),
      STOCKHOLM.latitude,
      STOCKHOLM.longitude,
      '2026-12-01',
      '2026-12-10'
    );
    expect(inReach[0]?.station.id).toBe(97100);
    const fake = fakeSmhi({
      ...stockholmRecent(),
      // 7 of 10 days is under 80 %, and a 404 is no days.
      'precip 98230 latest-months': csv('precip', 98230, '2026-12-01', '2026-12-07', 1),
      'precip 97160 latest-months': null
    });
    const text = await stockholm(fake);
    expect(fake.calls).toEqual([...LIST_CALLS, ...RECENT, 'precip 97160 latest-months']);
    expect(header(text)).toBe('| Date | High | Low |');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a station that stood more than 25 km away on the last day is one try, and the next is used', async () => {
    const fake = fakeSmhi({
      ...stockholmRecent(),
      'precip 98230 latest-months': csv('precip', 98230, '2026-12-01', '2026-12-10', 1, { latitude: 60, longitude: 18.05 }),
      'precip 97160 latest-months': csv('precip', 97160, '2026-12-01', '2026-12-10', 1, { latitude: 59.25, longitude: 17.8 })
    });
    expect(lineWith(await stockholm(fake), '*High and low: ')).toContain('Precipitation: Norsborg 2, ');
  });
});

describe('buildSmhiSection: a product stands alone', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });

  it('a failed high tries no second station and no low; precipitation shows alone', async () => {
    const fake = fakeSmhi({
      ...stockholmRecent(),
      'high 98230 latest-months': failingLogged,
      'high 97100 latest-months': csv('high', 97100, '2026-12-01', '2026-12-10', 5),
      'low 97100 latest-months': csv('low', 97100, '2026-12-01', '2026-12-10', 1)
    });
    const text = await stockholm(fake);
    expect(fake.calls).toEqual([...LIST_CALLS, 'high 98230 latest-months', 'precip 98230 latest-months']);
    expect(header(text)).toBe('| Date | Precip |');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a failed recent file ends the high although its archive answered', async () => {
    const fake = fakeSmhi({
      ...stockholmRecent(),
      'high 98230 corrected-archive': capture('archive', 'high', 98230),
      'high 98230 latest-months': failingLogged,
      'precip 98230 corrected-archive': capture('archive', 'precip', 98230)
    });
    const text = await build(fake, undefined, STOCKHOLM, '2026-08-20', '2026-09-01', 'se');
    expect(fake.calls.filter((call) => call.startsWith('high '))).toHaveLength(2);
    expect(fake.calls.filter((call) => call.startsWith('low '))).toHaveLength(0);
    expect(header(text)).toBe('| Date | Precip |');
  });

  it.each<[string, Answer]>([
    ['fails', failingLogged],
    ['is a 404', null],
    ['has no value in the range', csv('low', 98230, '2026-11-01', '2026-11-30', 1)]
  ])('a low that %s drops only the low column', async (_name, answer) => {
    const fake = fakeSmhi({ ...stockholmRecent(), 'low 98230 latest-months': answer });
    const text = await stockholm(fake);
    expect(fake.calls).toEqual([...LIST_CALLS, ...RECENT]);
    expect(header(text)).toBe('| Date | High | Precip |');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a failed precipitation file leaves high and low, and tries no second station', async () => {
    const fake = fakeSmhi({ ...stockholmRecent(), 'precip 98230 latest-months': failingLogged });
    const text = await stockholm(fake);
    expect(fake.calls).toEqual([...LIST_CALLS, ...RECENT]);
    expect(header(text)).toBe('| Date | High | Low |');
  });

  it.each([
    ['high', '| Date | Precip |'],
    ['precip', '| Date | High | Low |']
  ])('a failed %s list leaves the other product', async (element, expectedHeader) => {
    const fake = fakeSmhi({ ...stockholmRecent(), [`list ${element}`]: failingLogged });
    const text = await stockholm(fake);
    expect(fake.calls.slice(0, 2)).toEqual(LIST_CALLS);
    expect(header(text)).toBe(expectedHeader);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('both lists fail: "" and no lookup', async () => {
    const fake = fakeSmhi({ 'list high': failingLogged, 'list precip': failingLogged });
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'se');
    expect(await stockholmRaw(fake, nominatim)).toBe('');
    expect(fake.calls).toEqual(LIST_CALLS);
    expect(reverseCountry).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('every file fails: "" and no section warn', async () => {
    const fake = fakeSmhi({ 'high 98230 latest-months': failingLogged, 'precip 98230 latest-months': failingLogged });
    expect(await stockholm(fake)).toBe('');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a failure nobody logged adds one warn, with class and code only', async () => {
    const fake = fakeSmhi({ ...stockholmRecent(), 'high 98230 latest-months': failing('boom', 'EFAIL') });
    expect(header(await stockholm(fake))).toBe('| Date | Precip |');
    expect(warnSpy.mock.calls).toEqual([
      [SECTION_WARN, { service: 'SMHI', reason: 'section', errorClass: 'Error', code: 'EFAIL' }]
    ]);
  });

  it('a synchronous throw from the service does not reject', async () => {
    const service: SmhiSource = {
      getStations: () => {
        throw new Error('sync');
      },
      getFile: () => {
        throw new Error('sync');
      }
    };
    await expect(stockholm({ service, calls: [], mostAtOnce: () => 0 })).resolves.toBe('');
    expect(sectionWarns()).toHaveLength(2);
  });

  it('no logger argument holds a coordinate, a station or a URL', async () => {
    const fake = fakeSmhi({
      ...stockholmRecent(),
      'high 98230 latest-months': failing('59.3293,18.0686 Stockholm-Observatoriekullen A 98230 https://opendata-download-metobs.smhi.se', 'EFAIL')
    });
    await stockholm(fake);
    const text = JSON.stringify([warnSpy, infoSpy].flatMap((spy) => spy.mock.calls));
    expect(text.length).toBeGreaterThan(10);
    for (const needle of ['59.3', '18.0', 'Observatorie', '98230', 'https', 'opendata']) {
      expect(text).not.toContain(needle);
    }
  });
});

describe('buildSmhiSection: routing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
  });

  const silent = (fake: Fake): void => {
    expect(fake.calls).toEqual([]);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
  };

  it.each<[string, Point, string, string, string | undefined]>([
    ['Helsingør with a supplied DK', HELSINGOR, '2026-12-01', '2026-12-05', 'DK'],
    ['Stockholm with a supplied dk', STOCKHOLM, '2026-12-01', '2026-12-05', 'dk'],
    ['Denver with a supplied se', DENVER, '2026-12-01', '2026-12-05', 'se'],
    ['a range of today only', STOCKHOLM, '2026-12-16', '2026-12-16', 'se']
  ])('%s: no request, no lookup, no timer, no log', async (_name, point, start, end, code) => {
    const fake = fakeSmhi(stockholmRecent());
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'se');
    const pending = build(fake, nominatim, point, start, end, code);
    expect(vi.getTimerCount()).toBe(0);
    expect(await pending).toBe('');
    expect(reverseCountry).not.toHaveBeenCalled();
    silent(fake);
  });

  it('raw Helsingør answering dk: two lists, one lookup and no file', async () => {
    const fake = fakeSmhi({});
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'dk');
    expect(await build(fake, nominatim, HELSINGOR, '2026-12-01', '2026-12-05')).toBe('');
    expect(fake.calls).toEqual(LIST_CALLS);
    expect(reverseCountry).toHaveBeenCalledTimes(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('raw Copenhagen, with no station in reach: two lists and no lookup', async () => {
    const fake = fakeSmhi({});
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'dk');
    expect(await build(fake, nominatim, COPENHAGEN, '2026-12-01', '2026-12-05')).toBe('');
    expect(fake.calls).toEqual(LIST_CALLS);
    expect(reverseCountry).not.toHaveBeenCalled();
  });

  it.each<[string, () => NominatimService | undefined]>([
    ['a null answer', () => nominatimAnswering(null)],
    ['a failed lookup', () => nominatimFailing()],
    ['no Nominatim service', () => undefined]
  ])('%s gives "" with no file and no section warn', async (_name, nominatim) => {
    const fake = fakeSmhi(stockholmRecent());
    expect(await stockholmRaw(fake, nominatim())).toBe('');
    expect(fake.calls).toEqual(LIST_CALLS);
    expect(sectionWarns()).toHaveLength(0);
  });

  it.each(['SE', 'se'])('a supplied %s makes no lookup', async (code) => {
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'dk');
    expect(await stockholm(fakeSmhi(stockholmRecent()), code, nominatim)).toContain(HEADING);
    expect(reverseCountry).not.toHaveBeenCalled();
  });

  it.each([[null], [''], [7]])('a supplied %j is no code: one lookup, and no rejection', async (code) => {
    const { service: nominatim, reverseCountry } = nominatimWithMock(async () => 'se');
    const fake = fakeSmhi(stockholmRecent());
    const text = await build(fake, nominatim, STOCKHOLM, '2026-12-01', '2026-12-10', code as unknown as undefined);
    expect(text).toContain(HEADING);
    expect(reverseCountry).toHaveBeenCalledTimes(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('a date that cannot be read gives "" and one warn, not a rejection', async () => {
    const fake = fakeSmhi({});
    await expect(build(fake, undefined, STOCKHOLM, 'soon', '2026-12-05', 'se')).resolves.toBe('');
    expect(fake.calls).toEqual([]);
    expect(sectionWarns()).toHaveLength(1);
  });
});

describe('buildSmhiSection: the wait', () => {
  let unhandled: unknown[];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };
  beforeEach(() => {
    unhandled = [];
    process.on('unhandledRejection', onUnhandled);
  });
  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
  });

  const order = [...LIST_CALLS, 'lookup', ...RECENT];

  /** One parked step of a cold Stockholm call, and every step that was entered, in order. */
  function parkAt(step: string): {
    entered: () => string[];
    start: () => Promise<string>;
    answer: () => void;
    reject: (error: unknown) => void;
  } {
    const gate = parked<void>();
    const answers = stockholmRecent();
    const values: Record<string, SmhiFile | SmhiStation[]> = {
      'list high': LISTS.high,
      'list precip': LISTS.precip,
      ...(answers as Record<string, SmhiFile>)
    };
    const value = values[step];
    const fake = fakeSmhi({
      ...answers,
      ...(value === undefined ? {} : { [step]: () => gate.promise.then(() => value) })
    });
    const nominatim = nominatimFrom(async () => {
      fake.calls.push('lookup');
      if (step === 'lookup') await gate.promise;
      return 'se';
    });
    return {
      entered: () => fake.calls,
      start: () => stockholmRaw(fake, nominatim),
      answer: () => gate.resolve(),
      reject: gate.reject
    };
  }

  async function runToExpiry(step: string): Promise<ReturnType<typeof parkAt>> {
    const run = parkAt(step);
    vi.useFakeTimers({ now: NOW });
    let settled: string | undefined;
    const pending = run.start().then((value) => {
      settled = value;
      return value;
    });
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(11_999);
    expect(settled).toBeUndefined();
    expect(run.entered()).toEqual(order.slice(0, order.indexOf(step) + 1));
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe('');
    await pending;
    expect(infoSpy.mock.calls).toEqual([EXPIRY_INFO]);
    expect(vi.getTimerCount()).toBe(0);
    return run;
  }

  async function drain(): Promise<void> {
    await vi.advanceTimersByTimeAsync(0);
    await realHop();
    await realHop();
  }

  it.each(order)('parked at "%s": "" and one info at 12,000 ms, and a late answer starts nothing', async (step) => {
    const run = await runToExpiry(step);
    run.answer();
    await drain();
    expect(run.entered()).toEqual(order.slice(0, order.indexOf(step) + 1));
    expect(unhandled).toEqual([]);
    expect(warnSpy).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(order)('parked at "%s": a late rejection adds no section line and starts nothing', async (step) => {
    const run = await runToExpiry(step);
    run.reject(new Error('late'));
    await drain();
    expect(run.entered()).toEqual(order.slice(0, order.indexOf(step) + 1));
    expect(unhandled).toEqual([]);
    expect(sectionWarns()).toHaveLength(0);
    // The country resolver logs its own failed lookup (G244).
    expect(warnSpy).toHaveBeenCalledTimes(step === 'lookup' ? 1 : 0);
    expect(infoSpy).toHaveBeenCalledTimes(1);
  });

  it('a file that answers at the moment of expiry starts no request', async () => {
    const answers = stockholmRecent();
    const high = answers['high 98230 latest-months'] as SmhiFile;
    const gate = parked<SmhiFile>();
    const fake = fakeSmhi({ ...answers, 'high 98230 latest-months': () => gate.promise });
    vi.useFakeTimers({ now: NOW });
    const pending = stockholm(fake);
    // Armed after the section's own timer for the same time, so it fires right behind it.
    setTimeout(() => gate.resolve(high), 12_000);
    await vi.advanceTimersByTimeAsync(11_999);
    vi.advanceTimersByTime(1);
    expect(await pending).toBe('');
    await drain();
    expect(fake.calls).toEqual([...LIST_CALLS, 'high 98230 latest-months']);
  });

  it('a section that settles early leaves no timer (G114)', async () => {
    const fake = fakeSmhi(stockholmRecent());
    vi.useFakeTimers({ now: NOW });
    const pending = stockholm(fake);
    expect(vi.getTimerCount()).toBe(1);
    expect(await pending).toContain(HEADING);
    expect(vi.getTimerCount()).toBe(0);
    expect(infoSpy).not.toHaveBeenCalled();
  });
});

describe('buildSmhiSection: the wait follows the clock, not the timer', () => {
  // Fake `Date` only and spy `performance.now`: a synchronous parse moves the clock and no timer
  // callback can run, which is the case under test. The real 12 s timer is armed, never fires and
  // is cleared. The clock starts at 5,000 so a limit read as an absolute instant fails.
  const steps = [...LIST_CALLS, 'lookup', ...RECENT];
  let clock: number;

  beforeEach(() => {
    clock = 5_000;
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
  });

  interface Plan {
    /** Milliseconds a step moves the clock by just before it answers. */
    moves?: Record<string, number>;
    /** The step that rejects, with an error that nobody logged, after its move. */
    failAt?: string;
    /** The step that sets the system clock one hour ahead. */
    dateJumpAt?: string;
  }

  function run(plan: Plan): { fake: Fake; result: Promise<string> } {
    const answers = stockholmRecent();
    const values: Record<string, SmhiFile | SmhiStation[]> = {
      'list high': LISTS.high,
      'list precip': LISTS.precip,
      ...(answers as Record<string, SmhiFile>)
    };
    const step = (name: string): void => {
      clock += plan.moves?.[name] ?? 0;
      if (plan.dateJumpAt === name) vi.setSystemTime(NOW + 3_600_000);
      if (plan.failAt === name) throw new Error('late failure');
    };
    const planned: Record<string, Answer> = {};
    for (const name of steps.filter((s) => s !== 'lookup')) {
      const value = values[name];
      planned[name] = async () => {
        step(name);
        return value as SmhiFile & SmhiStation[];
      };
    }
    const fake = fakeSmhi(planned);
    const nominatim = nominatimFrom(async () => {
      fake.calls.push('lookup');
      step('lookup');
      return 'se';
    });
    return { fake, result: stockholmRaw(fake, nominatim) };
  }

  it.each(steps)('the limit passes inside "%s": "" and one info, nothing after it', async (name) => {
    const { fake, result } = run({ moves: { [name]: 12_000 } });
    expect(await result).toBe('');
    expect(fake.calls.filter((c) => c !== 'lookup')).toEqual(
      steps.slice(0, steps.indexOf(name) + 1).filter((c) => c !== 'lookup')
    );
    expect(infoSpy.mock.calls).toEqual([EXPIRY_INFO]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('two steps add up: the high and the low take 6,000 ms each, and precipitation is not asked for', async () => {
    const { fake, result } = run({ moves: { 'high 98230 latest-months': 6_000, 'low 98230 latest-months': 6_000 } });
    expect(await result).toBe('');
    expect(fake.calls).toEqual([...LIST_CALLS, 'lookup', RECENT[0], RECENT[1]]);
    expect(infoSpy.mock.calls).toEqual([EXPIRY_INFO]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('one millisecond before the limit: the same text as a run that takes no time, and no info line', async () => {
    const still = await run({}).result;
    expect(still).toContain(HEADING);
    infoSpy.mockClear();
    const { result } = run({ moves: { 'precip 98230 latest-months': 11_999 } });
    expect(await result).toBe(still);
    expect(infoSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it.each(steps.filter((s) => s !== 'lookup'))(
    'a step that fails at "%s" past the limit: one info and no warning',
    async (name) => {
      const { result } = run({ moves: { [name]: 12_000 }, failAt: name });
      expect(await result).toBe('');
      expect(infoSpy.mock.calls).toEqual([EXPIRY_INFO]);
      expect(warnSpy).not.toHaveBeenCalled();
    }
  );

  it('the system clock does not matter: Date one hour ahead leaves the section shown', async () => {
    const { result } = run({ dateJumpAt: 'high 98230 latest-months' });
    expect(await result).toContain(HEADING);
    expect(infoSpy).not.toHaveBeenCalled();
  });
});
