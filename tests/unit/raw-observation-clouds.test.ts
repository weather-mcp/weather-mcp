/**
 * The cloud layers in the raw text of a US station report for which NWS gives an empty list
 * (`cloudsFromRawReport`).
 *
 * Texts are recorded ones from api.weather.gov (December 2026), named by station and time; a changed or
 * made-up one says so. Where NWS decoded the layers of a recorded text, `nws` marks them as its own values.
 */

import { describe, it, expect } from 'vitest';
import type { ObservationResponse } from '../../src/types/noaa.js';
import { cloudsFromRawReport, readRawReport } from '../../src/utils/rawObservation.js';

/** `day` and time are taken from the text, so that only the text is under test. */
const entry = (text: unknown, more: object = {}): ObservationResponse => {
  const [, day, hour, minute] = /(\d{2})(\d{2})(\d{2})Z/.exec(String(text)) ?? [];
  return {
    properties: { timestamp: `2026-12-${day}T${hour}:${minute}:00+00:00`, rawMessage: text, cloudLayers: [], ...more },
  } as unknown as ObservationResponse;
};
const layer = (amount: string, metres: number | null) => ({ base: { unitCode: 'wmoUnit:m', value: metres }, amount });
const read = (text: string, more: object = {}) => cloudsFromRawReport(entry(text, more), text.slice(0, 4));

const KADH = 'KADH 242315Z AUTO 25011G17KT 10SM SCT060 BKN075 OVC090 05/M07 A3011 RMK AO2';
const KADH_LAYERS = [layer('SCT', 1830), layer('BKN', 2290), layer('OVC', 2740)];
const withClouds = (clouds: string): string => {
  expect(KADH).toContain('SCT060 BKN075 OVC090');
  return KADH.replace('SCT060 BKN075 OVC090', clouds);
};

