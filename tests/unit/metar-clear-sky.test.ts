/**
 * The `Sky` line of `source: "metar"` for a report without cloud layers. The feed then gives `clouds: []`, with
 * `cover: "CLR"` also for `NCD` and `NSC`, so only the raw text says which code it was. Raw texts of 2026-12-31.
 */
import { describe, it, expect, vi } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MetarObservation } from '../../src/types/aviationWeather.js';
import { textOf } from '../helpers/toolResult.js';

async function skyOf(rawOb: string, fields: Partial<MetarObservation> = {}, args: Record<string, unknown> = {}): Promise<string | null> {
  const now = new Date();
  const report = {
    icaoId: rawOb.split(' ')[1], name: 'Airport', lat: 40.01, lon: -3, elev: 130,
    obsTime: Math.round(now.getTime() / 1000) - 1200, reportTime: now.toISOString(), receiptTime: now.toISOString(),
    rawOb, metarType: 'METAR', qcField: 0, temp: 12, dewp: 5, wdir: 190, wspd: 6, clouds: [], cover: 'CLR', ...fields
  } as MetarObservation;
  const text = textOf(await handleGetCurrentConditions(
    { latitude: 40, longitude: -3, source: 'metar', ...args },
    {} as NOAAService, {} as OpenMeteoService, {} as NCEIService, {} as LocationStore, {} as GeocodingService,
    undefined,
    { getMetarsInBoundingBox: vi.fn().mockResolvedValue([report]) } as unknown as AviationWeatherService
  ));
  // The report itself was shown, so a missing line is not a missing answer
  expect(text).toContain(`\`${rawOb}\``);
  return /^\*\*Sky:\*\* (.*)$/m.exec(text)?.[1] ?? null;
}

const SENSOR = '(automatic station, which sees only up to a limit)';

