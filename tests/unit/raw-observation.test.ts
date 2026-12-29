/**
 * The reading in the raw text of a US station report without decoded values (`rawObservation.ts`).
 *
 * Texts are recorded ones from api.weather.gov, named by station and time; a changed or made-up one
 * says so. The limits are written as literals (G160).
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { ObservationResponse } from '../../src/types/noaa.js';
import { gustFromRawReport, observationFromRawReport, readRawReport } from '../../src/utils/rawObservation.js';

const PHNL_2253 =
  'PHNL 272253Z 03012G26KT 10SM SCT041 BKN046 26/14 A3024 RMK AO2 PK WND 02030/2204 SLP240 T02560144 $';
const PHNL_2253_AT = '2026-12-27T22:53:00+00:00';
const PHNL_READING = { temperatureC: 25.6, dewpointC: 14.4, directionDeg: 30, windKt: 12, gustKt: 26, altimeterInHg: 30.24 };

describe('readRawReport', () => {
  it.each<[string, string, string, object]>([
    ['PHNL 272253Z, tenths', PHNL_2253, PHNL_2253_AT, PHNL_READING],
    ['TIST 272353Z, twice in one text, tenths in the second copy only',
      'TIST 272353Z 10009KT 10SM SCT030 BKN040 26/23 A2994     TIST 272353Z 10009KT 10SM SCT030 BKN040 26/23 A2994 RMK AO2 SLP138 T02560233 10294 20250 53006 $',
      '2026-12-27T23:53:00+00:00',
      { temperatureC: 25.6, dewpointC: 23.3, directionDeg: 100, windKt: 9, gustKt: null, altimeterInHg: 29.94 }],
    ['KATY 271553Z, below zero', 'KATY 271553Z AUTO 14006KT 10SM CLR M05/M08 A3017 RMK AO2 SLP244 T10501083',
      '2026-12-27T15:53:00+00:00', { temperatureC: -5, dewpointC: -8.3, directionDeg: 140, windKt: 6 }],
    ['KATY 271553Z with the tenths taken out: whole degrees', 'KATY 271553Z AUTO 14006KT 10SM CLR M05/M08 A3017 RMK AO2 SLP244',
      '2026-12-27T15:53:00+00:00', { temperatureC: -5, dewpointC: -8 }],
    ['KJER 270553Z', 'KJER 270553Z AUTO 06012KT 10SM BKN060 OVC070 M01/M02 A3014 RMK AO2 SNB0457E32 SLP231 P0000 60000 T10111017 10039 21011 58008',
      '2026-12-27T05:53:00+00:00', { temperatureC: -1.1, dewpointC: -1.7 }],
    ['KATT 272151Z, variable wind', 'KATT 272151Z AUTO VRB03KT 10SM CLR 17/M03 A3030 RMK AO2 SLP260 T01671033 $',
      '2026-12-27T21:51:00+00:00', { temperatureC: 16.7, dewpointC: -3.3, directionDeg: null, windKt: 3 }],
    ['KADH 272255Z, calm, whole degrees', 'KADH 272255Z AUTO 00000KT 10SM CLR 13/00 A3029 RMK AO2',
      '2026-12-27T22:55:00+00:00', { temperatureC: 13, dewpointC: 0, directionDeg: 0, windKt: 0, gustKt: null }],
    ['TJPS 271835Z, twice', 'TJPS 271835Z AUTO 15011G16KT 9SM FEW042 BKN049 BKN055 30/M32 A2990      TJPS 271835Z AUTO 15011G16KT 9SM FEW042 BKN049 BKN055 30/M32 A2990 RMK AO2',
      '2026-12-27T18:35:00+00:00', { temperatureC: 30, dewpointC: -32 }],
    ['KFSE 250001Z', 'KFSE 250001Z AUTO 29010KT 10SM OVC026 M01/M15 A2956 RMK AO2',
      '2026-12-25T00:01:00+00:00', { temperatureC: -1, dewpointC: -15 }],
    ['PHNL with a report type before it, twice (made up)', `METAR ${PHNL_2253}   METAR ${PHNL_2253}`, PHNL_2253_AT, PHNL_READING],
  ])('reads %s', (_label, text, at, reading) => {
    expect(readRawReport(text, text.replace(/^METAR /, '').slice(0, 4), at)).toMatchObject(reading);
  });

  it('reads a zero with a minus sign as a plain 0 (made up)', () => {
    const at = '2026-12-27T22:55:00+00:00';
    const whole = readRawReport('KADH 272255Z AUTO 00000KT 10SM CLR M00/M00 A3029', 'KADH', at);
    const tenths = readRawReport('KADH 272255Z AUTO 00000KT 10SM CLR M00/M00 A3029 RMK AO2 T10001000', 'KADH', at);
    for (const reading of [whole, tenths]) {
      expect(Object.is(reading?.temperatureC, 0)).toBe(true);
      expect(Object.is(reading?.dewpointC, 0)).toBe(true);
    }
  });

  it.each<[string, string, string]>([
    ['two copies with different winds, PGUM 210654Z',
      'PGUM 210654Z COR 07013KT 10SM FEW020 29/22 A2991 RMK AO2 SLP122 T02890217 $     PGUM 210654Z COR 07013G20KT 10SM FEW020 29/22 A2991 RMK AO2 SLP122 T02890217 $', '2026-12-21T06:54:00+00:00'],
    ['tenths against whole degrees, PAIL 242153Z', 'PAIL 242153Z 01007KT 10SM FEW028 OVC039 M56/M07 A2893 RMK A02 SLP800 T10501072', '2026-12-24T21:53:00+00:00'],
    ['a damaged wind, KHUM 271750Z', 'KHUM 271750Z 3214G21KT 7SM CLR 14/03 A3021', '2026-12-27T17:50:00+00:00'],
    ['one damaged copy, PHBK 231851Z',
      'PHBK 231851Z AUTO 36005KT 7SM BKN049 23/16^ j RJ CCSLP200 T02330161     PHBK 231851Z AUTO 36005KT 7SM BKN049 23/16 A3012 RMK AO2 SLP200 T02330161', '2026-12-23T18:51:00+00:00'],
    ['no temperature, KBLM 221656Z', 'KBLM 221656Z AUTO VRB03KT 10SM CLR A3031 RMK AO2 SLPNO FZRANO PNO $', '2026-12-22T16:56:00+00:00'],
    ['M for missing groups, PAEI 231855Z', 'PAEI 231855Z 00000KT M M M M14/M16 A2864 RMK AO2A SLP716 T11381162 $', '2026-12-23T18:55:00+00:00'],
    ['M in place of the clouds, PHHI 221850Z', 'PHHI 221850Z AUTO 29006KT 10SM -DZ M 21/19 A3014 RMK AO2 RAB1755E13DZB13E25DZB50 SLP198 $', '2026-12-22T18:50:00+00:00'],
  ])('refuses %s', (_label, text, at) => {
    expect(readRawReport(text, text.slice(0, 4), at)).toBeNull();
  });

  // Each one is the PHNL text above with one change.
  const change = (from: string, to: string): string => {
    expect(PHNL_2253).toContain(from);
    return PHNL_2253.replace(from, to);
  };
  it.each<[string, () => unknown]>([
    ['no wind', () => change('03012G26KT ', '')],
    ['slashes for the wind', () => change('03012G26KT', '/////KT')],
    ['slashes for the clouds', () => change('SCT041', '//////')],
    ['NIL', () => change('10SM', 'NIL')],
    ['no altimeter', () => change('A3024 ', '')],
    ['no temperature', () => change('26/14 ', '')],
    ['M for the temperature', () => change('26/14', 'M')],
    ['another group between temperature and altimeter', () => change('26/14 A3024', '26/14 NOSIG A3024')],
    ['a wind with one digit missing, whose direction would still be a multiple of 10', () => change('03012G26KT', '3014G21KT')],
    ['a second wind with a damaged unit', () => change('10SM', '27045G60K^ 10SM')],
    ['a second, damaged temperature', () => change('10SM', '05/01^ 10SM')],
    ['a second, damaged altimeter', () => change('A3024', 'A3024 A29X0')],
    ['a second, damaged wind', () => change('10SM', '3012G26KT 10SM')],
    ['a second temperature', () => change('10SM', '25/14 10SM')],
    ['a second altimeter', () => change('A3024', 'A3024 A3014')],
    ['a direction that is no multiple of 10', () => change('03012G26KT', '03512G26KT')],
    ['a direction over 360', () => change('03012G26KT', '37012G26KT')],
    ['direction 000 with a wind', () => change('03012G26KT', '00012KT')],
    ['a wind over 150 kt', () => change('03012G26KT', '030151KT')],
    ['a gust not above the wind', () => change('G26KT', 'G12KT')],
    ['a gust over 200 kt', () => change('G26KT', 'G201KT')],
    ['a temperature over 57 °C', () => change('26/14', '58/14').replace(' T02560144', '')],
    ['an altimeter under 25 inHg', () => change('A3024', 'A2499')],
    ['an altimeter over 32.5 inHg', () => change('A3024', 'A3251')],
    ['a dew point above the temperature, in tenths', () => change('26/14', '26/26').replace('T02560144', 'T02560257')],
    ['a dew point 2 °C above the temperature, in whole degrees', () => change('26/14', '26/28').replace(' T02560144', '')],
    ['tenths of the dew point against its whole degrees', () => change('T02560144', 'T02560151')],
    ['two groups of tenths', () => change('T02560144', 'T02560144 T02560144')],
    ['the text run together with a second copy', () => PHNL_2253 + PHNL_2253],
    ['four copies', () => Array(4).fill(PHNL_2253).join(' ')],
    ['copies with different tenths', () => `${PHNL_2253} ${PHNL_2253.replace('T02560144', 'T02570144')}`],
    ['another station first', () => `PHHI 272253Z ${PHNL_2253}`],
    ['over 2,000 characters', () => PHNL_2253 + ' X'.repeat(1_000)],
    ['no text', () => ''],
    ['null', () => null],
    ['a number', () => 26],
  ])('refuses %s', (_label, text) => {
    expect(readRawReport(PHNL_2253, 'PHNL', PHNL_2253_AT)).not.toBeNull();
    expect(readRawReport(text(), 'PHNL', PHNL_2253_AT)).toBeNull();
  });

  it('reads the same wind with all its digits', () => {
    expect(readRawReport(change('03012G26KT', '03014G21KT'), 'PHNL', PHNL_2253_AT)).toMatchObject({ directionDeg: 30, windKt: 14, gustKt: 21 });
  });

  it('reads runway range and a fraction of a mile, which hold a slash too (made up)', () => {
    expect(readRawReport(change('10SM', '1 1/2SM R08L/2600V4000FT'), 'PHNL', PHNL_2253_AT)).toEqual(PHNL_READING);
    expect(readRawReport(change('10SM', 'M1/4SM'), 'PHNL', PHNL_2253_AT)).toEqual(PHNL_READING);
  });

  describe('a second report in the remarks (made up)', () => {
    const plain = PHNL_2253.replace(' T02560144 $', '');
    const tenths = ' T02560144';
    const other = plain.replace('03012G26KT', '27045G60KT');
    it.each([
      ['no tenths', plain, other],
      ['tenths in the first', plain + tenths, other],
      ['tenths in the second', plain, other + tenths],
      ['tenths in both', plain + tenths, other + tenths],
      ['the same values', plain, plain],
    ])('refuses one that is joined to the text, with %s', (_label, one, two) => {
      expect(readRawReport(one, 'PHNL', PHNL_2253_AT)).not.toBeNull();
      expect(readRawReport(one + two, 'PHNL', PHNL_2253_AT)).toBeNull();
    });

    it('refuses the report of another station after it', () => {
      expect(readRawReport(`${plain} ${other.replace('PHNL', 'PHHI')}`, 'PHNL', PHNL_2253_AT)).toBeNull();
      expect(readRawReport(`${plain} METAR ${other.replace('PHNL', 'PHHI')}`, 'PHNL', PHNL_2253_AT)).toBeNull();
    });
  });

  it.each([
    ['57/26', ' T05700260', 57], ['M65/M70', ' T16501700', -65], ['57/26', '', 57], ['58/26', ' T05750260', null],
    ['57/26', ' T05710260', null], ['57/26', ' T05750260', null], ['M65/M70', ' T16511700', null], ['M66/M70', '', null],
  ])('holds the temperature that is used to -65…57 °C: %s%s', (whole, tenths, value) => {
    const text = change('26/14', whole).replace(' T02560144', tenths);
    const bare = text.replace(tenths || '\n', '');
    expect(readRawReport(text, 'PHNL', PHNL_2253_AT)?.temperatureC ?? null).toBe(value);
    // Tenths in the second copy only
    expect(readRawReport(`${bare} ${text}`, 'PHNL', PHNL_2253_AT)?.temperatureC ?? null).toBe(value);
  });

  it('reads three copies, a long text up to 2,000 characters, and a dew point 1 °C above in whole degrees', () => {
    expect(readRawReport(Array(3).fill(PHNL_2253).join(' '), 'PHNL', PHNL_2253_AT)).toEqual(PHNL_READING);
    expect(readRawReport(PHNL_2253.padEnd(1_999) + 'X', 'PHNL', PHNL_2253_AT)).toEqual(PHNL_READING);
    const rounded = change('26/14', '26/27').replace(' T02560144', '');
    expect(readRawReport(rounded, 'PHNL', PHNL_2253_AT)).toMatchObject({ temperatureC: 26, dewpointC: 27 });
  });

  it.each([
    ['another station', 'PHNG', PHNL_2253_AT],
    ['a station code that is no code', 'PH.L', PHNL_2253_AT],
    ['a minute off by one', 'PHNL', '2026-12-27T22:54:00+00:00'],
    ['another hour', 'PHNL', '2026-12-27T21:53:00+00:00'],
    ['another day', 'PHNL', '2026-12-26T22:53:00+00:00'],
  ])('refuses the text for %s', (_label, id, at) => {
    expect(readRawReport(PHNL_2253, id, at)).toBeNull();
  });

  it('refuses a date that the calendar does not have (made up)', () => {
    const text = PHNL_2253.replace('272253Z', '012253Z');
    expect(readRawReport(text, 'PHNL', '2026-12-01T22:53:00+00:00')).not.toBeNull();
    expect(readRawReport(text, 'PHNL', '2026-11-31T22:53:00+00:00')).toBeNull();
  });
});

const NOW_MS = Date.parse('2026-12-27T23:00:00Z');
const nothing = (unitCode: string) => ({ unitCode: `wmoUnit:${unitCode}`, value: null, qualityControl: 'Z' });

function entryAt(timestamp: string, rawMessage: unknown, more: object = {}): ObservationResponse {
  return {
    properties: {
      timestamp, rawMessage, textDescription: 'Sunny',
      temperature: nothing('degC'), dewpoint: nothing('degC'), relativeHumidity: nothing('percent'),
      windDirection: nothing('degree_(angle)'), windSpeed: nothing('km_h-1'), windGust: nothing('km_h-1'),
      barometricPressure: nothing('Pa'), ...more,
    },
  } as unknown as ObservationResponse;
}

interface MadeUp { t?: number; d?: number; alt?: string; wind?: string }

/** A made-up report `minutes` before NOW_MS, with its own text. */
function report(minutes: number, { t = 20, d = 10, alt = '3000', wind = '09010KT' }: MadeUp = {}, more: object = {}): ObservationResponse {
  const at = new Date(NOW_MS - minutes * 60_000).toISOString();
  const two = (v: number): string => (v < 0 ? 'M' : '') + String(Math.abs(Math.round(v))).padStart(2, '0');
  const tenths = (v: number): string => (v < 0 ? '1' : '0') + String(Math.abs(Math.round(v * 10))).padStart(3, '0');
  const time = at.slice(8, 10) + at.slice(11, 13) + at.slice(14, 16);
  return entryAt(at, `PHNL ${time}Z ${wind} 10SM CLR ${two(t)}/${two(d)} A${alt} RMK AO2 T${tenths(t)}${tenths(d)}`, more);
}

