/**
 * Which station `source: "metar"` answers from. The fake service gives the stations that lie in the box it is asked
 * for, as the Aviation Weather Center does, so a box that is too narrow is red.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { AviationWeatherService } from '../../src/services/aviationWeather.js';
import type { BoundingBox, MetarObservation } from '../../src/types/aviationWeather.js';
import { calculateDistance } from '../../src/utils/distance.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const NOW = Date.parse('2026-12-30T12:00:00Z');
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
afterEach(() => vi.useRealTimers());

const station = (icaoId: string, lat: number, lon: number, minutes: number): MetarObservation =>
  ({ icaoId, name: icaoId, lat, lon, obsTime: (NOW - minutes * 60_000) / 1000, temp: 1, metarType: 'METAR' }) as MetarObservation;

function service(stations: MetarObservation[], failFrom = Infinity) {
  let calls = 0;
  return {
    getMetarsInBoundingBox: vi.fn<(box: BoundingBox, retry?: boolean) => Promise<MetarObservation[]>>(async box => {
      if (++calls >= failFrom) throw new Error('down');
      return stations.filter(s => s.lat >= box.minLat && s.lat <= box.maxLat && s.lon >= box.minLon && s.lon <= box.maxLon);
    })
  };
}

async function ask(latitude: number, longitude: number, fake: { getMetarsInBoundingBox: unknown }): Promise<string> {
  return textOf(await handleGetCurrentConditions(
    { latitude, longitude, source: 'metar', units: 'imperial' },
    NONE, NONE, NONE, NONE, NONE, undefined, fake as never
  ));
}
const shown = (text: string): string => /^# Current Conditions — (.*)$/m.exec(text)?.[1] ?? '';
const requests = (fake: ReturnType<typeof service>): number => fake.getMetarsInBoundingBox.mock.calls.length;

describe('the search holds the whole circle', () => {
  it('79° N: Longyearbyen, 91 mi away, is found', async () => {
    const text = await ask(79, 21, service([station('ENSB', 78.25, 15.5, 20)]));
    expect(shown(text)).toBe('ENSB (ENSB)');
    expect(text).toContain('91 mi');
  });

  it('over the date line: Suva is found from the other side, and from this one', async () => {
    const suva = station('NFNA', -18.04, 178.56, 20);
    expect(shown(await ask(-17.2, -179.9, service([suva])))).toBe('NFNA (NFNA)');
    expect(shown(await ask(-17.2, 179.9, service([station('NFXX', -17.2, -179.5, 20)])))).toBe('NFXX (NFXX)');
  });

  it.each([-89.9, -75, -40, 0, 33, 52, 66, 79, 88])('at %d° every direction is reached to 249 km, and 251 km is none', async latitude => {
    for (let bearing = 0; bearing < 360; bearing += 30) {
      for (const [km, found] of [[249, true], [251, false]] as const) {
        const [lat, lon] = destination(latitude, 170, bearing, km);
        expect(calculateDistance(latitude, 170, lat, lon)).toBeCloseTo(km, 3);
        expect(shown(await ask(latitude, 170, service([station('AAAA', lat, lon, 20)]))) === 'AAAA (AAAA)').toBe(found);
      }
    }
  });

  it('a station beyond the circle of the second search is called the nearest only when it is', async () => {
    // 3° of longitude and 1.55° of latitude: in the corner of the box, 240 km away. The other one is 2.02° north.
    const corner = station('CRNR', 1.55, 1.5, 20);
    const far = station('FARR', 1.95, 1.1, 20);
    const near = station('NEAR', 2.02, 0, 20);
    const text = await ask(0, 0, service([corner, far, near]));
    expect(shown(text)).toBe('NEAR (NEAR)');
    expect(text).toContain('Nearest station with a recent report is');
  });
});

/** The point `km` away at a bearing, on the sphere of `calculateDistance`. */
function destination(lat: number, lon: number, bearing: number, km: number): [number, number] {
  const r = Math.PI / 180;
  const [d, a, b] = [km / 6371, lat * r, bearing * r];
  const lat2 = Math.asin(Math.sin(a) * Math.cos(d) + Math.cos(a) * Math.sin(d) * Math.cos(b));
  const lon2 = lon * r + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(a), Math.cos(d) - Math.sin(a) * Math.sin(lat2));
  return [lat2 / r, ((lon2 / r + 540) % 360) - 180];
}

