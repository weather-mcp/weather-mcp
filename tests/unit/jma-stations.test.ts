/** The Japanese station list: the join of the generator over made input, and the committed file. Offline. */
import { describe, expect, it } from 'vitest';
import { buildJmaStations, readAmedasHistory, readMainHistory, readSelectionPage, titleCase } from '../../scripts/lib/jma-stations.mjs';
import { JMA_STATIONS } from '../../src/data/jmaStations.js';
import { JAPAN_AREA, JMA_AMEDAS_FIRST_DATE, JMA_MAIN_FIRST_DATE, isJmaDailyRequest } from '../../src/utils/jmaDaily.js';
import { isInRequestBox } from '../../src/utils/measuredNearby.js';

/** A MADE station as the selection page writes it. */
const point = (kind: string, block: string, name: string, lat: string, lon: string, height: string, end = "'9999','99','99'"): string =>
  `<area onmouseover="javascript:viewPoint('${kind}','${block}','${name}','カナ','35','${lat}','139','${lon}','${height}','1','1','1','1','0','1',${end},'','','','','');">`;
/** A MADE row of the AMeDAS history. */
const row = (number: string, name: string, lat: string, height: string, flags: { t: string; p: string }, from: string, to: string): string =>
  [number, `${name}　　`, 'ｶﾅ', 'NAGA-NO  ', '', '', '', lat, '139.500', height, '010.0', '', '', '', '', '', flags.p, '1', flags.t, '1', '0', '', '0', from, to, number, ' 0', ' 0', ' 0', ' 0', ' 0', '', ' 0'].join(',');
const both = { t: '1', p: '1' };
/** A MADE fixed-width row of the main stations. */
const mainRow = (number: string, lat: string, height: string, from: string, to: string): string =>
  `${number.padEnd(24)}${'MITO'.padEnd(12)}${lat}1393000${' '.repeat(15)}${from}${to}${' '.repeat(38)}${height.padStart(5)}`.padEnd(146);

const build = (points: string[], amedas: string[], main: string[] = []) =>
  buildJmaStations(readSelectionPage(points.join('\n'), '40'), {
    amedas: readAmedasHistory(['head', 'head', ...amedas].join('\n')),
    main: readMainHistory(Buffer.from(main.join('\n'), 'latin1'))
  });

describe('the generator', () => {
  it('joins an AMeDAS station by name and place, cuts the time before 2010 and joins equal rows', () => {
    const { stations } = build(
      [point('a', '0101', '長野', '30.0', '30.0', '12')],
      [
        row('40001', '長野', '35.500', '0012', { t: '0', p: '1' }, '1976-01-01', '2009-12-31'),
        row('40001', '長野', '35.500', '0012', both, '2010-01-01', '2015-05-05'),
        row('40001', '長野', '35.500', '0012', both, '2015-05-06', '2020-01-01'),
        row('40001', '長野', '35.501', '0014', { t: '0', p: '1' }, '2020-01-02', '9999-99-99'),
        row('40002', '長野', '36.500', '0012', both, '2010-01-01', '9999-99-99')
      ]
    );
    expect(stations).toEqual([{
      area: '40', block: '0101', name: '長野', roman: 'Naga-No',
      places: [
        { lat: 35.5, lon: 139.5, elevationM: 12, what: 'tp', from: '2010-01-01', to: '2020-01-01' },
        { lat: 35.501, lon: 139.5, elevationM: 14, what: 'p', from: '2020-01-02', to: '9999-99-99' }
      ]
    }]);
  });

  it('of two numbers at one place takes the one that ends on the same day', () => {
    const rows = [row('40001', '長野', '35.500', '12', both, '2000-01-01', '2012-02-02'), row('40002', '長野', '35.500', '12', both, '2012-02-03', '9999-99-99')];
    const { stations } = build([point('a', '0101', '長野', '30.0', '30.0', '12')], rows);
    expect(stations[0]?.places).toMatchObject([{ from: '2012-02-03' }]);
  });

  it('a main station: an old row without a height takes that of the next one at the same place, and one elsewhere ends the list', () => {
    const { stations } = build(
      [point('s', '47629', '水戸', '30.0', '30.0', '29')],
      [],
      [mainRow('629', '353000', '', '19850101', '19941231'), mainRow('629', '354000', '', '19950101', '19951231'), mainRow('629', '353000', '', '19960101', '20011231'), mainRow('629', '353000', '290', '20020101', '99999999')]
    );
    expect(stations[0]?.places).toEqual([{ lat: 35.5, lon: 139.5, elevationM: 29, what: 'tp', from: '1996-01-01', to: '9999-99-99' }]);
  });

  it('stops for a working station without history, names a closed one, and leaves out one that closed before the start', () => {
    expect(() => build([point('a', '0101', '長野', '30.0', '30.0', '12')], [])).toThrow('0101');
    const closed = (year: string): string => point('a', '0101', '長野', '30.0', '30.0', '12', `'${year}','3','4'`);
    expect(build([closed('2012')], [])).toEqual({ stations: [], leftOut: ['0101 長野'] });
    expect(build([closed('2009')], [])).toEqual({ stations: [], leftOut: [] });
  });

  it('refuses a page or a file of another form', () => {
    expect(() => readSelectionPage("viewPoint('a','0101','x')", '40')).toThrow('fields');
    expect(() => readAmedasHistory('h\nh\n40001,x')).toThrow('another form');
    expect(() => readMainHistory(Buffer.from('nothing'))).toThrow('another form');
  });

  it('writes names in title case', () => {
    expect(['KITAMI-ESASHI', 'KURE-SHI-KAMAGARI', 'TOKYO'].map(titleCase)).toEqual(['Kitami-Esashi', 'Kure-Shi-Kamagari', 'Tokyo']);
  });
});

describe('the committed list', () => {
  it('has all stations once, each with a usable number and names', () => {
    expect(JMA_STATIONS.length).toBeGreaterThanOrEqual(1_250);
    expect(new Set(JMA_STATIONS.map(([block]) => block)).size).toBe(JMA_STATIONS.length);
    for (const [stationId, area, name, roman] of JMA_STATIONS) {
      expect(isJmaDailyRequest({ stationId, area, month: '2026-12' })).toBe(true);
      expect(name).not.toBe('');
      expect(roman).toMatch(/^[A-Z][A-Za-z .'-]+$/);
    }
  });

  it('has places in the box of Japan, in time order, and from the first usable day on', () => {
    for (const [stationId, , , , places] of JMA_STATIONS) {
      const first = stationId.length === 5 ? JMA_MAIN_FIRST_DATE : JMA_AMEDAS_FIRST_DATE;
      expect(places.length).toBeGreaterThan(0);
      let last = '';
      places.forEach(([lat, lon, elevationM, what, from, to], index) => {
        expect(isInRequestBox(JAPAN_AREA.boxes[0]!, lat, lon)).toBe(true);
        expect(elevationM).toBeGreaterThan(-10);
        expect(elevationM).toBeLessThan(3_800);
        expect(['t', 'p', 'tp']).toContain(what);
        expect(from >= first && from >= last).toBe(true);
        if (to === undefined) expect(index).toBe(places.length - 1);
        else expect(to >= from).toBe(true);
        last = to ?? from;
      });
    }
  });
});
