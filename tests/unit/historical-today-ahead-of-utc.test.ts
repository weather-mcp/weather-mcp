/**
 * Past weather for today at a place whose date is ahead of UTC. The archive takes no date after the UTC date, so
 * the hours are asked for in UTC and the days up to the UTC date.
 *
 * The handler and the real archive client, with the transport of `helpers/pastArchive.ts` behind a guard that
 * refuses what the archive refuses. Every value names its instant, so a row on the wrong clock has a wrong value.
 * Clocks, dates and zones are literals (G160).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/handlers/stormReportsSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/stormReportsSection.js')>();
  return { ...actual, resolveStormReportsSection: vi.fn(actual.resolveStormReportsSection) };
});
vi.mock('../../src/handlers/observedDaysSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/observedDaysSection.js')>();
  return { ...actual, resolveObservedDaysSection: vi.fn(actual.resolveObservedDaysSection) };
});
vi.mock('../../src/handlers/smhiSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/smhiSection.js')>();
  return { ...actual, buildSmhiSection: vi.fn(actual.buildSmhiSection) };
});
vi.mock('../../src/handlers/meteoSwissSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/meteoSwissSection.js')>();
  return { ...actual, startMeteoSwissSection: vi.fn(actual.startMeteoSwissSection) };
});
vi.mock('../../src/handlers/eaRainSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/handlers/eaRainSection.js')>();
  return { ...actual, buildEaRainSection: vi.fn(actual.buildEaRainSection) };
});

import { CallerInputError, DataNotFoundError } from '../../src/errors/ApiError.js';
import { buildEaRainSection } from '../../src/handlers/eaRainSection.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { startMeteoSwissSection } from '../../src/handlers/meteoSwissSection.js';
import { resolveObservedDaysSection } from '../../src/handlers/observedDaysSection.js';
import { buildSmhiSection } from '../../src/handlers/smhiSection.js';
import { resolveStormReportsSection } from '../../src/handlers/stormReportsSection.js';
import { clearCityGeocodeCache } from '../../src/utils/locationResolver.js';
import { logger } from '../../src/utils/logger.js';
import { utcHoursOf } from '../../src/utils/pastClock.js';
import { archiveService, valueAt, type Params } from '../helpers/pastArchive.js';

const TOKYO = { latitude: 35.6762, longitude: 139.6503 };
const KIRITIMATI = { latitude: 1.8721, longitude: -157.4278 };
const SYDNEY = { latitude: -33.8688, longitude: 151.2093 };
const STOCKHOLM = { latitude: 59.3293, longitude: 18.0686 };
const GUAM = { latitude: 13.4443, longitude: 144.7937 };
const PROVIDENIYA = { latitude: 64.42, longitude: -173.23 };
const DELHI = { latitude: 28.6139, longitude: 77.209 };
const KATHMANDU = { latitude: 27.7172, longitude: 85.324 };
const CHATHAM = { latitude: -43.95, longitude: -176.56 };
const HONOLULU = { latitude: 21.3069, longitude: -157.8583 };

const SECTION_ENTRIES = [resolveStormReportsSection, resolveObservedDaysSection, buildSmhiSection, startMeteoSwissSection, buildEaRainSection];

/** Spaces normalised: ICU can put U+202F before AM and PM (G75). */
const norm = (s: string): string => s.replace(/[\u202F\u00A0]/g, ' ');

/** `archiveService` that refuses every date after the UTC date of the clock, as the archive does with a 400. */
function guardedArchive(auto: number, zone?: string) {
  const archive = archiveService(auto, zone);
  const guard = (params: Params): void => {
    const today = new Date().toISOString().slice(0, 10);
    for (const date of `${params.start_date},${params.end_date}`.split(',')) {
      if (date > today) throw new Error(`fake archive: ${date} is out of allowed range, today is ${today}`);
    }
  };
  for (const transport of [archive.request, archive.zoneRequest]) {
    const answer = transport.getMockImplementation() as (path: string, params: Params) => Promise<unknown>;
    transport.mockImplementation(async (path, params) => {
      guard(params);
      return answer(path, params);
    });
  }
  return archive;
}
type Archive = ReturnType<typeof guardedArchive>;

