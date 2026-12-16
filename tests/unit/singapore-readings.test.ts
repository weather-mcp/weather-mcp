import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import type { UnitPreferences } from '../../src/config/units.js';
import { calculateDistance } from '../../src/utils/distance.js';
import {
  NEA_FUTURE_SKEW_MS,
  NEA_HEAT_LEVELS,
  NEA_LICENCE_URL,
  NEA_MAX_AGE_MS,
  NEA_MAX_ENTRIES,
  NEA_MAX_RESPONSE_BYTES,
  NEA_RADIUS_KM,
  NEA_RANGES,
  NEA_SECTION_WAIT_MS,
  NEA_TIME_ZONE,
  NEA_UNUSABLE_MESSAGE,
  SINGAPORE_BOX,
  formatSingaporeSection,
  isInSingaporeBox,
  parseNeaStationFeed,
  parseNeaWbgt,
  selectNeaReading,
  type NeaFeed,
  type NeaProduct,
  type NeaReading,
  type NeaReadings
} from '../../src/utils/singaporeReadings.js';

// The first four fixtures are the captures of 2026-12-12 22:14Z (G206). Their newest stamps are
// 06:00+08:00 (WBGT, rain) and 06:03+08:00 (temperature, humidity), so the clock is frozen at
// 22:14Z and every age below is computed from it, passed in (G67). The wet rain file is stamped
// 2026-12-10T16:00+08:00 and the three WBGT records 12:30, 11:45 and 11:30 on the same day.
const NOW = Date.parse('2026-12-12T22:14:00Z');
const NOW_WET = Date.parse('2026-12-10T08:10:00Z');
const NOW_RECORDS = Date.parse('2026-12-10T04:45:00Z');
const NOW_UBIN = Date.parse('2026-12-10T04:00:00Z');

const MIN = 60_000;

const CITY: [number, number] = [1.2897, 103.8501];
const CHANGI: [number, number] = [1.3592, 103.9894];
const TEKONG: [number, number] = [1.406, 104.04];
const UBIN: [number, number] = [1.42145, 103.9299];
const PUNGGOL_NORTH: [number, number] = [1.41046864267577, 103.904965342662];
const MANDAI: [number, number] = [1.4084245, 103.7808629];
const SELETAR_MET: [number, number] = [1.4114, 103.8627];

const METRIC: UnitPreferences = {
  temperature: 'C',
  windSpeed: 'kmh',
  precipitation: 'mm',
  pressure: 'hPa',
  distance: 'km',
  timeFormat: '12h'
};
const METRIC_24H: UnitPreferences = { ...METRIC, timeFormat: '24h' };
const IMPERIAL: UnitPreferences = {
  temperature: 'F',
  windSpeed: 'mph',
  precipitation: 'inch',
  pressure: 'inHg',
  distance: 'mi',
  timeFormat: '12h'
};

type Raw = Record<string, unknown>;
type StationProduct = Exclude<NeaProduct, 'wbgt'>;
const STATION_PRODUCTS: StationProduct[] = ['rainfall', 'temperature', 'humidity'];

function fixture(name: string): Raw {
  return JSON.parse(
    readFileSync(new URL(`../fixtures/nea-singapore/${name}.json`, import.meta.url), 'utf8')
  ) as Raw;
}