describe('a stale report near by', () => {
  const HERE = [52.3, 5.05] as const;
  const stale = station('OLDD', 52.32, 5.07, 240);

  it('a fresh report 88 km away is taken in its place, for one request more', async () => {
    const fake = service([stale, station('NEWW', 51.51, 5.05, 20)]);
    expect(shown(await ask(...HERE, fake))).toBe('NEWW (NEWW)');
    expect(requests(fake)).toBe(2);
  });

  it('stays when the fresh one is over 100 km away, and when there is none', async () => {
    for (const others of [[station('NEWW', 51.38, 5.05, 20)], []]) {
      const fake = service([stale, ...others]);
      const text = await ask(...HERE, fake);
      expect(shown(text)).toBe('OLDD (OLDD)');
      expect(text).toContain('**Observation is 4 hours ago** — no station nearby has reported more recently.');
      expect(requests(fake)).toBe(2);
      expect(fake.getMetarsInBoundingBox.mock.calls[1][1]).toBe(false);
    }
  });

  it('stays, with a line that is true, when the second look fails', async () => {
    const text = await ask(...HERE, service([stale], 2));
    expect(shown(text)).toBe('OLDD (OLDD)');
    expect(text).toContain('**Observation is 4 hours ago** — the search for a more recent report nearby was not complete.');
  });

  it('does not say that no report is newer when one is', async () => {
    const text = await ask(...HERE, service([stale, station('MIDD', 52.4, 5.2, 120)]));
    expect(shown(text)).toBe('OLDD (OLDD)');
    expect(text).toContain('— no station nearby has reported in the last 90 minutes.');
  });

  it('the first search still throws, and a fresh station near by needs one request', async () => {
    await expect(ask(...HERE, service([stale], 1))).rejects.toThrow('down');
    const fake = service([station('NEWW', 52.31, 5.05, 20), stale]);
    expect(shown(await ask(...HERE, fake))).toBe('NEWW (NEWW)');
    expect(requests(fake)).toBe(1);
  });
});