interface Others { noaa?: unknown; geocode?: unknown; sections?: readonly unknown[] }
async function ask(archive: Archive, now: string, args: Record<string, unknown>, others: Others = {}): Promise<string> {
  vi.setSystemTime(new Date(now));
  const result = await handleGetHistoricalWeather(
    { units: 'metric', time_format: '12h', ...args },
    (others.noaa ?? {}) as never,
    archive.service,
    {} as never,
    { geocode: others.geocode } as never,
    ...((others.sections ?? []) as never[])
  );
  // The fake answers the same for every place, so the coordinates of each request are checked here
  if (typeof args.latitude === 'number') {
    for (const [, params] of [...archive.request.mock.calls, ...archive.zoneRequest.mock.calls]) {
      expect(new Set(String(params.latitude).split(',').map(Number))).toEqual(new Set([args.latitude]));
      expect(new Set(String(params.longitude).split(',').map(Number))).toEqual(new Set([args.longitude]));
    }
  }
  return norm(result.content.map(block => block.text).join('\n'));
}

const on = (start_date: string, end_date: string = start_date) => ({ start_date, end_date });
/** Each heading with the first number under it (`Temperature`, or `High Temperature` for a day). */
const rows = (text: string): Array<[string, number]> =>
  text.split('\n## ').slice(1).map(block => [block.split('\n')[0], Number(/Temperature:\*\* (-?\d+)/.exec(block)?.[1])]);
const zoneLine = (text: string): string | undefined => text.split('\n').find(l => l.startsWith('- **Timezone:**'));
/** What a transport was asked, as `timezone start..end`. */
const asked = (transport: Archive['request']): string[] =>
  transport.mock.calls.map(([, p]) => `${p.timezone} ${p.start_date}..${p.end_date}`);

/** An hourly row: its heading, and the value of its instant. */
const row = (heading: string, instant: string): [string, number] => [heading, valueAt(instant)];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  for (const entry of SECTION_ENTRIES) vi.mocked(entry).mockClear();
  clearCityGeocodeCache();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the guard of the fake archive', () => {
  it('refuses tomorrow in UTC on both transports, in a list too, and takes today', async () => {
    vi.setSystemTime(new Date('2026-12-24T23:59:59Z'));
    const archive = guardedArchive(32400);
    const params = (end_date: string): Params => ({ latitude: 1, longitude: 2, timezone: 'auto', start_date: '2026-12-24', end_date, hourly: 'x' });
    for (const transport of [archive.request, archive.zoneRequest]) {
      await expect(transport('/archive', params('2026-12-25'))).rejects.toThrow('out of allowed range');
      await expect(transport('/archive', params('2026-12-24'))).resolves.toBeDefined();
    }
    await expect(
      archive.request('/archive', { ...params('2026-12-24,2026-12-25'), start_date: '2026-12-01,2026-12-25', timezone: 'GMT,GMT' })
    ).rejects.toThrow('out of allowed range');
  });
});

