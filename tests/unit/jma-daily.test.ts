/**
 * The Japanese daily station values (`src/utils/jmaDaily.ts`): the parser over two recorded month pages and made ones, and
 * the choice of stations from the committed list.
 */
import { describe, expect, it } from 'vitest';
import type { JmaStationRow } from '../../src/data/jmaStations.js';
import {
  daysOverAt,
  isJmaDailyRequest,
  jmaDailyPage,
  jmaMonthParser,
  jmaMonths,
  jmaProduct,
  limitJmaCandidates,
  listJmaCandidates,
  type JmaDailyRequest,
  type JmaDay
} from '../../src/utils/jmaDaily.js';
import { HAKONE_OCTOBER, OSAKA_DECEMBER, jmaPage, madeJmaPage, type MadeDay } from '../helpers/jmaDailyFixture.js';

const REFUSED = 'Japanese daily station values returned an unusable response';
const on = (days: readonly JmaDay[], date: string): JmaDay | undefined => days.find((day) => day.date === date);
const TOKYO: JmaDailyRequest = { stationId: '47662', area: '44', month: '2026-11' };
const NERIMA: JmaDailyRequest = { stationId: '1002', area: '44', month: '2026-11' };
const firstDay = (request: JmaDailyRequest, day: MadeDay): JmaDay =>
  jmaMonthParser(request)(madeJmaPage(request, (date) => (date.endsWith('-01') ? day : {})))[0]!;

describe('the parser over recorded pages', () => {
  it('a main station: each value from its own column, the marks, and an empty last day', () => {
    const days = jmaMonthParser(OSAKA_DECEMBER)(jmaPage('osaka-2026-12'));
    expect(days).toHaveLength(31);
    expect(days[0]).toEqual({ date: '2026-12-01', high: 20.2, low: 8.9, precipMm: 0, trace: false });
    expect(on(days, '2026-12-17')).toEqual({ date: '2026-12-17', high: 14.6, low: 9.3, precipMm: 8.5, trace: false, estimatedPrecip: true });
    expect(days.filter(({ trace }) => trace)).toHaveLength(8);
    expect(days.at(-1)).toEqual({ date: '2026-12-31', high: null, low: null, precipMm: null, trace: false });
  });

  it('an AMeDAS station has other columns, its 0.0 is no trace, and the highest day of Japan is a value', () => {
    const days = jmaMonthParser(HAKONE_OCTOBER)(jmaPage('hakone-2019-10'));
    expect(on(days, '2019-10-12')).toEqual({ date: '2019-10-12', high: null, low: null, precipMm: 922.5, trace: false });
    expect(days[0]).toEqual({ date: '2019-10-01', high: null, low: null, precipMm: 0, trace: false });
  });
});

describe('what a cell says', () => {
  it.each<[string, Partial<JmaDay>]>([
    ['--', { precipMm: 0, trace: false }],
    ['-- )', { precipMm: 0, trace: false, estimatedPrecip: true }],
    ['0.0', { precipMm: 0, trace: true }],
    ['0.0 )', { precipMm: 0, trace: true, estimatedPrecip: true }],
    ['12.5 ]', { precipMm: null, trace: false, hasUnclearAmount: true }],
    ['-- ]', { precipMm: null, trace: false, hasUnclearAmount: true }],
    ['#', { precipMm: null, trace: false, hasUnclearAmount: true }],
    ['×', { precipMm: null, trace: false }],
    ['///', { precipMm: null, trace: false }],
    ['', { precipMm: null, trace: false }],
    ['-1.0', { precipMm: null, trace: false }],
    ['1501.0', { precipMm: null, trace: false }],
    ['1.0 *', { precipMm: null, trace: false }]
  ])('precipitation "%s"', (precip, expected) => {
    const { precipMm, trace, estimatedPrecip, hasUnclearAmount } = firstDay(TOKYO, { precip });
    expect({ precipMm, trace, ...(estimatedPrecip && { estimatedPrecip }), ...(hasUnclearAmount && { hasUnclearAmount }) }).toEqual(expected);
  });

  it('at an AMeDAS station 0.0 is never a trace', () => {
    expect(firstDay(NERIMA, { precip: '0.0' })).toMatchObject({ precipMm: 0, trace: false });
  });

  it('temperatures', () => {
    expect(firstDay(TOKYO, { high: '-0.4 )', low: '-10.3' })).toMatchObject({ high: -0.4, low: -10.3, estimatedHigh: true });
    expect(firstDay(TOKYO, { high: '12.0 ]', low: '--' })).toMatchObject({ high: null, low: null });
    expect(firstDay(TOKYO, { high: '×', low: '3.0 )' })).toMatchObject({ high: null, low: 3, estimatedLow: true });
    expect(firstDay(TOKYO, { high: '1.0', low: '2.0' })).toMatchObject({ high: null, low: null });
  });
});

