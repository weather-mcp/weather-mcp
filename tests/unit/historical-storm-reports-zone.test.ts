/**
 * The storm-report section of get_historical_weather is on the clock of the main answer.
 *
 * Near a border the zone of the coordinates can be another than that of the archive: at 41.1, -101.25 ours is
 * Mountain time and the archive's is Central time (G400). A report of 05:30 UTC is then on another local date.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { StormReportDayResult } from '../../src/services/spc.js';
import { parseStormReportCsv } from '../../src/utils/stormReports.js';
import { guessTimezoneFromCoords } from '../../src/utils/timezone.js';

const BORDER = { latitude: 41.1, longitude: -101.25 };
const EAST = { latitude: 41.1, longitude: -98 };
const NIGHT = '2026-06-30';
const DAY = '2026-07-01';
const NIGHT_HEADING = `### ${NIGHT} (only reports from after midnight local time on ${DAY})`;

const file = (place: typeof BORDER, ...times: string[]): StormReportDayResult => ({
  status: 'published',
  file: parseStormReportCsv([
    'Time,F_Scale,Location,County,State,Lat,Lon,Comments',
    'Time,Speed,Location,County,State,Lat,Lon,Comments',
    'Time,Size,Location,County,State,Lat,Lon,Comments',
    ...times.map((time) => `${time},100,Brule,Keith,NE,${place.latitude},${place.longitude},(LBF)`),
    '',
  ].join('\n')),
});

/** The section, for an archive that names `zone`, with one report at `nightTime` in the file of the day before. */
async function sectionOf(place: typeof BORDER, zone: string | undefined, offsetSeconds: number, nightTime: string, dayTimes: string[] = [], date = DAY) {
  const events: string[] = [];
  const times = Array.from({ length: 60 }, (_, hour) => new Date(Date.parse(`${date}T00:00Z`) + hour * 3_600_000).toISOString().slice(0, 16));
  const openMeteo = {
    getArchiveZone: vi.fn().mockImplementation(() => {
      events.push('zone');
      return Promise.resolve(zone);
    }),
    getHistoricalWeather: vi.fn().mockImplementation(async () => {
      events.push('main asked');
      await new Promise((resolve) => setTimeout(resolve, 20));
      events.push('main done');
      return {
        latitude: 41.1, longitude: place.longitude, elevation: 1000, utc_offset_seconds: offsetSeconds, timezone: zone ?? 'no zone',
        hourly: { time: times, temperature_2m: times.map(() => 20) },
      };
    }),
    getWeatherDescription: vi.fn(() => 'WX'),
  };
  const spc = {
    getStormReports: vi.fn((day: string) => {
      events.push(day);
      return Promise.resolve(day === date ? file(place, ...dayTimes) : file(place, nightTime));
    }),
  };
  const result = await handleGetHistoricalWeather(
    { ...place, start_date: date, end_date: date },
    {} as never, openMeteo as never, {} as never, {} as never, spc as never
  );
  const text = result.content.map((block) => block.text).join('\n');
  return { text: text.slice(text.indexOf('## Storm Reports')), events };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T18:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('storm-report section: the clock of the main answer', () => {
  it('the two places are on the two sides of the border for this server', () => {
    expect(guessTimezoneFromCoords(BORDER.latitude, BORDER.longitude)).toBe('America/Denver');
    expect(guessTimezoneFromCoords(EAST.latitude, EAST.longitude)).toBe('America/Chicago');
  });

  it('lists a report of 12:30 AM on the clock of the archive', async () => {
    const { text } = await sectionOf(BORDER, 'America/Chicago', 0, '0530', ['0430']);
    expect(text).toContain(NIGHT_HEADING);
    expect(text).toContain('05:30 UTC (12:30 AM CDT on Jul 1)');
    expect(text).toContain('04:30 UTC (11:30 PM CDT)');
    expect(text).not.toContain('MDT');
  });

  it('does so in summer too, when the rows of the answer have the offset of today', async () => {
    vi.setSystemTime(new Date('2026-07-10T18:00:00Z'));
    const { text } = await sectionOf(BORDER, 'America/Chicago', -18000, '0530');
    expect(text).toContain('05:30 UTC (12:30 AM CDT on Jul 1)');
  });

  it('leaves out a report that is of the evening before on the clock of the archive', async () => {
    const { text } = await sectionOf(EAST, 'America/Denver', 0, '0530');
    expect(text).not.toContain(NIGHT_HEADING);
    expect(text.trimEnd().endsWith(`### ${DAY}\nNo storm reports within 25 miles.`)).toBe(true);
  });

  it('keeps the zone of the coordinates when the archive has the same', async () => {
    expect((await sectionOf(BORDER, 'America/Denver', 0, '0530')).text).not.toContain(NIGHT_HEADING);
    expect((await sectionOf(BORDER, 'America/Denver', 0, '0630')).text).toContain('06:30 UTC (12:30 AM MDT on Jul 1)');
  });

  // The rows are then in the offset of today, which is an hour off the summer clock of our zone.
  it('follows the one offset of the rows when the answer names no zone', async () => {
    expect((await sectionOf(BORDER, undefined, -25200, '0630')).text).not.toContain(NIGHT_HEADING);
    expect((await sectionOf(BORDER, undefined, -25200, '0730')).text).toContain('07:30 UTC (12:30 AM UTC-7 on Jul 1)');
  });

  // Our zone has no summer time, so the range is not asked for in UTC, and the named zone had another offset in January.
  it('follows the one offset of the rows when the zone that the answer names had another one in the range', async () => {
    vi.setSystemTime(new Date('2026-07-10T18:00:00Z'));
    const page = { latitude: 36.9, longitude: -111.5 };
    expect(guessTimezoneFromCoords(page.latitude, page.longitude)).toBe('America/Phoenix');
    const inJanuary = async (time: string): Promise<string> => (await sectionOf(page, 'America/Denver', -21600, time, [], '2026-01-05')).text;
    expect(await inJanuary('0630')).toContain('06:30 UTC (12:30 AM UTC-6 on Jan 5)');
    expect(await inJanuary('0530')).toContain('### 2026-01-05\nNo storm reports within 25 miles.\n');
  });

  it('asks for the files at once, not after the main answer', async () => {
    const { events } = await sectionOf(BORDER, 'America/Chicago', 0, '0530');
    const asked = events.slice(0, events.indexOf('main asked'));
    expect(asked.filter((event) => event !== 'zone').sort()).toEqual([NIGHT, DAY]);
    expect(events.at(-1)).toBe('main done');
  });
});