describe('by hour', () => {
  it('Tokyo: the day is refused 1 second before its midnight, with the date there', async () => {
    const archive = guardedArchive(32400);
    const refusal = await ask(archive, '2026-12-24T14:59:59Z', { ...TOKYO, ...on('2026-12-25') }).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(CallerInputError);
    expect((refusal as Error).message).toBe(
      'Start date (2026-12-25) cannot be in the future. The current date at this location is 2026-12-24 (Asia/Tokyo).'
    );
    expect(asked(archive.request)).toEqual([]);
    expect(asked(archive.zoneRequest)).toEqual([]);
  });

  // One request in UTC and no zone question, in both seasons of a place that changes its clock too (G354).
  it.each([
    ['Tokyo', TOKYO, 32400, '2026-12-24T15:00:00Z', '2026-12-25', '2026-12-24', 'Dec 25, 2026', 'Asia/Tokyo'],
    ['Kiritimati', KIRITIMATI, 50400, '2026-12-24T10:00:00Z', '2026-12-25', '2026-12-24', 'Dec 25, 2026', 'Pacific/Kiritimati'],
    ['Sydney in summer', SYDNEY, 39600, '2026-01-14T13:00:00Z', '2026-01-15', '2026-01-14', 'Jan 15, 2026', 'Australia/Sydney'],
    ['Sydney in winter', SYDNEY, 36000, '2026-07-14T14:00:00Z', '2026-07-15', '2026-07-14', 'Jul 15, 2026', 'Australia/Sydney'],
  ])('%s: one row at local midnight', async (_name, place, auto, now, day, utcDay, heading, zone) => {
    const archive = guardedArchive(auto);
    const text = await ask(archive, now, { ...place, ...on(day) });
    expect(rows(text)).toEqual([row(`${heading}, 12:00 AM`, now)]);
    expect(zoneLine(text)).toBe(`- **Timezone:** ${zone}`);
    expect(asked(archive.request)).toEqual([`GMT ${utcDay}..${utcDay}`]);
    expect(asked(archive.zoneRequest)).toEqual([]);
  });

  it('Tokyo: the rows are the same on both sides of midnight UTC', async () => {
    const before = guardedArchive(32400);
    const early = await ask(before, '2026-12-24T23:59:00Z', { ...TOKYO, ...on('2026-12-25') });
    expect(rows(early)).toHaveLength(9);
    expect(rows(early)[8]).toEqual(row('Dec 25, 2026, 8:00 AM', '2026-12-24T23:00Z'));
    expect(asked(before.request)).toEqual(['GMT 2026-12-24..2026-12-24']);
    expect(early.slice(0, early.indexOf('\n## ')).split('\n')).toEqual([
      '# Historical Weather (Hourly)',
      '',
      '- **Period:** 2026-12-25 to 2026-12-25',
      '- **Location:** 1.0000°N, 2.0000°E (1600m elevation)',
      '- **Number of hours:** 9',
      '- **Rows cover:** Dec 25, 2026, 12:00 AM to Dec 25, 2026, 8:00 AM',
      `- **Strongest gust:** ${valueAt('2026-12-24T23:00Z')} km/h, in the hour to Dec 25, 2026, 8:00 AM (model value for the grid cell, not a measured peak)`,
      expect.stringMatching(/^- \*\*Snow on the ground:\*\* /),
      '- **Data source:** Open-Meteo Historical Weather API (weather model, newest hours not final)',
      '- **Timezone:** Asia/Tokyo',
      '',
      '*Dec 25, 2026 is not over at this location: it is 8:59 AM there (Asia/Tokyo). Hours still to come are not shown, and the lines above do not count them: the source has only forecast values for them. For the rest of the day, use `get_forecast`. The newest hours shown are model values, not measurements, and can still change.*',
      '',
      '*For the hour that ends at the time shown: wind gusts.*',
      '',
    ]);

    const after = guardedArchive(32400);
    const late = await ask(after, '2026-12-25T00:00:00Z', { ...TOKYO, ...on('2026-12-25') });
    expect(asked(after.request)).toEqual(['auto 2026-12-25..2026-12-25']);
    expect(zoneLine(late)).toBeUndefined();
    expect(rows(late)).toHaveLength(10);
    expect(rows(late).slice(0, 9)).toEqual(rows(early));
  });

  it('Tokyo: yesterday and today, with one request', async () => {
    const archive = guardedArchive(32400);
    const shown = rows(await ask(archive, '2026-12-24T23:10:00Z', { ...TOKYO, ...on('2026-12-24', '2026-12-25') }));
    expect(shown).toHaveLength(33);
    expect(shown[0]).toEqual(row('Dec 24, 2026, 12:00 AM', '2026-12-23T15:00Z'));
    expect(shown[32]).toEqual(row('Dec 25, 2026, 8:00 AM', '2026-12-24T23:00Z'));
    expect(asked(archive.request)).toEqual(['GMT 2026-12-23..2026-12-24']);
    expect(asked(archive.zoneRequest)).toEqual([]);
  });

  it('Sydney, the day on which the clocks go forward: no 2 AM, and the zone question names a date the archive takes', async () => {
    const archive = guardedArchive(39600);
    const shown = rows(await ask(archive, '2026-10-03T20:00:00Z', { ...SYDNEY, ...on('2026-10-04') }));
    expect(shown).toEqual([
      row('Oct 4, 2026, 12:00 AM', '2026-10-03T14:00Z'),
      row('Oct 4, 2026, 1:00 AM', '2026-10-03T15:00Z'),
      row('Oct 4, 2026, 3:00 AM', '2026-10-03T16:00Z'),
      row('Oct 4, 2026, 4:00 AM', '2026-10-03T17:00Z'),
      row('Oct 4, 2026, 5:00 AM', '2026-10-03T18:00Z'),
      row('Oct 4, 2026, 6:00 AM', '2026-10-03T19:00Z'),
      row('Oct 4, 2026, 7:00 AM', '2026-10-03T20:00Z'),
    ]);
    expect(asked(archive.zoneRequest)).toEqual(['auto 2026-10-03..2026-10-03']);
    expect(asked(archive.request)).toEqual(['GMT 2026-10-03..2026-10-03']);
  });

  it('Sydney, the same day after UTC has reached it: still the UTC form with its zone line', async () => {
    const archive = guardedArchive(39600);
    const text = await ask(archive, '2026-10-04T00:00:00Z', { ...SYDNEY, ...on('2026-10-04') });
    expect(zoneLine(text)).toBe('- **Timezone:** Australia/Sydney');
    expect(asked(archive.request)).toEqual(['GMT 2026-10-03..2026-10-04']);
  });

  it('Sydney, the day on which the clocks go back: 2 AM comes twice', async () => {
    const archive = guardedArchive(36000);
    const shown = rows(await ask(archive, '2026-04-04T16:00:00Z', { ...SYDNEY, ...on('2026-04-05') }));
    const short = (instant: string): string =>
      new Intl.DateTimeFormat('en-US', { timeZone: 'Australia/Sydney', timeZoneName: 'short' })
        .formatToParts(new Date(instant)).find(p => p.type === 'timeZoneName')?.value ?? '';
    expect(short('2026-04-04T15:00Z')).not.toBe(short('2026-04-04T16:00Z'));
    expect(shown).toEqual([
      row('Apr 5, 2026, 12:00 AM', '2026-04-04T13:00Z'),
      row('Apr 5, 2026, 1:00 AM', '2026-04-04T14:00Z'),
      row(`Apr 5, 2026, 2:00 AM ${short('2026-04-04T15:00Z')}`, '2026-04-04T15:00Z'),
      row(`Apr 5, 2026, 2:00 AM ${short('2026-04-04T16:00Z')}`, '2026-04-04T16:00Z'),
    ]);
    expect(asked(archive.zoneRequest)).toEqual(['auto 2026-04-04..2026-04-04']);
    expect(asked(archive.request)).toEqual(['GMT 2026-04-04..2026-04-04']);
  });

  it('Sydney, three days over the clock change to today', async () => {
    const archive = guardedArchive(39600);
    const shown = rows(await ask(archive, '2026-10-04T20:00:00Z', { ...SYDNEY, ...on('2026-10-03', '2026-10-05') }));
    expect(shown).toHaveLength(55);
    expect(shown[0]).toEqual(row('Oct 3, 2026, 12:00 AM', '2026-10-02T14:00Z'));
    expect(shown[54]).toEqual(row('Oct 5, 2026, 7:00 AM', '2026-10-04T20:00Z'));
    expect(asked(archive.zoneRequest)).toEqual(['auto 2026-10-03..2026-10-03']);
    expect(asked(archive.request)).toEqual(['GMT 2026-10-02..2026-10-04']);
  });

  it('Stockholm: the half hour after midnight has its row and no Swedish section', async () => {
    const archive = guardedArchive(3600);
    const smhi = { getStations: vi.fn(), getFile: vi.fn() };
    const text = await ask(archive, '2026-12-24T23:30:00Z', { ...STOCKHOLM, ...on('2026-12-25') }, { sections: [undefined, undefined, smhi] });
    expect(rows(text)).toEqual([row('Dec 25, 2026, 12:00 AM', '2026-12-24T23:00Z')]);
    expect(buildSmhiSection).toHaveBeenCalledTimes(1);
    expect(smhi.getStations).not.toHaveBeenCalled();
    expect(text).not.toContain('SMHI');
    expect(asked(archive.request)).toEqual(['GMT 2026-12-24..2026-12-24']);
    expect(asked(archive.zoneRequest)).toEqual([]);
  });

  it('Guam: answered from the archive, NOAA is not asked', async () => {
    const archive = guardedArchive(36000);
    const noaa = { getHistoricalObservations: vi.fn() };
    const text = await ask(archive, '2026-12-24T15:00:00Z', { ...GUAM, ...on('2026-12-25') }, { noaa });
    expect(rows(text)).toEqual([row('Dec 25, 2026, 12:00 AM', '2026-12-24T14:00Z'), row('Dec 25, 2026, 1:00 AM', '2026-12-24T15:00Z')]);
    expect(noaa.getHistoricalObservations).not.toHaveBeenCalled();
    expect(asked(archive.request)).toEqual(['GMT 2026-12-24..2026-12-24']);
    expect(asked(archive.zoneRequest)).toEqual([]);
  });

  it('Provideniya, in the US box and ahead of UTC: the archive answers under the coverage note', async () => {
    const archive = guardedArchive(43200);
    const noaa = { getHistoricalObservations: vi.fn().mockRejectedValue(new DataNotFoundError('NOAA', 'no')) };
    const text = await ask(archive, '2026-12-24T13:00:00Z', { ...PROVIDENIYA, ...on('2026-12-25') }, { noaa });
    expect(noaa.getHistoricalObservations).toHaveBeenCalledTimes(1);
    expect(text).toContain('*NOAA does not cover this location; showing Open-Meteo model data instead.*');
    expect(rows(text)).toEqual([row('Dec 25, 2026, 12:00 AM', '2026-12-24T12:00Z'), row('Dec 25, 2026, 1:00 AM', '2026-12-24T13:00Z')]);
    expect(asked(archive.request)).toEqual(['GMT 2026-12-24..2026-12-24']);
    expect(asked(archive.zoneRequest)).toEqual([]);
  });

  it.each([
    ['Delhi', DELHI, 19800, '2026-12-24T18:59:00Z', '2026-12-24T19:00:00Z', '12:29 AM', '12:30 AM', 'Asia/Kolkata'],
    ['Kathmandu', KATHMANDU, 20700, '2026-12-24T18:59:00Z', '2026-12-24T19:00:00Z', '12:44 AM', '12:45 AM', 'Asia/Kathmandu'],
    ['Chatham', CHATHAM, 49500, '2026-12-24T10:59:00Z', '2026-12-24T11:00:00Z', '12:44 AM', '12:45 AM', 'Pacific/Chatham'],
  ])('%s: a sentence until the first whole UTC hour of the day, then its row', async (_name, place, auto, before, at, there, first, zone) => {
    const early = guardedArchive(auto);
    expect(await ask(early, before, { ...place, ...on('2026-12-25') })).toBe(
      `No hourly values yet for 2026-12-25. That day began less than an hour ago at this location (it is Dec 25, 2026, ${there} there, ${zone}), and the weather archive has no value for it yet. Ask again in an hour.`
    );
    const then = guardedArchive(auto);
    expect(rows(await ask(then, at, { ...place, ...on('2026-12-25') }))).toEqual([row(`Dec 25, 2026, ${first}`, at)]);
    for (const archive of [early, then]) {
      expect(asked(archive.request)).toEqual(['GMT 2026-12-24..2026-12-24']);
      expect(asked(archive.zoneRequest)).toEqual([]);
    }
  });

  it('an empty list six hours into the day is a fault, never "less than an hour ago"', async () => {
    const archive = guardedArchive(32400);
    vi.spyOn(archive.service, 'getHistoricalWeather').mockResolvedValue({
      latitude: 1, longitude: 2, elevation: 1, utc_offset_seconds: 0, timezone: 'GMT', hourly: { time: [] },
    } as never);
    await expect(ask(archive, '2026-12-24T21:00:00Z', { ...TOKYO, ...on('2026-12-25') })).rejects.toThrow(
      /^Unable to retrieve historical data: No weather data available in response$/
    );
  });

  it('an archive that names another zone than ours: the hours are on its clock', async () => {
    const archive = guardedArchive(36000, 'Australia/Brisbane');
    const text = await ask(archive, '2026-10-03T20:00:00Z', { ...SYDNEY, ...on('2026-10-04') });
    expect(zoneLine(text)).toBe('- **Timezone:** Australia/Brisbane');
    expect(rows(text)).toHaveLength(7);
    expect(rows(text)[2]).toEqual(row('Oct 4, 2026, 2:00 AM', '2026-10-03T16:00Z'));
    expect(rows(text)[6]).toEqual(row('Oct 4, 2026, 6:00 AM', '2026-10-03T20:00Z'));
  });

  it('an archive that names no zone for a clock-change day: the hours are on our clock', async () => {
    const archive = guardedArchive(39600, 'not a zone');
    const text = await ask(archive, '2026-10-03T20:00:00Z', { ...SYDNEY, ...on('2026-10-04') });
    expect(rows(text)).toHaveLength(7);
    expect(zoneLine(text)).toBe('- **Timezone:** Australia/Sydney');
    expect(asked(archive.request)).toEqual(['GMT 2026-10-03..2026-10-03']);
  });
});