describe('one choice from every report seen', () => {
  const near = station('NEAR', 0.6, 0, 180);
  const from = (...answers: (MetarObservation[] | Error)[]) => ({
    getMetarsInBoundingBox: vi.fn<(box: BoundingBox, retry?: boolean) => Promise<MetarObservation[]>>(async () => {
      const answer = answers.shift() ?? [];
      if (answer instanceof Error) throw answer;
      return answer;
    })
  });

  it('a fresh report out of reach, or over 100 km away, does not hide a usable one near by', async () => {
    for (const other of [station('OUTS', 1.9, 1.9, 20), station('OUTS', 1.2, 0, 20)]) {
      const text = await ask(0, 0, service([near, other]));
      expect(shown(text)).toBe('NEAR (NEAR)');
      expect(text).toContain('**Observation is 3 hours ago** — no station nearby has reported more recently.');
      expect(text).not.toContain('away**');
    }
  });

  it('a wider answer without the report at hand does not lose it, and a newer report of the same station is taken', async () => {
    const held = station('HELD', 0.01, 0, 120);
    const text = await ask(0, 0, from([held], [station('SLOW', 0.7, 0, 210)]));
    expect(shown(text)).toBe('HELD (HELD)');
    expect(text).toContain('**Observation is 2 hours ago** — no station nearby has reported more recently.');
    expect(await ask(0, 0, from([held], [station('HELD', 0.01, 0, 20)]))).toContain('(20 minutes ago)');
    expect(await ask(0, 0, from([held], [station('HELD', 0.01, 0, 150)]))).toContain('**Observation is 2 hours ago**');
  });

  it('a row that cannot be read is no complete search, and with no other report it is an error', async () => {
    const bad = null as unknown as MetarObservation; // The service's word for a row that it cannot read.
    const text = await ask(0, 0, from([station('HELD', 0.01, 0, 120)], [bad]));
    expect(shown(text)).toBe('HELD (HELD)');
    expect(text).toContain('— the search for a more recent report nearby was not complete.');
    await expect(ask(0, 0, from([], [bad], []))).rejects.toThrow('currently unavailable');
  });

  it('a failed wider search is not a proof of the nearest station', async () => {
    const [corner, nearer] = [station('CRNR', 1.55, 1.5, 20), station('TRUE', 2.02, 0, 20)];
    const text = await ask(0, 0, service([corner, nearer], 3));
    expect(shown(text)).toBe('CRNR (CRNR)');
    expect(text).toContain('⚠️ **This station is 149 mi away** — the search for a nearer one was not complete, and conditions at your exact location may differ substantially.');
    expect(text).not.toContain('Nearest');
  });

  it('a nearer station with an older report is not passed over in silence', async () => {
    const text = await ask(0, 0, service([station('OLDR', 1.0, 0, 200), station('FRSH', 1.5, 0, 20)]));
    expect(shown(text)).toBe('FRSH (FRSH)');
    expect(text).toContain('⚠️ **Nearest station with a report of the last 90 minutes is 104 mi away** — conditions');
    expect(await ask(0, 0, service([station('DEAD', 1.0, 0, 2000), station('OLDR', 1.5, 0, 200)])))
      .toContain('⚠️ **Nearest station with a report of the last 6 hours is 104 mi away** — conditions');
  });

  it('the age is that of the moment of the answer', async () => {
    const text = await ask(0, 0, {
      getMetarsInBoundingBox: vi.fn(async () => {
        vi.setSystemTime(NOW + 40_000);
        return [station('EDGE', 0.01, 0, 90)];
      })
    });
    expect(text).toContain('**Observation is 1.5 hours ago**');
  });
});

describe('a damaged row, through the service', () => {
  const raw = (id: string, lat: number, minutes: number, more: object = {}) => ({ ...station(id, lat, 0, minutes), rawOb: `METAR ${id}`, ...more });
  /** The real service with its transport replaced: the first box, then the wider ones. */
  function real(...answers: unknown[]) {
    const aviation = new AviationWeatherService();
    const request = vi.fn(async () => answers.length > 1 ? answers.shift() : answers[0]);
    (aviation as unknown as { makeRequest: unknown }).makeRequest = request;
    return { aviation, request };
  }
  const held = raw('HELD', 0.1, 120);
  const NOT_COMPLETE = 'the search for a more recent report nearby was not complete';

  it.each([
    ['null', null], ['a text', 'x'], ['no place', raw('BADD', 0.2, 10, { lat: null })], ['a place as a text', raw('BADD', 0.2, 10, { lat: '0.2' })],
    ['no time', raw('BADD', 0.2, 10, { obsTime: undefined })], ['no raw report', raw('BADD', 0.2, 10, { rawOb: undefined })], ['no station', raw('', 0.2, 10)]
  ])('%s: its good neighbours stay, and the answer is not stored', async (_name, bad) => {
    const first = real([raw('FRST', 0.01, 10), bad]);
    expect(shown(await ask(0, 0, first.aviation))).toBe('FRST (FRST)');
    await ask(0, 0, first.aviation);
    expect(first.request).toHaveBeenCalledTimes(2);
    expect(shown(await ask(0, 0, real([held], [held, bad, raw('GOOD', 0.6, 10)]).aviation))).toBe('GOOD (GOOD)');
    const alone = await ask(0, 0, real([held], [bad]).aviation);
    expect(shown(alone)).toBe('HELD (HELD)');
    expect(alone).toContain(NOT_COMPLETE);
    await expect(ask(0, 0, real([bad]).aviation)).rejects.toThrow('currently unavailable');
  });

  it('a missing name is the identifier, and clouds that are no list are not given', async () => {
    const good = real([held], [held, raw('GOOD', 0.6, 10, { name: undefined, clouds: {}, fltCat: {} })]);
    const text = await ask(0, 0, good.aviation);
    expect(shown(text)).toBe('GOOD (GOOD)');
    expect(text).not.toMatch(/undefined|object|\*\*Sky/);
    expect(await ask(0, 0, good.aviation)).toBe(text);
    expect(good.request).toHaveBeenCalledTimes(2);
  });

  it('an answer that is no list is a failed request', async () => {
    const text = await ask(0, 0, real([held], { error: 'bad' }).aviation);
    expect(shown(text)).toBe('HELD (HELD)');
    expect(text).toContain(NOT_COMPLETE);
    await expect(ask(0, 0, real({ error: 'bad' }).aviation)).rejects.toThrow('unexpected response');
  });
});

