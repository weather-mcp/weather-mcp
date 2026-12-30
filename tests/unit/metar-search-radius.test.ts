/**
 * Which station `source: "metar"` answers from. The fake service gives the stations that lie in the box it is asked
 * for, as the Aviation Weather Center does, so a box that is too narrow is red.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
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

async function ask(latitude: number, longitude: number, fake: ReturnType<typeof service>): Promise<string> {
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
    expect(text).toContain('Nearest station is');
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
    expect(text).toContain('**Observation is 4 hours ago** — the search for a more recent report nearby failed.');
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