describe('a METAR sky without cloud layers', () => {
  it.each([
    ['US, AUTO', 'METAR KNYL 010057Z AUTO 12005KT 10SM CLR 19/11 A2992 RMK AO2 SLP129 T01940111', 'No cloud reported below 12000ft (automatic station)'],
    ['US, no AUTO', 'METAR KLRD 010056Z 09005KT 10SM CLR 21/13 A3001 RMK AO2 SLP161', 'No cloud reported below 12000ft (automatic station)'],
    ['Canada, another limit', 'METAR CZPC 010100Z AUTO 27009G18KT 230V340 9SM CLR M01/M09 A2968 RMK SLP089', `No cloud reported ${SENSOR}`],
    ['SKC', 'METAR MMMV 010052Z 09008KT 10SM SKC 21/07 A3002', 'No cloud reported'],
    ['SKC in an AUTO report', 'METAR MMMV 010052Z AUTO 09008KT 10SM SKC 21/07 A3002', `No cloud reported ${SENSOR}`],
    ['CAVOK', 'METAR LPFR 010100Z 31006KT CAVOK 09/06 Q1027', 'No cloud reported below 5000ft; higher cloud is possible'],
    ['NSC with rain', 'METAR LROD 010100Z 17011KT 9999 -RA NSC 11/05 Q1004', 'No significant cloud reported; higher cloud is possible'],
    ['NCD with fog in the trend', 'METAR LBSF 010100Z AUTO 07004KT 4000 BR NCD M02/M03 Q1014 TEMPO 0800 FZFG', `No cloud detected ${SENSOR}`],
    ['a station whose code looks like a cloud group', 'METAR VVNB 010100Z 04008KT CAVOK 19/11 Q1023 NOSIG', 'No cloud reported below 5000ft; higher cloud is possible'],
    ['cloud in the trend only', 'METAR LFPG 010100Z 07004KT CAVOK 02/01 Q1014 BECMG BKN010', 'No cloud reported below 5000ft; higher cloud is possible']
  ])('%s', async (_name, rawOb, expected) => {
    expect(await skyOf(rawOb)).toBe(expected);
  });

  it('the height is in the unit of the call', async () => {
    expect(await skyOf('METAR KNYL 010057Z AUTO 12005KT 10SM CLR 19/11 A2992', {}, { distance_unit: 'km' }))
      .toBe('No cloud reported below 3658m (automatic station)');
  });

  it.each([
    ['no cloud group', 'METAR KMRF 010101Z AUTO 29007KT 10SM 12/M05 A3013 RMK AO2 SLP187 $'],
    ['a code in the remarks only', 'METAR KMRF 010101Z AUTO 29007KT 10SM 12/M05 A3013 RMK AO2 CLR'],
    ['a code in the trend only', 'METAR LFPG 010100Z 07004KT 9999 02/01 Q1014 BECMG NSC'],
    ['a hidden sky', 'METAR LBPL 010100Z 22004KT 0800 FG VV/// M00/M00 Q1013'],
    ['clouds not measured', 'METAR LGKZ 010050Z AUTO 04004KT //// // ////// 05/02 Q1016'],
    ['a code beside a layer', 'METAR KNYL 010057Z AUTO 12005KT 10SM CLR BKN020 19/11 A2992'],
    ['two codes', 'METAR LFPG 010100Z 07004KT CAVOK NSC 02/01 Q1014'],
    ['a cloud in the remarks', 'METAR MMMX 010040Z 14007KT 8SM SKC 20/M04 A3029 NOSIG RMK HZY CI'],
    ['clouds with amounts in the remarks', 'METAR CYXH 010100Z 22012KT 15SM SKC 02/M04 A2970 RMK CI1AC1 SLP080'],
    ['a cloud in the remarks, closed with =', 'METAR MMMX 010040Z 14007KT 8SM SKC 20/M04 A3029 NOSIG RMK HZY CI='],
    ['a layer in the remarks', 'METAR MMMX 010040Z 14007KT 8SM SKC 20/M04 A3029 NOSIG RMK SCT020'],
    ['a ceiling in the remarks', 'METAR KNYL 010057Z AUTO 12005KT 10SM CLR 19/11 A2992 RMK AO2 CIG 013V017'],
    ['a code beside a hidden sky', 'METAR KNYL 010057Z AUTO 12005KT 10SM CLR VV/// 19/11 A2992'],
    ['a code beside clouds not measured', 'METAR KNYL 010057Z AUTO 12005KT 10SM CLR ////// 19/11 A2992'],
    ['the code only in a second report', 'METAR KNYL 010057Z AUTO 12005KT 10SM 19/11 A2992 METAR KDEN 010057Z AUTO 18005KT 10SM CLR 10/08 A2992'],
    ['a second report with no space before it', 'METAR KNYL 010057Z AUTO 12005KT 10SM CLR 19/11 A2992=KDEN010057Z AUTO 18005KT 10SM 10/08 A2992'],
    ['no header', 'METAR KNYL AUTO 12005KT 10SM CLR 19/11 A2992'],
    ['a runway that is cleared', 'METAR UUEE 010100Z 07004KT 9999 02/01 Q1014 R24/CLRD70']
  ])('no line: %s', async (_name, rawOb) => {
    expect(await skyOf(rawOb)).toBeNull();
  });

  it('no line when the report is of another station than the one shown', async () => {
    expect(await skyOf('METAR KNYL 010057Z AUTO 12005KT 10SM CLR 19/11 A2992', { icaoId: 'CZPC' })).toBeNull();
  });

  it.each([
    'KNYL 010057Z AUTO 12005KT 10SM CLR 19/11 A2992=',
    'SPECI COR KNYL 010057Z 12005KT 10SM CLR= ',
    'METAR KNYL 010057Z 12005KT 10SM CLR 19/11 A2992 RMK AO2 LAST STFD OBS NEXT 010600Z'
  ])('the line stays: %s', async rawOb => {
    expect(await skyOf(rawOb, { icaoId: 'KNYL' })).toBe('No cloud reported below 12000ft (automatic station)');
  });

  it('no line when the feed gives no cloud list', async () => {
    expect(await skyOf('METAR KNYL 010057Z AUTO 12005KT 10SM CLR 19/11 A2992', { clouds: undefined })).toBeNull();
  });
});
