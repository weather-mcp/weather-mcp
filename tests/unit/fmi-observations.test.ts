/**
 * The Finnish station readings: request parameters, parser and service. `axios` is mocked at `create`,
 * so no socket is opened. The bodies are the answers recorded on 2026-12-27 about 02:06Z, whole.
 */

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { FmiObservationsService } from '../../src/services/fmiObservations.js';
import type { StationReading } from '../../src/types/measuredStation.js';
import { FMI_UNUSABLE_MESSAGE, fmiRequestParams, parseFmiReadings } from '../../src/utils/fmiObservations.js';
import { selectMeasuredReading } from '../../src/utils/measuredNearby.js';
import { describeGarnishRead } from '../helpers/garnishReadContract.js';

const NOW = Date.parse('2026-12-27T02:06:00Z');
const KILPISJARVI = { latitude: 69.0467, longitude: 20.7912 };

const file = (name: string): string =>
  readFileSync(new URL(`../fixtures/fmi-observations/${name}.xml`, import.meta.url), 'utf8');
const ENONTEKIO = file('enontekio');

/** The recorded answer with one piece of text changed. A piece that is not there fails the test. */
function changed(...edits: Array<[string | RegExp, string]>): string {
  let body = ENONTEKIO;
  for (const [from, to] of edits) {
    const next = body.replace(from, to);
    expect(next).not.toBe(body);
    body = next;
  }
  return body;
}

function byId(body: string): Map<string, StationReading> {
  return new Map(parseFmiReadings(body).map((reading) => [reading.stationId, reading]));
}

const VILLAGE = '102016';
const SAANA = '102017';
const GODDEJAVRI = '108346';

const POINT_BLOCK = (id: string): RegExp =>
  new RegExp(`<gml:pointMember>\\s*<gml:Point gml:id="point-${id}"[\\s\\S]*?</gml:pointMember>`);

/** The recorded answer cut down to one station: its point, its seven positions, its seven rows. */
function onlyVillage(): string {
  return changed(
    [POINT_BLOCK(SAANA), ''],
    [POINT_BLOCK(GODDEJAVRI), ''],
    [/(\s+69\.04277 20\.85091 {2}\d+)+/, ''],
    [/(\s+69\.17555 21\.09750 {2}\d+)+/, ''],
    [/(\n[^\n<]* 1001\.0 )+/, ''],
    [/(\n[^\n<]* 998\.0 )+/, '']
  );
}

describe('fmiRequestParams', () => {
  it('asks for the seven fields in a box around the 2 dp point, longitude first', () => {
    const params = fmiRequestParams(KILPISJARVI.latitude, KILPISJARVI.longitude, NOW + 999);
    expect(params).toEqual({
      service: 'WFS',
      version: '2.0.0',
      request: 'getFeature',
      storedquery_id: 'fmi::observations::weather::multipointcoverage',
      bbox: expect.any(String) as string,
      starttime: '2026-12-27T00:56:00Z',
      timestep: 10,
      parameters: 't2m,rh,ws_10min,wg_10min,wd_10min,r_1h,elevation'
    });
    const [west, south, east, north] = String(params.bbox).split(',').map(Number);
    expect((south + north) / 2).toBeCloseTo(69.05, 3);
    expect((west + east) / 2).toBeCloseTo(20.79, 3);
    expect(north - south).toBeCloseTo((2 * 26) / 111.195, 3);
  });
});

