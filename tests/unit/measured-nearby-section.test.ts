/**
 * The measured station section (`src/handlers/measuredNearbySection.ts`): routing, the wait that starts with
 * the elevation, the country test, the second choice at the append site and the failure posture. Plain fakes
 * stand in for the services and for `NominatimService`; no axios. The readings are made by hand, with
 * the values of the recorded answers of 2026-12-27.
 */

import { setImmediate as realHop } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock, type MockInstance } from 'vitest';
import {
  measuredNearbyText,
  startMeasuredNearby,
  type MeasuredInHand
} from '../../src/handlers/measuredNearbySection.js';
import { METRIC_PREFERENCES } from '../../src/config/units.js';
import type { MeasuredProvider, StationReading } from '../../src/types/measuredStation.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { nominatimWithMock } from '../helpers/nominatimFakes.js';

const NOW = Date.parse('2026-12-27T02:07:00Z');
const TWO = Date.parse('2026-12-27T02:00:00Z');
const MINUTE = 60_000;

const KALS: StationReading = {
  stationId: '11200',
  name: 'KALS',
  latitude: 47.0047,
  longitude: 12.6464,
  elevationM: 1352,
  observedAtMs: TWO,
  temperatureC: -1.6,
  humidityPct: 74
};
const SONNBLICK: StationReading = {
  stationId: '11343',
  name: 'SONNBLICK - AUTOM.',
  latitude: 47.0542,
  longitude: 12.9575,
  elevationM: 3109,
  observedAtMs: TWO,
  temperatureC: -2.4
};
const NUUK: StationReading = {
  stationId: '04250',
  name: 'Nuuk',
  latitude: 64.1833,
  longitude: -51.7308,
  elevationM: 79.65,
  observedAtMs: TWO,
  temperatureC: -6.48,
  precipitation: { mm: 0, periodMinutes: 60, endMs: TWO }
};

interface Place {
  latitude: number;
  longitude: number;
  elevationM: number;
}
const HEILIGENBLUT: Place = { latitude: 47.04, longitude: 12.84, elevationM: 1288 };
const NUUK_PLACE: Place = { latitude: 64.18, longitude: -51.69, elevationM: 20 };

type Read = Mock<(latitude: number, longitude: number, isOver?: () => boolean) => Promise<StationReading[]>>;
type Fakes = Record<MeasuredProvider, { getReadingsNear: Read }>;

function sourcesWith(read: () => Promise<StationReading[]>): Fakes {
  const one = (): { getReadingsNear: Read } => ({ getReadingsNear: vi.fn(read) });
  return { fmi: one(), dmi: one(), geosphere: one(), smhi: one(), meteoswiss: one(), dwd: one(), arso: one(), chmi: one(), lvgmc: one(), rmi: one(), knmi: one(), metno: one(), southtyrol: one(), trentino: one() };
}
/** The calls of the first three, and of every other provider that was called at all. */
const calls = (sources: Fakes): Partial<Record<MeasuredProvider, number>> => {
  const counts = Object.entries(sources).map(([id, source]) => [id, source.getReadingsNear.mock.calls.length] as const);
  return Object.fromEntries(counts.filter(([id, count]) => count > 0 || ['fmi', 'dmi', 'geosphere'].includes(id)));
};

let warn: MockInstance;
let info: MockInstance;
const own = (spy: MockInstance): unknown[][] => spy.mock.calls.filter((call) => String(call[0]).startsWith('Measured'));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const country = (code: string | null): ReturnType<typeof nominatimWithMock> => nominatimWithMock(async () => code);

/** Start and finish in a row; the place's elevation unless another is given. */
async function build(
  sources: Fakes,
  nominatim: ReturnType<typeof nominatimWithMock>,
  place: Place,
  code?: string,
  elevation: unknown = place.elevationM
): Promise<MeasuredInHand | null | undefined> {
  return startMeasuredNearby(sources, nominatim.service, place.latitude, place.longitude, code)?.(elevation);
}
const text = (inHand: MeasuredInHand | null | undefined, nowMs = NOW): string =>
  measuredNearbyText(inHand ?? null, METRIC_PREFERENCES, nowMs);