describe('no station in the usual search: the reports of the last 6 hours', () => {
  type Rows = (MetarObservation | null)[];
  /** Like the source: about an hour without `hours`, every report of that time with it. */
  function source(recent: MetarObservation[], sixHours: Rows | Error) {
    return {
      getMetarsInBoundingBox: vi.fn<(box: BoundingBox, retry?: boolean, hours?: number) => Promise<Rows>>(async (_box, _retry, hours) => {
        if (hours === undefined) return recent;
        if (sixHours instanceof Error) throw sixHours;
        return sixHours;
      })
    };
  }
  const hoursAsked = (fake: ReturnType<typeof source>): unknown[] => fake.getMetarsInBoundingBox.mock.calls.map(call => call[2]);
  const SIX = '**No METAR station within 155 mi has reported in the last 6 hours**';
  const RECENT = '**No METAR station within 155 mi has a recent report**';
  const CUT = '**No usable METAR report within 155 mi was in the reports received**';
  const away = (count: number): MetarObservation[] => Array.from({ length: count }, () => station('AWAY', 4, 0, 60));
  const old = (minutes: number): MetarObservation => station('SLOW', 0.3, 0, minutes);

  it('takes the newest report of a station that reports every 3 hours, with its age', async () => {
    const fake = source([], [old(170), old(350), old(290)]);
    const text = await ask(0, 0, fake);
    expect(shown(text)).toBe('SLOW (SLOW)');
    expect(text).toContain('**Observation is 2.8 hours ago** — no station nearby has reported more recently.');
    expect(hoursAsked(fake)).toEqual([undefined, undefined, undefined, 6]);
    expect(fake.getMetarsInBoundingBox.mock.calls[3][1]).toBe(false);
    const { minLat, maxLat } = fake.getMetarsInBoundingBox.mock.calls[3][0];
    expect((maxLat - minLat) * 111.195).toBeCloseTo(500, 0);
  });

  it.each([-89.9, -75, 0, 52, 79, 88])('at %d° its box holds the whole circle of 250 km, over the date line and the pole too', async latitude => {
    for (let bearing = 0; bearing < 360; bearing += 30) {
      for (const [km, found] of [[249, true], [251, false]] as const) {
        const [lat, lon] = destination(latitude, 179, bearing, km);
        const slow = service([station('SLOW', lat, lon, 170)]);
        const fake = { getMetarsInBoundingBox: async (box: BoundingBox, _retry?: boolean, hours?: number) => hours === 6 ? slow.getMetarsInBoundingBox(box) : [] };
        expect(shown(await ask(latitude, 179, fake)) === 'SLOW (SLOW)').toBe(found);
      }
    }
  });

  it('is not asked for when a station answers, near or far', async () => {
    for (const at of [0.3, 1.9]) {
      const fake = source([station('HERE', at, 0, 20)], new Error('not expected'));
      expect(shown(await ask(0, 0, fake))).toBe('HERE (HERE)');
      expect(hoursAsked(fake)).not.toContain(6);
    }
  });

  it.each<[string, Rows | Error, string, string]>([
    ['nothing in 6 hours', [], SIX, RECENT],
    ['a report that is older', [old(361)], SIX, RECENT],
    ['a failed request', new Error('down'), RECENT, '6 hours**'],
    ['a row that cannot be read', [null], RECENT, '6 hours**'],
    ['one row under the limit', away(399), SIX, RECENT]
  ])('%s: the text speaks for 6 hours only when all of them were read', async (_name, rows, said, notSaid) => {
    const text = await ask(0, 0, source([], rows));
    expect(shown(text)).toBe('No Recent Station Report Nearby');
    expect(text).toContain(said);
    expect(text).not.toContain(notSaid);
  });

  it.each<[string, MetarObservation[], MetarObservation[]]>([
    ['the 6-hour list', [], away(400)], ['a usual list', away(400), []], ['both', away(400), away(400)]
  ])('%s has 400 rows: nothing is said of the stations around', async (_name, recent, sixHours) => {
    const text = await ask(0, 0, source(recent, sixHours));
    expect(shown(text)).toBe('No Usable Station Report Found');
    expect(text).toContain(CUT);
    expect(text).toContain('so a station nearby can be missing');
    expect(text).not.toMatch(/No METAR station|stopped reporting/);
  });

  it.each([[399, 'Nearest station with a recent report is 145 mi away'], [400, 'This station is 145 mi away** — the search for a nearer one was not complete']])(
    'a far station from a usual list of %s rows', async (rows, line) => {
      const fake = source([], new Error('not expected'));
      fake.getMetarsInBoundingBox.mockResolvedValueOnce([]).mockResolvedValueOnce([])
        .mockResolvedValueOnce([station('FARR', 2.1, 0, 10), ...away(rows - 1)]);
      const text = await ask(0, 0, fake);
      expect(shown(text)).toBe('FARR (FARR)');
      expect(text).toContain(line);
      expect(hoursAsked(fake)).not.toContain(6);
    });

  describe('over the date line', () => {
    const sides = { east: station('EAST', 0, 179.2, 130), west: station('WEST', 0, -179.9, 130) };
    /** `down` fails in the searches of `hours`; the stations are in the 6-hour list, or with `recent` in the usual one. */
    const halves = (down: string[], hours: number | undefined, recent = false) => ({
      getMetarsInBoundingBox: vi.fn<(box: BoundingBox, retry?: boolean, hours?: number) => Promise<Rows>>(async (box, _retry, asked) => {
        const side = box.minLon > 0 ? 'east' : 'west';
        if (asked === hours && down.includes(side)) throw new Error('down');
        return asked === 6 || recent ? [sides[side]] : [];
      })
    });

    it.each([[['east'], 6, 'WEST (WEST)'], [['west'], 6, 'EAST (EAST)'], [['east'], undefined, 'WEST (WEST)'], [['west'], undefined, 'EAST (EAST)']])(
      '%s fails in the search with hours %s: the other half answers, and the search was partial', async (down, hours, expected) => {
        const fake = halves(down, hours, hours === undefined);
        const text = await ask(0, 179.9, fake);
        expect(shown(text)).toBe(expected);
        expect(text).toContain('— the search for a more recent report nearby was not complete.');
        expect(hoursAsked(fake)).toEqual(hours === 6 ? [...Array(6).fill(undefined), 6, 6] : [undefined, undefined]);
      });

    it('both halves fail: an error in the usual search, and no claim for 6 hours after the other', async () => {
      await expect(ask(0, 179.9, halves(['east', 'west'], undefined))).rejects.toThrow('down');
      const text = await ask(0, 179.9, halves(['east', 'west'], 6));
      expect(text).toContain(RECENT);
      expect(text).toContain('could not all be read');
    });
  });

  it('a station from a list that may be cut makes no claim about others', async () => {
    const text = await ask(0, 0, source([], [old(170), ...Array.from({ length: 399 }, () => station('AWAY', 4, 0, 60))]));
    expect(shown(text)).toBe('SLOW (SLOW)');
    expect(text).toContain('— the search for a more recent report nearby was not complete.');
  });

  it('a usual search that failed is still an error, with no request more', async () => {
    const fake = service([], 2);
    await expect(ask(0, 0, fake)).rejects.toThrow('down');
    expect(requests(fake)).toBe(2);
  });
});
