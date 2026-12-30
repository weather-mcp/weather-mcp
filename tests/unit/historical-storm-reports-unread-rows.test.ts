/**
 * What the storm-report section of get_historical_weather says about rows that were not read.
 *
 * Every day file is CSV text that goes through the real parser, so the counts come from the
 * rows. Every case pins the whole section, so an extra, missing or misplaced line fails it.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { SpcService, StormReportDayResult } from '../../src/services/spc.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { OpenMeteoHistoricalResponse } from '../../src/types/openmeteo.js';
import { STORM_REPORT_MAX_ROWS, parseStormReportCsv } from '../../src/utils/stormReports.js';
import { logger } from '../../src/utils/logger.js';

const BUTTE = { latitude: 46.0038, longitude: -112.5348 };
const DAY = '2019-08-10';
const NEXT_DAY = '2019-08-11';

type Units = 'imperial' | 'metric';

/** The leading fields are as SPC published them: commas in the place name leave Lat empty. */
const BUTTE_BAD_ROW = '2354,175,235 MEADOW VIEW DR,BUT,SILVER BOW,,0,-5.91,HAIL REPORTED (TFX)';
const SHORT_ROW = '2301,100,Walkerville,Silver Bow,MT';
const BAD_POSITION_ROW = '2302,100,Walkerville,Silver Bow,MT,96.04,-112.54,(TFX)';
const BAD_TIME_ROW = '2560,100,Walkerville,Silver Bow,MT,46.04,-112.54,(TFX)';

/** 0.0962 degrees north of the point: 10.7 km, 6.6 mi. */
const NEAR_ROW = '2245,100,Elk Park,Silver Bow,MT,46.1,-112.5348,(TFX)';
const NEAR_LINE: Record<Units, string> = {
  imperial: '- **Hail** (1.00 in) — 22:45 UTC (4:45 PM MDT), Elk Park, Silver Bow County, MT · 6.6 mi N — (TFX)\n',
  metric: '- **Hail** (25 mm) — 22:45 UTC (16:45 MDT), Elk Park, Silver Bow County, MT · 10.7 km N — (TFX)\n',
};
/** Kansas, far outside the radius. */
const FAR_ROW = '2200,100,Wichita,Sedgwick,KS,37.69,-97.33,(ICT)';

const RADIUS: Record<Units, string> = { imperial: '25 miles', metric: '40.2 km' };

function dayFile(hailRows: string[], windRows: string[] = [], tornadoRows: string[] = []): string {
  return [
    'Time,F_Scale,Location,County,State,Lat,Lon,Comments',
    ...tornadoRows,
    'Time,Speed,Location,County,State,Lat,Lon,Comments',
    ...windRows,
    'Time,Size,Location,County,State,Lat,Lon,Comments',
    ...hailRows,
    '',
  ].join('\n');
}

const published = (csv: string): StormReportDayResult => ({ status: 'published', file: parseStormReportCsv(csv) });

/** The SPC day before `day`. */
const before = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * The storm-report section, from its heading to the end of the answer. An Error is a failed day.
 * `night` answers for the file of the day before the range; it has no reports unless a test gives one.
 * `null` is for a range whose day before is not asked for.
 */
async function sectionFor(
  days: Record<string, StormReportDayResult | Error>,
  units: Units = 'imperial',
  night: StormReportDayResult | Error | null = published(dayFile([]))
): Promise<string> {
  const dates = Object.keys(days);
  const archive = {
    latitude: 46,
    longitude: -112.5,
    generationtime_ms: 0.1,
    utc_offset_seconds: -21600,
    timezone: 'America/Denver',
    timezone_abbreviation: 'MDT',
    elevation: 1690,
    hourly: { time: [`${DAY}T00:00`], temperature_2m: [20] },
  } as OpenMeteoHistoricalResponse;
  const openMeteo = {
    getHistoricalWeather: vi.fn().mockResolvedValue(archive),
    getWeatherDescription: vi.fn(() => 'WX'),
  };
  const spc = {
    getStormReports: vi.fn((day: string) => {
      const answer = days[day] ?? night ?? new Error('not expected');
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    }),
  };
  const result = await handleGetHistoricalWeather(
    { ...BUTTE, start_date: dates[0], end_date: dates[dates.length - 1], units },
    {} as unknown as NOAAService,
    openMeteo as unknown as OpenMeteoService,
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService,
    spc as unknown as SpcService
  );
  expect(spc.getStormReports.mock.calls.map(([day]) => day)).toEqual([...(night === null ? [] : [before(dates[0])]), ...dates]);
  const text = result.content.map((b) => b.text).join('\n');
  const start = text.indexOf('\n## Storm Reports');
  expect(start).toBeGreaterThan(-1);
  return text.slice(start);
}

