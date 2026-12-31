/**
 * Recent US past weather: NOAA sends the newest rows first and stops at the row limit, so a full
 * answer can have lost the start of the range. It then says which period its rows cover.
 * Phoenix, because its zone has no clock change (UTC-7 all year). Only Date is faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DataNotFoundError } from '../../src/errors/ApiError.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { textOf } from '../helpers/toolResult.js';

const PHOENIX = { latitude: 33.4484, longitude: -112.074 };
const RANGE = { ...PHOENIX, start_date: '2026-12-20', end_date: '2026-12-22' };
/** The newest row: 22 December, 4:51 PM in Phoenix. */
const NEWEST = Date.parse('2026-12-22T23:51:00Z');
const MIN = 60_000;

interface Row { properties: { timestamp: string; temperature: { unitCode: string; value: number } } }

const row = (ms: number): Row => ({
  properties: { timestamp: new Date(ms).toISOString(), temperature: { unitCode: 'wmoUnit:degC', value: 20 } }
});
/** `count` rows, 10 minutes apart, newest first, as NOAA sends them. */
const rows = (count: number): Row[] => Array.from({ length: count }, (_, i) => row(NEWEST - i * 10 * MIN));

const plain = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');

/** Every answer comes from one NOAA request with the limit as asked: a full answer asks for no more rows. */
async function ask(features: unknown[], args: { limit?: number; time_format?: string } = {}): Promise<string> {
  const observations = vi.fn().mockResolvedValue({ features });
  const text = plain(textOf(await handleGetHistoricalWeather(
    { ...RANGE, time_format: '12h', ...args }, { getHistoricalObservations: observations } as never, {} as never, {} as never, {} as never
  )));
  expect(observations.mock.calls.map(c => c[4])).toEqual([args.limit ?? 168]);
  return text;
}