describe('a page is whole or refused', () => {
  const page = madeJmaPage(TOKYO);
  const rowOf = (day: number): string => page.split('\n').find((line) => line.includes(`&day=${day}&`))! + '\n';
  const parse = (body: unknown, request = TOKYO) => (): unknown => jmaMonthParser(request)(body);

  it('takes the made page', () => {
    expect(parse(page)()).toHaveLength(30);
  });

  it.each<[string, () => unknown]>([
    ['no text', () => 7],
    ['another page', () => '<html></html>'],
    ['no table', () => page.replace('tablefix1', 'other')],
    ['two tables', () => page + page.slice(page.indexOf('<table'))],
    ['a table that does not end', () => page.replace('</table>', '')],
    ['a missing last day', () => page.replace(rowOf(30), '')],
    ['a missing first day', () => page.replace(rowOf(1), '')],
    ['a row with one cell less', () => page.replace('<td class="data_0_0">10.0</td>', '')],
    ['a cell over two columns', () => page.replace('<td class="data_0_0">10.0</td>', '<td class="data_0_0" colspan="2">10.0</td>')],
    ['a cell that was not closed', () => page.replace('10.0</td>', '10.0')],
    ['text beside a cell', () => page.replace('10.0</td>', '10.0</td>x')],
    ['another unit', () => page.replace('気温(℃)', '気温(K)')],
    ['another name', () => page.replace('最高', '最大')],
    ['the high twice', () => page.replace('最低', '最高')],
    ['a day number twice, with all rows', () => page.replace('>2</a>', '>1</a>')],
    ['a bare day number twice, with all rows', () => page.replace(/<div class="a_print"><a [^>]*>2<\/a><\/div>/, '1')],
    ['two rows that changed places', () => page.replace(rowOf(4), '@').replace(rowOf(9), rowOf(4)).replace('@', rowOf(9))],
    ['two numbers that markup would join', () => page.replace('>10.0<', '>1<br>0.0<')],
    ['a number in markup', () => page.replace('>10.0<', '><b>10.0</b><')],
    ['a cell over two columns, with spaces', () => page.replace('<td class="data_0_0">10.0</td>', '<td class="data_0_0" colspan = "2">10.0</td>')],
    ['a cell over two columns, in capitals', () => page.replace('<td class="data_0_0">10.0</td>', '<td COLSPAN=2 class="data_0_0">10.0</td>')],
    ['a cell over two rows', () => page.replace('<td class="data_0_0">10.0</td>', "<td rowspan ='2'>10.0</td>")],
    ['a span twice', () => page.replace('<td class="data_0_0">10.0</td>', '<td colspan="1" colspan="2">10.0</td>')],
    ['a span that is no number', () => page.replace('<td class="data_0_0">10.0</td>', '<td colspan="x">10.0</td>')],
    ['no breadcrumb', () => page.replace('過去の気象データ検索', 'x')],
    ['a breadcrumb of another station', () => page.replace('block_no=47662', 'block_no=47670')],
    ['two breadcrumbs', () => page + page.split('\n')[0]],
    ['a header that leaves a hole', () => page.replace('colspan="3"', 'colspan="2"')]
  ])('%s', (_name, body) => {
    expect(body()).not.toBe(page);
    expect(parse(body())).toThrow(REFUSED);
  });

  it('a page about another station, area, month or year', () => {
    for (const other of [{ stationId: '47670' }, { area: '46' }, { month: '2026-10' }, { month: '2025-11' }]) {
      expect(parse(page, { ...TOKYO, ...other })).toThrow(REFUSED);
    }
  });

  it.each([['area', 'prec_no=44', 'prec_no=62'], ['station', 'block_no=47662', 'block_no=47670'], ['year', 'year=2026', 'year=2025'], ['month', 'month=11', 'month=10'], ['day', 'day=7&', 'day=8&']])(
    'a link of one day with another %s', (_name, from, to) => {
      expect(parse(page.replace(rowOf(7), rowOf(7).replace(from, to)))).toThrow(REFUSED);
    }
  );

  it('a recorded page of Osaka is never one of Tokyo, whatever links stand beside it', () => {
    const osaka = jmaPage('osaka-2026-12');
    const tokyo = { ...OSAKA_DECEMBER, area: '44', stationId: '47662' };
    const ask = (body: string) => () => jmaMonthParser(tokyo)(body);
    const link = '<a href="../index.php?prec_no=44&block_no=47662&year=2026&month=12&day=&view=">Tokyo</a>';
    expect(ask(osaka + link)).toThrow(REFUSED);
    // Its breadcrumb alone says Tokyo; the days still say Osaka.
    expect(ask(osaka.replace('index.php?prec_no=62&block_no=47772', 'index.php?prec_no=44&block_no=47662'))).toThrow(REFUSED);
    expect(jmaMonthParser(OSAKA_DECEMBER)(osaka + link)).toEqual(jmaMonthParser(OSAKA_DECEMBER)(osaka));
  });

  it.each(['&', '&amp;'])('a link that names a second station or day behind the first, joined by %s', (and) => {
    const second = `${and}prec_no=62${and}block_no=47772&view=`;
    const breadcrumb = page.split('\n')[0]!;
    const row = rowOf(7);
    expect(parse(page.replace(breadcrumb, breadcrumb.replace('&view=', second)))).toThrow(REFUSED);
    expect(parse(page.replace(row, row.replace('&view=', second)))).toThrow(REFUSED);
    expect(parse(page.replace(row, row.replace('&view=', `${and}day=8&view=`)))).toThrow(REFUSED);
    expect(parse(page.replace(row, row.replace('view=p1', `view=p1${and}day=8`)))).toThrow(REFUSED);
    expect(parse(page.replaceAll('&', and))()).toHaveLength(30);
  });

  it('a page of the other kind of station, in both directions', () => {
    const asked = (page: string, from: JmaDailyRequest, to: JmaDailyRequest): string => {
      const query = ({ stationId, area, month }: JmaDailyRequest): string => `prec_no=${area}&block_no=${stationId}&year=${month.slice(0, 4)}&month=${month.slice(5)}`;
      return page.replaceAll(query(from), query(to));
    };
    const amedasZero = asked(jmaPage('hakone-2019-10'), HAKONE_OCTOBER, OSAKA_DECEMBER);
    expect(() => jmaMonthParser(OSAKA_DECEMBER)(amedasZero)).toThrow(REFUSED);
    const amedas = { ...HAKONE_OCTOBER, month: '2026-12' };
    expect(() => jmaMonthParser(amedas)(asked(jmaPage('osaka-2026-12'), OSAKA_DECEMBER, amedas))).toThrow(REFUSED);
  });

  it('takes a span of 1 in any spelling, and a day to come without a link', () => {
    expect(parse(page.replace('<td class="data_0_0">10.0</td>', '<td ColSpan = 1>10.0</td>'))()).toEqual(parse(page)());
    expect(jmaMonthParser(OSAKA_DECEMBER)(jmaPage('osaka-2026-12'))).toHaveLength(31);
  });

  it('a day without its link has no values, whatever stands in the row', () => {
    const days = jmaMonthParser(TOKYO)(page.replace(/<div class="a_print"><a [^>]*>7<\/a><\/div>/, '7'));
    expect(days[6]).toEqual({ date: '2026-11-07', high: null, low: null, precipMm: null, trace: false });
    expect(days[7]).toMatchObject({ high: 10, low: 1, precipMm: 2.5 });
  });

  it('white space never joins two numbers', () => {
    expect(firstDay(TOKYO, { high: '1 0.0', precip: '2 .5' })).toMatchObject({ high: null, precipMm: null });
  });

  it('the columns follow the header, not their place', () => {
    const swapped = page.replace('最高', '@').replace('最低', '最高').replace('@', '最低');
    expect(parse(swapped.replaceAll('>10.0<', '>0.5<'))()).toContainEqual(expect.objectContaining({ high: 1, low: 0.5 }));
  });
});

