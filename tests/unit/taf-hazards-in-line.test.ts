/**
 * The decoded line of a TAF group says no less than the raw text: mixed weather groups, wind shear and storm clouds.
 *
 * AWC sends a mixed group in parts. Seen on 2027-01-01: KBOI `-SNRA BR` as `-SN -RA BR`, EGLL `+RA RASN` as `+RA RA SN`,
 * PANC `WS020/12020KT` as 2000 / 120 / 20, SKBO `SCT020TCU` as type `TCU`. The other rows are made up in the same form.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { renderTafSection } from '../../src/handlers/aviationWeatherHandler.js';
import { decodeTafGroups } from '../../src/utils/tafForecast.js';
import type { TafForecast, TafForecastGroup } from '../../src/types/aviationWeather.js';

const at = (iso: string): number => Date.parse(iso) / 1000;

function lines(body: string, ...groups: Array<Partial<TafForecastGroup>>): string[] {
  const taf: TafForecast = {
    icaoId: 'KTST', lat: 0, lon: 0,
    rawTAF: `TAF KTST 010520Z 0106/0212 ${body}`,
    validTimeFrom: at('2027-01-01T06:00:00Z'), validTimeTo: at('2027-01-02T12:00:00Z'),
    fcsts: groups.map(group => ({
      timeFrom: at('2027-01-01T06:00:00Z'), timeTo: at('2027-01-01T12:00:00Z'), fcstChange: null, wdir: 290, wspd: 6, ...group
    }))
  };
  const text = renderTafSection({ kind: 'own', taf }, { latitude: 0, longitude: 0, station: 'KTST' } as Parameters<typeof renderTafSection>[1]);
  return text.split('\n').filter(line => line.startsWith('- 2027-01-01 06:00Z'));
}
const weather = (body: string, wxString: string): string | undefined => / weather (.*)$/.exec(lines(body, { wxString })[0])?.[1];

describe('weather of a TAF group', () => {
  it.each([
    ['29006KT 3SM -SNRA BR OVC020', '-SN -RA BR', '-SNRA BR'],
    ['36018G28KT 2500 +RA RASN BKN004', '+RA RA SN', '+RA RASN'],
    ['29006KT 1SM -FZRASN OVC004', '-FZRA -SN', '-FZRASN'],
    ['29006KT 1SM -FZRASN OVC004', '-FZRA -FZSN', '-FZRASN'],
    ['29006KT 1SM TSRAGR BKN030CB', 'TSRA GR', 'TSRAGR'],
    ['29006KT 1SM TSRAGR BKN030CB', 'TS RA GR', 'TSRAGR'],
    ['29006KT 1SM +SHSNRA OVC004', '+SHSN RA', '+SHSNRA'],
    ['29006KT 1SM -SHSNRA=', '-SHSN -SHRA', '-SHSNRA'],
    ['29006KT P6SM VCSH SCT040', 'VCSH', 'VCSH'],
    ['29006KT P6SM NSW SCT040', 'NSW', 'NSW'],
    ['29006KT 3SM -RA BR OVC020', '-RA BR', '-RA BR']
  ])('%s with %s reads %s', (body, wxString, expected) => {
    expect(weather(body, wxString)).toBe(expected);
  });

  it('reads the raw group when AWC sent only a part of it', () => {
    expect(weather('29006KT 1SM RASN OVC004', 'SN')).toBe('RASN');
  });

  it.each([
    ['QNH2882INS ALL WINDS GRID', 'GR', undefined],
    ['29006KT 3SM -RA OVC020 GRID', 'SN', undefined],
    ['29006KT 3SM -RA OVC020 GRID', '-RA GR', '-RA'],
    ['29006KT 3SM -RA BR', '+RA', '-RA BR'],
    ['29006KT CAVOK RMK RASN', 'RASN', undefined],
    ['29006KT CAVOK RMK TEMPO SN', 'SN', undefined],
    ['CAVOK RMK: SN', 'SN', undefined],
    ['CAVOK (RMK SN )', 'SN', undefined],
    ['CAVOK RMK:SN FM010600 SN', 'SN', undefined],
    ['CAVOK RMK: SN', '', undefined],
    ['CAVOK= SN', '', undefined],
    ['CAVOK= SN', 'SN', undefined],
    ['CAVOK=SN FM010600 SN', 'SN', undefined],
    ['-RA= SN', '-RA SN', '-RA'],
    ['-RA FREE TEXT= SN', '-RA SN', '-RA'],
    [`CAVOK ${'='.repeat(16_000)}X SN`, 'SN', undefined]
  ])('invents nothing: %s with %s reads %s', (body, wxString, expected) => {
    expect(weather(body, wxString)).toBe(expected);
  });

  describe('each group reads its own place in the raw text', () => {
    const hour = (day: number, h: number): number => Date.UTC(2027, 0, day, h) / 1000;
    const row = (from: number, to: number, fcstChange: string | null, wxString: string | null, more = {}): TafForecastGroup =>
      ({ timeFrom: from, timeTo: to, fcstChange, wxString, ...more });
    const read = (rawTAF: string, ...fcsts: TafForecastGroup[]) => decodeTafGroups({ rawTAF, fcsts } as TafForecast).groups.map(g => g.weather);
    const first = (wxString: string | null) => row(hour(1, 6), hour(1, 12), null, wxString);

    it.each(['TAF KTST 010520Z', 'TAF AMD KTST 010520Z', 'TAF COR KTST 010520Z', 'TAF KTST AMD 010520Z', 'KTST 010520Z'])('%s', head => {
      expect(read(
        `${head} 0106/0212 3SM -RA +SN FM011200 1SM -RASN BECMG 0115/0117 +SHSN TEMPO 0118/0124 -FZRASN PROB30 TEMPO 0200/0204 TSRAGR PROB40 0206/0208 FG RMK SN`,
        first('-RA +SN'),
        row(hour(1, 12), hour(2, 12), 'FM', '-RA -SN'),
        row(hour(1, 15), hour(2, 12), 'BECMG', '+SHSN', { timeBec: hour(1, 17) }),
        row(hour(1, 18), hour(2, 0), 'TEMPO', '-FZRA -SN'),
        row(hour(2, 0), hour(2, 4), 'TEMPO', 'TSRA GR', { probability: 30 }),
        row(hour(2, 6), hour(2, 8), 'PROB', 'FG', { probability: 40 })
      )).toEqual(['-RA +SN', '-RASN', '+SHSN', '-FZRASN', 'TSRAGR', 'FG']);
    });

    it('two TEMPOs with equal times: whole words only, and the first group is not touched', () => {
      expect(read('TAF KTST 010520Z 0106/0212 -RASN TEMPO 0107/0109 +SHSN TEMPO 0107/0109 -SNRA',
        first('-RA -SN'), row(hour(1, 7), hour(1, 9), 'TEMPO', '+SHSN'), row(hour(1, 7), hour(1, 9), 'TEMPO', '-SN -RA')
      )).toEqual(['-RASN', '+SHSN', undefined]);
    });

    it('two groups of AWC for one raw group: whole words only', () => {
      expect(read('TAF KTST 010520Z 0106/0212 -RASN BR', first('-RA -SN'), first('BR'))).toEqual([undefined, 'BR']);
    });

    it('a raw group that AWC left out: whole words only', () => {
      expect(read('TAF KTST 010520Z 0106/0212 -RASN INTER 0107/0109 +SHRA', first('+SHRA -SN'))).toEqual(['+SHRA']);
    });

    it.each([['TAF RASN 010520Z CAVOK', 'RASN'], ['TAF RASN 010520Z 0106/0212 CAVOK', 'RASN'], ['TAF KTST 010520Z CAVOK RMK SN', 'SN']])(
      'no evidence from station or remark without a certain place: %s', (raw, wxString) => {
        expect(read(raw, row(1, 2, null, wxString))).toEqual([undefined]);
      });

    it('a word late in a long field is kept, also where nothing is certain', () => {
      for (const count of [39, 40, 41, 10_000]) {
        expect(read('TAF KTST 010520Z 1SM +SN', row(1, 2, null, `${'BR '.repeat(count)}+SN`))).toEqual(['+SN']);
      }
    });

    it.each([
      ['FM010760', hour(1, 8)], ['FM012500', hour(2, 1)], ['FM012430', hour(2, 0) + 1800], ['FM320800', hour(1, 8)], ['FM000800', hour(1, 8)],
      ['FM0108', hour(1, 8)], ['FM01080', hour(1, 8)], ['FMO10800', hour(1, 8)], ['FM 010800', hour(1, 8)]
    ])('a time that does not exist is no time, and then nothing is certain: %s', (from, start) => {
      const raw = `TAF KTST 010520Z 0106/0212 -RASN ${from} +SN`;
      expect(read(raw, first(null), row(start, hour(2, 12), 'FM', null))).toEqual([undefined, undefined]);
      expect(read(raw, first('-RA -SN'), row(start, hour(2, 12), 'FM', '+SN'))).toEqual([undefined, '+SN']);
    });

    it.each([['FM012400', hour(2, 0)], ['FM020000', hour(2, 0)], ['FM011859', hour(1, 19) - 60]])('a time that exists: %s', (from, start) => {
      expect(read(`TAF KTST 010520Z 0106/0212 -RASN ${from} +SN`, first(null), row(start, hour(2, 12), 'FM', null))).toEqual(['-RASN', '+SN']);
    });

    it('reads a forecast over the end of a month', () => {
      const at = (month: number, day: number, h: number): number => Date.UTC(2027, month, day, h) / 1000;
      expect(read('TAF KTST 281720Z 2818/0124 -RASN TEMPO 2822/2824 -SNRA FM010000 +SN',
        row(at(1, 28, 18), at(2, 1, 0), null, null), row(at(1, 28, 22), at(2, 1, 0), 'TEMPO', null), row(at(2, 1, 0), at(2, 2, 0), 'FM', null)
      )).toEqual(['-RASN', '-SNRA', '+SN']);
    });

    it.each(['TEMP0 0107/0109', 'TEMPO 0109/0107', 'TEMPO 01O7/0109', 'TEMPO', 'TEMPO0107/0109', 'PROB30TEMPO 0107/0109', 'PROB 30', '0107/0109', 'sn'])(
      'one thing that is not understood makes every group uncertain: %s', damaged => {
        expect(read(`TAF KTST 010520Z 0106/0212 -RASN ${damaged} +SHRA`, first('-RA -SN'))).toEqual([undefined]);
        expect(read(`TAF KTST 010520Z 0106/0212 -RASN ${damaged} +SHRA`, first('+SHRA'))).toEqual(['+SHRA']);
      });

    it.each(['0106/0106', '0112/0106', '0160/0212', '010600/0212', '0106', '0106/0212/0213'])('nor is a validity that cannot be: %s', period => {
      expect(read(`TAF KTST 010520Z ${period} -RASN`, row(hour(1, Number(period.slice(2, 4))), hour(2, 12), null, '-RA -SN'))).toEqual([undefined]);
    });

    describe('endings and groups of US and military bulletins', () => {
      const raw = (more: string): string => `TAF KTST 010520Z 0106/0212 -RASN FM011200 -SNRA ${more}`;
      const from = (wxString: string) => row(hour(1, 12), hour(2, 12), 'FM', wxString);

      it.each([
        'AMD NOT SKED', 'AMD NOT SKED 0102/0112', 'AMD NOT SKED AFT 0103', 'AMD LTD TO CLD VIS AND WIND TIL 011200', 'LAST NO AMDS AFT 0103 NEXT 0111',
        'TX28/0118Z TNM02/0110Z', 'QNH2992INS', 'WSCONDS', '510004 620304 QNH2992INS TX28/0118Z TNM02/0110Z LAST NO AMDS AFT 0103 NEXT 0111'
      ])('reads the forecast before or beside %s', more => {
        expect(read(raw(more), first('-RA -SN'), from('-SN -RA'))).toEqual(['-RASN', '-SNRA']);
      });

      it.each(['AMD NOT SKED', 'LAST NO AMDS AFT 0103 NEXT 0111', 'RMK'])('what stands behind %s is never weather', ending => {
        expect(read(raw(`${ending} +SN GR`), first('+SN'), from('GR -SN -RA'))).toEqual(['-RASN', '-SNRA']);
        expect(read(raw(`${ending} +SN GR CNL`), first('+SN'), row(1, 2, 'FM', 'GR'))).toEqual([undefined, undefined]);
      });

      it.each(['AMD NOT SKED', 'LAST NO AMDS AFT 0103 NEXT 0111', 'RMK'])('a group behind %s with a row of its own makes all uncertain', ending => {
        expect(read(raw(`${ending} TEMPO 0114/0116 +SHSN`), first('-RA -SN'), from('-SNRA'), row(hour(1, 14), hour(1, 16), 'TEMPO', '+SHSN')))
          .toEqual([undefined, '-SNRA', undefined]);
      });

      it.each(['CNL', 'NIL', 'NIL AMD', 'NO AMDS', 'LIMITED METWATCH 0103 TIL 0111', '710004', 'GRID'])('is uncertain with %s', more => {
        expect(read(raw(more), first('-RA -SN'), from('-SNRA'))).toEqual([undefined, '-SNRA']);
      });

      it.each(['TAF AMD KTST 010520Z', 'TAF KTST 010520Z AMD', 'TAF AMD TAF KTST 010520Z COR'])('AMD in the header ends nothing: %s', head => {
        expect(read(`${head} 0106/0212 -RASN AMD NOT SKED`, row(hour(1, 6), hour(2, 12), null, '-RA -SN'))).toEqual(['-RASN']);
      });

      it.each(['TAF CNL', 'TAF KTST 010520Z NIL', 'TAF AMD KTST 010520Z 0106/0212 CNL', 'TAF RMK SN',
        'TAF KTST 010520Z AMD NOT SKED SN', 'TAF KTST AMD NOT SKED SN', 'TAF AMD NOT SKED SN', 'TAF KTST 010520Z AMD', 'TAF KTST 010520Z LAST NO AMDS SN', 'TAF LAST NO AMDS SN'])('no weather from %s', text => {
        expect(read(text, first('SN'))).toEqual([undefined]);
      });
    });

    describe('a forecast is certain only when nothing about it is missing or damaged', () => {
      const whole = 'TAF KTST 010520Z 0106/0212 -RASN FM011200 CAVOK';
      const rows = (more: Record<string, unknown> = {}, other: Record<string, unknown> = {}) =>
        [{ ...first('-RA -SN'), ...more }, { ...row(hour(1, 12), hour(2, 12), 'FM', null), ...other }] as TafForecastGroup[];

      it('this one is', () => {
        expect(read(whole, ...rows())).toEqual(['-RASN', undefined]);
      });

      it.each([
        '0106/0212 -RASN FM011200 CAVOK', 'TAF 0106/0212 -RASN FM011200 CAVOK', 'TAF KTST 0106/0212 -RASN FM011200 CAVOK', 'TAF 010520Z 0106/0212 -RASN FM011200 CAVOK',
        'KTST 0520Z 0106/0212 -RASN FM011200 CAVOK', 'TAF 010520Z KTST 0106/0212 -RASN FM011200 CAVOK', 'TAF KTST 010520Z -RASN FM011200 CAVOK'
      ])('no station, issue time or period: %s', text => {
        expect(read(text, ...rows())).toEqual([undefined, undefined]);
        expect(read(text, ...rows({ wxString: '-RASN' }))).toEqual(['-RASN', undefined]);
      });

      it.each([
        ['fcstChange', 9], ['fcstChange', { toString: null }], ['fcstChange', ['FM']], ['probability', '30'], ['probability', { toString: null }], ['probability', []],
        ['timeBec', '1'], ['timeBec', { toString: null }], ['wxString', 9999], ['wxString', { toString: null }], ['wxString', ['-RASN']], ['wxString', true]
      ])('a field of another type: %s %j', (field, value) => {
        const other = field === 'wxString' ? {} : { wxString: '-RASN' };
        expect(read(whole, ...rows({}, { [field]: value }))).toEqual([undefined, undefined]);
        expect(read(`${whole} 9999 GRID`, ...rows({ ...other, [field]: value }))).toEqual([field === 'wxString' ? undefined : '-RASN', undefined]);
      });

      it.each([['no start', { timeFrom: null }], ['an end that is text', { timeTo: '1' }], ['no object', null]])('a row with %s is skipped', (_, bad) => {
        const extra = (bad === null ? null : { ...first('BR'), ...bad }) as TafForecastGroup;
        expect(read(whole, ...rows(), extra)).toEqual([undefined, undefined]);
      });

      it('a row behind the limit is cut', () => {
        const tempos = (count: number) => Array.from({ length: count }, () => row(hour(1, 7), hour(1, 9), 'TEMPO', 'BR'));
        const text = `TAF KTST 010520Z 0106/0212 -RASN${' TEMPO 0107/0109 BR'.repeat(39)}`;
        expect(read(text, first('-RA -SN'), ...tempos(39))[0]).toBe('-RASN');
        expect(read(text, first('-RA -SN'), ...tempos(39), first('-RA -SN'))[0]).toBeUndefined();
        expect(read(`${text} TEMPO 0107/0109 BR`, first('-RA -SN'), ...tempos(40))[0]).toBeUndefined();
      });
    });

    describe('a BECMG keeps the weather in force', () => {
      const raw = (group: string, before = '-SNRA BR'): string => `TAF KTST 010520Z 0106/0212 ${before} ${group}`;
      const becoming = (from: number, wxString: string | null) => row(hour(1, from), hour(2, 12), 'BECMG', wxString, { timeBec: hour(1, from + 2) });
      const sent = '-SN -RA BR';

      it('in the form of the raw text, over more than one BECMG, and never from a TEMPO between them', () => {
        expect(read(raw('BECMG 0107/0109 30025KT TEMPO 0109/0111 +TSRA BECMG 0112/0114 BKN010'),
          first(sent), becoming(7, sent), row(hour(1, 9), hour(1, 11), 'TEMPO', '+TSRA'), becoming(12, sent)
        )).toEqual(['-SNRA BR', '-SNRA BR', '+TSRA', '-SNRA BR']);
      });

      it('until another group states weather or NSW, or an FM starts anew', () => {
        expect(read(raw('BECMG 0107/0109 NSW BECMG 0110/0112 30025KT'), first(sent), becoming(7, 'NSW'), becoming(10, 'NSW'))).toEqual(['-SNRA BR', 'NSW', 'NSW']);
        expect(read(raw('FM011000 30025KT BECMG 0112/0114 BKN010'), first(sent), row(hour(1, 10), hour(2, 12), 'FM', null), becoming(12, null)))
          .toEqual(['-SNRA BR', undefined, undefined]);
        expect(read(raw('TEMPO 0107/0109 30025KT'), first(sent), row(hour(1, 7), hour(1, 9), 'TEMPO', null))).toEqual(['-SNRA BR', undefined]);
      });

      it('and the forecast is not certain when AWC carries something else', () => {
        expect(read(raw('BECMG 0107/0109 30025KT'), first(sent), becoming(7, '-SN BR'))).toEqual(['BR', 'BR']);
        expect(read(raw('BECMG 0107/0109 30025KT BECMG 0107/0109 BKN010 BECMG 0112/0114 BKN020'), first('-SN -RA'), becoming(7, sent), becoming(7, sent), becoming(12, sent)))
          .toEqual([undefined, 'BR', 'BR', 'BR']);
      });

      it('an FM with weather is in force too', () => {
        expect(read(raw('FM011000 1200 -SNRA BECMG 0112/0114 30025KT', 'CAVOK'), first('NSW'), row(hour(1, 10), hour(2, 12), 'FM', '-SN -RA'), becoming(12, '-SN -RA')))
          .toEqual(['NSW', '-SNRA', '-SNRA']);
      });

      it.each<[string, string, string | null, Array<[string, string | null]>, boolean]>([
        ['nothing', '+SN', '+SN', [['30025KT', null]], true],
        ['only a part', '-RA BR', '-RA BR', [['30025KT', 'BR']], true],
        ['nothing, after NSW', 'NSW', 'NSW', [['30025KT', null]], false],
        ['nothing, after CAVOK', 'CAVOK', 'NSW', [['30025KT', null]], false],
        ['nothing, and the group says CAVOK', '+SN', '+SN', [['CAVOK', null]], false],
        ['nothing, in a later BECMG', '+SN', '+SN', [['30025KT', '+SN'], ['BKN010', null]], true],
        ['nothing, after a BECMG with NSW', '+SN', '+SN', [['NSW', 'NSW'], ['BKN010', null]], false],
        ['nothing, and no weather is in force', '9999', null, [['30025KT', null]], false]
      ])('a line says so when AWC carries %s', (_, before, sentBefore, groups, isLeftOut) => {
        const text = raw(groups.map(([words], index) => `BECMG 01${10 + 2 * index}/01${12 + 2 * index} ${words}`).join(' '), before);
        const decoded = decodeTafGroups({ rawTAF: text, fcsts: [first(sentBefore), ...groups.map(([, wxString], index) => becoming(10 + 2 * index, wxString))] } as TafForecast);
        expect(decoded.isWeatherLeftOut ?? false).toBe(isLeftOut);
      });

      it('a word that a BECMG prints again does not stand for a lost group', () => {
        const text = raw('BECMG 0108/0110 8000 BECMG 0117/0119 35010KT PROB40 INTER 0122/0124 0300 BCFG', '2000 BCFG');
        expect(decodeTafGroups({ rawTAF: text, fcsts: [first('BCFG'), becoming(8, 'BCFG'), becoming(17, 'BCFG')] } as TafForecast).isWeatherLeftOut).toBe(true);
      });

      it.each([[null, 'FM', 'FM011000'], [null, 'TEMPO', 'TEMPO 0110/0112'], [null, 'PROB', 'PROB30 0110/0112']])(
        'CAVOK reads the NSW that AWC sends, and nothing else: %s %s', (_, change, head) => {
          const group = (wxString: string) => row(hour(1, 10), hour(1, 12), change, wxString, change === 'PROB' ? { probability: 30 } : {});
          expect(read(raw(`${head} CAVOK`), first(sent), group('NSW'))).toEqual(['-SNRA BR', 'NSW']);
          expect(read(raw(`${head} CAVOK`), first(sent), group('SN'))).toEqual(['-SNRA BR', undefined]);
          expect(read(raw(`${head} 9999`), first(sent), group('NSW'))).toEqual(['-SNRA BR', undefined]);
        });
    });

    describe('bulletins as AWC published them on 2027-01-01', () => {
      const LEFT_OUT = 'may leave out a part of this forecast (weather, wind or cloud)';
      const bulletins = JSON.parse(readFileSync(new URL('../fixtures/taf-weather-2027-01-01.json', import.meta.url), 'utf8')) as TafForecast[];
      it.each<[string, Array<string | undefined>, boolean]>([
        ['ESSA', ['-SNRA', '-SNRA', 'SNRA BR', 'FZRA', '-SNRA', 'BR'], false],
        ['LSGG', [undefined, 'RA', undefined, 'RA', undefined, 'NSW', 'SHRA'], false],
        ['EPKK', ['NSW', 'NSW', undefined, 'NSW'], false],
        ['UHSS', ['+SHSN BLSN', '+SHSN BLSN', '+SHSN BLSN'], false],
        ['OITR', ['-SN BR', '-SN BR', '-SN BR', 'BR', undefined], true],
        ['UTAV', ['-SHRA', 'SHRA', '+SHRA', undefined], true]
      ])('%s', (icaoId, expected, isLeftOut) => {
        const taf = bulletins.find(each => each.icaoId === icaoId) as TafForecast;
        expect(decodeTafGroups(taf).groups.map(group => group.weather)).toEqual(expected);
        const text = renderTafSection({ kind: 'own', taf }, { station: icaoId } as Parameters<typeof renderTafSection>[1]);
        expect(text.split(LEFT_OUT)).toHaveLength(isLeftOut ? 2 : 1);
      });

      it.each([
        ['a mixed group beside a word that is not understood', '-SNRA BR LIMITED', ['-SN -RA BR'], true],
        ['a group with no row', '-RA INTER 0107/0109 +TSRAGR', ['-RA'], true],
        ['weather joined by a slash', 'BR/HZ', ['HZ BR'], true],
        ['the same, and AWC sent none', 'BR/HZ', [null], true],
        ['a damaged word that AWC could read', '-RA,', ['-RA'], true],
        ['a field that is no text', '-RA', [7], true],
        ['two groups with equal times', 'CAVOK TEMPO 0107/0109 -SNRA TEMPO 0107/0109 BR', [null, '-SN -RA', 'BR'], true],
        ['all words shown', '-RA BR LIMITED', ['-RA BR'], false],
        ['no weather at all', '9999 LIMITED', [null], false],
        ['the GR that AWC makes of GRID', '-RA QNH2992INS ALL WINDS GRID', ['-RA GR'], false],
        ['a hail that is there, beside GRID', '-SHGR QNH2992INS ALL WINDS GRID', ['GR'], true],
        ['another dropped word beside GRID', '-RA, QNH2992INS ALL WINDS GRID', ['-RA GR'], true],
        ['GR without GRID', '-RA LIMITED', ['-RA GR'], true],
        ['the NSW that AWC sends for CAVOK', 'CAVOK LIMITED', ['NSW'], false],
        ['NSW without CAVOK', '9999 LIMITED', ['NSW'], true],
        ['one word in two groups, and one has no row', 'BR TEMPO 0107/0109 9999 TEMPO 0110/0112 BR', ['BR', null], true],
        ['one word in two groups, and one row has none', 'BR TEMPO 0107/0109 BR LIMITED', ['BR', null], true],
        ['a group with no row, and no weather in the text', '9999 TEMPO 0107/0109 8000', [null], false],
        ['a group with a chance is one group', '-RA PROB30 TEMPO 0107/0109 BR LIMITED', ['-RA', 'BR'], false],
        ['a remark', '-RA RMK SN', ['-RA SN'], false]
      ])('a line says that weather may be left out, and only then: %s', (_, body, sent, isLeftOut) => {
        const taf = { icaoId: 'KTST', rawTAF: `TAF KTST 010520Z 0106/0212 ${body}`, fcsts: sent.map((wxString, index) =>
          (index === 0 ? first(wxString as string) : row(hour(1, 7), hour(1, 9), 'TEMPO', wxString as string))) };
        expect(renderTafSection({ kind: 'own', taf }, { station: 'KTST' } as Parameters<typeof renderTafSection>[1]).includes(LEFT_OUT)).toBe(isLeftOut);
      });
    });

    describe('the single rules of the reader', () => {
      const certain = (raw: string, ...more: TafForecastGroup[]) => read(raw, first('-RA -SN'), ...more)[0] === '-RASN';
      const body = (more: string): string => `TAF KTST 010520Z 0106/0212 -RASN ${more}`;

      it.each(['M1/4SM', '1 1/2SM', 'P6SM', '29006KMH', '01008G14MPS', 'P99KT', '290P99KT', '2000SE', '9999NDV', '310V010', 'BKN030///', 'VV///', 'NSC', 'T03/0112Z', 'TM25/0112Z', 'WS020/12020KT'])(
        'reads %s', word => {
          expect(certain(body(word))).toBe(word !== 'P99KT');
        });
      it.each(['-', '+', 'VC', 'LASTING', 'AMDS', 'XRMK'])('does not understand %s', word => {
        expect(read(body(word), first('-RA -SN'))).toEqual([undefined]);
      });
      it.each(['REMARK', 'remark', 'rmk', 'RMK'])('ends at %s', word => {
        expect(certain(body(`${word} what ever`))).toBe(true);
      });
      it('knows a station with digits', () => {
        expect(certain('TAF K1V4 010520Z 0106/0212 -RASN')).toBe(true);
      });
      it('reads NSW', () => {
        expect(read(body('BECMG 0107/0109 NSW'), first('-RA -SN'), row(hour(1, 7), hour(2, 12), 'BECMG', 'NSW', { timeBec: hour(1, 9) }))).toEqual(['-RASN', 'NSW']);
      });
      it('reads INTER, alone and with a chance', () => {
        const inter = (more = {}) => row(hour(1, 7), hour(1, 9), 'INTER', '+SHSN -RA', more);
        expect(read(body('INTER 0107/0109 +SHSNRA'), first('-RA -SN'), inter())).toEqual(['-RASN', '+SHSNRA']);
        expect(read(body('PROB30 INTER 0107/0109 +SHSNRA'), first('-RA -SN'), inter({ probability: 30 }))).toEqual(['-RASN', '+SHSNRA']);
      });
      it('a row whose end cannot be read makes all uncertain', () => {
        expect(certain(body('FM011200 9999'), { ...row(hour(1, 12), 0, 'FM', null), timeTo: '1' } as never)).toBe(false);
      });
      it.each([[7], [null], [['TAF KTST 010520Z 0106/0212 -RASN']]])('a raw text that is no text gives no weather: %j', raw => {
        expect(read(raw as never, first('-RASN'))).toEqual([undefined]);
      });
    });

    it('one row does not stand for two raw groups', () => {
      const raw = 'TAF KTST 010520Z 0106/0212 CAVOK TEMPO 0107/0109 +SHRA TEMPO 0107/0109 +SN';
      const tempo = (wxString: string) => row(hour(1, 7), hour(1, 9), 'TEMPO', wxString);
      expect(read(raw, first('+SHRA'), tempo('+SN'))).toEqual(['+SHRA', '+SN']);
      // A row of another time is no stand-in for the one that is missing.
      expect(read(raw, first('+SHRA'), tempo('+SN'), row(hour(1, 10), hour(1, 11), 'TEMPO', null))).toEqual(['+SHRA', '+SN', undefined]);
      expect(read('TAF KTST 010520Z 0106/0212 TEMPO 0107/0109 -RASN TEMPO 0107/0109 +TSRA', first(null), tempo('+TSRA'))).toEqual([undefined, '+TSRA']);
    });

    it('tells two groups of one time apart by their chance', () => {
      const tempo = (wxString: string, probability: number) => row(hour(1, 7), hour(1, 9), 'TEMPO', wxString, { probability });
      expect(read('TAF KTST 010520Z 0106/0212 CAVOK PROB30 TEMPO 0107/0109 +TSRA PROB40 TEMPO 0107/0109 -SNRA',
        first(null), tempo('+TSRA', 30), tempo('-SN -RA', 40))).toEqual([undefined, '+TSRA', '-SNRA']);
    });
  });

  it('reads no station code as weather', () => {
    const taf = { rawTAF: 'TAF RASN 010520Z 0106/0212 29006KT CAVOK', fcsts: [{ timeFrom: 1, timeTo: 2, wxString: 'SN' }] } as TafForecast;
    const text = renderTafSection({ kind: 'own', taf }, { latitude: 0, longitude: 0 } as Parameters<typeof renderTafSection>[1]);
    expect(text).not.toContain('weather SN');
  });
});

describe('wind shear and storm clouds of a TAF group', () => {
  const shear = { wshearHgt: 2000, wshearDir: 120, wshearSpd: 20 };
  const clouds = (type: string | null) => [{ cover: 'SCT', base: 2000, type }, { cover: 'FEW', base: 4000, type: null }];

  it.each([[null], ['TEMPO'], ['BECMG'], ['FM']])('stands in the line, change %s', fcstChange => {
    const [line] = lines('29006KT SCT020TCU WS020/12020KT', { fcstChange, ...shear, clouds: clouds('TCU') });
    expect(line).toMatch(/: wind 290° at 6 kt; low-level wind shear at 2,000 ft \(wind 120° at 20 kt\); no ceiling; towering cumulus \(SCT, 2,000 ft\)$/);
  });

  it('names cumulonimbus beside the ceiling, and a layer with no height', () => {
    const [line] = lines('29006KT BKN030CB', { clouds: [{ cover: 'BKN', base: 3000, type: 'CB' }, { cover: 'FEW', base: null, type: 'CB' }] });
    expect(line).toContain('; ceiling 3,000 ft (BKN); cumulonimbus (BKN, 3,000 ft), cumulonimbus (FEW, height not stated)');
  });

  it('each group has its own storm cloud, and none is carried over', () => {
    const [initial, tempo, from] = lines('29006KT SCT020TCU TEMPO 0106/0112 BKN030CB FM010600 SCT020',
      { clouds: clouds('TCU') }, { fcstChange: 'TEMPO', clouds: [{ cover: 'BKN', base: 3000, type: 'CB' }] }, { fcstChange: 'FM', clouds: clouds(null) });
    expect(initial).toContain('towering cumulus (SCT, 2,000 ft)');
    expect(initial).not.toContain('cumulonimbus');
    expect(tempo).toContain('cumulonimbus (BKN, 3,000 ft)');
    expect(tempo).not.toContain('towering');
    expect(from).not.toMatch(/towering|cumulonimbus/);
  });

  it.each([['TEMPO'], [9], [{ toString: null }], [['FM']]])('change %j is not called Initial', change => {
    const [line] = lines('29006KT SCT020', { fcstChange: change as string });
    expect(line).toContain(change === 'TEMPO' ? ', TEMPO (temporary): wind' : ', change type not stated: wind');
  });

  it.each([
    ...['', '///', 'VV', 'bkn', 'XYZ'].map((cover): [string, unknown[], null] => [`the cover "${cover}"`, [{ cover, base: 200 }], null]),
    ['a layer with no cover', [{ cover: null, base: 300 }], null], ['a cover that is a number', [{ cover: 8, base: 300 }], null],
    ['a layer that is no object', [7], null], ['one damaged layer of two', [{ cover: 'SCT', base: 2000 }, null], null],
    ['a vertical visibility that is text', [{ cover: 'SCT', base: 2000 }], '200']
  ])('says nothing about a ceiling with %s', (_, layers, vertVis) => {
    const [line] = lines('29006KT', { clouds: layers as never, vertVis: vertVis as never });
    expect(line).toBe('- 2027-01-01 06:00Z to 12:00Z, Initial: wind 290° at 6 kt');
  });

  it.each(['FEW', 'SCT', 'CLR', 'SKC', 'NSC', 'NCD', 'CAVOK'])('%s is no ceiling', cover => {
    expect(lines('29006KT', { clouds: [{ cover, base: null }] })[0]).toContain('; no ceiling');
  });

  it('prints no cover that is not a known code', () => {
    const [line] = lines('29006KT', { clouds: [{ cover: '~~SCT', base: 2000, type: 'TCU' }, { cover: 'FEW~~', base: 3000, type: 'CB' }] });
    expect(line).toContain('towering cumulus (2,000 ft), cumulonimbus (3,000 ft)');
    expect(line).not.toContain('~');
  });

  it('a shear with no wind keeps its height', () => {
    expect(lines('29006KT WS020', { wshearHgt: 2000 })[0]).toContain('; low-level wind shear at 2,000 ft');
  });

  it('a group with neither reads as before', () => {
    const [line] = lines('29006KT SCT020', { wshearHgt: null, clouds: clouds(null) });
    expect(line).toBe('- 2027-01-01 06:00Z to 12:00Z, Initial: wind 290° at 6 kt; no ceiling');
  });
});