/** The line above the rows of every such answer: what they leave out. */
const NOT_SHOWN = '*These reports are shown without precipitation amounts and wind gusts; that does not mean there were none.*\n\n';
/** What stands between the time zone line and the first row. */
const block = (text: string): string => text.slice(text.indexOf('**Timezone:**'), text.indexOf('\n## ') + 1);
const headings = (text: string): string[] => text.split('\n').filter(l => l.startsWith('## ')).map(l => l.slice(3));
const cover = (text: string): string | undefined => text.split('\n').find(l => l.startsWith('**Rows cover:**'));
const note = (text: string): string | undefined => text.split('\n').find(l => l.startsWith('*The limit of'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-23T16:15:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a NOAA answer that fills the row limit', () => {
  it('states the period of its rows and how to see the rest', async () => {
    // 167 steps of 10 minutes before 4:51 PM on 22 December
    expect(block(await ask(rows(168)))).toBe(
      '**Timezone:** America/Phoenix\n\n' +
      '**Rows cover:** Dec 21, 2026, 1:01 PM to Dec 22, 2026, 4:51 PM\n\n' +
      '*The limit of 168 observations was reached. The newest are shown, so earlier ones in the range may be missing. ' +
      'To see them, ask for fewer days at a time or raise `limit` (at most 500 for recent US dates).*\n\n' +
      NOT_SHOWN
    );
  });

  it('one row fewer: the header is as it was', async () => {
    expect(block(await ask(rows(167)))).toBe('**Timezone:** America/Phoenix\n\n' + NOT_SHOWN);
  });

  const RAISE = 'To see them, ask for fewer days at a time or raise `limit` (at most 500 for recent US dates).*';
  const FEWER = 'To see them, ask for fewer days at a time.*';
  it.each([
    [24, 24, `*The limit of 24 observations was reached. The newest are shown, so earlier ones in the range may be missing. ${RAISE}`],
    [499, 499, `*The limit of 499 observations was reached. The newest are shown, so earlier ones in the range may be missing. ${RAISE}`],
    [500, 500, `*The limit of 500 observations was reached. The newest are shown, so earlier ones in the range may be missing. ${FEWER}`],
    [744, 500, `*The limit of 500 observations was reached. The newest are shown, so earlier ones in the range may be missing. ${FEWER}`],
    [24, 30, `*The limit of 24 observations was reached. The newest are shown, so earlier ones in the range may be missing. ${RAISE}`],
    [1, 1, `*The limit of 1 observation was reached. The newest is shown, so earlier ones in the range may be missing. ${RAISE}`]
  ])('limit %i, %i rows', async (limit, count, expected) => {
    const text = await ask(rows(count), { limit });
    expect(note(text)).toBe(expected);
    expect(cover(text)).toBe(`**Rows cover:** ${headings(text).at(-1)} to ${headings(text)[0]}`);
  });

  it.each([[24, 23], [500, 499], [744, 499]])('limit %i, %i rows: neither line', async (limit, count) => {
    const text = await ask(rows(count), { limit });
    expect(headings(text)).toHaveLength(count);
    expect(cover(text)).toBeUndefined();
    expect(note(text)).toBeUndefined();
  });

  it('finds the oldest and the newest by time, and leaves the rows as sent', async () => {
    const at = (iso: string): Row => row(Date.parse(iso));
    const sent = [
      at('2026-12-21T18:00:00Z'), at('2026-12-22T20:00:00Z'), at('2026-12-20T09:30:00Z'), at('2026-12-21T06:00:00Z')
    ];
    const before = structuredClone(sent);
    const text = await ask(sent, { limit: 4 });
    expect(cover(text)).toBe('**Rows cover:** Dec 20, 2026, 2:30 AM to Dec 22, 2026, 1:00 PM');
    expect(headings(text)).toEqual([
      'Dec 21, 2026, 11:00 AM', 'Dec 22, 2026, 1:00 PM', 'Dec 20, 2026, 2:30 AM', 'Dec 20, 2026, 11:00 PM'
    ]);
    expect(sent).toEqual(before);
  });

  it('counts a row that cannot be read, and takes the period from the others', async () => {
    const sent: unknown[] = rows(168);
    sent[167] = { properties: { timestamp: 'not a time' } };
    expect(block(await ask(sent))).toBe(
      '**Timezone:** America/Phoenix\n\n' +
      '*1 observation in NOAA\'s answer could not be read and is not shown.*\n\n' +
      '**Rows cover:** Dec 21, 2026, 1:11 PM to Dec 22, 2026, 4:51 PM\n\n' +
      '*The limit of 168 observations was reached. The newest are shown, so earlier ones in the range may be missing. ' +
      'To see them, ask for fewer days at a time or raise `limit` (at most 500 for recent US dates).*\n\n' +
      NOT_SHOWN
    );
  });

  it('with no row that can be read: how many there were, and how to see older ones', async () => {
    const text = await ask(Array.from({ length: 168 }, () => ({ properties: { timestamp: 'not a time' } })));
    expect(text).toContain(
      'No observation can be shown for the specified date range (2026-12-20 to 2026-12-22). NOAA sent 168 observations, but none of them could be read.\n\n' +
      'The limit of 168 observations was reached, so there may be older ones in the range. To see them, ask for fewer days at a time or raise `limit` (at most 500 for recent US dates).'
    );
    expect(text).not.toContain('This may occur because');
    expect(cover(text)).toBeUndefined();
    expect(note(text)).toBeUndefined();
  });

  it('with no row that can be read: a larger limit is named only where it can help', async () => {
    const bad = (count: number): unknown[] => Array.from({ length: count }, () => null);
    expect(await ask(bad(1), { limit: 1 })).toContain('NOAA sent 1 observation, but it could not be read.\n\nThe limit of 1 observation was reached, ');
    const most = await ask(bad(500), { limit: 500 });
    expect(most).toContain('To see them, ask for fewer days at a time.');
    expect(most).not.toContain('raise `limit`');
    const short = await ask(bad(167));
    expect(short).toContain('NOAA sent 167 observations, but none of them could be read.');
    expect(short).not.toContain('limit');
  });

  it('follows the 24-hour clock', async () => {
    const text = await ask(rows(168), { time_format: '24h' });
    expect(cover(text)).toBe('**Rows cover:** Dec 21, 2026, 13:01 to Dec 22, 2026, 16:51');
  });
});

it('the Open-Meteo fallback has neither line', async () => {
  const time = Array.from({ length: 24 }, (_, h) => `2026-12-20T${String(h).padStart(2, '0')}:00`);
  const openMeteo = {
    getHistoricalWeather: vi.fn().mockResolvedValue({
      ...PHOENIX, elevation: 331, timezone: 'America/Phoenix', hourly: { time, temperature_2m: time.map(() => 12) }
    }),
    getWeatherDescription: () => 'Clear sky'
  };
  const noaa = { getHistoricalObservations: vi.fn().mockRejectedValue(new DataNotFoundError('NOAA', 'no station')) };
  const text = plain(textOf(await handleGetHistoricalWeather(
    { ...RANGE, limit: 24 }, noaa as never, openMeteo as never, {} as never, {} as never
  )));
  expect(headings(text)).toHaveLength(24);
  expect(cover(text)).toBeUndefined();
  expect(note(text)).toBeUndefined();
});