describe('parseFmiReadings', () => {
  it('reads the three stations of the recorded answer', () => {
    const readings = byId(ENONTEKIO);
    expect([...readings.keys()]).toEqual([VILLAGE, SAANA, GODDEJAVRI]);
    expect(readings.get(VILLAGE)).toEqual({
      stationId: VILLAGE,
      name: 'Enontekiö Kilpisjärvi kyläkeskus',
      latitude: 69.03905,
      longitude: 20.81379,
      elevationM: 480,
      observedAtMs: Date.parse('2026-12-27T02:00:00Z'),
      temperatureC: -9.8,
      humidityPct: 92,
      windKmh: 3.6 * 3.6,
      windDirectionDeg: 135,
      gustKmh: 5.3 * 3.6,
      precipitation: { mm: 0, periodMinutes: 60, endMs: Date.parse('2026-12-27T02:00:00Z') }
    });
    expect(readings.get(SAANA)).toMatchObject({ elevationM: 1001, temperatureC: -7.5 });
    expect(readings.get(SAANA)).not.toHaveProperty('precipitation');
  });

  it('gives an hourly station its newest row with a temperature, and the time of that row', () => {
    expect(byId(ENONTEKIO).get(GODDEJAVRI)).toEqual({
      stationId: GODDEJAVRI,
      name: 'Enontekiö Goddejávri',
      latitude: 69.17555,
      longitude: 21.0975,
      elevationM: 998,
      observedAtMs: Date.parse('2026-12-27T02:00:00Z'),
      temperatureC: -6.3,
      humidityPct: 98
    });
    const earlier = byId(changed(['-6.3 98.0 NaN', 'NaN 98.0 NaN'])).get(GODDEJAVRI);
    expect(earlier?.temperatureC).toBe(-6.6);
    expect(earlier?.humidityPct).toBe(92);
    expect(earlier?.observedAtMs).toBe(Date.parse('2026-12-27T01:00:00Z'));
  });

  it('gives no reading for a newest temperature that is out of range: no older row stands in', () => {
    const readings = byId(changed(['-9.8 92.0', '-79.8 92.0']));
    expect(readings.has(VILLAGE)).toBe(false);
    expect(readings.size).toBe(2);
  });

  it('keeps the time of the hourly amount apart from the time of the temperature', () => {
    const village = byId(changed(['135.0 0.0 480.0', '135.0 NaN 480.0'], ['130.0 0.0 480.0', '130.0 1.4 480.0'])).get(VILLAGE);
    expect(village?.observedAtMs).toBe(Date.parse('2026-12-27T02:00:00Z'));
    expect(village?.precipitation).toEqual({ mm: 1.4, periodMinutes: 60, endMs: Date.parse('2026-12-27T01:00:00Z') });
  });

  it('reads the value columns by the order that the answer names, not the one asked for', () => {
    const swapped = changed(
      ['name="t2m"', 'name="SWAP"'],
      ['name="rh"', 'name="t2m"'],
      ['name="SWAP"', 'name="rh"'],
      ['-9.8 92.0', '92.0 -9.8']
    );
    // The other rows of the station read 90 or more as a temperature, so only the changed one counts.
    expect(byId(swapped).get(VILLAGE)?.temperatureC).toBe(-9.8);
  });

  it('reads one station as it reads several', () => {
    const readings = parseFmiReadings(onlyVillage());
    expect(readings).toEqual([byId(ENONTEKIO).get(VILLAGE)]);
  });

  it('gives [] for a box with no station, and for stations that give no temperature', () => {
    expect(parseFmiReadings(file('empty'))).toEqual([]);
    const noTemperature = ENONTEKIO.replace(/^(\s+)-\d+\.\d (?=\d)/gm, '$1NaN ');
    expect(noTemperature).not.toBe(ENONTEKIO);
    expect(parseFmiReadings(noTemperature)).toEqual([]);
  });

  it('reads a height of NaN as no height, and the choice then passes the station over', () => {
    const readings = parseFmiReadings(changed(['135.0 0.0 480.0', '135.0 0.0 NaN']));
    expect(readings[0]).not.toHaveProperty('elevationM');
    expect(selectMeasuredReading(readings, KILPISJARVI.latitude, KILPISJARVI.longitude, 480, NOW)).toBeNull();
  });

  it('leaves out a value that is out of range and keeps the rest of the row', () => {
    const village = byId(changed(['-9.8 92.0 3.6 5.3 135.0 0.0', '-9.8 100.4 -1.0 90.0 361.0 -1.0'])).get(VILLAGE);
    expect(village).toMatchObject({ temperatureC: -9.8, elevationM: 480 });
    for (const field of ['humidityPct', 'windKmh', 'gustKmh', 'windDirectionDeg']) {
      expect(village).not.toHaveProperty(field);
    }
    // The amount of the hour before is still a reading, with its own time.
    expect(village?.precipitation?.endMs).toBe(Date.parse('2026-12-27T01:00:00Z'));
  });

  it('drops both stations of one place, whichever of them is readable', () => {
    const shared = changed([/<gml:pos>69\.04277 20\.85091 /, '<gml:pos>69.03905 20.81379 ']);
    expect(parseFmiReadings(shared).map((reading) => reading.stationId)).toEqual([GODDEJAVRI]);
    const unreadable = shared.replace('gml:id="point-102016"', 'gml:id="other"');
    expect(parseFmiReadings(unreadable).map((reading) => reading.stationId)).toEqual([GODDEJAVRI]);
  });

  it('shows the village and not the mountain for Kilpisjärvi', () => {
    const reading = selectMeasuredReading(
      parseFmiReadings(ENONTEKIO), KILPISJARVI.latitude, KILPISJARVI.longitude, 485, NOW
    );
    expect(reading?.stationId).toBe(VILLAGE);
    expect(reading?.ageMinutes).toBe(6);
  });

  const rowOf = (n: number): string => `-9.8 92.0 3.6 5.3 135.0 0.0 480.0 ${'\n'}`.repeat(n);
  const positionsOf = (n: number): string => `69.03905 20.81379  1798336800\n`.repeat(n);
  const withRows = (n: number): string =>
    changed(
      [/<gmlcov:positions>[\s\S]*<\/gmlcov:positions>/, `<gmlcov:positions>${positionsOf(n)}</gmlcov:positions>`],
      [/TupleList>[\s\S]*<\/gml:doubleOrNilReasonTupleList>/, `TupleList>${rowOf(n)}</gml:doubleOrNilReasonTupleList>`]
    );

  it('takes 2,000 rows', () => {
    expect(parseFmiReadings(withRows(2_000))).toHaveLength(1);
  });

  it.each<[string, () => unknown]>([
    ['no text', () => ({ type: 'FeatureCollection' })],
    ['an HTML page', () => '<!DOCTYPE html><html><body>down</body></html>'],
    ['an exception report', () => '<ExceptionReport><Exception/></ExceptionReport>'],
    ['XML that is not well formed', () => ENONTEKIO.slice(0, -30)],
    ['21 positions and 20 rows', () => changed([/\n[^\n]*-6\.3 98\.0[^\n]*/, ''])],
    ['20 positions and 21 rows', () => changed([/\n[^\n]*21\.09750 {2}1798336800/, ''])],
    ['a value too few', () => changed(['-6.3 98.0', '-6.3'])],
    ['2,001 rows', () => withRows(2_001)],
    ['no rows', () => withRows(0)],
    ['no temperature field', () => changed([/<swe:field name="t2m"[^>]*>/, ''])],
    ['an unknown field', () => changed(['name="rh"', 'name="td"'])],
    ['a repeated field', () => changed(['name="rh"', 'name="t2m"'])],
    // The recorded Helsinki answer was asked for without `elevation`, so it names six fields.
    ['no height field', () => file('helsinki-no-elevation')],
    ['a count above the members', () => changed(['numberMatched="1"', 'numberMatched="2"'])],
    ['a returned count above the members', () => changed(['numberReturned="1"', 'numberReturned="2"'])],
    ['a count that is no number', () => changed(['numberMatched="1"', 'numberMatched="unknown"'])],
    ['an empty list that says it has one', () => file('empty').replace('numberMatched="0"', 'numberMatched="1"')],
    ['two members', () => changed([/<wfs:member>([\s\S]*)<\/wfs:member>/, '<wfs:member>$1</wfs:member><wfs:member/>'])],
    ['no row with a known station', () => ENONTEKIO.replaceAll('gml:id="point-', 'gml:id="spot-')]
  ])('refuses %s', (_name, body) => {
    expect(() => parseFmiReadings(body())).toThrow(new Error(FMI_UNUSABLE_MESSAGE));
  });
});