/** The fixed heading and caveat, then the day blocks. */
function section(units: Units, ...blocks: string[]): string {
  return (
    '\n## Storm Reports (NOAA SPC, preliminary)\n\n' +
    `*SPC local storm reports within ${RADIUS[units]}, United States only. Each SPC report day runs 12:00 UTC on its date to 12:00 UTC the next day. Preliminary reports, not exhaustive; absence does not mean no severe weather occurred.*\n` +
    blocks.join('')
  );
}

const PLAIN_BLOCK = `\n### ${DAY}\nNo storm reports within 25 miles.\n`;
const ONE_UNREAD = `\n*1 row of the SPC file for ${DAY} could not be read, so a report near this point may be missing.*\n`;
const THREE_UNREAD = `\n*3 rows of the SPC file for ${DAY} could not be read, so a report near this point may be missing.*\n`;
const OVER_LIMIT_BLOCK =
  `\n### ${DAY}\n*The SPC file for ${DAY} held more than 5,000 reports, so none of them is listed. ` +
  'This does not mean that there were no reports.*\n';

describe('storm-report section: the local date of a night report', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T18:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // 05:59 UTC is 23:59 MDT on the date of the block; 06:00 UTC is midnight on the next one.
  it.each([
    ['0559', 'imperial', '05:59 UTC (11:59 PM MDT)'],
    ['0600', 'imperial', '06:00 UTC (12:00 AM MDT on Aug 11)'],
    ['0959', 'imperial', '09:59 UTC (3:59 AM MDT on Aug 11)'],
    ['0959', 'metric', '09:59 UTC (03:59 MDT on Aug 11)'],
  ] as const)('a report at %s UTC reads right (%s)', async (hhmm, units, expected) => {
    const text = await sectionFor({ [DAY]: published(dayFile([NEAR_ROW.replace('2245', hhmm)])) }, units);
    expect(text).toContain(`\n### ${DAY}\n`);
    expect(text).toContain(` — ${expected}, Elk Park`);
  });
});