describe('routing', () => {
  it('Heiligenblut shows Kals and not the summit, after one lookup', async () => {
    const sources = sourcesWith(async () => [SONNBLICK, KALS]);
    const nominatim = country('at');
    const section = text(await build(sources, nominatim, HEILIGENBLUT));
    expect(section).toMatch(/^## Measured nearby \(GeoSphere Austria\)\n\n- \*\*Station:\*\* KALS, 15\.\d km/);
    expect(section).not.toMatch(/\n$/);
    expect(calls(sources)).toEqual({ fmi: 0, dmi: 0, geosphere: 1 });
    expect(sources.geosphere.getReadingsNear.mock.calls).toEqual([[47.04, 12.84, expect.any(Function)]]);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['gl', undefined],
    ['dk', undefined],
    [null, 'GL'],
    [null, 'dk']
  ])('Nuuk: a lookup of %s or a supplied %s shows it', async (looked, supplied) => {
    const nominatim = country(looked);
    const sources = sourcesWith(async () => [NUUK]);
    expect(text(await build(sources, nominatim, NUUK_PLACE, supplied))).toContain('**Station:** Nuuk');
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(supplied === undefined ? 1 : 0);
    expect(calls(sources)).toEqual({ fmi: 0, dmi: 1, geosphere: 0 });
  });

  it.each(['fi', 'ax'])('Mariehamn shows the station with the country %s', async (code) => {
    const reading = { ...KALS, name: 'Maarianhamina', latitude: 60.1, longitude: 19.94, elevationM: 5 };
    const sources = sourcesWith(async () => [reading]);
    const place = { latitude: 60.0973, longitude: 19.9348, elevationM: 10 };
    expect(text(await build(sources, country(code), place))).toContain('(Finnish Meteorological Institute)');
    expect(calls(sources)).toEqual({ fmi: 1, dmi: 0, geosphere: 0 });
  });

  it('Kilpisjärvi has the clock of Finland, not that of Norway beside it', async () => {
    const village = { ...KALS, name: 'Kilpisjärvi kyläkeskus', latitude: 69.05, longitude: 20.79, elevationM: 480 };
    const inHand = await build(sourcesWith(async () => [village]), country('fi'), { latitude: 69.045, longitude: 20.79, elevationM: 480 });
    expect(text(inHand)).toContain('**Observed:** Dec 27, 2026, 04:00 GMT+2 (7 minutes ago)');
  });

  it.each([
    ['Paris, outside every box', 48.86, 2.35, undefined],
    ['Malmö with a third country', 55.605, 13.0038, 'NO'],
    ['Vaduz, in two boxes, with its own country', 47.141, 9.5215, 'LI'],
    ['Munich with a third country', 48.137, 11.575, 'CZ']
  ])('%s: no request, no lookup, no timer and no line', (_name, latitude, longitude, code) => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const sources = sourcesWith(async () => [KALS]);
    const nominatim = country('at');
    expect(startMeasuredNearby(sources, nominatim.service, latitude, longitude, code)).toBeUndefined();
    expect(calls(sources)).toEqual({ fmi: 0, dmi: 0, geosphere: 0 });
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(timer).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  describe('Malmö, in two boxes', () => {
    const MALMO: Place = { latitude: 55.605, longitude: 13.0038, elevationM: 10 };
    const reading = { ...NUUK, name: 'NEAR', latitude: 55.614, longitude: 12.9, elevationM: 5 };

    it.each([
      ['se', { fmi: 0, dmi: 0, geosphere: 0, smhi: 1 }, '(SMHI)'],
      ['dk', { fmi: 0, dmi: 1, geosphere: 0 }, '(Danish Meteorological Institute)']
    ])('as a bare point in %s: one lookup, and only that provider is asked', async (code, expected, heading) => {
      const sources = sourcesWith(async () => [reading]);
      const nominatim = country(code);
      expect(text(await build(sources, nominatim, MALMO))).toContain(heading);
      expect(calls(sources)).toEqual(expected);
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    });

    it.each(['us', 'no', 'fi', null])('as a bare point in %s: one lookup and no request', async (code) => {
      const sources = sourcesWith(async () => [reading]);
      const nominatim = country(code);
      expect(await build(sources, nominatim, MALMO)).toBeNull();
      expect(calls(sources)).toEqual({ fmi: 0, dmi: 0, geosphere: 0 });
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalled();
    });

    it('a failed lookup asks nobody and leaves the line of the resolver alone', async () => {
      const sources = sourcesWith(async () => [reading]);
      const nominatim = nominatimWithMock(async () => {
        throw new Error('down');
      });
      expect(await build(sources, nominatim, MALMO)).toBeNull();
      expect(calls(sources)).toEqual({ fmi: 0, dmi: 0, geosphere: 0 });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(own(warn)).toHaveLength(0);
    });

    it.each(['SE', 'se'])('with the code %s SMHI is asked in the same turn, with no lookup', async (code) => {
      const sources = sourcesWith(async () => [reading]);
      const nominatim = country('dk');
      const finish = startMeasuredNearby(sources, nominatim.service, MALMO.latitude, MALMO.longitude, code);
      expect(calls(sources)).toEqual({ fmi: 0, dmi: 0, geosphere: 0, smhi: 1 });
      expect(text(await finish?.(10))).toContain('(SMHI)');
      expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    });

    it('a lookup that is still open when the main request fails starts no read (codex-R2)', async () => {
      let give!: (code: string) => void;
      const nominatim = nominatimWithMock(() => new Promise((resolve) => { give = resolve; }));
      const sources = sourcesWith(async () => [reading]);
      const finish = startMeasuredNearby(sources, nominatim.service, MALMO.latitude, MALMO.longitude, undefined);
      expect(await finish?.(undefined)).toBeNull();
      give('se');
      for (let i = 0; i < 5; i++) await realHop();
      expect(calls(sources)).toEqual({ fmi: 0, dmi: 0, geosphere: 0 });
    });

    it('a lookup that is still open when the wait ends starts no read, and its line names no provider', async () => {
      vi.useRealTimers();
      vi.useFakeTimers({ now: NOW });
      let give!: (code: string) => void;
      const nominatim = nominatimWithMock(() => new Promise((resolve) => { give = resolve; }));
      const sources = sourcesWith(async () => [reading]);
      const pending = startMeasuredNearby(sources, nominatim.service, MALMO.latitude, MALMO.longitude, undefined)?.(10);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await pending).toBeNull();
      expect(info.mock.calls).toEqual([['Measured station section omitted: wait expired', { service: 'MeasuredNearby' }]]);
      give('se');
      await vi.advanceTimersByTimeAsync(0);
      expect(calls(sources)).toEqual({ fmi: 0, dmi: 0, geosphere: 0 });
    });
  });

  it('Lugano, in one box: MeteoSwiss is asked at once, and the country after a station qualifies', async () => {
    const station = { ...KALS, name: 'Lugano', latitude: 46.004, longitude: 8.96, elevationM: 273 };
    const lugano = { latitude: 46.0037, longitude: 8.9511, elevationM: 273 };
    const nominatim = country('ch');
    const sources = sourcesWith(async () => [station]);
    const finish = startMeasuredNearby(sources, nominatim.service, lugano.latitude, lugano.longitude, undefined);
    expect(calls(sources)).toEqual({ fmi: 0, dmi: 0, geosphere: 0, meteoswiss: 1 });
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(text(await finish?.(273))).toContain('(MeteoSwiss)');
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(await build(sourcesWith(async () => [station]), country('fr'), lugano)).toBeNull();
    const none = country('ch');
    expect(await build(sourcesWith(async () => []), none, lugano)).toBeNull();
    expect(none.reverseCountry).not.toHaveBeenCalled();
  });

  describe('Germany, whose reader waits for the elevation', () => {
    const MUNICH: Place = { latitude: 48.137, longitude: 11.575, elevationM: 520 };
    const STADT = { ...KALS, stationId: '03379', name: 'München-Stadt', latitude: 48.1632, longitude: 11.5429, elevationM: 515 };

    it('a bare Munich is looked up first, and only DWD is asked', async () => {
      const sources = sourcesWith(async () => [STADT]);
      const nominatim = country('de');
      expect(text(await build(sources, nominatim, MUNICH))).toContain('(Deutscher Wetterdienst)');
      expect(calls(sources)).toEqual({ fmi: 0, dmi: 0, geosphere: 0, dwd: 1 });
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    });

    it('a bare Salzburg still gets its Austrian section, and DWD is not asked', async () => {
      const salzburg = { latitude: 47.8, longitude: 13.04, elevationM: 430 };
      const sources = sourcesWith(async () => [{ ...KALS, ...salzburg }]);
      expect(text(await build(sources, country('at'), salzburg))).toContain('(GeoSphere Austria)');
      expect(calls(sources)).toEqual({ fmi: 0, dmi: 0, geosphere: 1 });
    });

    it('a bare Strasbourg, in the German box alone, gets a request and no section', async () => {
      const strasbourg = { latitude: 48.57, longitude: 7.75, elevationM: 140 };
      const sources = sourcesWith(async () => [{ ...KALS, ...strasbourg }]);
      expect(await build(sources, country('fr'), strasbourg)).toBeNull();
      expect(calls(sources)).toEqual({ fmi: 0, dmi: 0, geosphere: 0, dwd: 1 });
    });

    it('the reader is called at once, and gets the elevation when the main answer is there', async () => {
      let given: unknown = 'nothing yet';
      const dwd = {
        getReadingsNear: vi.fn(async (_lat: number, _lon: number, _isOver?: () => boolean, elevation?: Promise<unknown>): Promise<StationReading[]> => {
          given = await elevation;
          return [STADT];
        })
      };
      const sources = { ...sourcesWith(async () => []), dwd };
      const finish = startMeasuredNearby(sources, country('de').service, MUNICH.latitude, MUNICH.longitude, 'DE');
      expect(dwd.getReadingsNear).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 3; i++) await realHop();
      expect(given).toBe('nothing yet');
      expect(text(await finish?.(520))).toContain('München-Stadt');
      expect(given).toBe(520);
    });

    it.each([undefined, null, Number.NaN])('with the elevation %s the reader goes on only to see that it is over', async (elevationM) => {
      const seen: unknown[] = [];
      const dwd = {
        getReadingsNear: async (_lat: number, _lon: number, isOver?: () => boolean, elevation?: Promise<unknown>): Promise<StationReading[]> => {
          seen.push(await elevation, isOver?.());
          return [];
        }
      };
      const sources = { ...sourcesWith(async () => []), dwd };
      const finish = startMeasuredNearby(sources, country('de').service, MUNICH.latitude, MUNICH.longitude, 'de');
      expect(await finish?.(elevationM)).toBeNull();
      for (let i = 0; i < 3; i++) await realHop();
      expect(seen).toEqual([undefined, true]);
    });

    it('no other reader gets the elevation', async () => {
      const sources = sourcesWith(async () => [KALS]);
      await build(sources, country('at'), HEILIGENBLUT, 'at');
      expect(sources.geosphere.getReadingsNear.mock.calls[0]).toHaveLength(3);
    });
  });

  describe('Slovenia, Czechia and Latvia', () => {
    const LJUBLJANA: Place = { latitude: 46.05, longitude: 14.51, elevationM: 299 };
    const PRAGUE: Place = { latitude: 50.08, longitude: 14.44, elevationM: 200 };
    const RIGA: Place = { latitude: 56.95, longitude: 24.11, elevationM: 7 };
    const none = { fmi: 0, dmi: 0, geosphere: 0 };
    const at = (place: Place): Fakes => sourcesWith(async () => [{ ...KALS, ...place, name: 'HERE' }]);

    it('a bare Prague, in two boxes, has one lookup and asks CHMI only', async () => {
      const sources = at(PRAGUE);
      const nominatim = country('cz');
      expect(text(await build(sources, nominatim, PRAGUE))).toContain('(Czech Hydrometeorological Institute)');
      expect(calls(sources)).toEqual({ ...none, chmi: 1 });
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['lv', { ...none, lvgmc: 1 }, '(Latvian Environment, Geology and Meteorology Centre)'],
      ['se', { ...none, smhi: 1 }, '(SMHI)'],
      [null, none, undefined]
    ])('a bare Riga, looked up as %s', async (code, expected, heading) => {
      const sources = at(RIGA);
      const nominatim = country(code);
      const shown = text(await build(sources, nominatim, RIGA));
      if (heading === undefined) expect(shown).toBe('');
      else expect(shown).toContain(heading);
      expect(calls(sources)).toEqual(expected);
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    });

    it('a bare Riga after a failed lookup asks nobody', async () => {
      const sources = at(RIGA);
      const nominatim = nominatimWithMock(async () => {
        throw new Error('down');
      });
      expect(await build(sources, nominatim, RIGA)).toBeNull();
      expect(calls(sources)).toEqual(none);
      expect(own(warn)).toHaveLength(0);
    });

    it.each([
      ['Zagreb', 45.81, 15.98, 'HR'],
      ['Wałbrzych', 50.77, 16.28, 'pl'],
      ['Mažeikiai', 56.31, 22.34, 'lt']
    ])('a known %s inside a box sends nothing', (_name, latitude, longitude, code) => {
      const sources = at(RIGA);
      expect(startMeasuredNearby(sources, country('si').service, latitude, longitude, code)).toBeUndefined();
      expect(calls(sources)).toEqual(none);
    });

    it('a bare Zagreb asks ARSO and has no section', async () => {
      const zagreb = { latitude: 45.81, longitude: 15.98, elevationM: 122 };
      const sources = at(zagreb);
      expect(await build(sources, country('hr'), zagreb)).toBeNull();
      expect(calls(sources)).toEqual({ ...none, arso: 1 });
    });

    it.each<[MeasuredProvider, Place, string, boolean]>([
      ['arso', LJUBLJANA, 'SI', true],
      ['chmi', PRAGUE, 'CZ', true],
      // Its two reads are of the whole country, so it chooses no station before them.
      ['lvgmc', RIGA, 'LV', false]
    ])('the reader %s gets the elevation: %s', async (provider, place, code, gets) => {
      const sources = at(place);
      const nominatim = country(null);
      expect(text(await build(sources, nominatim, place, code))).toContain('**Station:** HERE');
      expect(nominatim.reverseCountry).not.toHaveBeenCalled();
      const [args] = sources[provider].getReadingsNear.mock.calls as unknown as [unknown[]];
      expect(args).toHaveLength(gets ? 5 : 3);
      if (gets) expect(await args[3]).toBe(place.elevationM);
    });

    it('a 75-minute reading is shown in Czechia and Latvia, and not in Slovenia', async () => {
      const now = TWO + 75 * MINUTE;
      vi.setSystemTime(now);
      const shown = async (place: Place, code: string): Promise<boolean> =>
        text(await build(at(place), country(null), place, code), now) !== '';
      expect(await shown(PRAGUE, 'cz')).toBe(true);
      expect(await shown(RIGA, 'lv')).toBe(true);
      expect(await shown(LJUBLJANA, 'si')).toBe(false);
    });

    it.each([
      // Indra: the lookup by coordinates gives the clock of Minsk, an hour ahead.
      ['LV', { latitude: 55.88, longitude: 27.53, elevationM: 130 }, '04:00 GMT+2'],
      ['CZ', PRAGUE, '03:00 GMT+1'],
      ['SI', LJUBLJANA, '03:00 GMT+1']
    ])('%s has its own clock', async (code, place, clock) => {
      expect(text(await build(at(place), country(null), place, code))).toContain(`Dec 27, 2026, ${clock} (7 minutes ago)`);
    });

    it.each([
      ['SI', LJUBLJANA, 'ARSO'],
      ['CZ', PRAGUE, 'CHMI'],
      ['LV', RIGA, 'LVGMC']
    ])('a failure in %s names the service as its reader does', async (code, place, service) => {
      expect(await build(sourcesWith(() => Promise.reject(new TypeError('x'))), country(null), place, code)).toBeNull();
      expect(warn.mock.calls).toEqual([
        ['Measured station section omitted', { service, reason: 'section', errorClass: 'TypeError' }]
      ]);
    });
  });

  describe('Belgium, the Netherlands and Norway', () => {
    const AACHEN: Place = { latitude: 50.78, longitude: 6.08, elevationM: 175 };
    const BRUSSELS: Place = { latitude: 50.85, longitude: 4.35, elevationM: 30 };
    const AMSTERDAM: Place = { latitude: 52.37, longitude: 4.9, elevationM: 12 };
    const MAASTRICHT: Place = { latitude: 50.85, longitude: 5.69, elevationM: 50 };
    const OSLO: Place = { latitude: 59.91, longitude: 10.75, elevationM: 26 };
    const LONGYEARBYEN: Place = { latitude: 78.22, longitude: 15.64, elevationM: 20 };
    const none = { fmi: 0, dmi: 0, geosphere: 0 };
    const at = (place: Place): Fakes => sourcesWith(async () => [{ ...KALS, ...place, name: 'HERE' }]);

    it.each([
      ['Aachen', AACHEN, 'de', { ...none, dwd: 1 }, '(Deutscher Wetterdienst)'],
      ['Aachen', AACHEN, 'nl', { ...none, knmi: 1 }, '(Royal Netherlands Meteorological Institute)'],
      ['Aachen', AACHEN, 'be', { ...none, rmi: 1 }, '(Royal Meteorological Institute of Belgium)'],
      ['Aachen', AACHEN, null, none, undefined],
      ['Maastricht', MAASTRICHT, 'nl', { ...none, knmi: 1 }, '(Royal Netherlands Meteorological Institute)'],
      ['Maastricht', MAASTRICHT, 'be', { ...none, rmi: 1 }, '(Royal Meteorological Institute of Belgium)']
    ])('a bare %s, looked up as %s %s: one lookup, one provider at most', async (_name, place, code, expected, heading) => {
      const sources = at(place);
      const nominatim = country(code);
      const shown = text(await build(sources, nominatim, place));
      if (heading === undefined) expect(shown).toBe('');
      else expect(shown).toContain(heading);
      expect(calls(sources)).toEqual(expected);
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    });

    it('a bare Aachen after a failed lookup asks nobody', async () => {
      const sources = at(AACHEN);
      const nominatim = nominatimWithMock(async () => {
        throw new Error('down');
      });
      expect(await build(sources, nominatim, AACHEN)).toBeNull();
      expect(calls(sources)).toEqual(none);
    });

    it.each([
      ['Lille', 50.63, 3.06, 'FR'],
      ['Luxembourg', 49.61, 6.13, 'lu'],
      ['Tallinn', 59.44, 24.75, 'ee'],
      ['Nikel', 69.41, 30.22, 'ru']
    ])('a known %s inside a box sends nothing', (_name, latitude, longitude, code) => {
      const sources = at(OSLO);
      const nominatim = country('no');
      expect(startMeasuredNearby(sources, nominatim.service, latitude, longitude, code)).toBeUndefined();
      expect(calls(sources)).toEqual(none);
      expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    });

    it.each([
      ['Stockholm', 59.33, 18.07, 'se', { ...none, smhi: 1 }],
      ['Helsinki', 60.17, 24.94, 'FI', { ...none, fmi: 1 }],
      ['Cologne', 50.94, 6.96, 'DE', { ...none, dwd: 1 }]
    ])('a known %s asks its own provider at once, with no lookup', (_name, latitude, longitude, code, expected) => {
      const sources = at(OSLO);
      const nominatim = country('no');
      expect(startMeasuredNearby(sources, nominatim.service, latitude, longitude, code)).toBeDefined();
      expect(calls(sources)).toEqual(expected);
      expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    });

    it('a bare Tallinn, in the Norwegian box alone, asks MET Norway and has no section', async () => {
      const tallinn = { latitude: 59.44, longitude: 24.75, elevationM: 20 };
      const sources = at(tallinn);
      expect(await build(sources, country('ee'), tallinn)).toBeNull();
      expect(calls(sources)).toEqual({ ...none, metno: 1 });
    });

    it.each(['no', 'NO', 'sj', 'SJ'])('Longyearbyen with the code %s goes to MET Norway, on the clock of the mainland', async (code) => {
      const sources = at(LONGYEARBYEN);
      const shown = text(await build(sources, country(null), LONGYEARBYEN, code));
      expect(shown).toContain('(Norwegian Meteorological Institute)');
      expect(shown).toContain('Dec 27, 2026, 03:00 GMT+1 (7 minutes ago)');
      expect(calls(sources)).toEqual({ ...none, metno: 1 });
    });

    it.each<[MeasuredProvider, Place, string, boolean]>([
      // Its two reads are of the whole country, so it chooses no station before them.
      ['rmi', BRUSSELS, 'BE', false],
      ['knmi', AMSTERDAM, 'NL', true],
      ['metno', OSLO, 'NO', true]
    ])('the reader %s gets the elevation: %s', async (provider, place, code, gets) => {
      const sources = at(place);
      expect(text(await build(sources, country(null), place, code))).toContain('**Station:** HERE');
      const [args] = sources[provider].getReadingsNear.mock.calls as unknown as [unknown[]];
      expect(args).toHaveLength(gets ? 5 : 3);
      if (gets) expect(await args[3]).toBe(place.elevationM);
    });

    it('a 75-minute reading is shown in Norway, and not in Belgium or the Netherlands', async () => {
      const now = TWO + 75 * MINUTE;
      vi.setSystemTime(now);
      const shown = async (place: Place, code: string): Promise<boolean> =>
        text(await build(at(place), country(null), place, code), now) !== '';
      expect(await shown(OSLO, 'no')).toBe(true);
      expect(await shown(BRUSSELS, 'be')).toBe(false);
      expect(await shown(AMSTERDAM, 'nl')).toBe(false);
    });

    it.each([
      ['BE', BRUSSELS],
      ['NL', AMSTERDAM],
      // Svanvik: the lookup by coordinates gives this Norwegian village the clock of Moscow, two hours ahead.
      ['NO', { latitude: 69.45, longitude: 30.04, elevationM: 40 }]
    ])('%s has its own clock', async (code, place) => {
      expect(text(await build(at(place), country(null), place, code))).toContain('Dec 27, 2026, 03:00 GMT+1 (7 minutes ago)');
    });

    it.each([
      ['BE', BRUSSELS, 'RMI'],
      ['NL', AMSTERDAM, 'KNMI'],
      ['NO', OSLO, 'MetNoStations']
    ])('a failure in %s names the service as its reader does', async (code, place, service) => {
      expect(await build(sourcesWith(() => Promise.reject(new TypeError('x'))), country(null), place, code)).toBeNull();
      expect(warn.mock.calls).toEqual([
        ['Measured station section omitted', { service, reason: 'section', errorClass: 'TypeError' }]
      ]);
    });
  });

  describe('South Tyrol', () => {
    const none = { fmi: 0, dmi: 0, geosphere: 0 };
    const BOLZANO: Place = { latitude: 46.4983, longitude: 11.3548, elevationM: 262 };
    const SALORNO: Place = { latitude: 46.24, longitude: 11.21, elevationM: 224 };
    const TRENTO: Place = { latitude: 46.0679, longitude: 11.1211, elevationM: 194 };
    const OBERGURGL: Place = { latitude: 46.87, longitude: 11.02, elevationM: 1910 };
    const at = (place: Place): Fakes => sourcesWith(async () => [{ ...KALS, ...place, name: 'HERE' }]);
    const HEADING = '## Measured nearby (Autonomous Province of Bolzano – South Tyrol)';

    it.each([
      ['it', { ...none, southtyrol: 1 }, HEADING],
      ['at', { ...none, geosphere: 1 }, '## Measured nearby (GeoSphere Austria)'],
      ['de', none, ''],
      [null, none, '']
    ])('a bare point in the two boxes, looked up as %s, asks one provider at most', async (code, expected, heading) => {
      const sources = at(OBERGURGL);
      const nominatim = country(code);
      const shown = text(await build(sources, nominatim, OBERGURGL));
      expect(shown.split('\n')[0]).toBe(heading);
      expect(calls(sources)).toEqual(expected);
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    });

    it('a bare Salorno, in one box, is asked for at once and confirmed after it', async () => {
      const sources = at(SALORNO);
      const nominatim = country('it');
      expect(text(await build(sources, nominatim, SALORNO))).toContain(HEADING);
      expect(calls(sources)).toEqual({ ...none, southtyrol: 1 });
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['AT', OBERGURGL, { ...none, geosphere: 1 }],
      ['ch', { latitude: 46.62, longitude: 10.45, elevationM: 1247 }, { ...none, meteoswiss: 1 }]
    ])('a known %s keeps its own provider', async (code, place, expected) => {
      const sources = at(place);
      expect(text(await build(sources, country(null), place, code))).not.toBe('');
      expect(calls(sources)).toEqual(expected);
    });

    it('a known place in Italy outside the boxes sends nothing', () => {
      const sources = at(TRENTO);
      for (const [latitude, longitude] of [[45.44, 10.99], [45.46, 9.19], [41.9, 12.5]]) {
        expect(startMeasuredNearby(sources, country('it').service, latitude, longitude, 'it')).toBeUndefined();
      }
      expect(calls(sources)).toEqual(none);
    });

    it('has the clock of Italy, needs no lookup with the code, and gets no elevation', async () => {
      const sources = at(BOLZANO);
      const nominatim = country(null);
      const shown = text(await build(sources, nominatim, BOLZANO, 'IT'));
      expect(shown).toContain('Dec 27, 2026, 03:00 GMT+1 (7 minutes ago)');
      expect(nominatim.reverseCountry).not.toHaveBeenCalled();
      expect(sources.southtyrol.getReadingsNear.mock.calls[0]).toHaveLength(3);
    });

    it('a failure names the service as its reader does', async () => {
      expect(await build(sourcesWith(() => Promise.reject(new TypeError('x'))), country(null), BOLZANO, 'it')).toBeNull();
      expect(warn.mock.calls).toEqual([
        ['Measured station section omitted', { service: 'SouthTyrol', reason: 'section', errorClass: 'TypeError' }]
      ]);
    });
  });

  describe('Trentino', () => {
    const none = { fmi: 0, dmi: 0, geosphere: 0 };
    const TRENTO: Place = { latitude: 46.0679, longitude: 11.1211, elevationM: 194 };
    const at = (place: Place): Fakes => sourcesWith(async () => [{ ...KALS, ...place, name: 'HERE' }]);

    it.each([
      ['it', '## Measured nearby (Meteotrentino, Autonomous Province of Trento)'],
      ['ch', ''],
      [null, '']
    ])('a bare Trento is read at once and shown only when the country, here %s, is Italy', async (code, heading) => {
      const sources = at(TRENTO);
      const nominatim = country(code);
      expect(text(await build(sources, nominatim, TRENTO)).split('\n')[0]).toBe(heading);
      expect(calls(sources)).toEqual({ ...none, trentino: 1 });
      expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    });

    it('with the code: no lookup, the clock of Italy, and the reader gets the elevation', async () => {
      const sources = at(TRENTO);
      const nominatim = country(null);
      expect(text(await build(sources, nominatim, TRENTO, 'IT'))).toContain('Dec 27, 2026, 03:00 GMT+1 (7 minutes ago)');
      expect(calls(sources)).toEqual({ ...none, trentino: 1 });
      expect(nominatim.reverseCountry).not.toHaveBeenCalled();
      expect(await (sources.trentino.getReadingsNear.mock.calls[0] as unknown[])[3]).toBe(194);
    });

    it('a failure names the service as its reader does', async () => {
      expect(await build(sourcesWith(() => Promise.reject(new TypeError('x'))), country(null), TRENTO, 'it')).toBeNull();
      expect(warn.mock.calls).toEqual([
        ['Measured station section omitted', { service: 'Trentino', reason: 'section', errorClass: 'TypeError' }]
      ]);
    });
  });

  it('Muonionalusta has the clock of Sweden, not that of Finland beside it', async () => {
    // The lookup by coordinates puts this Swedish village in Finland.
    const village = { latitude: 67.96, longitude: 23.66, elevationM: 240 };
    const inHand = await build(sourcesWith(async () => [{ ...KALS, ...village }]), country('se'), village, 'se');
    expect(text(inHand)).toContain('**Observed:** Dec 27, 2026, 03:00 GMT+1 (7 minutes ago)');
  });

  it('a 75-minute reading is shown in Sweden, and not in Austria or Switzerland', async () => {
    vi.setSystemTime(TWO + 75 * MINUTE);
    const shown = async (place: Place, code: string): Promise<boolean> => {
      const reading = { ...KALS, ...place };
      const inHand = await build(sourcesWith(async () => [reading]), country(code), place, code);
      return text(inHand, TWO + 75 * MINUTE) !== '';
    };
    expect(await shown({ latitude: 59.33, longitude: 18.07, elevationM: 20 }, 'se')).toBe(true);
    expect(await shown({ latitude: 52.52, longitude: 13.405, elevationM: 38 }, 'de')).toBe(true);
    expect(await shown(HEILIGENBLUT, 'at')).toBe(false);
    expect(await shown({ latitude: 47.38, longitude: 8.54, elevationM: 408 }, 'ch')).toBe(false);
  });

  it('a Swedish reading passes its limit at the append site (G385)', async () => {
    vi.setSystemTime(TWO + 80 * MINUTE);
    const stockholm = { latitude: 59.33, longitude: 18.07, elevationM: 20 };
    const inHand = await build(sourcesWith(async () => [{ ...KALS, ...stockholm }]), country('se'), stockholm, 'se');
    expect(text(inHand, TWO + 90 * MINUTE)).toContain('(1.5 hours ago)');
    expect(text(inHand, TWO + 90 * MINUTE + 1)).toBe('');
  });

  it.each([undefined, null, NaN, '1288', Infinity])('an elevation of %s: no section, no lookup, no wait', async (elevation) => {
    const nominatim = country('at');
    const sources = sourcesWith(() => new Promise(() => undefined));
    const finish = startMeasuredNearby(sources, nominatim.service, 47.04, 12.84, undefined);
    const isOver = sources.geosphere.getReadingsNear.mock.calls[0]?.[2];
    expect(isOver?.()).toBe(false);
    expect(await finish?.(elevation)).toBeNull();
    expect(isOver?.()).toBe(true);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('the Grossglockner: no station at its height, so no lookup', async () => {
    const nominatim = country('at');
    const place = { latitude: 47.0742, longitude: 12.6939, elevationM: 3700 };
    expect(await build(sourcesWith(async () => [KALS, SONNBLICK]), nominatim, place)).toBeNull();
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  });
});

describe('the clock at the append site (G385)', () => {
  it('a reading that passes 60 minutes during the lookup is not printed', async () => {
    const nominatim = nominatimWithMock(async () => {
      vi.setSystemTime(TWO + 60 * MINUTE + 1);
      return 'at';
    });
    const inHand = await build(sourcesWith(async () => [KALS]), nominatim, HEILIGENBLUT);
    expect(inHand).not.toBeNull();
    expect(text(inHand, TWO + 60 * MINUTE)).toContain('KALS');
    expect(text(inHand, Date.now())).toBe('');
  });

  it('the second choice keeps the rule about the temperature', async () => {
    const faulty = { ...KALS, stationId: '1', name: 'FAULTY', latitude: 47.03, temperatureC: -40, observedAtMs: TWO + 10 * MINUTE };
    vi.setSystemTime(TWO + 15 * MINUTE);
    const finish = startMeasuredNearby(sourcesWith(async () => [KALS, faulty]), country('at').service, 47.04, 12.84, undefined);
    const inHand = await finish?.(1288, 0);
    expect(text(inHand, TWO + 60 * MINUTE)).toContain('KALS');
    expect(text(inHand, TWO + 61 * MINUTE)).toBe('');
  });

  it('a fresher station takes its place, from the same readings', async () => {
    const lienz = { ...KALS, stationId: '11204', name: 'LIENZ', latitude: 46.9, observedAtMs: TWO + 10 * MINUTE };
    const sources = sourcesWith(async () => [KALS, lienz]);
    vi.setSystemTime(TWO + 15 * MINUTE);
    const inHand = await build(sources, country('at'), HEILIGENBLUT);
    expect(text(inHand, TWO + 60 * MINUTE)).toContain('KALS');
    expect(text(inHand, TWO + 61 * MINUTE)).toContain('LIENZ');
    expect(calls(sources).geosphere).toBe(1);
  });

  it('an hourly amount that expires alone takes only its own line', async () => {
    const reading: StationReading = { ...NUUK, precipitation: { mm: 0, periodMinutes: 60, endMs: TWO - 50 * MINUTE } };
    const inHand = await build(sourcesWith(async () => [reading]), country('gl'), NUUK_PLACE);
    expect(text(inHand, TWO + 10 * MINUTE)).toContain('Precipitation, hour to');
    const later = text(inHand, TWO + 11 * MINUTE);
    expect(later).toContain('**Temperature:** -6.5°C');
    expect(later).not.toContain('Precipitation');
  });
});

describe('failure', () => {
  it('a failure nobody logged gives one warn with the class only', async () => {
    const sources = sourcesWith(async () => {
      throw new TypeError('https://example.invalid/?bbox=47.04');
    });
    expect(await build(sources, country('at'), HEILIGENBLUT)).toBeNull();
    expect(warn.mock.calls).toEqual([
      ['Measured station section omitted', { service: 'GeoSphere', reason: 'section', errorClass: 'TypeError' }]
    ]);
    expect(info).not.toHaveBeenCalled();
  });

  it('a synchronous throw of the service does not leave the start', async () => {
    const sources = sourcesWith(() => {
      throw new Error('at once');
    });
    expect(await build(sources, country('at'), HEILIGENBLUT)).toBeNull();
    expect(own(warn)).toHaveLength(1);
  });

  it('a failure that the service logged gives no second line', async () => {
    const error = new Error('logged');
    markLogged(error);
    expect(await build(sourcesWith(() => Promise.reject(error)), country('at'), HEILIGENBLUT)).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  it('a failed lookup ends it with the line of the resolver alone', async () => {
    const nominatim = nominatimWithMock(async () => {
      throw new Error('down');
    });
    expect(await build(sourcesWith(async () => [KALS]), nominatim, HEILIGENBLUT)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(own(warn)).toHaveLength(0);
  });

  it('a read that is started and never finished leaves no unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      startMeasuredNearby(sourcesWith(() => Promise.reject(new Error('late'))), undefined, 47.04, 12.84, 'at');
      for (let i = 0; i < 5; i++) await realHop();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('a text that cannot be made is left out with one warn', () => {
    const inHand = { ...HEILIGENBLUT, provider: 'geosphere', readings: null } as unknown as MeasuredInHand;
    expect(text(inHand)).toBe('');
    expect(own(warn)).toHaveLength(1);
  });
});

describe('the wait', () => {
  it('starts with the elevation, ends after 6 s, and an answer after it starts no lookup', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
    let give!: (readings: StationReading[]) => void;
    const nominatim = country('at');
    const sources = sourcesWith(() => new Promise((resolve) => { give = resolve; }));
    const finish = startMeasuredNearby(sources, nominatim.service, 47.04, 12.84, undefined);
    // A slow main answer does not use the wait up.
    await vi.advanceTimersByTimeAsync(20_000);
    const isOver = sources.geosphere.getReadingsNear.mock.calls[0]?.[2];
    expect(isOver?.()).toBe(false);
    let done: MeasuredInHand | null | undefined;
    const pending = finish?.(1288).then((value) => { done = value; });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(done).toBeUndefined();
    expect(isOver?.()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(done).toBeNull();
    expect(isOver?.()).toBe(true);
    expect(info.mock.calls).toEqual([['Measured station section omitted: wait expired', { service: 'GeoSphere' }]]);
    give([KALS]);
    await vi.advanceTimersByTimeAsync(0);
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    [5_999, 'in hand', 0],
    [6_000, 'over', 1]
  ])('a lookup that ends after %i ms, with no timer run: %s (G293)', async (tookMs, expected, lines) => {
    let clock = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const nominatim = nominatimWithMock(async () => {
      clock += tookMs;
      return 'at';
    });
    const inHand = await build(sourcesWith(async () => [KALS]), nominatim, HEILIGENBLUT);
    expect(inHand === null ? 'over' : 'in hand').toBe(expected);
    expect(nominatim.reverseCountry).toHaveBeenCalledTimes(1);
    expect(own(info)).toHaveLength(lines);
  });

  it('an answer that lands past the end, before the timer ran, starts no lookup (G293)', async () => {
    let clock = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const nominatim = country('at');
    const sources = sourcesWith(() => Promise.resolve().then(() => {
      clock += 6_000;
      return [KALS];
    }));
    expect(await build(sources, nominatim, HEILIGENBLUT)).toBeNull();
    expect(nominatim.reverseCountry).not.toHaveBeenCalled();
    expect(own(info)).toHaveLength(1);
  });
});

it('no log line holds a coordinate, a station or a URL', async () => {
  const fail = sourcesWith(() => Promise.reject(new Error('47.04 KALS https://example.invalid')));
  await build(fail, country('at'), HEILIGENBLUT);
  await build(sourcesWith(async () => [KALS]), country('at'), HEILIGENBLUT);
  const lines = JSON.stringify([...warn.mock.calls, ...info.mock.calls]);
  expect(lines).toContain('Measured station section omitted');
  expect(lines).not.toMatch(/47\.0|12\.8|KALS|11200|https?:/);
});