describe('by hour, near a border where our zone can be the wrong one', () => {
  const SHIHEZI = { latitude: 44.3023, longitude: 86.0369 };
  const TORNIO = { latitude: 65.848, longitude: 24.1466 };

  it.each([
    { name: 'Shihezi, two hours', place: SHIHEZI, auto: 28800, zone: 'Asia/Shanghai', now: '2026-12-24T23:30:00Z', day: '2026-12-25', count: 8, last: 'Dec 25, 2026, 7:00 AM' },
    { name: 'Tornio, one hour', place: TORNIO, auto: 7200, zone: 'Europe/Helsinki', now: '2026-12-24T23:30:00Z', day: '2026-12-25', count: 2, last: 'Dec 25, 2026, 1:00 AM' }
  ])('$name: the hours are on the clock of the archive, as after UTC reached the date', async ({ place, auto, zone, now, day, count, last }) => {
    const archive = guardedArchive(auto, zone);
    const text = await ask(archive, now, { ...place, ...on(day) });
    expect(zoneLine(text)).toBe(`- **Timezone:** ${zone}`);
    expect(rows(text)).toHaveLength(count);
    expect(rows(text).at(-1)).toEqual(row(last, '2026-12-24T23:00Z'));
    expect(asked(archive.zoneRequest)).toEqual(['auto 2026-12-24..2026-12-24']);
    expect(archive.request).toHaveBeenCalledTimes(1);
    // The zone is kept: the next question costs one request
    await ask(archive, now, { ...place, start_date: '2026-12-24', end_date: day });
    expect(archive.zoneRequest).toHaveBeenCalledTimes(1);
    // UTC has reached the date: no zone question
    const later = await ask(archive, '2026-12-25T00:01:00Z', { ...place, ...on(day) });
    expect(rows(later).slice(0, count)).toEqual(rows(text));
    expect(archive.zoneRequest).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['fails', async () => { throw new Error('down'); }],
    ['names no zone', async () => ({ timezone: 'not a zone' })],
    ['names another zone with our clock', async () => ({ timezone: 'Asia/Dhaka' })]
  ])('the question %s: the hours are on our clock, which the answer names', async (_name, answer) => {
    const archive = guardedArchive(28800);
    archive.zoneRequest.mockImplementation(answer as never);
    const text = await ask(archive, '2026-12-24T23:30:00Z', { ...SHIHEZI, ...on('2026-12-25') });
    expect(archive.zoneRequest).toHaveBeenCalledTimes(1);
    expect(zoneLine(text)).toBe('- **Timezone:** Asia/Urumqi');
    expect(rows(text)).toHaveLength(6);
    expect(rows(text).at(-1)).toEqual(row('Dec 25, 2026, 5:00 AM', '2026-12-24T23:00Z'));
  });

  it('the question never ends: after 5 seconds the hours are on our clock', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const archive = guardedArchive(28800);
    archive.zoneRequest.mockImplementation(() => new Promise(() => undefined));
    let text: string | undefined;
    const call = ask(archive, '2026-12-24T23:30:00Z', { ...SHIHEZI, ...on('2026-12-25') }).then(value => { text = value; });
    await vi.advanceTimersByTimeAsync(4_900);
    expect(text).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    await call;
    expect(zoneLine(text as unknown as string)).toBe('- **Timezone:** Asia/Urumqi');
  });

  it.each([
    { name: 'Shihezi', place: SHIHEZI, auto: 28800, zone: 'Asia/Shanghai', now: '2026-12-24T16:30:00Z', ours: 'Asia/Urumqi', behind: 'Asia/Dhaka' },
    { name: 'Tornio', place: TORNIO, auto: 7200, zone: 'Europe/Helsinki', now: '2026-12-24T22:30:00Z', ours: 'Europe/Stockholm', behind: 'Europe/Berlin' }
  ])('$name: a day that has begun on the clock of the archive only is answered', async ({ place, auto, zone, now, ours, behind }) => {
    const archive = guardedArchive(auto, zone);
    for (const range of [on('2026-12-25'), on('2026-12-24', '2026-12-25')]) {
      const text = await ask(archive, now, { ...place, ...range });
      expect(zoneLine(text)).toBe(`- **Timezone:** ${zone}`);
      expect(rows(text).at(-1)?.[0]).toBe('Dec 25, 2026, 12:00 AM');
    }
    expect(asked(archive.zoneRequest)).toEqual(['auto 2026-12-24..2026-12-24']);

    // No answer, or a zone where the day has not begun: the refusal of before.
    for (const answer of [async () => { throw new Error('down'); }, async () => ({ timezone: behind })]) {
      const other = guardedArchive(auto, zone);
      other.zoneRequest.mockImplementation(answer as never);
      const refusal = await ask(other, now, { ...place, ...on('2026-12-25') }).catch((e: unknown) => e);
      expect((refusal as Error).message).toBe(`Start date (2026-12-25) cannot be in the future. The current date at this location is 2026-12-24 (${ours}).`);
      expect(other.zoneRequest).toHaveBeenCalledTimes(1);
      expect(other.request).not.toHaveBeenCalled();
    }
  });

  it('near Michigan City, in the US: NOAA gets the day from the midnight of the zone that has begun it', async () => {
    const MICHIGAN_CITY = { latitude: 41.5, longitude: -86.9 };
    const archive = guardedArchive(-18000, 'America/New_York');
    const noaa = { getHistoricalObservations: vi.fn(async () => { throw new Error('stop here'); }) };
    await ask(archive, '2026-12-25T05:30:00Z', { ...MICHIGAN_CITY, ...on('2026-12-25') }, { noaa }).catch(() => undefined);
    expect(archive.zoneRequest).toHaveBeenCalledTimes(1);
    const [, , start, end] = noaa.getHistoricalObservations.mock.calls[0] as unknown as [number, number, Date, Date];
    expect([start, end].map((date) => date.toISOString())).toEqual(['2026-12-25T05:00:00.000Z', '2026-12-25T05:30:00.000Z']);
  });

  it('no question before the refusal far from a border, or hours before the day begins anywhere near', async () => {
    for (const [place, now] of [[TOKYO, '2026-12-24T14:30:00Z'], [SHIHEZI, '2026-12-24T12:00:00Z']] as const) {
      const archive = guardedArchive(0);
      await expect(ask(archive, now, { ...place, ...on('2026-12-25') })).rejects.toThrow('cannot be in the future');
      expect(archive.zoneRequest).not.toHaveBeenCalled();
    }
  });

  it('far from a border, or for days alone, no zone is asked for', async () => {
    for (const place of [TOKYO, SYDNEY, DELHI, KATHMANDU]) {
      const archive = guardedArchive(0);
      await ask(archive, '2026-12-24T22:30:00Z', { ...place, ...on('2026-12-25') });
      expect(archive.zoneRequest).not.toHaveBeenCalled();
      expect(archive.request).toHaveBeenCalledTimes(1);
    }
    const archive = guardedArchive(28800);
    await ask(archive, '2026-12-24T23:30:00Z', { ...SHIHEZI, ...on('2026-11-10', '2026-12-25') });
    expect(archive.zoneRequest).not.toHaveBeenCalled();
  });
});

