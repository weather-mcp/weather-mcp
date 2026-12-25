/**
 * Times that are not now, at places whose zone is corrected or whose clock rules are newer than Node's data:
 * a fire found last winter, a gauge that is long silent, a tide after the next clock change, and past weather
 * where the archive has another zone than the server. Zones and times are literals (G160).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import { archiveService, valueAt } from '../helpers/pastArchive.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const ABBOTSFORD = { latitude: 49.05, longitude: -122.3 };
const HAVANA_COAST = { latitude: 23.16, longitude: -82.36 };
const COYHAIQUE = { latitude: -45.5752, longitude: -72.0662 };

const versions = Object.getOwnPropertyDescriptor(process, 'versions') as PropertyDescriptor;
const withZoneData = (tz: string): void => {
  Object.defineProperty(process, 'versions', { ...versions, value: { ...process.versions, tz } });
};
const at = (iso: string): Date => new Date(iso);
/** Spaces normalised: ICU can put U+202F before AM and PM (G75). */
const norm = (text: string): string => text.replace(/[\u202F\u00A0]/g, ' ');

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => {
  Object.defineProperty(process, 'versions', versions);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('an older time is printed with the clock of that time (old zone data)', () => {
  beforeEach(() => {
    withZoneData('2026a');
    vi.setSystemTime(at('2026-12-24T18:00Z'));
  });

  it('the discovery dates of fires near Vancouver, with and without a mapped outline', async () => {
    // 11:30 PM on 9 February in winter time, which was still in use then.
    const found = Date.parse('2026-02-10T07:30Z');
    const mapped = {
      attributes: {
        poly_IncidentName: 'Ridge Fire', attr_IncidentTypeCategory: 'WF', poly_GISAcres: 2500, attr_PercentContained: 10,
        attr_FireDiscoveryDateTime: found,
      },
      geometry: { rings: [[[-122.31, 49.04], [-122.29, 49.04], [-122.29, 49.06], [-122.31, 49.04]]] },
    };
    const reported = {
      attributes: {
        IrwinID: null, IncidentName: 'Creek Fire', IncidentTypeCategory: 'WF', IncidentSize: 2000, PercentContained: 10,
        FireDiscoveryDateTime: found, InitialLatitude: null, InitialLongitude: null,
      },
      geometry: { x: -122.4, y: 49.1 },
    };
    const nifc = { queryFirePerimeters: async () => ({ features: [mapped] }), queryIncidentLocations: async () => ({ features: [reported] }) };
    const text = textOf(await handleGetWildfireInfo({ ...ABBOTSFORD, source: 'nifc', detail: 'full' }, nifc as never, NONE, NONE, NONE));
    expect(text).toContain('**Discovery Date:** Feb 9, 2026');
    expect(text).toMatch(/Creek Fire.*discovered Feb 9, 2026/);
  });

  it('the times of a river gauge', async () => {
    const block = (validTime: string) => ({ primary: 4.2, secondary: 0.05, validTime, primaryUnit: 'ft', secondaryUnit: 'kcfs', floodCategory: 'no_flooding' });
    const gauge = {
      lid: 'TEST1', name: 'Gauge', ...ABBOTSFORD, state: { abbreviation: 'WA', name: 'Washington' },
      status: { observed: block('2026-02-10T07:30:00Z'), forecast: block('2026-12-25T07:30:00Z') },
    };
    const noaa = {
      getNWPSGaugesInBoundingBox: async () => [gauge],
      getNWPSGauge: async () => ({ lid: 'TEST1' }),
      getNWPSStageFlow: async () => ({ observed: { data: [] }, forecast: { data: [] } }),
    };
    const text = norm(textOf(await handleGetRiverConditions({ ...ABBOTSFORD, source: 'noaa' }, noaa as never, NONE, NONE)));
    expect(text).toContain('**Observed:** Feb 9, 2026, 11:30 PM');
    expect(text).toContain('**Valid Time:** Dec 25, 2026, 12:30 AM');
  });
});

it('the tide list off Havana goes back to winter time on 7 November 2027', async () => {
  withZoneData('2026e');
  const now = Date.parse('2027-11-06T12:00Z');
  vi.setSystemTime(now);
  const start = Date.parse('2027-11-06T11:00Z');
  const time = Array.from({ length: 56 }, (_, i) => new Date(start + i * 3_600_000).toISOString().slice(0, 16));
  const source = {
    getSeaLevelAndTemperature: async () => ({
      current: { time: '2027-11-06T12:00', sea_surface_temperature: 27 },
      hourly: { time, sea_level_height_msl: time.map((_, i) => Number((0.5 * Math.cos((2 * Math.PI * i) / 12.42)).toFixed(3))) },
    }),
  };
  const marine = {
    getMarine: async () => ({ ...HAVANA_COAST, utc_offset_seconds: -14400, timezone: 'America/Havana', current: { time: '2027-11-06T08:00', wave_height: 1 } }),
  };
  const noaa = { getStations: async () => ({ features: [] }) };
  const text = norm(textOf(await handleGetMarineConditions(HAVANA_COAST, noaa as never, marine as never, NONE, NONE, undefined, undefined, source as never)));
  const tides = text.split('\n').filter(line => /^- (High|Low)/.test(line));
  expect(tides.length).toBeGreaterThan(4);
  const [before, after] = [tides.filter(line => /Nov 6/.test(line)), tides.filter(line => /Nov 8/.test(line))];
  expect(before.length).toBeGreaterThan(0);
  expect(after.length).toBeGreaterThan(0);
  for (const line of before) expect(line).toMatch(/GMT-4|CDT/);
  for (const line of after) expect(line).toMatch(/GMT-5|CST/);
});

describe('past weather in Aysén, where the archive still has the zone of Santiago', () => {
  const ask = async (archive: ReturnType<typeof archiveService>, now: string, date: string, place = COYHAIQUE) => {
    vi.setSystemTime(at(now));
    const text = norm(textOf(await handleGetHistoricalWeather(
      { ...place, start_date: date, end_date: date, units: 'metric', time_format: '12h' }, NONE, archive.service, NONE, NONE
    )));
    return text.split('\n## ').find(part => part.includes('12:00 AM')) ?? '';
  };

  it('a summer date asked for in winter: the archive is asked for its zone, and midnight is midnight', async () => {
    const archive = archiveService(-14400, 'America/Santiago');
    expect(await ask(archive, '2027-07-15T15:00Z', '2026-12-20')).toContain(`${valueAt('2026-12-20T03:00Z')}°C`);
    expect(archive.zoneRequest).toHaveBeenCalledTimes(1);
  });

  it('a winter date asked for in summer keeps its own clock, not that of Santiago', async () => {
    const archive = archiveService(-10800, 'America/Santiago');
    expect(await ask(archive, '2026-12-20T15:00Z', '2026-07-10')).toContain(`${valueAt('2026-07-10T03:00Z')}°C`);
    expect(archive.zoneRequest).toHaveBeenCalledTimes(1);
  });

  it('a town whose two zones have no clock change is not asked for', async () => {
    const archive = archiveService(32400, 'Asia/Jayapura');
    await ask(archive, '2026-12-20T15:00Z', '2026-07-10', { latitude: -2.53371, longitude: 140.71813 });
    expect(archive.zoneRequest).not.toHaveBeenCalled();
  });
});

describe('past weather in the six older override boxes, whose zone did not change', () => {
  const ask = async (archive: ReturnType<typeof archiveService>, latitude: number, longitude: number, date: string) =>
    textOf(await handleGetHistoricalWeather(
      { latitude, longitude, start_date: date, end_date: date, units: 'metric', time_format: '12h' }, NONE, archive.service, NONE, NONE
    ));

  it.each([
    ['Pago Pago', -14.2756, -170.702, 'Pacific/Pago_Pago', -39600, '2019-01-01'],
    ['Fakaofo', -9.38, -171.25, 'Pacific/Fakaofo', 46800, '2019-01-01'],
    ['Gambell', 63.78, -171.74, 'America/Nome', -32400, '2019-01-01'],
    ['Little Diomede', 65.76, -168.93, 'America/Nome', -32400, '2019-01-01'],
    // The library has summer time here and the Asian coast has none.
    ['the water south of Big Diomede', 65.5, -168.99, 'Asia/Anadyr', 43200, '2019-07-01'],
    ['Nikolski', 52.94, -168.86, 'America/Nome', -32400, '2019-01-01'],
  ])('%s: one request, and stored days still answer while the archive is down', async (_name, lat, lon, zone, offset, date) => {
    const archive = archiveService(offset, zone);
    vi.setSystemTime(at('2026-12-24T18:00Z'));
    const text = await ask(archive, lat, lon, date);
    expect(archive.request).toHaveBeenCalledTimes(1);
    expect(archive.request.mock.calls[0][1].timezone).toBe('auto');
    const down = new ServiceUnavailableError('OpenMeteo');
    archive.request.mockRejectedValue(down);
    archive.zoneRequest.mockRejectedValue(down);
    vi.setSystemTime(at('2027-01-15T18:00Z')); // The stored zone names are over.
    expect(await ask(archive, lat, lon, date)).toBe(text);
    expect(archive.zoneRequest).not.toHaveBeenCalled();
  });

  it('a newer box asks for the zone of the archive: the library has a clock change at Danmarkshavn', async () => {
    const archive = archiveService(0, 'America/Danmarkshavn');
    vi.setSystemTime(at('2026-12-24T18:00Z'));
    await ask(archive, 76.7694, -18.6675, '2026-07-10');
    expect(archive.zoneRequest).toHaveBeenCalledTimes(1);
    expect(archive.request.mock.calls[0][1].timezone).toBe('auto');
  });

  it('a corrected town needs the zone of the archive, and says so when that fails', async () => {
    const archive = archiveService(-14400, 'America/Santiago');
    archive.zoneRequest.mockRejectedValue(new ServiceUnavailableError('OpenMeteo'));
    vi.setSystemTime(at('2027-07-15T15:00Z'));
    await expect(ask(archive, COYHAIQUE.latitude, COYHAIQUE.longitude, '2026-12-20')).rejects.toThrow('currently unavailable');
    expect(archive.request).not.toHaveBeenCalled();
  });
});