describe('cloudsFromRawReport', () => {
  it.each<[string, string, object[]]>([
    ['three layers, KADH 242315Z', KADH, KADH_LAYERS],
    ['a clear sky, with no height, KADH 272355Z', 'KADH 272355Z AUTO 12004KT 10SM CLR 09/M01 A3028 RMK AO2 10142 20087', [layer('CLR', null)]],
    ['a vertical visibility, KALO 231821Z',
      'KALO 231821Z 32016G25KT 1/2SM -SN FZFG VV014 M05/M06 A2939 RMK AO2 PK WND 31031/1759 P0001 T10501061', [layer('VV', 430)]],
    ['a vertical visibility of 0, KCCY 271335Z (nws)', 'KCCY 271335Z AUTO 00000KT M1/4SM FZFG VV000 M09/M09 A3025 RMK AO2', [layer('VV', 0)]],
    ['a cumulonimbus, without the suffix as NWS has it, KCHS 240427Z (nws)',
      'KCHS 240427Z 24009G19KT 4SM -TSRA BR SCT010 BKN035CB OVC050 22/21 A2977 RMK AO2 RAEMMB07 TSB06 OCNL LTGICC NE-E TS NE-E MOV NE P0014 T02170206 $',
      [layer('SCT', 300), layer('BKN', 1070), layer('OVC', 1520)]],
    ['a runway range and a visibility of two parts, KTPA 242015Z (nws)',
      'KTPA 242015Z 34013G28KT 1 1/2SM R19R/6000VP6000FT TSRA BR BKN011CB OVC016 16/15 A2984 RMK AO2 PK WND 33030/1955 WSHFT 1940 TSB15',
      [layer('BKN', 340), layer('OVC', 490)]],
    ['weather with a sign before VC, KIER 230055Z (nws)',
      'KIER 230055Z AUTO 00000KT 10SM -VCTSRA OVC100 19/18 A2962 RMK AO2 LTG DSNT S AND W P0002 T01910183', [layer('OVC', 3050)]],
    ['a variable wind direction, KPHT 240515Z', 'KPHT 240515Z AUTO VRB06G21KT 260V320 10SM OVC035 01/M04 A2981 RMK A01', [layer('OVC', 1070)]],
    ['a corrected report, no weather, two layers of one amount (made up from TJPS 271835Z)',
      'TJPS 271835Z COR 15011G16KT 9SM FEW042 BKN049 BKN055TCU 30/M32 A2990 $', [layer('FEW', 1280), layer('BKN', 1490), layer('BKN', 1680)]],
    ['a report sent twice in one text, TIST 272353Z',
      'TIST 272353Z 10009KT 10SM SCT030 BKN040 26/23 A2994     TIST 272353Z 10009KT 10SM SCT030 BKN040 26/23 A2994 RMK AO2 SLP138 T02560233 10294 20250 53006 $',
      [layer('SCT', 910), layer('BKN', 1220)]],
    ['clouds in the remarks are not read, KNYG 250432Z with its damaged group made good',
      'KNYG 250432Z AUTO 33008KT 3SM -RA BR BKN010 OVC020 07/06 A2973 RMK AO2 CIG 006V013 BKN010 V SCT FEW005 P0003 T00720061',
      [layer('BKN', 300), layer('OVC', 610)]],
  ])('reads %s', (_label, text, expected) => {
    expect(read(text)).toEqual(expected);
  });

  // Every pair is a height in recorded texts and the metres that NWS gives for it
  it.each([
    [2, 60], [5, 150], [11, 340], [16, 490], [21, 640], [27, 820], [35, 1070], [49, 1490], [50, 1520], [55, 1680],
    [65, 1980], [75, 2290], [95, 2900], [110, 3350], [150, 4570], [200, 6100], [230, 7010], [290, 8840], [300, 9140],
  ])('gives %i hundred feet as NWS does: %i m', (hundredFeet, metres) => {
    expect(read(withClouds(`OVC${String(hundredFeet).padStart(3, '0')}`))).toEqual([layer('OVC', metres)]);
  });

  it.each([
    'BR', '-RA', '+TSRA', '-VCTSRA', 'VCSH', 'VCTS', 'TS', '-RASN', '-FZRA', 'FZFG', 'BCFG', 'BCFZFG', 'BLSN', 'UP', 'IC', 'SQ', 'HZ',
    '-RA BR',
  ])('reads the clouds after the weather group %s, which recorded reports have', weather => {
    expect(read(withClouds(`${weather} OVC090`))).toEqual([layer('OVC', 2740)]);
  });

  it.each(['1/4SM', 'M1/4SM', '1 3/8SM', '2 1/2SM', '9SM', '10SM'])('reads the clouds after a visibility of %s', visibility => {
    expect(read(withClouds('OVC090').replace('10SM', visibility))).toEqual([layer('OVC', 2740)]);
  });

  describe('gives nothing, though the rest of the text reads', () => {
    it.each<[string, string]>([
      ['no cloud group (made up)', withClouds('').replace('  ', ' ')],
      ['a layer with two digits, TJBQ 261150Z', 'TJBQ 261150Z 08021G26KT 6SM BR SCT014 BKN24 26/25 A2993'],
      ['a layer with four digits, PHMK 232354Z',
        'PHMK 232354Z COR 05007G16KT 10SM -RA BR FEW012 SCT016 BKN0252 21/19 A3006 RMK AO2 RAB12 SLP182 P0003 60003 T02110194 10256 20211 55015'],
      ['a layer with one letter too many, PAIL 252053Z', 'PAIL 252053Z 35005KT 10SM SCT013 BKNC044 OVC055 M01/M03 A2924 RMK A02 SLP904 60000 T10111028'],
      ['a layer with one letter too few after two good ones, PAIL 262153Z',
        'PAIL 262153Z 25003KT 10SM SCT060 BKN070 OV100 M06/M07 A2932 RMK A02 SLP932 T10611072'],
      ['a damaged group after a good one, KNYG 250432Z', 'KNYG 250432Z AUTO 33008KT 3SM -RA BR BKN010 O. 07/06 A2973 RMK AO2 CIG 006V013 P0003 T00720061'],
      ['two layers at one height, PAIL 272153Z', 'PAIL 272153Z 00000KT 10SM BKN034 OVC034 M08/M09 A2930 RMK A02 SLP927 T10831094'],
      ['a higher layer first, KFSE 240748Z', 'KFSE 240748Z AUTO 33019G23KT 6SM -SN SCT050 OVC014 M12/M15 A2995 RMK AO2'],
      ['less cover above more, KTVI 250155Z', 'KTVI 250155Z AUTO 31008G16KT 10SM BKN013 SCT021 06/03 A3011 RMK AO2'],
      ['a layer above an overcast one (made up)', withClouds('OVC020 OVC050')],
      ['a height of 0, which is rain and no cloud, KJFK 241451Z',
        'KJFK 241451Z 15031G47KT 2SM R04R/5500VP6000FT +RA BR FEW000 OVC007 16/14 A2975 RMK AO2 PK WND 15047/1449 SLP074 RA FEW000 P0018 60040 T01560144 58030 $'],
      ['a clear sky beside a layer (made up)', withClouds('CLR OVC090')],
      ['a layer beside a clear sky (made up)', withClouds('FEW020 CLR')],
      ['a vertical visibility beside a layer (made up)', withClouds('SCT010 VV014')],
      ['two vertical visibilities (made up)', withClouds('VV014 VV020')],
      ['SKC, which no recorded US report has (made up)', withClouds('SKC')],
      ['a clear sky with a height (made up)', withClouds('CLR120')],
      ['a word between the clouds and the temperature (made up)', withClouds('OVC090 XX')],
      ['a damaged group before a clear sky (made up)', withClouds('ST035 CLR')],
      ['a damaged group before a good one (made up)', withClouds('OV100 OVC120')],
      ['an unknown word before the clouds (made up)', withClouds('XX CLR')],
      ['two kinds of shower in one weather group (made up)', withClouds('TSSHRA CLR')],
      ['a freezing group that names nothing (made up)', withClouds('FZ CLR')],
      ['a part of a mile that is none (made up)', withClouds('1/0SM CLR').replace('10SM ', '')],
      ['clouds after the altimeter only (made up)', withClouds('').replace('  ', ' ').replace('A3011', 'A3011 OVC090')],
      ['more clouds after the altimeter (made up)', KADH.replace('A3011', 'A3011 OVC100')],
      ['two copies with different clouds, TJSJ 231756Z',
        'TJSJ 231756Z COR 17006G16KT 10SM FEW042 SCT070 32/19 A2996 TJSJ 231756Z COR 17006G16KT 10SM FEW042 SCT070 32/19 A2996 RMK AO2 SLP145 T03170194 10317 20261 56031 $ TJSJ 231756Z 17006G16KT 10SM -RA FEW045 SCT075 32/19 A2996'],
      ['three copies, other clouds in the second only (made up from KADH 242315Z)',
        [KADH, withClouds('SCT060 BKN075 OVC100'), KADH].join('   ')],
      ['two copies, clouds damaged in the first, PHMK 250254Z',
        'PHMK 250254Z COR 04010G16KT 10SM ST035 23/18 A3005 RMK AO2 SLP177 T02330183 55000 PHMK 250254Z COR 04010G16KT 10SM SCT035 23/18 A3005 RMK AO2 SLP177 T02330183 55000'],
      ['two copies, clouds damaged in the second (changed from PHMK 250254Z)',
        'PHMK 250254Z COR 04010G16KT 10SM SCT035 23/18 A3005 RMK AO2 SLP177 T02330183 PHMK 250254Z COR 04010G16KT 10SM ST035 23/18 A3005 RMK AO2 SLP177 T02330183'],
    ])('%s', (_label, text) => {
      expect(readRawReport(text, text.slice(0, 4), entry(text).properties.timestamp)).not.toBeNull();
      expect(read(text)).toBeNull();
    });
  });

  it.each<[string, unknown, object, string]>([
    ['the text does not read (two altimeters, made up)', KADH.replace('A3011', 'A3011 A3012'), {}, 'KADH'],
    ['slashes stand for the clouds (made up)', withClouds('//////'), {}, 'KADH'],
    ['slashes stand for a height (made up)', withClouds('OVC///'), {}, 'KADH'],
    ['slashes stand for a cloud type (made up)', withClouds('BKN020///'), {}, 'KADH'],
    ['the text is of another station', KADH, {}, 'KADM'],
    ['the text is of another minute', KADH, { timestamp: '2026-12-24T23:16:00+00:00' }, 'KADH'],
    ['the report has no readable time', KADH, { timestamp: 'today' }, 'KADH'],
    ['there is no text', undefined, { timestamp: '2026-12-24T23:15:00+00:00' }, 'KADH'],
    ['NWS gives a layer, also another one', KADH, { cloudLayers: [layer('FEW', 300)] }, 'KADH'],
    ['NWS gives a layer without an amount', KADH, { cloudLayers: [layer('', 300)] }, 'KADH'],
    ['the list is absent, so NWS did not send an empty one', KADH, { cloudLayers: undefined }, 'KADH'],
    ['the list is null', KADH, { cloudLayers: null }, 'KADH'],
  ])('gives nothing when %s', (_label, text, more, station) => {
    expect(cloudsFromRawReport(entry(text, more), station)).toBeNull();
  });

  it('gives nothing for a body with no properties', () => {
    expect(cloudsFromRawReport({} as unknown as ObservationResponse, 'KADH')).toBeNull();
    expect(cloudsFromRawReport(null as unknown as ObservationResponse, 'KADH')).toBeNull();
  });

  it('leaves the report as it is', () => {
    const body = entry(KADH);
    Object.freeze(body.properties.cloudLayers);
    Object.freeze(body.properties);
    Object.freeze(body);
    expect(cloudsFromRawReport(body, 'KADH')).toEqual(KADH_LAYERS);
    expect(body.properties.cloudLayers).toEqual([]);
  });
});