describe('by day', () => {
  it('Tokyo, 40 dates to today: the days that are over, asked for up to the UTC date', async () => {
    const archive = guardedArchive(32400);
    const text = await ask(archive, '2026-12-24T23:10:00Z', { ...TOKYO, ...on('2026-11-16', '2026-12-25') });
    const shown = rows(text);
    expect(shown).toHaveLength(39);
    expect(shown[38]).toEqual(['Dec 24, 2026', valueAt('2026-12-24T14:00Z')]);
    expect(text).toContain('- **Period:** 2026-11-16 to 2026-12-25');
    expect(text).toContain('*Dec 25, 2026 is not over at this location: it is 8:10 AM there (Asia/Tokyo). The days below end with Dec 24, 2026,');
    expect(zoneLine(text)).toBeUndefined();
    expect(asked(archive.request)).toEqual(['auto 2026-11-16..2026-12-24']);
    expect(asked(archive.zoneRequest)).toEqual([]);
  });

  it('Sydney, over a clock change to today: the last period ends on the UTC date', async () => {
    const archive = guardedArchive(39600);
    const text = await ask(archive, '2026-12-24T20:00:00Z', { ...SYDNEY, ...on('2026-09-01', '2026-12-25') });
    const shown = rows(text);
    expect(shown).toHaveLength(115);
    expect(shown[114]).toEqual(['Dec 24, 2026', valueAt('2026-12-24T12:00Z')]);
    expect(zoneLine(text)).toBe('- **Timezone:** Australia/Sydney');
    expect(asked(archive.zoneRequest)).toEqual(['auto 2026-09-01..2026-09-01']);
    expect(asked(archive.request)).toEqual(['GMT+10,GMT+11 2026-09-01,2026-10-05..2026-10-04,2026-12-24']);
  });
});