describe('the request', () => {
  it('one page for each kind of station, with numbers only', () => {
    expect(jmaDailyPage({ ...TOKYO, month: '2026-03' })).toEqual({
      path: '/daily_s1.php', params: { prec_no: '44', block_no: '47662', year: '2026', month: '3', day: '', view: '' }
    });
    expect(jmaDailyPage(NERIMA).path).toBe('/daily_a1.php');
  });

  it('knows a usable request', () => {
    expect(isJmaDailyRequest(TOKYO)).toBe(true);
    for (const over of [{ stationId: '476621' }, { stationId: '4766a' }, { area: '4' }, { month: '2026-13' }, { month: '2026-1' }, { month: '2026-11&x' }]) {
      expect(isJmaDailyRequest({ ...TOKYO, ...over })).toBe(false);
    }
  });

  it('counts calendar months, over a new year too', () => {
    expect(jmaMonths('2026-11-30', '2026-12-01')).toEqual(['2026-11', '2026-12']);
    expect(jmaMonths('2025-12-05', '2026-02-01')).toEqual(['2025-12', '2026-01', '2026-02']);
    expect(jmaMonths('2026-12-05', '2026-12-05')).toEqual(['2026-12']);
  });
});

describe('the days that are over in Japan', () => {
  it('ends with yesterday there, by the instant of the request', () => {
    const days = jmaMonthParser(OSAKA_DECEMBER)(jmaPage('osaka-2026-12'));
    expect(daysOverAt(days, Date.parse('2026-12-30T14:59:59Z')).at(-1)?.date).toBe('2026-12-29');
    expect(daysOverAt(days, Date.parse('2026-12-30T15:00:00Z')).at(-1)?.date).toBe('2026-12-30');
    expect(daysOverAt(days, Date.parse('2027-01-01T00:00:00Z'))).toEqual(days);
  });
});