describeGarnishRead(mockGet, mockCreate, {
  operation: 'getReadingsNear',
  service: 'FMI',
  label: 'Finnish station readings',
  contact: 'the Finnish station readings service',
  make: () => new FmiObservationsService(),
  call: (service) => service.getReadingsNear(KILPISJARVI.latitude, KILPISJARVI.longitude),
  body: () => ENONTEKIO,
  client: 0,
  maxBytes: 262_144,
  accept: 'text/xml',
  unusable: [['an HTML page', () => '<html><body>down</body></html>']],
  secrets: ['opendata.fmi.fi', '69.0', '20.79', 'Kilpis', '102016', 'CAP document']
});

describe('FmiObservationsService', () => {
  afterEach(() => vi.useRealTimers());

  it('asks the WFS for the 2 dp point at the clock of the request, and shares it in one cell', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    mockGet.mockReset();
    mockGet.mockImplementation(() => Promise.resolve({ data: ENONTEKIO, status: 200 }));
    const service = new FmiObservationsService();
    const readings = await service.getReadingsNear(KILPISJARVI.latitude, KILPISJARVI.longitude);
    expect(readings).toHaveLength(3);
    const [url, config] = mockGet.mock.calls[0] as [string, { params: Record<string, unknown> }];
    expect(url).toBe('https://opendata.fmi.fi/wfs');
    expect(config.params).toEqual(fmiRequestParams(69.05, 20.79, NOW));
    expect(JSON.stringify(config)).not.toMatch(/0467|7912/);
    // The stored reading has its instant and no age, so a later call is judged by the later clock (G7).
    vi.setSystemTime(NOW + 9 * 60_000);
    expect(await service.getReadingsNear(69.0451, 20.7949)).toEqual(readings);
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(readings)).not.toMatch(/age|distance/i);
    await service.getReadingsNear(69.06, 20.79);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('keeps an empty list', async () => {
    mockGet.mockReset();
    mockGet.mockImplementation(() => Promise.resolve({ data: file('empty'), status: 200 }));
    const service = new FmiObservationsService();
    expect(await service.getReadingsNear(65, 25)).toEqual([]);
    expect(await service.getReadingsNear(65, 25)).toEqual([]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