describe('a date that has not begun', () => {
  const sectionServices = () => [
    { getStormReports: vi.fn().mockResolvedValue({ status: 'not-published' }) },
    { findObservedStations: vi.fn().mockResolvedValue([]), getObservedDays: vi.fn() },
    { getStations: vi.fn(), getFile: vi.fn() },
    { reverseCountry: vi.fn() },
    { getStations: vi.fn(), getInventory: vi.fn(), getFile: vi.fn() },
    { getStations: vi.fn(), getReadings: vi.fn() },
  ];

  it('Honolulu: an end that has begun neither there nor in UTC is refused before anything starts', async () => {
    const archive = guardedArchive(-36000);
    const noaa = { getHistoricalObservations: vi.fn() };
    const sections = sectionServices();
    const refusal = await ask(archive, '2026-12-24T05:00:00Z', { ...HONOLULU, ...on('2026-12-20', '2026-12-25') }, { noaa, sections }).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(CallerInputError);
    expect((refusal as Error).message).toBe(
      'End date (2026-12-25) cannot be in the future. The current date at this location is 2026-12-23 (Pacific/Honolulu).'
    );
    for (const entry of SECTION_ENTRIES) expect(entry).not.toHaveBeenCalled();
    for (const service of [noaa, ...sections]) for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled();
    expect(asked(archive.request)).toEqual([]);
    expect(asked(archive.zoneRequest)).toEqual([]);
  });

  it('control: an end that has begun in UTC only is accepted and starts NOAA and all five sections', async () => {
    const noaa = { getHistoricalObservations: vi.fn().mockResolvedValue({ features: [] }) };
    const sections = sectionServices();
    await ask(guardedArchive(-36000), '2026-12-24T05:00:00Z', { ...HONOLULU, ...on('2026-12-20', '2026-12-24') }, { noaa, sections });
    expect(noaa.getHistoricalObservations).toHaveBeenCalledTimes(1);
    for (const entry of SECTION_ENTRIES) expect(entry).toHaveBeenCalledTimes(1);
    // Outside the box around England the rain section ends before any request.
    for (const method of Object.values(sections[5])) expect(method).not.toHaveBeenCalled();
  });

  it('two days ahead of UTC is refused with no lookup of the place', async () => {
    const geocode = vi.fn();
    const archive = guardedArchive(32400);
    await expect(ask(archive, '2026-12-24T23:00:00Z', { city_name: 'Tokyo', ...on('2026-12-26') }, { geocode })).rejects.toThrow(
      /^Start date \(2026-12-26\) cannot be in the future\. Current date is 2026-12-24 \(UTC\)\.$/
    );
    expect(geocode).not.toHaveBeenCalled();
    expect(asked(archive.request)).toEqual([]);
  });
});