describe('storm-report section: the night before the first SPC day', () => {
  const NIGHT = '2019-08-09';
  const NIGHT_HEADING = `\n### ${NIGHT} (only reports from after midnight local time on ${DAY})\n`;
  const REST = `\n### ${DAY}\nNo storm reports within 25 miles from 12:00 UTC on; for the hours before it, see ${NIGHT} above.\n`;
  const at = (hhmm: string): string => NEAR_ROW.replace('2245', hhmm);
  const nightLine = (utc: string, local: string): string => NEAR_LINE.imperial.replace('22:45 UTC (4:45 PM MDT)', `${utc} UTC (${local} MDT on Aug 10)`);
  const quiet = { [DAY]: published(dayFile([FAR_ROW])) };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T18:00:00Z') });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('lists a report of 3:59 AM on the first date, and does not say that the date had none', async () => {
    const text = await sectionFor(quiet, 'imperial', published(dayFile([at('0959')])));
    expect(text).toBe(section('imperial', `${NIGHT_HEADING}${nightLine('09:59', '3:59 AM')}`, REST));
    expect(text).not.toContain('No storm reports within 25 miles.');
  });

  it('takes a report of local midnight and leaves out one of the minute before', async () => {
    const text = await sectionFor(quiet, 'imperial', published(dayFile([at('0559'), at('0600'), at('1800')])));
    expect(text).toBe(section('imperial', `${NIGHT_HEADING}${nightLine('06:00', '12:00 AM')}`, REST));
  });

  it('chooses the ten nearest among the reports of that night, not before', async () => {
    const evening = Array.from({ length: 10 }, () => at('0559').replace('46.1', '46.01'));
    const text = await sectionFor(quiet, 'imperial', published(dayFile([...evening, at('0600')])));
    expect(text).toBe(section('imperial', `${NIGHT_HEADING}${nightLine('06:00', '12:00 AM')}`, REST));
    expect(text).not.toContain('more within');
  });

  it.each([
    ['none', []],
    ['only reports of the evening before', [at('0559'), at('2300')]],
    ['one of that night out of reach', [FAR_ROW.replace('2200', '0900')]],
  ])('a file read whole with %s leaves the answer as it was', async (_name, rows) => {
    expect(await sectionFor(quiet, 'imperial', published(dayFile(rows)))).toBe(section('imperial', PLAIN_BLOCK));
  });

  it('the present reports keep their lines and place', async () => {
    const text = await sectionFor({ [DAY]: published(dayFile([NEAR_ROW])) }, 'imperial', published(dayFile([at('0959')])));
    expect(text).toBe(section('imperial', `${NIGHT_HEADING}${nightLine('09:59', '3:59 AM')}`, `\n### ${DAY}\n${NEAR_LINE.imperial}`));
  });

  it.each([
    ['a failed file', new Error('SPC storm reports are not available'), `Storm reports could not be retrieved for ${NIGHT}.\n`],
    ['no file', { status: 'not-published' } as const, `SPC published no storm report file for ${NIGHT}.\n`],
    [
      'a file over the row limit',
      published(dayFile(Array.from({ length: 5001 }, () => FAR_ROW))),
      `*The SPC file for ${NIGHT} held more than 5,000 reports, so none of them is listed. This does not mean that there were no reports.*\n`,
    ],
    [
      'an unreadable row',
      published(dayFile([SHORT_ROW])),
      'No storm reports within 25 miles among the rows that could be read.\n' +
        `\n*1 row of the SPC file for ${NIGHT} could not be read, so a report near this point may be missing.*\n`,
    ],
  ])('%s is named, and the first date claims only its own hours', async (_name, night, lines) => {
    expect(await sectionFor(quiet, 'imperial', night)).toBe(section('imperial', `${NIGHT_HEADING}${lines}`, REST));
  });

  const nextRest = (): string =>
    `\n### ${NEXT_DAY}\nNo storm reports within 25 miles from 12:00 UTC on; for the hours before it, see ${DAY} above.\n`;

  it('a later date does not say that it had none when the block above has a report of it', async () => {
    const text = await sectionFor({ [DAY]: published(dayFile([at('0959')])), [NEXT_DAY]: published(dayFile([FAR_ROW])) });
    const line = NEAR_LINE.imperial.replace('22:45 UTC (4:45 PM MDT)', '09:59 UTC (3:59 AM MDT on Aug 11)');
    expect(text).toBe(section('imperial', `\n### ${DAY}\n${line}`, nextRest()));
  });

  it('counts a report of that date that is past the ten listed', async () => {
    const nearer = Array.from({ length: 10 }, () => NEAR_ROW.replace('46.1', '46.01'));
    const text = await sectionFor({ [DAY]: published(dayFile([...nearer, at('0959')])), [NEXT_DAY]: published(dayFile([])) });
    expect(text).toContain('- …and 1 more within 25 miles.\n');
    expect(text.endsWith(nextRest())).toBe(true);
  });

  it.each([
    ['failed', new Error('SPC storm reports are not available')],
    ['not published', { status: 'not-published' } as const],
    ['over the row limit', published(dayFile(Array.from({ length: 5001 }, () => FAR_ROW)))],
    ['with an unreadable row', published(dayFile([SHORT_ROW]))],
  ])('a later date speaks for its own hours when the file above was %s', async (_name, above) => {
    expect((await sectionFor({ [DAY]: above, [NEXT_DAY]: published(dayFile([])) })).endsWith(nextRest())).toBe(true);
  });

  it.each([
    ['of the evening before its midnight', at('0559')],
    ['of its night out of reach', FAR_ROW.replace('2200', '0900')],
  ])('a report %s leaves the sentence of a later date as it was', async (_name, row) => {
    const text = await sectionFor({ [DAY]: published(dayFile([row])), [NEXT_DAY]: published(dayFile([])) });
    expect(text.endsWith(`\n### ${NEXT_DAY}\nNo storm reports within 25 miles.\n`)).toBe(true);
  });

  it('a night block limits the sentence of the first date only', async () => {
    const text = await sectionFor({ ...quiet, [NEXT_DAY]: published(dayFile([])) }, 'imperial', published(dayFile([at('0959')])));
    expect(text.endsWith(`${REST}\n### ${NEXT_DAY}\nNo storm reports within 25 miles.\n`)).toBe(true);
  });

  it('seven days are eight files', async () => {
    const week = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`2019-08-${10 + i}`, published(dayFile([]))]));
    expect((await sectionFor(week)).match(/\n### /g)).toHaveLength(7);
  });

  it('the first day of the archive asks for no file before it and says that the night is not covered', async () => {
    const text = await sectionFor({ '2011-10-01': published(dayFile([])) }, 'imperial', null);
    expect(text).toBe(
      section(
        'imperial',
        '\n### 2011-09-30 (only reports from after midnight local time on 2011-10-01)\n' +
          'Storm reports are read from 2011-10-01 on, so this night is not covered.\n',
        '\n### 2011-10-01\nNo storm reports within 25 miles from 12:00 UTC on; for the hours before it, see 2011-09-30 above.\n'
      )
    );
  });
});

