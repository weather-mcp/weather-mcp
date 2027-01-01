/**
 * The decoded line of a TAF group says no less than the raw text: mixed weather groups, wind shear and storm clouds.
 *
 * AWC sends a mixed group in parts. Seen on 2027-01-01: KBOI `-SNRA BR` as `-SN -RA BR`, EGLL `+RA RASN` as `+RA RA SN`,
 * PANC `WS020/12020KT` as 2000 / 120 / 20, SKBO `SCT020TCU` as type `TCU`. The other rows are made up in the same form.
 */
import { describe, expect, it } from 'vitest';
import { renderTafSection } from '../../src/handlers/aviationWeatherHandler.js';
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

  it('keeps a part whose other part AWC did not send', () => {
    expect(weather('29006KT 1SM RASN OVC004', 'SN')).toBe('SN');
  });

  it.each([
    ['QNH2882INS ALL WINDS GRID', 'GR'],
    ['29006KT 3SM -RA OVC020 GRID', 'SN']
  ])('invents nothing: %s with %s', (body, wxString) => {
    expect(lines(body, { wxString })[0]).not.toContain('weather');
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

  it('a shear with no wind keeps its height', () => {
    expect(lines('29006KT WS020', { wshearHgt: 2000 })[0]).toContain('; low-level wind shear at 2,000 ft');
  });

  it('a group with neither reads as before', () => {
    const [line] = lines('29006KT SCT020', { wshearHgt: null, clouds: clouds(null) });
    expect(line).toBe('- 2027-01-01 06:00Z to 12:00Z, Initial: wind 290° at 6 kt; no ceiling');
  });
});