describe('the clock moves while the place is looked up', () => {
  const lookup = (place: { latitude: number; longitude: number }, name: string, then: string) =>
    vi.fn(async () => {
      vi.setSystemTime(new Date(then));
      return [{ name, ...place }];
    });

  it('Tokyo: the date begins during the lookup and is answered', async () => {
    const archive = guardedArchive(32400);
    const geocode = lookup(TOKYO, 'Tokyo', '2026-12-24T15:00:00.100Z');
    const text = await ask(archive, '2026-12-24T14:59:59.900Z', { city_name: 'Tokyo', ...on('2026-12-25') }, { geocode });
    expect(geocode).toHaveBeenCalledTimes(1);
    expect(rows(text)).toEqual([row('Dec 25, 2026, 12:00 AM', '2026-12-24T15:00Z')]);
  });

  it('Honolulu: UTC reaches the end date during the lookup and the range is accepted', async () => {
    const noaa = { getHistoricalObservations: vi.fn().mockResolvedValue({ features: [] }) };
    const geocode = lookup(HONOLULU, 'Honolulu', '2026-12-25T00:00:00.100Z');
    await ask(guardedArchive(-36000), '2026-12-24T23:59:59.900Z', { city_name: 'Honolulu', ...on('2026-12-20', '2026-12-25') }, { geocode, noaa });
    expect(noaa.getHistoricalObservations).toHaveBeenCalledTimes(1);
  });
});

describe('utcHoursOf', () => {
  it.each([
    ['a finished range', '2026-12-01', '2026-12-02', '2026-11-30', '2026-12-02'],
    ['a range that is not over', '2026-12-24', '2026-12-25', '2026-12-23', '2026-12-24'],
    ['the first date of the archive', '1940-01-01', '1940-01-02', '1940-01-01', '1940-01-02'],
  ])('Tokyo, %s', (_name, start, end, startDate, endDate) => {
    expect(utcHoursOf(start, end, 'Asia/Tokyo', Date.parse('2026-12-24T20:00:00Z'))).toEqual({ form: 'utc', startDate, endDate });
  });
});