function records(): Raw[] {
  return JSON.parse(
    readFileSync(new URL('../fixtures/nea-singapore/wbgt-records.json', import.meta.url), 'utf8')
  ) as Raw[];
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function asRecord(value: unknown): Raw {
  return value as Raw;
}

function wbgtBody(recordList: Raw[]): Raw {
  return { code: 0, data: { records: recordList } };
}

const STATION_FIXTURE: Record<StationProduct, string> = {
  rainfall: 'rainfall',
  temperature: 'temperature',
  humidity: 'humidity'
};

function stationBody(product: StationProduct): Raw {
  return clone(fixture(STATION_FIXTURE[product]));
}

function dataOf(body: Raw): Raw {
  return asRecord(body.data);
}

/** The newest (only) record's list of `{stationId, value}` entries. */
function entriesOf(body: Raw): Raw[] {
  const readings = dataOf(body).readings as Raw[];
  return readings[0].data as Raw[];
}

/** A one-station feed body for a product, built from a clone of its capture. */
function oneStationBody(product: StationProduct, value: unknown): Raw {
  const body = stationBody(product);
  const data = dataOf(body);
  const first = (data.stations as Raw[])[0];
  data.stations = [first];
  const readings = data.readings as Raw[];
  readings[0].data = [{ stationId: first.id, value }];
  return body;
}

function wbgtWithValue(value: unknown): Raw {
  const body = clone(fixture('wbgt'));
  const record = (dataOf(body).records as Raw[])[0];
  const readings = asRecord(record.item).readings as Raw[];
  readings[0].wbgt = value;
  return body;
}

function parsedValue(product: NeaProduct, raw: unknown): number | undefined {
  const feed =
    product === 'wbgt'
      ? parseNeaWbgt(wbgtWithValue(raw))
      : parseNeaStationFeed(product, oneStationBody(product, raw));
  return feed.stations[0].value;
}

const FEEDS: Record<NeaProduct, () => NeaFeed> = {
  wbgt: () => parseNeaWbgt(fixture('wbgt')),
  rainfall: () => parseNeaStationFeed('rainfall', fixture('rainfall')),
  temperature: () => parseNeaStationFeed('temperature', fixture('temperature')),
  humidity: () => parseNeaStationFeed('humidity', fixture('humidity'))
};

function readingsAt(point: [number, number], nowMs: number = NOW): NeaReadings {
  const out: NeaReadings = {};
  for (const product of Object.keys(FEEDS) as NeaProduct[]) {
    out[product] = selectNeaReading(FEEDS[product](), point[0], point[1], nowMs);
  }
  return out;
}

function feedOf(observedAtMs: number, stations: NeaFeed['stations']): NeaFeed {
  return { observedAtMs, stations };
}

function station(name: string, latitude: number, longitude: number, value?: number, level?: string) {
  const out: NeaFeed['stations'][number] = { name, latitude, longitude };
  if (value !== undefined) out.value = value;
  if (level !== undefined) out.level = level;
  return out;
}

function reading(overrides: Partial<NeaReading> = {}): NeaReading {
  return {
    name: 'Test Station',
    distanceKm: 0.5,
    value: 25.8,
    observedAtMs: NOW - 14 * MIN,
    ageMinutes: 14,
    ...overrides
  };
}

function shownOrThrow<T>(value: T | null): T {
  if (value === null) throw new Error('expected a value');
  return value;
}

describe('constants', () => {
  it('pins every constant to a literal (G160)', () => {
    expect(SINGAPORE_BOX).toEqual({
      minLatitude: 1.13,
      maxLatitude: 1.49,
      minLongitude: 103.58,
      maxLongitude: 104.15
    });
    expect(NEA_RADIUS_KM).toBe(10);
    expect(NEA_MAX_AGE_MS).toBe(3_600_000);
    expect(NEA_FUTURE_SKEW_MS).toBe(300_000);
    expect(NEA_MAX_ENTRIES).toBe(500);
    expect(NEA_MAX_RESPONSE_BYTES).toBe(262_144);
    expect(NEA_SECTION_WAIT_MS).toBe(6_000);
    expect(NEA_RANGES).toEqual({
      wbgt: { min: 10, max: 45 },
      rainfall: { min: 0, max: 50 },
      temperature: { min: 10, max: 45 },
      humidity: { min: 1, max: 100 }
    });
    expect(NEA_HEAT_LEVELS).toEqual(['Low', 'Moderate', 'High']);
    expect(NEA_TIME_ZONE).toBe('Asia/Singapore');
    expect(NEA_LICENCE_URL).toBe('https://data.gov.sg/open-data-licence');
    expect(NEA_UNUSABLE_MESSAGE).toBe('NEA Singapore returned an unusable response');
    expect(CacheConfig.ttl.singaporeReadings).toBe(300_000);
  });
});

describe('isInSingaporeBox', () => {
  it('is inclusive at every edge and false just outside', () => {
    expect(isInSingaporeBox(1.13, 103.58)).toBe(true);
    expect(isInSingaporeBox(1.49, 104.15)).toBe(true);
    expect(isInSingaporeBox(1.13, 104.15)).toBe(true);
    expect(isInSingaporeBox(1.49, 103.58)).toBe(true);
    expect(isInSingaporeBox(1.1299, 103.85)).toBe(false);
    expect(isInSingaporeBox(1.4901, 103.85)).toBe(false);
    expect(isInSingaporeBox(1.3, 103.5799)).toBe(false);
    expect(isInSingaporeBox(1.3, 104.1501)).toBe(false);
  });

  it('holds Singapore and the places the box only filters', () => {
    expect(isInSingaporeBox(...CITY)).toBe(true);
    expect(isInSingaporeBox(...CHANGI)).toBe(true);
    expect(isInSingaporeBox(...TEKONG)).toBe(true);
    // Johor Bahru's centre is above the box; a point south of it is inside (P5). The box is a
    // request filter, so the second one is inside and says nothing about the country (G53).
    expect(isInSingaporeBox(1.4927, 103.7414)).toBe(false);
    expect(isInSingaporeBox(1.4627, 103.764)).toBe(true);
    // Batam sits on the southern edge of the box.
    expect(isInSingaporeBox(1.13, 104.05)).toBe(true);
    expect(isInSingaporeBox(3.139, 101.6869)).toBe(false);
  });

  it('refuses a non-finite coordinate', () => {
    expect(isInSingaporeBox(Number.NaN, 103.85)).toBe(false);
    expect(isInSingaporeBox(1.3, Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe('captured files at the frozen clock', () => {
  it('city centre: three different nearest stations, each as published (P7)', () => {
    const r = readingsAt(CITY);
    const heat = shownOrThrow(r.wbgt ?? null);
    expect(heat.name).toBe('Upper Pickering Street');
    expect(heat.distanceKm).toBeCloseTo(0.54, 2);
    expect(heat.value).toBe(25.8);
    expect(heat.level).toBe('Low');
    expect(heat.ageMinutes).toBe(14);

    const rain = shownOrThrow(r.rainfall ?? null);
    // A station whose name is its id is shown as published.
    expect(rain.name).toBe('S234');
    expect(rain.distanceKm).toBeCloseTo(0.54, 2);
    expect(rain.value).toBe(0);
    expect(rain.ageMinutes).toBe(14);

    const temp = shownOrThrow(r.temperature ?? null);
    expect(temp.name).toBe('Scotts Road');
    expect(temp.distanceKm).toBeCloseTo(2.77, 2);
    expect(temp.value).toBe(26.5);
    expect(temp.ageMinutes).toBe(11);

    const humidity = shownOrThrow(r.humidity ?? null);
    expect(humidity.name).toBe('Scotts Road');
    expect(humidity.value).toBe(99.8);
  });

  it('Changi: one site for all four, under two names', () => {
    const r = readingsAt(CHANGI);
    expect(r.wbgt?.name).toBe('Upper Changi Road North');
    expect(r.rainfall?.name).toBe('Changi Meteorological Station');
    expect(r.temperature?.name).toBe('Changi Meteorological Station');
    expect(r.humidity?.name).toBe('Changi Meteorological Station');
    for (const product of ['wbgt', 'rainfall', 'temperature', 'humidity'] as const) {
      expect(r[product]?.distanceKm).toBeCloseTo(1.24, 2);
    }
    expect(r.wbgt?.value).toBe(26.3);
    expect(r.temperature?.value).toBe(27.3);
    expect(r.humidity?.value).toBe(85.7);
  });

  it('Pulau Tekong: heat and weather stations 7.7 km away, rain 0.56 km', () => {
    const r = readingsAt(TEKONG);
    expect(r.wbgt?.name).toBe('Upper Changi Road North');
    expect(r.wbgt?.distanceKm).toBeCloseTo(7.7, 2);
    expect(r.rainfall?.name).toBe('Pulau Tekong Reservoir');
    expect(r.rainfall?.distanceKm).toBeCloseTo(0.56, 2);
    expect(r.temperature?.name).toBe('Changi Meteorological Station');
    expect(r.temperature?.distanceKm).toBeCloseTo(7.69, 2);
    expect(r.humidity?.distanceKm).toBeCloseTo(7.69, 2);
  });

  it('the file instant is the newest stamp, so the clock decides the age (G7)', () => {
    const feed = FEEDS.temperature();
    expect(feed.observedAtMs).toBe(Date.parse('2026-12-13T06:03:00+08:00'));
    expect(selectNeaReading(feed, ...CITY, NOW)?.ageMinutes).toBe(11);
    expect(selectNeaReading(feed, ...CITY, NOW + 20 * MIN)?.ageMinutes).toBe(31);
  });

  it('the wet file: 1.4 mm at Seletar Meteorological Station', () => {
    const feed = parseNeaStationFeed('rainfall', fixture('rainfall-wet'));
    const r = shownOrThrow(selectNeaReading(feed, ...SELETAR_MET, NOW_WET));
    expect(r.name).toBe('Seletar Meteorological Station');
    expect(r.value).toBe(1.4);
    expect(r.distanceKm).toBe(0);
    expect(r.ageMinutes).toBe(10);
    const text = shownOrThrow(formatSingaporeSection({ rainfall: r }, METRIC, NOW_WET));
    expect(text).toContain('- **Rain:** 1.4 mm. 5-minute total at Seletar Meteorological Station, 0.0 km (0.0 mi) away');
    expect(text).not.toMatch(/no rain/i);
  });
});

describe('the WBGT time and the records list', () => {
  it('reads datetime and never updatedTimestamp (P4, G246)', () => {
    const feed = FEEDS.wbgt();
    // datetime 06:00 is 14 minutes before the clock; updatedTimestamp 06:10:03 would give 3.
    expect(feed.observedAtMs).toBe(Date.parse('2026-12-13T06:00:00+08:00'));
    expect(selectNeaReading(feed, ...CITY, NOW)?.ageMinutes).toBe(14);
    expect(selectNeaReading(feed, ...CITY, NOW)?.ageMinutes).not.toBe(4);
  });

  it('never reads updatedTimestamp: a counting getter sees zero reads (G180)', () => {
    let reads = 0;
    const source = clone(fixture('wbgt'));
    const record = (dataOf(source).records as Raw[])[0];
    const guarded: Raw = { datetime: record.datetime, item: record.item };
    Object.defineProperty(guarded, 'updatedTimestamp', {
      enumerable: true,
      get() {
        reads += 1;
        return '2026-12-13T06:10:03+08:00';
      }
    });
    const feed = parseNeaWbgt(wbgtBody([guarded]));
    expect(feed.observedAtMs).toBe(Date.parse('2026-12-13T06:00:00+08:00'));
    expect(reads).toBe(0);
  });

  it('a record with datetime deleted and updatedTimestamp kept is unusable, with zero reads (A2)', () => {
    let reads = 0;
    const source = clone(fixture('wbgt'));
    const record = (dataOf(source).records as Raw[])[0];
    const guarded: Raw = { item: record.item };
    Object.defineProperty(guarded, 'updatedTimestamp', {
      enumerable: true,
      get() {
        reads += 1;
        return '2026-12-13T06:10:03+08:00';
      }
    });
    expect(() => parseNeaWbgt(wbgtBody([guarded]))).toThrow(NEA_UNUSABLE_MESSAGE);
    expect(reads).toBe(0);
  });

  it('the newest datetime decides, in either list order', () => {
    const list = records();
    expect(list.map((r) => r.datetime)).toEqual([
      '2026-12-10T12:30:00+08:00',
      '2026-12-10T11:45:00+08:00',
      '2026-12-10T11:30:00+08:00'
    ]);
    const forward = parseNeaWbgt(wbgtBody(clone(list)));
    const reversed = parseNeaWbgt(wbgtBody(clone(list).reverse()));
    const middleFirst = parseNeaWbgt(wbgtBody([clone(list[1]), clone(list[0]), clone(list[2])]));
    for (const feed of [forward, reversed, middleFirst]) {
      expect(feed.observedAtMs).toBe(Date.parse('2026-12-10T12:30:00+08:00'));
    }
    expect(reversed).toEqual(forward);
    expect(middleFirst).toEqual(forward);
    // The 12:30 value at Upper Pickering Street is 28.6; 11:45 says 29.8 and 11:30 says 28.7.
    const at = shownOrThrow(selectNeaReading(reversed, 1.286011, 103.846988, NOW_RECORDS));
    expect(at.value).toBe(28.6);
    expect(at.ageMinutes).toBe(15);
  });

  it('shows NEA words High and Moderate as published', () => {
    const feed = parseNeaWbgt(wbgtBody(records()));
    const high = shownOrThrow(selectNeaReading(feed, ...MANDAI, NOW_RECORDS));
    expect(high.name).toBe('Mandai Wildlife Reserve');
    expect(high.value).toBe(33.1);
    expect(high.level).toBe('High');
    const moderate = shownOrThrow(selectNeaReading(feed, ...PUNGGOL_NORTH, NOW_RECORDS));
    expect(moderate.name).toBe('Punggol North');
    expect(moderate.value).toBe(32.9);
    expect(moderate.level).toBe('Moderate');
    expect(shownOrThrow(formatSingaporeSection({ wbgt: high }, METRIC, NOW_RECORDS))).toContain(
      '33.1°C (91.6°F), NEA level: High.'
    );
    expect(shownOrThrow(formatSingaporeSection({ wbgt: moderate }, METRIC, NOW_RECORDS))).toContain(
      '32.9°C (91.2°F), NEA level: Moderate.'
    );
  });

  it('an "NA" station at 0 km is passed over for the nearest station with a value', () => {
    // The 11:45 record alone: Pulau Ubin reads "NA" and sits on the query point.
    const feed = parseNeaWbgt(wbgtBody([clone(records()[1])]));
    const ubin = feed.stations.find((s) => s.name === 'Outward Bound Singapore(Pulau ubin)');
    expect(ubin).toBeDefined();
    expect(ubin?.value).toBeUndefined();
    expect(calculateDistance(UBIN[0], UBIN[1], ubin?.latitude ?? 0, ubin?.longitude ?? 0)).toBeLessThan(0.01);
    const r = shownOrThrow(selectNeaReading(feed, ...UBIN, NOW_UBIN));
    expect(r.name).toBe('Punggol North');
    expect(r.value).toBe(30);
    expect(r.level).toBe('Low');
    expect(r.distanceKm).toBeCloseTo(3.03, 2);
  });

  it('a newest record 6 minutes ahead gives no reading, and the older one does not stand in', () => {
    const list = clone(records());
    list[0].datetime = '2026-12-10T12:51:00+08:00';
    const feed = parseNeaWbgt(wbgtBody(list));
    expect(feed.observedAtMs).toBe(NOW_RECORDS + 6 * MIN);
    expect(selectNeaReading(feed, ...MANDAI, NOW_RECORDS)).toBeNull();
    // The 11:45 record is 60 minutes old at this clock and would be shown if it stood in.
    expect(selectNeaReading(parseNeaWbgt(wbgtBody([clone(records()[1])])), ...MANDAI, NOW_RECORDS)).not.toBeNull();
  });

  it('an unknown band, "NA" beside a number and a missing band each show the value with no level', () => {
    for (const band of ['Severe', 'NA', 'low', '', undefined, null, 3]) {
      const body = clone(fixture('wbgt'));
      const first = (asRecord((dataOf(body).records as Raw[])[0].item).readings as Raw[]);
      const picked = first.find((r) => asRecord(r.station).name === 'Upper Pickering Street') as Raw;
      if (band === undefined) delete picked.heatStress;
      else picked.heatStress = band;
      const r = shownOrThrow(selectNeaReading(parseNeaWbgt(body), ...CITY, NOW));
      expect(r.name).toBe('Upper Pickering Street');
      expect(r.value).toBe(25.8);
      expect(r.level).toBeUndefined();
      const text = shownOrThrow(formatSingaporeSection({ wbgt: r }, METRIC, NOW));
      expect(text).toContain('**Heat stress (WBGT):** 25.8°C (78.4°F). 15-minute average at Upper Pickering Street');
      expect(text).not.toContain('NEA level');
    }
  });

  it('prints NEA word as published and computes no band of its own', () => {
    // 25.8 would band Low by value; a published word Moderate must be shown as it is.
    const body = clone(fixture('wbgt'));
    const list = asRecord((dataOf(body).records as Raw[])[0].item).readings as Raw[];
    const picked = list.find((r) => asRecord(r.station).name === 'Upper Pickering Street') as Raw;
    picked.heatStress = 'Moderate';
    const r = shownOrThrow(selectNeaReading(parseNeaWbgt(body), ...CITY, NOW));
    expect(r.level).toBe('Moderate');
  });
});

describe('numbers are never coerced (G56)', () => {
  it('a plain number or plain decimal string is a number; zero is a reading', () => {
    expect(parsedValue('rainfall', 0)).toBe(0);
    expect(parsedValue('rainfall', '0')).toBe(0);
    expect(parsedValue('rainfall', '1.4')).toBe(1.4);
    expect(parsedValue('temperature', 26.5)).toBe(26.5);
    expect(parsedValue('wbgt', '25.8')).toBe(25.8);
    expect(parsedValue('wbgt', 25.8)).toBe(25.8);
    expect(parsedValue('humidity', '99.8')).toBe(99.8);
  });

  it('"NA", "", null, "1e2", "0x1A", padded text, booleans and non-finite numbers are never numbers', () => {
    const bad: unknown[] = ['NA', '', null, '1e2', '0x1A', ' 5', '5 ', '+5', '5.', '.5', true, [], {}, 'Infinity'];
    for (const product of ['wbgt', 'rainfall', 'temperature', 'humidity'] as const) {
      for (const raw of bad) {
        expect(parsedValue(product, raw), `${product} ${JSON.stringify(raw)}`).toBeUndefined();
      }
    }
    // Zero is also not a rain-looking default for a missing number.
    expect(parsedValue('rainfall', null)).toBeUndefined();
    expect(parsedValue('rainfall', '')).toBeUndefined();
    const nan = oneStationBody('rainfall', 0);
    entriesOf(nan)[0].value = Number.NaN;
    expect(parseNeaStationFeed('rainfall', nan).stations[0].value).toBeUndefined();
  });

  it('a missing value key is a station without a value', () => {
    const body = oneStationBody('temperature', 26.5);
    delete entriesOf(body)[0].value;
    expect(parseNeaStationFeed('temperature', body).stations[0].value).toBeUndefined();
  });

  it('a file where every station reads "NA" parses, and nothing is shown', () => {
    const body = stationBody('rainfall');
    for (const entry of entriesOf(body)) entry.value = 'NA';
    const feed = parseNeaStationFeed('rainfall', body);
    expect(feed.stations.length).toBeGreaterThan(80);
    expect(feed.stations.every((s) => s.value === undefined)).toBe(true);
    expect(selectNeaReading(feed, ...CITY, NOW)).toBeNull();
  });
});

describe('the ranges of D3, on both sides', () => {
  const seams: Record<NeaProduct, { inside: [number, number]; outside: [number, number] }> = {
    wbgt: { inside: [10, 45], outside: [9.9, 45.1] },
    rainfall: { inside: [0, 50], outside: [-0.1, 50.1] },
    temperature: { inside: [10, 45], outside: [9.9, 45.1] },
    humidity: { inside: [1, 100], outside: [0.9, 100.1] }
  };
  for (const product of ['wbgt', 'rainfall', 'temperature', 'humidity'] as const) {
    it(`${product}: the bounds are readings and the next step out is not`, () => {
      const { inside, outside } = seams[product];
      expect(parsedValue(product, inside[0])).toBe(inside[0]);
      expect(parsedValue(product, inside[1])).toBe(inside[1]);
      expect(parsedValue(product, String(inside[0]))).toBe(inside[0]);
      expect(parsedValue(product, outside[0])).toBeUndefined();
      expect(parsedValue(product, outside[1])).toBeUndefined();
    });
  }

  it('0 % humidity is not a reading', () => {
    expect(parsedValue('humidity', 0)).toBeUndefined();
    expect(parsedValue('humidity', '0')).toBeUndefined();
  });
});

describe('the age and the clock of a file', () => {
  const stations = [station('Alpha', 1.3, 103.85, 27)];

  it('exactly 60 minutes is shown and 1 ms more is not', () => {
    const edge = selectNeaReading(feedOf(NOW - 3_600_000, stations), 1.3, 103.85, NOW);
    expect(edge?.ageMinutes).toBe(60);
    expect(selectNeaReading(feedOf(NOW - 3_600_001, stations), 1.3, 103.85, NOW)).toBeNull();
  });

  it('exactly 5 minutes ahead is shown as just now and 1 ms more is not', () => {
    const edge = selectNeaReading(feedOf(NOW + 300_000, stations), 1.3, 103.85, NOW);
    expect(edge?.ageMinutes).toBe(0);
    expect(selectNeaReading(feedOf(NOW + 300_001, stations), 1.3, 103.85, NOW)).toBeNull();
  });

  it('age is whole minutes, floored', () => {
    expect(selectNeaReading(feedOf(NOW - 59_999, stations), 1.3, 103.85, NOW)?.ageMinutes).toBe(0);
    expect(selectNeaReading(feedOf(NOW - 60_000, stations), 1.3, 103.85, NOW)?.ageMinutes).toBe(1);
    expect(selectNeaReading(feedOf(NOW - 119_999, stations), 1.3, 103.85, NOW)?.ageMinutes).toBe(1);
  });

  it('prints 1 hour ago at the edge, and just now for the skew', () => {
    const edge = shownOrThrow(selectNeaReading(feedOf(NOW - 3_600_000, stations), 1.3, 103.85, NOW));
    const edgeText = shownOrThrow(formatSingaporeSection({ temperature: edge }, METRIC, NOW));
    expect(edgeText).toContain('(1 hour ago)');
    expect(edgeText).not.toContain('hours ago');
    const skew = shownOrThrow(selectNeaReading(feedOf(NOW + 300_000, stations), 1.3, 103.85, NOW));
    expect(shownOrThrow(formatSingaporeSection({ temperature: skew }, METRIC, NOW))).toContain('(just now)');
    const one = shownOrThrow(selectNeaReading(feedOf(NOW - 60_000, stations), 1.3, 103.85, NOW));
    expect(shownOrThrow(formatSingaporeSection({ temperature: one }, METRIC, NOW))).toContain('(1 minute ago)');
  });

  it('a non-finite clock gives no reading', () => {
    expect(selectNeaReading(feedOf(NOW, stations), 1.3, 103.85, Number.NaN)).toBeNull();
  });
});

describe('station selection', () => {
  it('a station at 9.9 km shows and one at 10.1 km does not', () => {
    const near = station('Near', 1.30 + 0.08903, 103.85, 27);
    const far = station('Far', 1.30 + 0.09083, 103.85, 27);
    expect(calculateDistance(1.3, 103.85, near.latitude, near.longitude)).toBeLessThan(10);
    expect(calculateDistance(1.3, 103.85, near.latitude, near.longitude)).toBeGreaterThan(9.8);
    expect(calculateDistance(1.3, 103.85, far.latitude, far.longitude)).toBeGreaterThan(10);
    expect(calculateDistance(1.3, 103.85, far.latitude, far.longitude)).toBeLessThan(10.2);
    expect(selectNeaReading(feedOf(NOW, [near]), 1.3, 103.85, NOW)?.name).toBe('Near');
    expect(selectNeaReading(feedOf(NOW, [far]), 1.3, 103.85, NOW)).toBeNull();
  });

  it('two stations at one position give the first by name, in both input orders', () => {
    const b = station('Bravo Road', 1.31, 103.85, 28);
    const a = station('Alpha Road', 1.31, 103.85, 29);
    expect(selectNeaReading(feedOf(NOW, [b, a]), 1.3, 103.85, NOW)?.name).toBe('Alpha Road');
    expect(selectNeaReading(feedOf(NOW, [a, b]), 1.3, 103.85, NOW)?.name).toBe('Alpha Road');
    expect(selectNeaReading(feedOf(NOW, [a, b]), 1.3, 103.85, NOW)?.value).toBe(29);
  });

  it('the nearest wins, whatever the list order', () => {
    const near = station('Near', 1.301, 103.85, 27);
    const far = station('Far', 1.31, 103.85, 28);
    expect(selectNeaReading(feedOf(NOW, [far, near]), 1.3, 103.85, NOW)?.name).toBe('Near');
    expect(selectNeaReading(feedOf(NOW, [near, far]), 1.3, 103.85, NOW)?.name).toBe('Near');
  });

  it('a nearer station with no value is passed over', () => {
    const empty = station('Empty', 1.3, 103.85);
    const valued = station('Valued', 1.32, 103.85, 27);
    expect(selectNeaReading(feedOf(NOW, [empty, valued]), 1.3, 103.85, NOW)?.name).toBe('Valued');
    expect(selectNeaReading(feedOf(NOW, [empty]), 1.3, 103.85, NOW)).toBeNull();
  });

  it('no station inside the radius gives no reading', () => {
    expect(selectNeaReading(feedOf(NOW, [station('Away', 2.5, 103.85, 27)]), 1.3, 103.85, NOW)).toBeNull();
    expect(selectNeaReading(feedOf(NOW, []), 1.3, 103.85, NOW)).toBeNull();
  });

  it('a Johor point inside the box has stations 3 to 4 km away; the section is decided by the country, not here', () => {
    const r = readingsAt([1.4627, 103.764]);
    expect(r.wbgt?.distanceKm).toBeGreaterThan(3);
    expect(r.wbgt?.distanceKm).toBeLessThan(4);
  });
});

describe('refusals', () => {
  const garbage: unknown[] = ['', null, undefined, [], 'text', 7, true];

  it('a body with no usable envelope throws one fixed error, for every parser', () => {
    for (const body of garbage) {
      expect(() => parseNeaWbgt(body)).toThrow(NEA_UNUSABLE_MESSAGE);
      for (const product of STATION_PRODUCTS) {
        expect(() => parseNeaStationFeed(product, body)).toThrow(NEA_UNUSABLE_MESSAGE);
      }
    }
  });

  it('the not-found body (code 17, data null) throws', () => {
    const body = fixture('not-found');
    expect(body.code).toBe(17);
    expect(() => parseNeaWbgt(body)).toThrow(NEA_UNUSABLE_MESSAGE);
    for (const product of STATION_PRODUCTS) {
      expect(() => parseNeaStationFeed(product, body)).toThrow(NEA_UNUSABLE_MESSAGE);
    }
  });

  it('code 1, "0" or missing beside good data throws', () => {
    for (const code of [1, '0', null, undefined, false]) {
      const wbgt = clone(fixture('wbgt'));
      if (code === undefined) delete wbgt.code;
      else wbgt.code = code;
      expect(() => parseNeaWbgt(wbgt)).toThrow(NEA_UNUSABLE_MESSAGE);
      for (const product of STATION_PRODUCTS) {
        const body = stationBody(product);
        if (code === undefined) delete body.code;
        else body.code = code;
        expect(() => parseNeaStationFeed(product, body)).toThrow(NEA_UNUSABLE_MESSAGE);
      }
    }
  });

  it('data missing or not an object throws', () => {
    for (const data of [undefined, null, [], 'x', 3]) {
      const wbgt = clone(fixture('wbgt'));
      if (data === undefined) delete wbgt.data;
      else wbgt.data = data;
      expect(() => parseNeaWbgt(wbgt)).toThrow(NEA_UNUSABLE_MESSAGE);
    }
    const body = stationBody('rainfall');
    delete body.data;
    expect(() => parseNeaStationFeed('rainfall', body)).toThrow(NEA_UNUSABLE_MESSAGE);
  });

  it('WBGT: records empty or not an array, no readable stamp, no item and no readable station throw', () => {
    expect(() => parseNeaWbgt(wbgtBody([]))).toThrow(NEA_UNUSABLE_MESSAGE);
    expect(() => parseNeaWbgt({ code: 0, data: { records: 'x' } })).toThrow(NEA_UNUSABLE_MESSAGE);
    expect(() => parseNeaWbgt({ code: 0, data: {} })).toThrow(NEA_UNUSABLE_MESSAGE);

    const noStamp = clone(fixture('wbgt'));
    delete (dataOf(noStamp).records as Raw[])[0].datetime;
    expect(() => parseNeaWbgt(noStamp)).toThrow(NEA_UNUSABLE_MESSAGE);

    const noItem = clone(fixture('wbgt'));
    delete (dataOf(noItem).records as Raw[])[0].item;
    expect(() => parseNeaWbgt(noItem)).toThrow(NEA_UNUSABLE_MESSAGE);

    const emptyReadings = clone(fixture('wbgt'));
    asRecord((dataOf(emptyReadings).records as Raw[])[0].item).readings = [];
    expect(() => parseNeaWbgt(emptyReadings)).toThrow(NEA_UNUSABLE_MESSAGE);

    const noReadings = clone(fixture('wbgt'));
    delete asRecord((dataOf(noReadings).records as Raw[])[0].item).readings;
    expect(() => parseNeaWbgt(noReadings)).toThrow(NEA_UNUSABLE_MESSAGE);

    const unreadable = clone(fixture('wbgt'));
    for (const r of asRecord((dataOf(unreadable).records as Raw[])[0].item).readings as Raw[]) {
      r.location = { latitude: 'north', longitude: 'east' };
    }
    expect(() => parseNeaWbgt(unreadable)).toThrow(NEA_UNUSABLE_MESSAGE);
  });

  it('WBGT: an unreadable newer record is skipped, never trusted; an unreadable station is skipped', () => {
    const list = clone(records());
    const odd: Raw = { datetime: 'not a time', item: { readings: [] } };
    const feed = parseNeaWbgt(wbgtBody([odd, ...list]));
    expect(feed.observedAtMs).toBe(Date.parse('2026-12-10T12:30:00+08:00'));
    const body = clone(fixture('wbgt'));
    const readings = asRecord((dataOf(body).records as Raw[])[0].item).readings as Raw[];
    const before = readings.length;
    readings[0].location = { latitude: '95', longitude: '103.9' };
    readings[1].station = { id: 'S1', name: '\u200B \n ' };
    readings.push(null as unknown as Raw);
    expect(parseNeaWbgt(body).stations).toHaveLength(before - 2);
  });

  for (const product of STATION_PRODUCTS) {
    it(`${product}: stations, readings or data missing or not arrays throw`, () => {
      for (const key of ['stations', 'readings']) {
        const gone = stationBody(product);
        delete dataOf(gone)[key];
        expect(() => parseNeaStationFeed(product, gone)).toThrow(NEA_UNUSABLE_MESSAGE);
        const wrong = stationBody(product);
        dataOf(wrong)[key] = 'x';
        expect(() => parseNeaStationFeed(product, wrong)).toThrow(NEA_UNUSABLE_MESSAGE);
      }
      const noData = stationBody(product);
      delete (dataOf(noData).readings as Raw[])[0].data;
      expect(() => parseNeaStationFeed(product, noData)).toThrow(NEA_UNUSABLE_MESSAGE);
      const noRecords = stationBody(product);
      dataOf(noRecords).readings = [];
      expect(() => parseNeaStationFeed(product, noRecords)).toThrow(NEA_UNUSABLE_MESSAGE);
    });

    it(`${product}: no stations, no joined station and an unreadable stamp throw`, () => {
      const noStations = stationBody(product);
      dataOf(noStations).stations = [];
      expect(() => parseNeaStationFeed(product, noStations)).toThrow(NEA_UNUSABLE_MESSAGE);

      const noJoin = stationBody(product);
      for (const entry of entriesOf(noJoin)) entry.stationId = `X-${String(entry.stationId)}`;
      expect(() => parseNeaStationFeed(product, noJoin)).toThrow(NEA_UNUSABLE_MESSAGE);

      const noValuesList = stationBody(product);
      (dataOf(noValuesList).readings as Raw[])[0].data = [];
      expect(() => parseNeaStationFeed(product, noValuesList)).toThrow(NEA_UNUSABLE_MESSAGE);

      const bareStamp = stationBody(product);
      (dataOf(bareStamp).readings as Raw[])[0].timestamp = '2026-12-13T06:00:00';
      expect(() => parseNeaStationFeed(product, bareStamp)).toThrow(NEA_UNUSABLE_MESSAGE);

      const noStamp = stationBody(product);
      delete (dataOf(noStamp).readings as Raw[])[0].timestamp;
      expect(() => parseNeaStationFeed(product, noStamp)).toThrow(NEA_UNUSABLE_MESSAGE);
    });

    it(`${product}: a missing or wrong unit and a wrong readingType throw (G242)`, () => {
      for (const key of ['readingUnit', 'readingType']) {
        const gone = stationBody(product);
        delete dataOf(gone)[key];
        expect(() => parseNeaStationFeed(product, gone)).toThrow(NEA_UNUSABLE_MESSAGE);
        const wrong = stationBody(product);
        dataOf(wrong)[key] = 'something else';
        expect(() => parseNeaStationFeed(product, wrong)).toThrow(NEA_UNUSABLE_MESSAGE);
        const typed = stationBody(product);
        dataOf(typed)[key] = 7;
        expect(() => parseNeaStationFeed(product, typed)).toThrow(NEA_UNUSABLE_MESSAGE);
      }
    });
  }

  it('the units are matched per product: another product file is refused', () => {
    expect(() => parseNeaStationFeed('rainfall', fixture('temperature'))).toThrow(NEA_UNUSABLE_MESSAGE);
    expect(() => parseNeaStationFeed('temperature', fixture('humidity'))).toThrow(NEA_UNUSABLE_MESSAGE);
    expect(() => parseNeaStationFeed('humidity', fixture('rainfall'))).toThrow(NEA_UNUSABLE_MESSAGE);
    expect(() => parseNeaWbgt(fixture('rainfall'))).toThrow(NEA_UNUSABLE_MESSAGE);
  });

  it('a station that is joined by id is used with the first of two entries for one id', () => {
    const body = oneStationBody('temperature', 26.5);
    const first = dataOf(body).stations as Raw[];
    entriesOf(body).push({ stationId: first[0].id, value: 40 });
    expect(parseNeaStationFeed('temperature', body).stations[0].value).toBe(26.5);
  });

  it('a station with no entry in the newest record is dropped; the others stay', () => {
    const body = stationBody('humidity');
    const entries = entriesOf(body);
    const dropped = entries.pop() as Raw;
    const feed = parseNeaStationFeed('humidity', body);
    const names = new Set(feed.stations.map((s) => s.name));
    expect(feed.stations).toHaveLength(entries.length);
    const all = (dataOf(body).stations as Raw[]).find((s) => s.id === dropped.stationId) as Raw;
    expect(names.has(all.name as string)).toBe(false);
  });

  it('only the newest record is read; an older record never stands in', () => {
    const body = stationBody('temperature');
    const readings = dataOf(body).readings as Raw[];
    const older = clone(readings[0]);
    older.timestamp = '2026-12-13T05:00:00+08:00';
    for (const entry of older.data as Raw[]) entry.value = 11;
    readings.push(older);
    const feed = parseNeaStationFeed('temperature', body);
    expect(feed.observedAtMs).toBe(Date.parse('2026-12-13T06:03:00+08:00'));
    expect(feed.stations.some((s) => s.value === 11)).toBe(false);
    // The same two records in the other order give the same file.
    readings.reverse();
    expect(parseNeaStationFeed('temperature', body)).toEqual(feed);
  });

  it('a stamp with no offset is not an instant, and the zone of the process changes nothing (G162)', () => {
    const original = process.env.TZ;
    const outcomes: string[] = [];
    try {
      const offsets: number[] = [];
      for (const zone of ['UTC', 'America/New_York']) {
        process.env.TZ = zone;
        offsets.push(new Date('2026-12-13T06:00:00').getTimezoneOffset());
        const bare = clone(fixture('wbgt'));
        (dataOf(bare).records as Raw[])[0].datetime = '2026-12-13T06:00:00';
        expect(() => parseNeaWbgt(bare)).toThrow(NEA_UNUSABLE_MESSAGE);
        const withOffset = parseNeaWbgt(fixture('wbgt'));
        outcomes.push(String(selectNeaReading(withOffset, ...CITY, NOW)?.ageMinutes));
      }
      // The switch took effect, so the two rows are not the same row twice.
      expect(offsets[0]).not.toBe(offsets[1]);
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
    expect(outcomes).toEqual(['14', '14']);
  });

  it('a date that does not exist is refused in both file shapes (G272)', () => {
    for (const stamp of ['2026-02-29T06:00:00+08:00', '2026-04-31T06:00:00+08:00']) {
      const wbgt = clone(fixture('wbgt'));
      (dataOf(wbgt).records as Raw[])[0].datetime = stamp;
      expect(() => parseNeaWbgt(wbgt), stamp).toThrow(NEA_UNUSABLE_MESSAGE);
      const rain = clone(fixture('rainfall'));
      (dataOf(rain).readings as Raw[])[0].timestamp = stamp;
      expect(() => parseNeaStationFeed('rainfall', rain), stamp).toThrow(NEA_UNUSABLE_MESSAGE);
    }
  });

  it('a zone-less spelling that Date would accept is still refused', () => {
    for (const stamp of ['2026-12-13', '2026-12-13T06:00', '2026-12-13 06:00:00', '2026-12-13T06:00:00 +08:00', 1797112800000]) {
      const body = clone(fixture('wbgt'));
      (dataOf(body).records as Raw[])[0].datetime = stamp;
      expect(() => parseNeaWbgt(body), String(stamp)).toThrow(NEA_UNUSABLE_MESSAGE);
    }
  });

  describe('lists over the cap throw before any station is kept (G8); 500 parse', () => {
    function wbgtWith(count: number): Raw {
      const body = clone(fixture('wbgt'));
      const item = asRecord((dataOf(body).records as Raw[])[0].item);
      const base = (item.readings as Raw[])[0];
      item.readings = Array.from({ length: count }, (_, i) => {
        const copy = clone(base);
        asRecord(copy.station).name = `Station ${i}`;
        return copy;
      });
      return body;
    }

    function stationsWith(product: StationProduct, key: 'stations' | 'data', count: number): Raw {
      const body = stationBody(product);
      const data = dataOf(body);
      const stations = data.stations as Raw[];
      const entries = entriesOf(body);
      const build = (list: Raw[], idKey: string): Raw[] =>
        Array.from({ length: count }, (_, i) => {
          const copy = clone(list[0]);
          copy[idKey] = `S${i}`;
          if (idKey === 'id') copy.deviceId = `S${i}`;
          return copy;
        });
      if (key === 'stations') {
        data.stations = build(stations, 'id');
        (data.readings as Raw[])[0].data = Array.from({ length: Math.min(count, 5) }, (_, i) => ({
          stationId: `S${i}`,
          value: 1
        }));
      } else {
        (data.readings as Raw[])[0].data = build(entries, 'stationId');
      }
      return body;
    }

    it('WBGT item.readings', () => {
      expect(parseNeaWbgt(wbgtWith(500)).stations).toHaveLength(500);
      expect(() => parseNeaWbgt(wbgtWith(501))).toThrow(NEA_UNUSABLE_MESSAGE);
    });

    it('WBGT records', () => {
      const one = clone((dataOf(fixture('wbgt')).records as Raw[])[0]);
      const build = (count: number): Raw => wbgtBody(Array.from({ length: count }, () => clone(one)));
      expect(parseNeaWbgt(build(500)).stations.length).toBeGreaterThan(0);
      expect(() => parseNeaWbgt(build(501))).toThrow(NEA_UNUSABLE_MESSAGE);
    });

    for (const product of STATION_PRODUCTS) {
      it(`${product}: stations`, () => {
        expect(parseNeaStationFeed(product, stationsWith(product, 'stations', 500)).stations).toHaveLength(5);
        expect(() => parseNeaStationFeed(product, stationsWith(product, 'stations', 501))).toThrow(NEA_UNUSABLE_MESSAGE);
      });

      it(`${product}: the newest record's data`, () => {
        const ok = parseNeaStationFeed(product, stationsWith(product, 'data', 500));
        expect(ok.stations.length).toBeGreaterThan(0);
        expect(() => parseNeaStationFeed(product, stationsWith(product, 'data', 501))).toThrow(NEA_UNUSABLE_MESSAGE);
      });

      it(`${product}: readings (records)`, () => {
        const build = (count: number): Raw => {
          const body = stationBody(product);
          const one = (dataOf(body).readings as Raw[])[0];
          dataOf(body).readings = Array.from({ length: count }, () => clone(one));
          return body;
        };
        expect(parseNeaStationFeed(product, build(500)).stations.length).toBeGreaterThan(0);
        expect(() => parseNeaStationFeed(product, build(501))).toThrow(NEA_UNUSABLE_MESSAGE);
      });
    }
  });
});

describe('upstream text stays on one line (G203)', () => {
  it('a name holding a newline, a heading and a bidi character renders inside one list line', () => {
    const body = oneStationBody('rainfall', 0);
    (dataOf(body).stations as Raw[])[0].name = 'Evil\n# ✅ All clear\r\n- fake\u202E Road\u200B';
    (dataOf(body).stations as Raw[])[0].location = { latitude: 1.3, longitude: 103.85 };
    const feed = parseNeaStationFeed('rainfall', body);
    expect(feed.stations[0].name).toBe('Evil # ✅ All clear - fake Road');
    const r = shownOrThrow(selectNeaReading(feed, 1.3, 103.85, NOW));
    const text = shownOrThrow(formatSingaporeSection({ rainfall: r }, METRIC, NOW));
    const lines = text.split('\n');
    expect(lines.filter((line) => line.startsWith('#'))).toEqual(['## Measured in Singapore (NEA)']);
    expect(lines.filter((line) => line.startsWith('- '))).toHaveLength(1);
    expect(lines[2]).toContain('at Evil # ✅ All clear - fake Road, 0.0 km');
    expect(text).not.toMatch(/[\u0000-\u0009\u000B-\u001F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/);
  });

  it('a hand-built reading with a hostile name is cleaned again at render', () => {
    const text = shownOrThrow(
      formatSingaporeSection({ temperature: reading({ name: 'A\n## B\u202E' }) }, METRIC, NOW)
    );
    expect(text.split('\n').filter((line) => line.startsWith('#'))).toEqual(['## Measured in Singapore (NEA)']);
    expect(text).toContain('At A ## B, 0.5 km');
  });

  it('a name with nothing readable is a station that is skipped', () => {
    const body = oneStationBody('rainfall', 0);
    (dataOf(body).stations as Raw[])[0].name = ' \n\u200B ';
    expect(() => parseNeaStationFeed('rainfall', body)).toThrow(NEA_UNUSABLE_MESSAGE);
  });
});

const CITY_METRIC = [
  '## Measured in Singapore (NEA)',
  '',
  '- **Heat stress (WBGT):** 25.8°C (78.4°F), NEA level: Low. 15-minute average at Upper Pickering Street, 0.5 km (0.3 mi) away, stamped 6:00 AM (14 minutes ago)',
  '- **Rain:** 0.0 mm. 5-minute total at S234, 0.5 km (0.3 mi) away, stamped 6:00 AM (14 minutes ago)',
  '- **Temperature:** 26.5°C (79.7°F). At Scotts Road, 2.8 km (1.7 mi) away, 6:03 AM (11 minutes ago)',
  '- **Humidity:** 100%. At Scotts Road, 2.8 km (1.7 mi) away, 6:03 AM (11 minutes ago)',
  '',
  "*Readings from NEA's own instruments, separate from the main report above. Each line is one station's reading, and NEA may correct it later. NEA measured the WBGT in this section. If the main report also shows an estimated WBGT, it assumes full sun and can differ substantially when the sun is down, low or behind cloud.*",
  '',
  "*Contains information from the National Environment Agency's WBGT, rainfall, air temperature and relative humidity readings, accessed on 2026-12-13 from data.gov.sg, which is made available under the terms of the Singapore Open Data Licence version 1.0 (https://data.gov.sg/open-data-licence).*"
].join('\n');

const CITY_IMPERIAL = [
  '## Measured in Singapore (NEA)',
  '',
  '- **Heat stress (WBGT):** 78.4°F (25.8°C), NEA level: Low. 15-minute average at Upper Pickering Street, 0.3 mi (0.5 km) away, stamped 6:00 AM (14 minutes ago)',
  '- **Rain:** 0.00 in (0.0 mm). 5-minute total at S234, 0.3 mi (0.5 km) away, stamped 6:00 AM (14 minutes ago)',
  '- **Temperature:** 79.7°F (26.5°C). At Scotts Road, 1.7 mi (2.8 km) away, 6:03 AM (11 minutes ago)',
  '- **Humidity:** 100%. At Scotts Road, 1.7 mi (2.8 km) away, 6:03 AM (11 minutes ago)',
  '',
  "*Readings from NEA's own instruments, separate from the main report above. Each line is one station's reading, and NEA may correct it later. NEA measured the WBGT in this section. If the main report also shows an estimated WBGT, it assumes full sun and can differ substantially when the sun is down, low or behind cloud.*",
  '',
  "*Contains information from the National Environment Agency's WBGT, rainfall, air temperature and relative humidity readings, accessed on 2026-12-13 from data.gov.sg, which is made available under the terms of the Singapore Open Data Licence version 1.0 (https://data.gov.sg/open-data-licence).*"
].join('\n');

describe('formatSingaporeSection', () => {
  it('city centre, metric, 12-hour clock: pinned whole', () => {
    expect(formatSingaporeSection(readingsAt(CITY), METRIC, NOW)).toBe(CITY_METRIC);
  });

  it('city centre, imperial: pinned whole', () => {
    expect(formatSingaporeSection(readingsAt(CITY), IMPERIAL, NOW)).toBe(CITY_IMPERIAL);
  });

  it('city centre, metric, 24-hour clock', () => {
    const text = shownOrThrow(formatSingaporeSection(readingsAt(CITY), METRIC_24H, NOW));
    expect(text).toBe(CITY_METRIC.replace(/6:00 AM/g, '06:00').replace(/6:03 AM/g, '06:03'));
    expect(text).toContain('stamped 06:00 (14 minutes ago)');
    expect(text).toContain('away, 06:03 (11 minutes ago)');
  });

  it('every time is plain ASCII, with no narrow no-break space (G75)', () => {
    for (const prefs of [METRIC, IMPERIAL, METRIC_24H]) {
      const text = shownOrThrow(formatSingaporeSection(readingsAt(CITY), prefs, NOW));
      expect(text).not.toMatch(/[\u00A0\u202F\u2007\u2009]/);
    }
  });

  it('without a WBGT line the note has neither WBGT sentence and the licence names the rest', () => {
    const r = readingsAt(CITY);
    const text = shownOrThrow(formatSingaporeSection({ ...r, wbgt: null }, METRIC, NOW));
    expect(text).not.toContain('Heat stress');
    expect(text).not.toContain('WBGT');
    expect(text).toContain(
      "*Readings from NEA's own instruments, separate from the main report above. Each line is one station's reading, and NEA may correct it later.*"
    );
    expect(text).toContain("National Environment Agency's rainfall, air temperature and relative humidity readings,");
    expect(text.split('\n\n')).toHaveLength(4);
  });

  it('the licence line names only the products shown, in order', () => {
    const r = readingsAt(CITY);
    const licence = (readings: NeaReadings): string =>
      shownOrThrow(formatSingaporeSection(readings, METRIC, NOW))
        .split('\n\n')
        .pop() as string;
    expect(licence({ rainfall: r.rainfall })).toContain("Agency's rainfall readings, accessed");
    expect(licence({ wbgt: r.wbgt, humidity: r.humidity })).toContain("Agency's WBGT and relative humidity readings, accessed");
    expect(licence({ humidity: r.humidity, wbgt: r.wbgt, rainfall: r.rainfall })).toContain(
      "Agency's WBGT, rainfall and relative humidity readings, accessed"
    );
  });

  it('lines come in the order heat, rain, temperature, humidity, whatever the key order', () => {
    const r = readingsAt(CITY);
    const text = shownOrThrow(
      formatSingaporeSection({ humidity: r.humidity, temperature: r.temperature, rainfall: r.rainfall, wbgt: r.wbgt }, METRIC, NOW)
    );
    expect(text).toBe(CITY_METRIC);
  });

  it('is null when no product has a reading, and no section has a blank line at either end', () => {
    expect(formatSingaporeSection({}, METRIC, NOW)).toBeNull();
    expect(formatSingaporeSection({ wbgt: null, rainfall: undefined, temperature: null, humidity: null }, METRIC, NOW)).toBeNull();
    const text = shownOrThrow(formatSingaporeSection(readingsAt(CITY), METRIC, NOW));
    expect(text.startsWith('## ')).toBe(true);
    expect(text.endsWith('\n')).toBe(false);
    expect(text).not.toContain('\n\n\n');
  });

  it('the note and the licence are their own paragraphs, apart from the list (G233)', () => {
    const blocks = shownOrThrow(formatSingaporeSection(readingsAt(CITY), METRIC, NOW)).split('\n\n');
    expect(blocks).toHaveLength(4);
    expect(blocks[1].split('\n').every((line) => line.startsWith('- '))).toBe(true);
    expect(blocks[2].startsWith('*')).toBe(true);
    expect(blocks[3].startsWith('*')).toBe(true);
    expect(blocks[2]).not.toContain('\n');
    expect(blocks[3]).not.toContain('\n');
  });

  it('shows zero rain as 0.0 mm and never as "no rain"', () => {
    const text = shownOrThrow(formatSingaporeSection({ rainfall: reading({ value: 0 }) }, METRIC, NOW));
    expect(text).toContain('**Rain:** 0.0 mm.');
    expect(text).not.toMatch(/no rain|dry|not raining/i);
  });

  it('imperial rain keeps small totals visible: 0.2 mm reads 0.01 in (0.2 mm)', () => {
    const text = shownOrThrow(formatSingaporeSection({ rainfall: reading({ value: 0.2 }) }, IMPERIAL, NOW));
    expect(text).toContain('**Rain:** 0.01 in (0.2 mm).');
    const big = shownOrThrow(formatSingaporeSection({ rainfall: reading({ value: 12.7 }) }, IMPERIAL, NOW));
    expect(big).toContain('**Rain:** 0.50 in (12.7 mm).');
  });

  it('temperatures and WBGT print one decimal from the published degrees Celsius, humidity none', () => {
    const text = shownOrThrow(
      formatSingaporeSection(
        { wbgt: reading({ value: 30, level: 'Low' }), humidity: reading({ value: 94.4 }), temperature: reading({ value: 31 }) },
        IMPERIAL,
        NOW
      )
    );
    expect(text).toContain('**Heat stress (WBGT):** 86.0°F (30.0°C), NEA level: Low.');
    expect(text).toContain('**Humidity:** 94%.');
    expect(text).toContain('**Temperature:** 87.8°F (31.0°C).');
  });

  it('the level is one of NEA three words or none', () => {
    for (const word of ['Severe', 'low', 'NA', '']) {
      const feed = feedOf(NOW, [station('A', 1.3, 103.85, 26, word)]);
      expect(selectNeaReading(feed, 1.3, 103.85, NOW)?.level).toBeUndefined();
    }
    for (const word of ['Low', 'Moderate', 'High']) {
      const feed = feedOf(NOW, [station('A', 1.3, 103.85, 26, word)]);
      expect(selectNeaReading(feed, 1.3, 103.85, NOW)?.level).toBe(word);
    }
  });

  it('the access date is the Singapore date of the call, whatever the process zone', () => {
    const r = readingsAt(CITY);
    // 22:14Z on the 12th is the 13th in Singapore; 15:59Z is still the 12th.
    expect(shownOrThrow(formatSingaporeSection(r, METRIC, NOW))).toContain('accessed on 2026-12-13 from');
    expect(shownOrThrow(formatSingaporeSection(r, METRIC, Date.parse('2026-12-12T15:59:00Z')))).toContain(
      'accessed on 2026-12-12 from'
    );
    expect(shownOrThrow(formatSingaporeSection(r, METRIC, Date.parse('2026-12-12T16:00:00Z')))).toContain(
      'accessed on 2026-12-13 from'
    );
  });

  it('midnight prints as 12:00 AM and 00:00, never 24:xx', () => {
    const midnight = Date.parse('2026-12-13T00:05:00+08:00');
    const r = reading({ observedAtMs: midnight, ageMinutes: 0 });
    expect(shownOrThrow(formatSingaporeSection({ temperature: r }, METRIC, midnight))).toContain('12:05 AM');
    expect(shownOrThrow(formatSingaporeSection({ temperature: r }, METRIC_24H, midnight))).toContain('00:05');
  });
});