const read = (entries: ObservationResponse[], nowMs = NOW_MS): ObservationResponse | null =>
  observationFromRawReport(entries, 'PHNL', nowMs, 360);

describe('observationFromRawReport', () => {
  const second = entryAt('2026-12-27T21:53:00+00:00', 'PHNL 272153Z 05014G22KT 10SM BKN047 24/14 A3027 RMK AO2 SLP250 T02440144 $');

  it('gives a copy with the values in NWS units and rounding, and leaves the input as it was', () => {
    const freeze = <T>(value: T): T => {
      if (value !== null && typeof value === 'object') Object.values(value).forEach(freeze);
      return Object.freeze(value);
    };
    const newest = freeze(entryAt(PHNL_2253_AT, PHNL_2253));
    const found = read([newest, freeze(second)]);

    expect(found).not.toBe(newest);
    expect(newest.properties.temperature?.value).toBeNull();
    const { properties } = found as ObservationResponse;
    // 12 kt is 6.2 m/s and 26 kt is 13.4 m/s
    expect(properties).toEqual({
      timestamp: PHNL_2253_AT, rawMessage: PHNL_2253, textDescription: 'Sunny',
      temperature: { unitCode: 'wmoUnit:degC', value: 25.6 },
      dewpoint: { unitCode: 'wmoUnit:degC', value: 14.4 },
      relativeHumidity: { unitCode: 'wmoUnit:percent', value: 50 },
      windDirection: { unitCode: 'wmoUnit:degree_(angle)', value: 30 },
      windSpeed: { unitCode: 'wmoUnit:km_h-1', value: expect.closeTo(22.32, 6) as number },
      windGust: { unitCode: 'wmoUnit:km_h-1', value: expect.closeTo(48.24, 6) as number },
      barometricPressure: { unitCode: 'wmoUnit:Pa', value: 102400 },
    });
  });

  it('gives no direction for a variable wind and no gust where none is stated', () => {
    const found = read([report(5, { wind: 'VRB03KT' }), report(65)]);
    expect(found?.properties.windDirection?.value).toBeNull();
    expect(found?.properties.windGust?.value).toBeNull();
    expect(found?.properties.windSpeed?.value).toBeCloseTo(5.4, 6);
  });

  it.each<[string, MadeUp, MadeUp, boolean]>([
    ['4.0 °C', { t: 20 }, { t: 16 }, true],
    ['4.0 °C with a float remainder', { t: -31.7, d: -40 }, { t: -35.7, d: -40 }, true],
    ['4.1 °C', { t: 20 }, { t: 15.9 }, false],
    ['5.0 °C dew point', { d: 10 }, { d: 5 }, true],
    ['5.0 °C dew point with a float remainder', { t: -30, d: -31.7 }, { t: -30, d: -36.7 }, true],
    ['5.1 °C dew point', { d: 10 }, { d: 4.9 }, false],
    ['0.10 inHg', { alt: '3000' }, { alt: '2990' }, true],
    ['0.10 inHg with a float remainder', { alt: '3010' }, { alt: '3000' }, true],
    ['0.11 inHg', { alt: '3000' }, { alt: '2989' }, false],
  ])('an older report that differs by %s', (_label, newest, older, fit) => {
    expect(read([report(5, newest), report(65, older)]) !== null).toBe(fit);
    expect(read([report(5, older), report(65, newest)]) !== null).toBe(fit);
  });

  it('takes a second copy of the same minute with other seconds for no support', () => {
    const [shown, copy, older] = [report(5), report(5), report(6)];
    const withSeconds = { ...shown, properties: { ...shown.properties, timestamp: shown.properties.timestamp.replace(':00.000Z', ':40.000Z') } };
    expect(withSeconds.properties.timestamp).not.toBe(shown.properties.timestamp);
    expect(read([withSeconds, copy])).toBeNull();
    // A report of the minute before is another report.
    expect(read([withSeconds, copy, older])).not.toBeNull();
  });

  it('needs the older report within 130 minutes, and at another time', () => {
    expect(read([report(5), report(135)])).not.toBeNull();
    expect(read([report(5), report(136)])).toBeNull();
    expect(read([report(5), report(5)])).toBeNull();
    expect(read([report(5)])).toBeNull();
  });

  it('never takes a newer report as the one that fits', () => {
    expect(read([report(65), report(5)])).toBeNull();
  });

  it.each([[10, 70, 130], [10, 130, 70], [70, 10, 130], [70, 130, 10], [130, 10, 70], [130, 70, 10]])(
    'reads three reports only when they come newest first: %i, %i, %i minutes', (...ages) => {
      const inOrder = ages.join() === '10,70,130';
      expect(read(ages.map(age => report(age))) !== null).toBe(inOrder);
    }
  );

  it('leaves out a wind chill and a heat index that the empty report still had', () => {
    const left = { windChill: { unitCode: 'wmoUnit:degC', value: 0 }, heatIndex: { unitCode: 'wmoUnit:degC', value: 40 } };
    const found = read([report(5, {}, left), report(65)]);
    expect(found?.properties.temperature?.value).toBe(20);
    expect(found?.properties.windChill).toBeUndefined();
    expect(found?.properties.heatIndex).toBeUndefined();
  });

  it('does not search for an older pair when the newest that reads does not fit', () => {
    // KFSE 250001Z, -1 °C, beside made-up older texts near the -10 °C that the station reported then
    const kfse = [
      entryAt('2026-12-25T00:01:00+00:00', 'KFSE 250001Z AUTO 29010KT 10SM OVC026 M01/M15 A2956 RMK AO2'),
      entryAt('2026-12-24T23:41:00+00:00', 'KFSE 242341Z AUTO 29010KT 10SM OVC026 M10/M14 A2956 RMK AO2'),
      entryAt('2026-12-24T23:21:00+00:00', 'KFSE 242321Z AUTO 29010KT 10SM OVC026 M10/M14 A2956 RMK AO2'),
    ];
    const at = Date.parse('2026-12-25T00:10:00Z');
    expect(observationFromRawReport(kfse, 'KFSE', at, 360)).toBeNull();
    expect(observationFromRawReport(kfse.slice(1), 'KFSE', at, 360)?.properties.temperature?.value).toBe(-10);
  });

  it('passes over a report with no text, and takes any older one that fits', () => {
    expect(read([entryAt(new Date(NOW_MS - 60_000).toISOString(), ''), report(5), report(65)])?.properties.timestamp)
      .toBe(report(5).properties.timestamp);
    expect(read([report(5), report(25, { t: 10 }), report(65)])).not.toBeNull();
  });

  it('reads nothing in the PHHI list of 22 December, 18:50Z, whose texts hold an M', () => {
    const phhi = [
      entryAt('2026-12-22T18:50:00+00:00', 'PHHI 221850Z AUTO 29006KT 10SM -DZ M 21/19 A3014 RMK AO2 RAB1755E13DZB13E25DZB50 SLP198 $'),
      entryAt('2026-12-22T18:15:00+00:00', 'PHHI 221815Z AUTO 30005KT 10SM -DZ BKN020 BKN034 20/18 A3012 RMK AO2 RAE13DZB13 SLP191 $'),
      entryAt('2026-12-22T17:55:00+00:00', 'PHHI 221755Z AUTO 29005KT 8SM -RA M 20/18 A3011 RMK AO2 RAB1655E00DZB00E42RAB52 SLP188 P//// 6//// T01960179 10201 20190 52015 $'),
    ];
    expect(observationFromRawReport(phhi, 'PHHI', Date.parse('2026-12-22T19:00:00Z'), 360)).toBeNull();
  });

  it('drops dew point and humidity over a gap of 35 °C, and keeps the temperature', () => {
    const kept = read([report(5, { t: 30, d: -5 }), report(65, { t: 30, d: -5 })]);
    expect(kept?.properties.dewpoint?.value).toBe(-5);
    expect(kept?.properties.relativeHumidity?.value).toBe(10);
    const dropped = read([report(5, { t: 30, d: -5.1 }), report(65, { t: 30, d: -5 })]);
    expect(dropped?.properties.temperature?.value).toBe(30);
    expect(dropped?.properties.dewpoint?.value).toBeNull();
    expect(dropped?.properties.relativeHumidity?.value).toBeNull();
  });

  it('holds each report to the age limit, the older one too', () => {
    expect(read([report(300), report(360)])).not.toBeNull();
    expect(read([report(300), report(361)])).toBeNull();
  });

  it.each<[string, object]>([
    ['temperature', { temperature: { unitCode: 'wmoUnit:degC', value: 20 } }],
    ['dew point', { dewpoint: { unitCode: 'wmoUnit:degC', value: 10 } }],
    ['wind, a 0', { windSpeed: { unitCode: 'wmoUnit:km_h-1', value: 0 } }],
    ['pressure', { barometricPressure: { unitCode: 'wmoUnit:Pa', value: 101500 } }],
  ])('reads nothing when one entry has a decoded %s', (_label, decoded) => {
    expect(read([report(5), report(65)])).not.toBeNull();
    expect(read([report(5, {}, decoded), report(25), report(65)])).toBeNull();
    expect(read([report(5), report(65), report(85, {}, decoded)])).toBeNull();
  });

  it('refuses a date that the calendar does not have, as the only older report (made up)', () => {
    const newest = entryAt('2026-12-01T01:53:00+00:00', 'PHNL 010153Z 09010KT 10SM CLR 20/10 A3000');
    const text = 'PHNL 010053Z 09010KT 10SM CLR 20/10 A3000';
    const at = Date.parse('2026-12-01T02:00:00Z');
    expect(read([newest, entryAt('2026-12-01T00:53:00+00:00', text)], at)).not.toBeNull();
    expect(read([newest, entryAt('2026-11-31T00:53:00+00:00', text)], at)).toBeNull();
  });

  describe('with the clock of the computer in UTC', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('passes over an entry with no zoned time', () => {
      vi.stubEnv('TZ', 'UTC');
      const [newest, older] = [report(5), report(65)];
      const zoneFree = older.properties.timestamp.replace('Z', '');
      // Off UTC the hour in the text would refuse the entry first
      expect(Date.parse(zoneFree)).toBe(Date.parse(older.properties.timestamp));
      expect(read([newest, older])).not.toBeNull();
      expect(read([newest, { ...older, properties: { ...older.properties, timestamp: zoneFree } }])).toBeNull();
    });
  });
});