describe('the choice of stations', () => {
  const near = (start: string, end: string, lat = 35.69, lon = 139.75): string[] =>
    listJmaCandidates(lat, lon, start, end).map(({ station }) => station.stationId);

  it('Tokyo: the main station by its name in both scripts', () => {
    const [first] = listJmaCandidates(35.69, 139.75, '2026-11-01', '2026-11-30');
    expect(first?.station).toMatchObject({ stationId: '47662', area: '44', name: 'Tokyo (東京)', elevationM: 25, givesTemperature: true, givesPrecip: true });
  });

  it('a range over the move of 2 December 2014 leaves the station out, and each side has its own place', () => {
    expect(near('2014-11-20', '2014-12-10')).not.toContain('47662');
    expect(near('2014-12-02', '2014-12-10')).toContain('47662');
    expect(listJmaCandidates(35.69, 139.75, '2014-11-01', '2014-12-01').find(({ station }) => station.stationId === '47662')?.station.elevationM).toBe(6);
  });

  it('three calendar months at most', () => {
    expect(near('2026-09-01', '2026-11-30')).toContain('47662');
    expect(near('2026-08-31', '2026-11-01')).toEqual([]);
  });

  it('main stations from 1991, AMeDAS stations from 2010', () => {
    expect(near('1990-12-31', '1991-01-10')).toEqual([]);
    expect(near('1991-01-01', '1991-01-10')).toEqual(['47662']);
    expect(near('2009-12-31', '2010-01-10').every((id) => id.length === 5)).toBe(true);
    expect(near('2010-01-01', '2010-01-10').some((id) => id.length === 4)).toBe(true);
  });

  it('a station that starts or ends within the range is not used', () => {
    const rows: JmaStationRow[] = [
      ['1111', '44', '甲', 'Ko', [[35, 139, 10, 'tp', '2020-01-10', '2020-03-20']]],
      ['2222', '44', '乙', 'Otsu', [[35, 139, 10, 'tp', '2010-01-01', '2020-01-31'], [35.004, 139, 12, 'p', '2020-02-01']]]
    ];
    const ids = (start: string, end: string): string[] => listJmaCandidates(35, 139, start, end, rows).map(({ station }) => station.stationId);
    expect(ids('2020-01-09', '2020-01-20')).toEqual(['2222']);
    expect(ids('2020-01-10', '2020-03-20')).toEqual(['1111', '2222']);
    expect(ids('2020-03-01', '2020-03-21')).toEqual(['2222']);
    const [, second] = listJmaCandidates(35, 139, '2020-02-01', '2020-02-10', rows);
    expect(second?.station).toMatchObject({ elevationM: 12, givesTemperature: false, givesPrecip: true });
  });

  it('two for each product, near the elevation and only those that measure it', () => {
    const candidates = listJmaCandidates(35.222, 139.042, '2026-11-01', '2026-11-30');
    expect(limitJmaCandidates(candidates, 'precip', 850)[0]?.station.name).toBe('Hakone (箱根)');
    expect(limitJmaCandidates(candidates, 'temperature', 850).map(({ station }) => station.name)).not.toContain('Hakone (箱根)');
    expect(limitJmaCandidates(candidates, 'precip', 50).map(({ station }) => station.name)).not.toContain('Hakone (箱根)');
    expect(limitJmaCandidates(candidates, 'precip', 50)).toHaveLength(2);
  });

  it('yesterday in Japan is due from 03:00 there on', () => {
    const [tokyo] = listJmaCandidates(35.69, 139.75, '2026-11-01', '2026-11-05');
    const days = jmaMonthParser(TOKYO)(madeJmaPage(TOKYO, (date) => (date >= '2026-11-04' ? { high: '' } : {})));
    const tableDates = ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04'];
    const at = (clock: string) => jmaProduct('temperature', tokyo!, days, { tableDates, requestedDays: 5, nowMs: Date.parse(clock) });
    expect(at('2026-11-04T17:59:00Z')).toBeDefined();
    expect(at('2026-11-04T18:00:00Z')).toBeUndefined();
  });
});