describe('storm-report section: rows that could not be read', () => {
  beforeEach(() => {
    // In summer time, as the dates asked for.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-15T18:00:00Z') });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const COUNTS: Array<[count: number, badRows: string[], unreadLine: string]> = [
    [0, [], ''],
    [1, [BUTTE_BAD_ROW], ONE_UNREAD],
    [3, [BUTTE_BAD_ROW, SHORT_ROW, BAD_POSITION_ROW], THREE_UNREAD],
  ];
  const UNITS: Units[] = ['imperial', 'metric'];
  const cases = COUNTS.flatMap(([count, badRows, unreadLine]) =>
    UNITS.map((units) => ({ count, badRows, unreadLine, units }))
  );

  it.each(cases)('$count unreadable, nothing listed, $units', async ({ count, badRows, unreadLine, units }) => {
    const text = await sectionFor({ [DAY]: published(dayFile([FAR_ROW, ...badRows])) }, units);
    const scope = count === 0 ? '' : ' among the rows that could be read';
    expect(text).toBe(section(units, `\n### ${DAY}\nNo storm reports within ${RADIUS[units]}${scope}.\n${unreadLine}`));
  });

  it.each(cases)('$count unreadable, one report listed, $units', async ({ badRows, unreadLine, units }) => {
    const text = await sectionFor({ [DAY]: published(dayFile([NEAR_ROW, FAR_ROW, ...badRows])) }, units);
    expect(text).toBe(section(units, `\n### ${DAY}\n${NEAR_LINE[units]}${unreadLine}`));
  });

  it.each([
    ['too few fields', SHORT_ROW],
    ['a position out of range', BAD_POSITION_ROW],
    ['an impossible time', BAD_TIME_ROW],
  ])('a row with %s is counted', async (_name, badRow) => {
    const text = await sectionFor({ [DAY]: published(dayFile([NEAR_ROW, badRow])) });
    expect(text).toBe(section('imperial', `\n### ${DAY}\n${NEAR_LINE.imperial}${ONE_UNREAD}`));
  });

  it('counts the unreadable rows of every section of the file', async () => {
    const text = await sectionFor({ [DAY]: published(dayFile([BUTTE_BAD_ROW], [BAD_TIME_ROW], [SHORT_ROW])) });
    expect(text).toBe(
      section('imperial', `\n### ${DAY}\nNo storm reports within 25 miles among the rows that could be read.\n${THREE_UNREAD}`)
    );
  });

  it('a file whose only data row is unreadable', async () => {
    const text = await sectionFor({ [DAY]: published(dayFile([BUTTE_BAD_ROW])) });
    expect(text).toBe(
      section('imperial', `\n### ${DAY}\nNo storm reports within 25 miles among the rows that could be read.\n${ONE_UNREAD}`)
    );
  });

  it('puts the line after the count of reports that are not listed', async () => {
    // Twelve reports in steps of 0.02 degrees north of the point; the bad row is past the ten listed.
    const rows = Array.from(
      { length: 12 },
      (_, i) => `2245,100,Place ${i + 1},Silver Bow,MT,${(46.0038 + 0.02 * (i + 1)).toFixed(4)},-112.5348,(TFX)`
    );
    const miles = ['1.4', '2.8', '4.1', '5.5', '6.9', '8.3', '9.7', '11.1', '12.4', '13.8'];
    const lines = miles.map(
      (mi, i) => `- **Hail** (1.00 in) — 22:45 UTC (4:45 PM MDT), Place ${i + 1}, Silver Bow County, MT · ${mi} mi N — (TFX)\n`
    );
    const text = await sectionFor({ [DAY]: published(dayFile([...rows, BUTTE_BAD_ROW])) });
    expect(text).toBe(
      section('imperial', `\n### ${DAY}\n${lines.join('')}- …and 2 more within 25 miles.\n${ONE_UNREAD}`)
    );
  });

  it('writes a count of 1,000 with its separator', async () => {
    const badRows = Array.from({ length: 1000 }, () => BUTTE_BAD_ROW);
    const text = await sectionFor({ [DAY]: published(dayFile(badRows)) });
    expect(text).toBe(
      section(
        'imperial',
        `\n### ${DAY}\nNo storm reports within 25 miles among the rows that could be read.\n` +
          `\n*1,000 rows of the SPC file for ${DAY} could not be read, so a report near this point may be missing.*\n`
      )
    );
  });

  it('a day read in full speaks for its own hours after a day with an unreadable row', async () => {
    const text = await sectionFor({
      [DAY]: published(dayFile([BUTTE_BAD_ROW])),
      [NEXT_DAY]: published(dayFile([FAR_ROW])),
    });
    expect(text).toBe(
      section(
        'imperial',
        `\n### ${DAY}\nNo storm reports within 25 miles among the rows that could be read.\n${ONE_UNREAD}`,
        `\n### ${NEXT_DAY}\nNo storm reports within 25 miles from 12:00 UTC on; for the hours before it, see ${DAY} above.\n`
      )
    );
  });

  it('each day gives its own count and its own date', async () => {
    const text = await sectionFor({
      [DAY]: published(dayFile([NEAR_ROW, BUTTE_BAD_ROW])),
      [NEXT_DAY]: published(dayFile([BUTTE_BAD_ROW, SHORT_ROW])),
    });
    expect(text).toBe(
      section(
        'imperial',
        `\n### ${DAY}\n${NEAR_LINE.imperial}${ONE_UNREAD}`,
        `\n### ${NEXT_DAY}\nNo storm reports within 25 miles among the rows that could be read from 12:00 UTC on; for the hours before it, see ${DAY} above.\n` +
          `\n*2 rows of the SPC file for ${NEXT_DAY} could not be read, so a report near this point may be missing.*\n`
      )
    );
  });

  it('a failed day and a day with no file keep their lines', async () => {
    const text = await sectionFor({
      [DAY]: new Error('SPC storm reports are not available'),
      [NEXT_DAY]: { status: 'not-published' },
    });
    expect(text).toBe(
      section(
        'imperial',
        `\n### ${DAY}\nStorm reports could not be retrieved for ${DAY}.\n`,
        `\n### ${NEXT_DAY}\nSPC published no storm report file for ${NEXT_DAY}.\n`
      )
    );
  });

  describe('the row limit', () => {
    const farRows = (count: number): string[] => Array.from({ length: count }, () => FAR_ROW);

    it('is 5,000', () => {
      expect(STORM_REPORT_MAX_ROWS).toBe(5000);
    });

    it('5,001 rows, one of them near the point, list nothing and say so', async () => {
      const text = await sectionFor({ [DAY]: published(dayFile([NEAR_ROW, ...farRows(5000)])) });
      expect(text).toBe(section('imperial', OVER_LIMIT_BLOCK));
    });

    it('5,001 rows with an unreadable one among the first 5,000 give the same text', async () => {
      const text = await sectionFor({ [DAY]: published(dayFile([NEAR_ROW, BUTTE_BAD_ROW, ...farRows(4999)])) });
      expect(text).toBe(section('imperial', OVER_LIMIT_BLOCK));
    });

    it('5,000 readable rows with none in reach give the plain sentence', async () => {
      const text = await sectionFor({ [DAY]: published(dayFile(farRows(5000))) });
      expect(text).toBe(section('imperial', PLAIN_BLOCK));
    });
  });
});