describe('gustFromRawReport', () => {
  // KALO, 23 December 2026, 20:54Z: NWS decoded the wind and dropped the gust
  const KALO_2054 =
    'KALO 232054Z AUTO 32018G30KT 6SM -SN BR BKN019 OVC024 M06/M08 A2938 RMK AO2 PK WND 32035/1957 SNB26 SLP960 P0000 60001 T10561078 55004';
  const q = (value: unknown, qualityControl?: string, unit = 'km_h-1') =>
    ({ unitCode: `wmoUnit:${unit}`, value, ...(qualityControl === undefined ? {} : { qualityControl }) });
  const entry = (more: object = {}): ObservationResponse => ({
    properties: {
      timestamp: '2026-12-23T20:54:00+00:00', rawMessage: KALO_2054,
      temperature: q(-5.6, 'V', 'degC'), dewpoint: q(-7.8, 'V', 'degC'), barometricPressure: q(99490, 'V', 'Pa'),
      windDirection: q(320, 'V', 'degree_(angle)'), windSpeed: q(33.48, 'V'), windGust: q(null, 'Z'),
      ...more,
    },
  }) as unknown as ObservationResponse;
  const textWith = (wind: string): string => {
    expect(KALO_2054).toContain('32018G30KT');
    return KALO_2054.replace('32018G30KT', wind);
  };
  const dir = (value: number | null) => q(value, value === null ? 'Z' : 'V', 'degree_(angle)');

  it('reads the gust as a new value in km/h and leaves the report as it is', () => {
    const body = entry();
    const before = JSON.stringify(body);
    Object.values(body.properties).forEach(value => Object.freeze(value));
    Object.freeze(body.properties);
    Object.freeze(body);
    const gust = gustFromRawReport(body, 'KALO');
    expect(gust).toEqual({ unitCode: 'wmoUnit:km_h-1', value: expect.closeTo(55.44, 6) });
    expect(gust).not.toBe(body.properties.windGust);
    expect(JSON.stringify(body)).toBe(before);
  });

  it.each<[string, string, string, number, number | null, number]>([
    ['a wind that NWS rounds 0.36 km/h higher, KATY 241453Z',
      'KATY 241453Z AUTO 31017G28KT 10SM OVC015 M12/M16 A2964 RMK AO2 PK WND 31033/1414 UPB1356E52SNE1356 SLP071 P0000 60000 T11221161 53012',
      '2026-12-24T14:53:00+00:00', 31.68, 310, 51.84],
    ['a variable wind, KPHT 240515Z', 'KPHT 240515Z AUTO VRB06G21KT 260V320 10SM OVC035 01/M04 A2981 RMK A01',
      '2026-12-24T05:15:00+00:00', 11.16, null, 38.88],
    ['a gust that is too small to print, KDVL 230656Z',
      'KDVL 230656Z AUTO 29021G25KT 10SM OVC018 M08/M11 A2971 RMK AO2 PK WND 29028/0641 SNE50 SLP092 P0000 T10781106 FZRANO',
      '2026-12-23T06:56:00+00:00', 38.88, 290, 46.44],
    ['two equal copies, TIST 271953Z',
      'TIST 271953Z 09015G22KT 10SM SCT025 28/23 A2992 TIST 271953Z 09015G22KT 10SM SCT025 28/23 A2992 RMK AO2 SLP132 T02780228 $',
      '2026-12-27T19:53:00+00:00', 27.72, 90, 40.68],
    ['the largest gap in the records, KFOK 242300Z', 'KFOK 242300Z 22010G37KT 3SM -RA BR OVC004 16/16 A2967 RMK AO2 P0000 T01610161',
      '2026-12-24T23:00:00+00:00', 18.36, 220, 68.4],
    ['a wind of 0, which is a reading (made up)', KALO_2054.replace('32018G30KT', '36000G15KT'), '2026-12-23T20:54:00+00:00', 0, 360, 27.72],
  ])('reads %s', (_label, rawMessage, timestamp, wind, direction, gust) => {
    expect(gustFromRawReport(entry({ rawMessage, timestamp, windSpeed: q(wind, 'V'), windDirection: dir(direction) }), rawMessage.slice(0, 4)))
      .toEqual({ unitCode: 'wmoUnit:km_h-1', value: expect.closeTo(gust, 6) });
  });

  // Each one is the KALO report above with one change, so only the rule it names refuses it.
  it.each<[string, () => object]>([
    ['a gust with the flag X', () => ({ windGust: q(null, 'X') })],
    ['a gust with the flag Q', () => ({ windGust: q(null, 'Q') })],
    ['a gust with the flag V', () => ({ windGust: q(null, 'V') })],
    ['a gust with no flag', () => ({ windGust: q(null) })],
    ['no gust field', () => ({ windGust: undefined })],
    ['a gust field that is null', () => ({ windGust: null })],
    ['a gust field with the flag Z and no value', () => ({ windGust: { unitCode: 'wmoUnit:km_h-1', qualityControl: 'Z' } })],
    ['a gust from NWS', () => ({ windGust: q(46.44, 'C') })],
    ['a gust from NWS with the flag Z', () => ({ windGust: q(46.44, 'Z') })],
    ['no wind speed value', () => ({ windSpeed: q(null, 'Z') })],
    ['no wind speed field', () => ({ windSpeed: undefined })],
    ['a wind speed in m/s with the same number', () => ({ windSpeed: q(33.48, 'V', 'm_s-1') })],
    ['a wind speed with no unit', () => ({ windSpeed: { value: 33.48 } })],
    ['a wind of 0 from NWS', () => ({ windSpeed: q(0, 'V') })],
    ['a wind one knot higher in the text', () => ({ rawMessage: textWith('32019G30KT') })],
    ['a wind one knot lower in the text', () => ({ rawMessage: textWith('32017G30KT') })],
    ['a wind 0.6 km/h off', () => ({ windSpeed: q(34.08, 'V') })],
    ['a direction 10° higher in the text', () => ({ rawMessage: textWith('33018G30KT') })],
    ['a direction 10° lower in the text', () => ({ rawMessage: textWith('31018G30KT') })],
    ['a variable wind in the text beside a direction', () => ({ rawMessage: textWith('VRB18G30KT') })],
    ['a direction in the text only', () => ({ windDirection: dir(null) })],
    ['no direction field', () => ({ windDirection: undefined })],
    ['a variable wind in the text and no direction field', () => ({ rawMessage: textWith('VRB18G30KT'), windDirection: undefined })],
    ['another station in the text', () => ({ rawMessage: KALO_2054.replace('KALO', 'KAMW') })],
    ['another minute in the text', () => ({ rawMessage: KALO_2054.replace('232054Z', '232053Z') })],
    ['two copies with other gusts', () => ({ rawMessage: `${KALO_2054} ${textWith('32018G31KT')}` })],
    ['a wind in m/s in the text', () => ({ rawMessage: textWith('32018G30MPS') })],
    ['a damaged wind in the text', () => ({ rawMessage: textWith('3218G30KT') })],
    ['no gust in the text', () => ({ rawMessage: textWith('32018KT') })],
    ['no text', () => ({ rawMessage: undefined })],
    ['an empty text', () => ({ rawMessage: '' })],
    ['a text that is a number', () => ({ rawMessage: 232054 })],
    ['no time', () => ({ timestamp: undefined })],
    ['a time that is a number', () => ({ timestamp: 1798059240000 })],
    ['a day that the calendar lacks', () => ({ timestamp: '2026-11-31T20:54:00+00:00', rawMessage: KALO_2054.replace('232054Z', '012054Z') })],
  ])('refuses %s', (_label, more) => {
    expect(gustFromRawReport(entry(), 'KALO')).not.toBeNull();
    expect(gustFromRawReport(entry(more()), 'KALO')).toBeNull();
  });

  it('refuses a damaged wind, KHUM 271750Z', () => {
    expect(gustFromRawReport(entry({
      rawMessage: 'KHUM 271750Z 3214G21KT 7SM CLR 14/03 A3021', timestamp: '2026-12-27T17:50:00+00:00',
      windSpeed: q(25.92, 'V'), windDirection: dir(320),
    }), 'KHUM')).toBeNull();
  });

  describe('with the clock of the computer in UTC', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('refuses a time with no zone', () => {
      vi.stubEnv('TZ', 'UTC');
      // Off UTC the hour in the text would refuse it first
      expect(new Date('2026-12-23T20:54:00').getUTCHours()).toBe(20);
      expect(gustFromRawReport(entry({ timestamp: '2026-12-23T20:54:00' }), 'KALO')).toBeNull();
    });
  });

  it('refuses an entry that is no report', () => {
    for (const body of [null, 'x', [], {}, { properties: null }]) {
      expect(gustFromRawReport(body as unknown as ObservationResponse, 'KALO')).toBeNull();
    }
  });
});
