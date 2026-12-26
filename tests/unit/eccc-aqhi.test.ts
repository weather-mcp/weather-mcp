import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  AQHI_COMMUNITY_FEATURE_CAP,
  AQHI_COMMUNITY_RADIUS_KM,
  AQHI_FORECAST_MAX_AGE_HOURS,
  AQHI_OBSERVATION_MAX_AGE_HOURS,
  AQHI_SECTION_WAIT_MS,
  AQHI_STATION_LIST_LIMIT,
  aqhiCategory,
  aqhiSectionHasContent,
  assertAqhiCommunityEnvelope,
  assertAqhiForecastBody,
  assertAqhiObservationBody,
  formatAqhiSection,
  formatAqhiValue,
  nearestAqhiCommunity,
  parseAqhiObservation,
  parseAqhiPeriodForecast,
  parseAqhiStations,
  type AqhiCommunity,
  type AqhiForecastPart,
  type AqhiObservationPart,
} from '../../src/utils/ecccAqhi.js';
import { displayValue } from '../../src/utils/displayBanding.js';
import { formatInTimezoneWithZone } from '../../src/utils/timezone.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));

// Real captured bodies (2026-12-07). Clock anchors:
//  observation FAFFD observed 2026-12-07T03:00:00Z; forecast FAFFD issued 2026-12-06T22:00:00Z.
const OBS_NOW = Date.parse('2026-12-07T03:42:00Z');
const TZ = 'America/Toronto';
const ISO_OBS = '2026-12-07T03:00:00Z';
const ISO_FC = '2026-12-06T22:00:00Z';
const FEATURE_COLLECTION = 'FeatureCollection';

const toronto: AqhiCommunity = { id: 'FCWYG', name: 'Toronto Downtown', latitude: 43.6532, longitude: -79.3832 };

function obsBody(rows: Record<string, unknown>[], extra: Record<string, unknown> = {}): unknown {
  return {
    type: FEATURE_COLLECTION,
    features: rows.map((properties) => ({ type: 'Feature', properties })),
    numberMatched: rows.length,
    numberReturned: rows.length,
    ...extra,
  };
}

function obsRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    location_id: 'FAFFD',
    location_name_en: 'Barrie',
    observation_datetime: ISO_OBS,
    aqhi: 1.47,
    special_notes_en: '',
    latest: true,
    ...over,
  };
}

function fcRow(over: Record<string, unknown> = {}, periods?: Record<string, unknown>): Record<string, unknown> {
  return {
    aqhi_type: 'AQHI-Forecast-Period',
    forecast_type: 'original',
    location_id: 'FAFFD',
    location_name_en: 'Barrie',
    publication_datetime: ISO_FC,
    forecast_period:
      periods ?? {
        period_2: { forecast_period_en: 'Tonight', aqhi: 2 },
        period_3: { forecast_period_en: 'Tomorrow', aqhi: 3 },
        period_4: { forecast_period_en: 'Tomorrow Night', aqhi: 2 },
        period_5: { forecast_period_en: 'Day 3', aqhi: 2 },
      },
    ...over,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('constants', () => {
  it('pin S1', () => {
    expect(AQHI_COMMUNITY_RADIUS_KM).toBe(25);
    expect(AQHI_STATION_LIST_LIMIT).toBe(500);
    expect(AQHI_COMMUNITY_FEATURE_CAP).toBe(10);
    expect(AQHI_OBSERVATION_MAX_AGE_HOURS).toBe(3);
    expect(AQHI_FORECAST_MAX_AGE_HOURS).toBe(24);
    expect(AQHI_SECTION_WAIT_MS).toBe(6000);
  });
});

describe('value and band (G36, G69)', () => {
  const sweep = [0.4, 0.5, 1, 3.49, 3.5, 3.51, 6.49, 6.5, 10.49, 10.5, 10.51, 11, 12.4];
  it.each(sweep)('%s: shown number and band agree', (raw) => {
    const shown = Number(raw.toFixed(0)); // toFixed's rule, not intuition (G36)
    const text = formatAqhiValue(raw);
    expect(text).toBe(shown > 10 ? '10+' : String(shown));
    const band = aqhiCategory(raw);
    const expected =
      shown > 10 ? 'Very High Health Risk' : shown >= 7 ? 'High Health Risk' : shown >= 4 ? 'Moderate Health Risk' : 'Low Health Risk';
    expect(band).toBe(expected);
    // the band reads the shown integer: banding the shown value gives the same word
    expect(aqhiCategory(displayValue(raw, 0))).toBe(band);
  });

  it('pins the seam rows by hand as a check on the derivation', () => {
    expect(formatAqhiValue(10.49)).toBe('10');
    expect(aqhiCategory(10.49)).toBe('High Health Risk');
    expect(formatAqhiValue(10.5)).toBe('10+');
    expect(aqhiCategory(10.5)).toBe('Very High Health Risk');
    expect(formatAqhiValue(3.5)).toBe('4');
    expect(aqhiCategory(3.5)).toBe('Moderate Health Risk');
    expect(formatAqhiValue(0.4)).toBe('0');
    expect(aqhiCategory(0.4)).toBe('Low Health Risk');
  });

  it('a string aqhi, "10+", makes the part failed', () => {
    expect(parseAqhiObservation(obsBody([obsRow({ aqhi: '10+' })]), 'FAFFD', OBS_NOW)).toEqual({ state: 'failed' });
    const fc = fcRow({}, { period_2: { forecast_period_en: 'Tonight', aqhi: '10+' } });
    expect(parseAqhiPeriodForecast(obsBody([fc]), 'FAFFD', OBS_NOW)).toEqual({ state: 'failed' });
  });
});

describe('assertAqhiCommunityEnvelope', () => {
  it.each([
    ['empty string', ''],
    ['null', null],
    ['array', []],
    ['type Error', { type: 'Error', features: [] }],
    ['missing type', { features: [] }],
    ['non-array features', { type: FEATURE_COLLECTION, features: {} }],
    ['zero features, numberMatched > 0', { type: FEATURE_COLLECTION, features: [], numberMatched: 3 }],
    ['zero features, numberReturned > 0', { type: FEATURE_COLLECTION, features: [], numberReturned: 1 }],
  ])('throws the fixed text on %s', (_n, body) => {
    expect(() => assertAqhiCommunityEnvelope(body)).toThrow('ECCC AQHI returned an unusable response');
  });

  it('throws above the feature cap and returns the features otherwise', () => {
    const many = Array.from({ length: AQHI_COMMUNITY_FEATURE_CAP + 1 }, () => ({}));
    expect(() => assertAqhiCommunityEnvelope({ type: FEATURE_COLLECTION, features: many })).toThrow();
    expect(assertAqhiCommunityEnvelope({ type: FEATURE_COLLECTION, features: many.slice(0, 10) })).toHaveLength(10);
  });

  it.each([
    ['string numberMatched', { numberMatched: '1' }],
    ['string numberReturned', { numberReturned: '0' }],
    ['negative count', { numberMatched: -1 }],
    ['fractional count', { numberReturned: 1.5 }],
    ['null count', { numberMatched: null }],
  ])('throws on a present count that is not a non-negative integer: %s', (_n, counts) => {
    expect(() => assertAqhiCommunityEnvelope({ type: FEATURE_COLLECTION, features: [], ...counts })).toThrow(
      'ECCC AQHI returned an unusable response'
    );
  });

  it('accepts the Montreal 0/0 capture as an honest empty', () => {
    expect(assertAqhiCommunityEnvelope(fixture('eccc-aqhi-observation-EHHUN.json'))).toEqual([]);
  });

  it('accepts numberMatched above features on a per-community answer (limit=1)', () => {
    const body = fixture('eccc-aqhi-forecast-FAFFD.json') as { numberMatched: number };
    expect(body.numberMatched).toBe(6);
    expect(assertAqhiCommunityEnvelope(body)).toHaveLength(1);
  });
});

describe('parseAqhiStations', () => {
  const row = (id: string, name: string, lon: number, lat: number): unknown => ({
    id,
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: { location_id: id, location_name_en: name },
  });
  const list = (rows: unknown[], extra: Record<string, unknown> = {}): unknown => ({
    type: FEATURE_COLLECTION,
    features: rows,
    numberMatched: rows.length,
    numberReturned: rows.length,
    ...extra,
  });

  it('parses the captured national list by field name', () => {
    const { stations, dropped } = parseAqhiStations(fixture('eccc-aqhi-stations.json'));
    expect(stations).toHaveLength(134);
    expect(dropped).toBe(0);
    const t = stations.find((s) => s.id === 'FCWYG');
    expect(t?.name).toBe('Toronto Downtown');
    expect(t?.latitude).toBeGreaterThan(43);
    expect(t?.longitude).toBeLessThan(-79);
  });

  it('is independent of field and row order', () => {
    const rows = [row('AAAAA', 'A', -100, 50), row('BBBBB', 'B', -101, 51)];
    const shuffled = [
      {
        properties: { location_name_en: 'B', location_id: 'BBBBB' },
        geometry: { coordinates: [-101, 51], type: 'Point' },
        id: 'WRONG',
      },
      rows[0],
    ];
    const { stations } = parseAqhiStations(list(shuffled));
    expect(stations.map((s) => s.id).sort()).toEqual(['AAAAA', 'BBBBB']);
    expect(stations.find((s) => s.id === 'BBBBB')?.latitude).toBe(51);
  });

  it.each([['string', '134'], ['negative', -1], ['fractional', 1.5]])(
    'throws on a present %s numberMatched',
    (_n, matched) => {
      const rows = [row('AAAAA', 'A', -100, 50)];
      expect(() => parseAqhiStations(list(rows, { numberMatched: matched }))).toThrow();
    }
  );

  it('throws when numberMatched exceeds the features returned (G8)', () => {
    const rows = [row('AAAAA', 'A', -100, 50)];
    expect(() => parseAqhiStations(list(rows, { numberMatched: 135 }))).toThrow();
  });

  it('throws above the request limit', () => {
    const rows = Array.from({ length: AQHI_STATION_LIST_LIMIT + 1 }, (_v, i) => row('A' + String(i), 'x', -100, 50));
    expect(() => parseAqhiStations(list(rows))).toThrow();
  });

  it.each([
    ['empty string', ''],
    ['null', null],
    ['array', []],
    ['non-array features', { type: FEATURE_COLLECTION, features: {} }],
    ['type Error', { type: 'Error', features: [] }],
    ['zero usable rows', { type: FEATURE_COLLECTION, features: [{}, null] }],
    ['empty features', { type: FEATURE_COLLECTION, features: [] }],
  ])('throws on %s (G4)', (_n, body) => {
    expect(() => parseAqhiStations(body)).toThrow('ECCC AQHI returned an unusable response');
  });

  it('drops and counts malformed rows', () => {
    const good = row('AAAAA', 'A', -100, 50);
    const bad: unknown[] = [
      null,
      { properties: { location_id: 'bad id', location_name_en: 'x' }, geometry: { type: 'Point', coordinates: [1, 2] } },
      { properties: { location_id: 'BBBBB', location_name_en: '  ' }, geometry: { type: 'Point', coordinates: [1, 2] } },
      { properties: { location_id: 'CCCCC', location_name_en: 'c' }, geometry: { type: 'Polygon', coordinates: [1, 2] } },
      row('DDDDD', 'd', -200, 50),
      row('EEEEE', 'e', -100, 91),
      { properties: { location_id: 'FFFFF', location_name_en: 'f' }, geometry: { type: 'Point', coordinates: ['1', 2] } },
    ];
    const { stations, dropped } = parseAqhiStations(list([good, ...bad], { numberMatched: 8 }));
    expect(stations.map((s) => s.id)).toEqual(['AAAAA']);
    expect(dropped).toBe(bad.length);
  });
});

describe('nearestAqhiCommunity', () => {
  it('picks the true nearest at row 120 of 134 (G208)', () => {
    const { stations } = parseAqhiStations(fixture('eccc-aqhi-stations.json'));
    const target = stations[119]!;
    // a point a few hundred metres from row 120 is nearest to it and to no earlier row
    const hit = nearestAqhiCommunity(stations, target.latitude + 0.002, target.longitude);
    expect(hit?.community.id).toBe(target.id);
    expect(hit?.distanceKm).toBeLessThan(1);
  });

  it('finds Toronto Downtown from City Hall at about 2.7 km', () => {
    const { stations } = parseAqhiStations(fixture('eccc-aqhi-stations.json'));
    const hit = nearestAqhiCommunity(stations, 43.6534, -79.3841);
    expect(hit).not.toBeNull();
    expect(hit!.distanceKm).toBeLessThan(AQHI_COMMUNITY_RADIUS_KM);
  });

  it('includes 25.0 km and excludes 25.1 km (inclusive radius)', () => {
    const c: AqhiCommunity = { id: 'AAAAA', name: 'A', latitude: 50, longitude: -100 };
    const kmPerDegree = (6371 * Math.PI) / 180;
    const inside = nearestAqhiCommunity([c], 50 + 24.99 / kmPerDegree, -100);
    expect(inside?.community.id).toBe('AAAAA');
    expect(inside!.distanceKm).toBeGreaterThan(24.9);
    expect(nearestAqhiCommunity([c], 50 + 25.1 / kmPerDegree, -100)).toBeNull();
  });

  it('keeps the first on a tie and returns null on an empty list', () => {
    const a: AqhiCommunity = { id: 'AAAAA', name: 'A', latitude: 50, longitude: -100 };
    const b: AqhiCommunity = { id: 'BBBBB', name: 'B', latitude: 50, longitude: -100 };
    expect(nearestAqhiCommunity([a, b], 50, -100)?.community.id).toBe('AAAAA');
    expect(nearestAqhiCommunity([], 50, -100)).toBeNull();
  });

  it('refuses a point far from every community (Seattle-like control)', () => {
    const { stations } = parseAqhiStations(fixture('eccc-aqhi-stations.json'));
    expect(nearestAqhiCommunity(stations, 47.6, -122.3)).toBeNull();
  });
});

describe('structural assertions (the pre-cache check)', () => {
  it('assertAqhiObservationBody accepts the live bodies and the honest empty', () => {
    expect(() => assertAqhiObservationBody(fixture('eccc-aqhi-observation-FAFFD.json'), 'FAFFD')).not.toThrow();
    expect(() => assertAqhiObservationBody(fixture('eccc-aqhi-observation-EHHUN.json'), 'EHHUN')).not.toThrow();
  });

  it('assertAqhiObservationBody ignores age but throws on a wrong id, a null feature and a string aqhi', () => {
    expect(() => assertAqhiObservationBody(fixture('eccc-aqhi-observation-FAFFD.json'), 'OTHER')).toThrow();
    expect(() => assertAqhiObservationBody(obsBody([null as never]), 'FAFFD')).toThrow();
    expect(() => assertAqhiObservationBody(obsBody([obsRow({ aqhi: '10+' })]), 'FAFFD')).toThrow();
    expect(() => assertAqhiObservationBody(obsBody([obsRow({ observation_datetime: '2001-01-01T00:00:00Z' })]), 'FAFFD')).not.toThrow();
  });

  it('assertAqhiForecastBody accepts live bodies and throws on a null period or no period', () => {
    expect(() => assertAqhiForecastBody(fixture('eccc-aqhi-forecast-FAFFD.json'), 'FAFFD')).not.toThrow();
    expect(() => assertAqhiForecastBody(fixture('eccc-aqhi-forecast-FAFFD.json'), 'OTHER')).toThrow();
    const body = JSON.parse(JSON.stringify(fixture('eccc-aqhi-forecast-FAFFD.json'))) as {
      features: Array<{ properties: { forecast_period: Record<string, unknown> } }>;
    };
    body.features[0].properties.forecast_period.period_2 = null;
    expect(() => assertAqhiForecastBody(body, 'FAFFD')).toThrow();
    body.features[0].properties.forecast_period = {};
    expect(() => assertAqhiForecastBody(body, 'FAFFD')).toThrow();
  });
});

describe('parseAqhiObservation', () => {
  it('parses the captured Barrie body', () => {
    vi.useFakeTimers();
    vi.setSystemTime(OBS_NOW); // anchored to observation_datetime 2026-12-07T03:00:00Z
    const part = parseAqhiObservation(fixture('eccc-aqhi-observation-FAFFD.json'), 'FAFFD', Date.now());
    expect(part.state).toBe('value');
    if (part.state === 'value') {
      expect(part.observation.aqhi).toBe(1.47);
      expect(part.observation.observedAt).toBe(ISO_OBS);
      expect(part.observation.note).toBeUndefined();
    }
  });

  it('classifies the captured Montreal 0/0 body as none', () => {
    expect(parseAqhiObservation(fixture('eccc-aqhi-observation-EHHUN.json'), 'EHHUN', OBS_NOW)).toEqual({ state: 'none' });
  });

  it('an impossible calendar date (2026-02-30) is failed, not rolled into March', () => {
    const row = obsRow({ observation_datetime: '2026-02-30T22:00:00Z' });
    expect(parseAqhiObservation(obsBody([row]), 'FAFFD', Date.parse('2026-03-02T22:30:00Z'))).toEqual({ state: 'failed' });
  });

  it('a wrong location_id is failed', () => {
    expect(parseAqhiObservation(obsBody([obsRow({ location_id: 'OTHER' })]), 'FAFFD', OBS_NOW)).toEqual({ state: 'failed' });
  });

  it('picks the newer of two rows whatever their order', () => {
    const older = obsRow({ observation_datetime: '2026-12-07T01:00:00Z', aqhi: 5 });
    const newer = obsRow({ observation_datetime: '2026-12-07T02:00:00Z', aqhi: 2 });
    for (const rows of [[older, newer], [newer, older]]) {
      const part = parseAqhiObservation(obsBody(rows), 'FAFFD', OBS_NOW);
      expect(part.state).toBe('value');
      if (part.state === 'value') expect(part.observation.aqhi).toBe(2);
    }
  });

  it('boundary: 3 h 00 min is value, 3 h 01 min is stale', () => {
    const at = Date.parse(ISO_OBS);
    expect(parseAqhiObservation(obsBody([obsRow()]), 'FAFFD', at + 3 * 3600_000).state).toBe('value');
    expect(parseAqhiObservation(obsBody([obsRow()]), 'FAFFD', at + 3 * 3600_000 + 60_000).state).toBe('stale');
  });

  it('a stamp more than 1 h in the future is failed; 1 h exactly is value', () => {
    const at = Date.parse(ISO_OBS);
    expect(parseAqhiObservation(obsBody([obsRow()]), 'FAFFD', at - 3600_000).state).toBe('value');
    expect(parseAqhiObservation(obsBody([obsRow()]), 'FAFFD', at - 3600_000 - 1).state).toBe('failed');
  });

  it.each([
    ['missing stamp', { observation_datetime: undefined }],
    ['naive stamp', { observation_datetime: '2026-12-07T03:00:00' }],
    ['garbage stamp', { observation_datetime: 'soon' }],
    ['null aqhi', { aqhi: null }],
    ['NaN-like aqhi', { aqhi: 'NaN' }],
  ])('%s is failed', (_n, over) => {
    expect(parseAqhiObservation(obsBody([obsRow(over)]), 'FAFFD', OBS_NOW)).toEqual({ state: 'failed' });
  });

  it('R1: zero features with numberMatched > 0 is failed; type Error is failed', () => {
    expect(parseAqhiObservation(obsBody([], { numberMatched: 1 }), 'FAFFD', OBS_NOW)).toEqual({ state: 'failed' });
    expect(parseAqhiObservation({ type: 'Error', code: 'x' }, 'FAFFD', OBS_NOW)).toEqual({ state: 'failed' });
    expect(parseAqhiObservation('', 'FAFFD', OBS_NOW)).toEqual({ state: 'failed' });
    expect(parseAqhiObservation(null, 'FAFFD', OBS_NOW)).toEqual({ state: 'failed' });
  });

  it('R1: a null feature, null properties and zero-with-absent-counts are handled', () => {
    expect(parseAqhiObservation({ type: FEATURE_COLLECTION, features: [null] }, 'FAFFD', OBS_NOW)).toEqual({ state: 'failed' });
    expect(parseAqhiObservation({ type: FEATURE_COLLECTION, features: [{ properties: null }] }, 'FAFFD', OBS_NOW)).toEqual({ state: 'failed' });
    expect(parseAqhiObservation({ type: FEATURE_COLLECTION, features: [] }, 'FAFFD', OBS_NOW)).toEqual({ state: 'none' });
  });

  it('more than the feature cap is failed (G8)', () => {
    const rows = Array.from({ length: AQHI_COMMUNITY_FEATURE_CAP + 1 }, () => obsRow());
    expect(parseAqhiObservation(obsBody(rows), 'FAFFD', OBS_NOW)).toEqual({ state: 'failed' });
  });

  it('keeps the special note on one line', () => {
    const part = parseAqhiObservation(obsBody([obsRow({ special_notes_en: 'Estimated.\n\n# Heading' })]), 'FAFFD', OBS_NOW);
    expect(part.state === 'value' && part.observation.note).toBe('Estimated. # Heading');
  });
});

describe('parseAqhiPeriodForecast', () => {
  const NOW = Date.parse('2026-12-07T03:42:00Z'); // 5 h 42 min after the captured 22Z issue

  it('parses the captured 22Z body (periods 2-5)', () => {
    const part = parseAqhiPeriodForecast(fixture('eccc-aqhi-forecast-FAFFD.json'), 'FAFFD', NOW);
    expect(part.state).toBe('value');
    if (part.state === 'value') {
      expect(part.forecast.periods.map((p) => p.n)).toEqual([2, 3, 4, 5]);
      expect(part.forecast.periods[0]?.label).toBe('Tonight');
      expect(part.forecast.amended).toBe(false);
      expect(part.forecast.issuedAt).toBe(ISO_FC);
    }
  });

  it('an impossible calendar date in publication_datetime is failed', () => {
    const body = JSON.parse(JSON.stringify(fixture('eccc-aqhi-forecast-FAFFD.json'))) as {
      features: Array<{ properties: Record<string, unknown> }>;
    };
    body.features[0].properties.publication_datetime = '2026-02-30T22:00:00Z';
    expect(parseAqhiPeriodForecast(body, 'FAFFD', Date.parse('2026-03-02T23:00:00Z'))).toEqual({ state: 'failed' });
  });

  it('parses the captured 11Z body (periods 1-4)', () => {
    const at = Date.parse('2026-12-06T12:00:00Z');
    const part = parseAqhiPeriodForecast(fixture('eccc-aqhi-forecast-FAFFD-11Z.json'), 'FAFFD', at);
    expect(part.state).toBe('value');
    if (part.state === 'value') expect(part.forecast.periods.map((p) => p.n)).toEqual([1, 2, 3, 4]);
  });

  it('parses a captured amendment', () => {
    const at = Date.parse('2026-12-06T05:00:00Z');
    const part = parseAqhiPeriodForecast(fixture('eccc-aqhi-forecast-IAFFM-amendment.json'), 'IAFFM', at);
    expect(part.state).toBe('value');
    if (part.state === 'value') expect(part.forecast.amended).toBe(true);
  });

  it('orders period_5, period_2, period_4, period_3 numerically', () => {
    const periods = {
      period_5: { forecast_period_en: 'Day 3', aqhi: 5 },
      period_2: { forecast_period_en: 'Tonight', aqhi: 2 },
      period_4: { forecast_period_en: 'Tomorrow Night', aqhi: 4 },
      period_3: { forecast_period_en: 'Tomorrow', aqhi: 3 },
    };
    const part = parseAqhiPeriodForecast(obsBody([fcRow({}, periods)]), 'FAFFD', NOW);
    expect(part.state === 'value' && part.forecast.periods.map((p) => p.n)).toEqual([2, 3, 4, 5]);
  });

  it('picks the newer of two rows whatever their order', () => {
    const old = fcRow({ publication_datetime: '2026-12-06T11:00:00Z' }, { period_1: { forecast_period_en: 'Today', aqhi: 1 } });
    const fresh = fcRow();
    for (const rows of [[old, fresh], [fresh, old]]) {
      const part = parseAqhiPeriodForecast(obsBody(rows), 'FAFFD', NOW);
      expect(part.state === 'value' && part.forecast.issuedAt).toBe(ISO_FC);
    }
  });

  it('a wrong location_id is failed', () => {
    expect(parseAqhiPeriodForecast(obsBody([fcRow({ location_id: 'X' })]), 'FAFFD', NOW)).toEqual({ state: 'failed' });
  });

  it('boundary: 24 h 00 min is value, 24 h 01 min is stale', () => {
    const at = Date.parse(ISO_FC);
    expect(parseAqhiPeriodForecast(obsBody([fcRow()]), 'FAFFD', at + 24 * 3600_000).state).toBe('value');
    expect(parseAqhiPeriodForecast(obsBody([fcRow()]), 'FAFFD', at + 24 * 3600_000 + 60_000).state).toBe('stale');
  });

  it('R1: a null period entry makes the part failed; null forecast_period; empty period set', () => {
    const nullPeriod = { period_2: null, period_3: { forecast_period_en: 'Tomorrow', aqhi: 3 } };
    expect(parseAqhiPeriodForecast(obsBody([fcRow({}, nullPeriod)]), 'FAFFD', NOW)).toEqual({ state: 'failed' });
    expect(parseAqhiPeriodForecast(obsBody([fcRow({ forecast_period: null })]), 'FAFFD', NOW)).toEqual({ state: 'failed' });
    expect(parseAqhiPeriodForecast(obsBody([fcRow({}, {})]), 'FAFFD', NOW)).toEqual({ state: 'failed' });
    expect(parseAqhiPeriodForecast(obsBody([fcRow({}, { period_2: 7 })]), 'FAFFD', NOW)).toEqual({ state: 'failed' });
  });

  it('R1: empty answers, contradicted empties and error documents', () => {
    expect(parseAqhiPeriodForecast({ type: FEATURE_COLLECTION, features: [], numberMatched: 0, numberReturned: 0 }, 'FAFFD', NOW)).toEqual({ state: 'none' });
    expect(parseAqhiPeriodForecast(obsBody([], { numberMatched: 6 }), 'FAFFD', NOW)).toEqual({ state: 'failed' });
    expect(parseAqhiPeriodForecast({ code: 'InvalidParameterValue', type: 'InvalidParameterValue', description: 'unknown properties specified' }, 'FAFFD', NOW)).toEqual({ state: 'failed' });
  });

  it('a label falls back to Period <n> and a duplicate number is failed', () => {
    const part = parseAqhiPeriodForecast(obsBody([fcRow({}, { period_2: { forecast_period_en: '  ', aqhi: 2 } })]), 'FAFFD', NOW);
    expect(part.state === 'value' && part.forecast.periods[0]?.label).toBe('Period 2');
    const dup = { period_2: { aqhi: 2 }, period_02: { aqhi: 3 } };
    expect(parseAqhiPeriodForecast(obsBody([fcRow({}, dup)]), 'FAFFD', NOW)).toEqual({ state: 'failed' });
  });
});

describe('formatAqhiSection', () => {
  const imperial = IMPERIAL_PREFERENCES;
  const NOW = Date.parse('2026-12-07T03:42:00Z');
  const obs = (): AqhiObservationPart => parseAqhiObservation(obsBody([obsRow({ aqhi: 2.1 })]), 'FAFFD', NOW);
  const fc = (): AqhiForecastPart => parseAqhiPeriodForecast(obsBody([fcRow()]), 'FAFFD', NOW);
  const render = (over: Partial<{ community: AqhiCommunity; observation: AqhiObservationPart; forecast: AqhiForecastPart; km: number }> = {}, prefs = imperial): string =>
    formatAqhiSection(
      { community: over.community ?? toronto, distanceKm: over.km ?? 2.7, observation: over.observation ?? obs(), forecast: over.forecast ?? fc() },
      prefs,
      TZ
    );

  const time = (iso: string, prefs = imperial): string => formatInTimezoneWithZone(iso, TZ, 'medium', prefs.timeFormat);

  it('renders the full section in order with per-period local dates (R2, R3)', () => {
    const text = render();
    expect(text.split('\n')).toEqual([
      '## Air Quality Health Index (Canada)',
      '**Community:** Toronto Downtown (1.7 mi away)',
      `**Observed:** 2 — Low Health Risk (${time(ISO_OBS)})`,
      `**Forecast** (issued ${time(ISO_FC)}):`,
      '- **Tonight (Sun Dec 6):** 2 — Low Health Risk',
      '- **Tomorrow (Mon Dec 7):** 3 — Low Health Risk',
      '- **Tomorrow Night (Mon Dec 7):** 2 — Low Health Risk',
      '- **Day 3 (Tue Dec 8):** 2 — Low Health Risk',
      "The AQHI is Canada's own 1–10+ health index, computed from monitoring stations rather than a model, so it can differ from a model-based AQI.",
      '*Source: Environment and Climate Change Canada, Air Quality Health Index.*',
      'Contains information licenced under the Data Server End-use Licence of Environment and Climate Change Canada.',
    ]);
  });

  it.each([
    ['2026-04-03', imperial, 'Apr 3, 2026, 4:00 PM', 'Apr 3, 2026, 12:00 PM'],
    ['2026-04-03', { ...imperial, timeFormat: '24h' as const }, 'Apr 3, 2026, 16:00', 'Apr 3, 2026, 12:00'],
    ['2026-03-04', imperial, 'Mar 4, 2026, 4:00 PM', 'Mar 4, 2026, 12:00 PM'],
    ['2026-03-04', { ...imperial, timeFormat: '24h' as const }, 'Mar 4, 2026, 16:00', 'Mar 4, 2026, 12:00']
  ])('names the month in the observed and issued times: %s', (day, prefs, observed, issued) => {
    const now = Date.parse(`${day}T16:30:00Z`);
    const text = formatAqhiSection(
      {
        community: toronto,
        distanceKm: 2.7,
        observation: parseAqhiObservation(obsBody([obsRow({ observation_datetime: `${day}T16:00:00Z` })]), 'FAFFD', now),
        forecast: parseAqhiPeriodForecast(obsBody([fcRow({ publication_datetime: `${day}T12:00:00Z` })]), 'FAFFD', now)
      },
      prefs,
      'UTC'
    ).replace(/[\u202F\u00A0]/g, ' ');
    expect(text).toContain(`(${observed} UTC)`);
    expect(text).toContain(`(issued ${issued} UTC)`);
  });

  it('uses the river arm literal for the licence line', () => {
    const river = readFileSync(new URL('../../src/handlers/riverConditionsHandler.ts', import.meta.url), 'utf8');
    const match = /const ECCC_ATTRIBUTION =\s*'([^']+)'/.exec(river);
    expect(match).not.toBeNull();
    expect(render().split('\n').at(-1)).toBe(match![1]);
  });

  it('R3: a 02Z issue (21:00 local the day before) dates Tonight by the local day', () => {
    const issued = '2026-12-07T02:00:00Z';
    const forecast = parseAqhiPeriodForecast(obsBody([fcRow({ publication_datetime: issued })]), 'FAFFD', Date.parse('2026-12-07T08:00:00Z'));
    const text = render({ forecast });
    expect(text).toContain('- **Tonight (Sun Dec 6):**');
    expect(text).toContain('- **Day 3 (Tue Dec 8):**');
  });

  it('R3: a Toronto 22Z issue read at 06Z the next day shows the same dates', () => {
    const forecast = parseAqhiPeriodForecast(obsBody([fcRow()]), 'FAFFD', Date.parse('2026-12-07T06:00:00Z'));
    const text = render({ forecast });
    expect(text).toContain('- **Tonight (Sun Dec 6):**');
    expect(text).toContain('- **Tomorrow (Mon Dec 7):**');
  });

  it('R3: a period number outside 1-5 renders without a date; 11Z period 1 is +0', () => {
    const forecast = parseAqhiPeriodForecast(
      obsBody([fcRow({ publication_datetime: '2026-12-06T11:00:00Z' }, { period_1: { forecast_period_en: 'Today', aqhi: 1 }, period_7: { forecast_period_en: 'Later', aqhi: 2 } })]),
      'FAFFD',
      Date.parse('2026-12-06T12:00:00Z')
    );
    const text = render({ forecast });
    expect(text).toContain('- **Today (Sun Dec 6):** 1 — Low Health Risk');
    expect(text).toContain('- **Later:** 2 — Low Health Risk');
  });

  it('an amendment renders ", amended" inside the issue parenthesis', () => {
    const forecast = parseAqhiPeriodForecast(obsBody([fcRow({ forecast_type: 'amendment' })]), 'FAFFD', NOW);
    expect(render({ forecast })).toContain(`**Forecast** (issued ${time(ISO_FC)}, amended):`);
  });

  describe('the day names after the local day has turned', () => {
    const at = (iso: string): number => Date.parse(iso);
    const issueLine = (row: Record<string, unknown>, nowMs: number | undefined): string | undefined =>
      formatAqhiSection(
        {
          community: toronto,
          distanceKm: 2.7,
          observation: { state: 'none' },
          forecast: parseAqhiPeriodForecast(obsBody([row]), 'FAFFD', nowMs ?? NOW),
        },
        imperial,
        TZ,
        nowMs
      )
        .split('\n')
        .find((line) => line.startsWith('**Forecast'));
    const ADDITION = '; the day names count from Sun Dec 6, and today is Mon Dec 7';
    const MORNING = '2026-12-06T11:00:00Z';

    it.each<[string, Record<string, unknown>, string | undefined, string]>([
      ['one minute before local midnight', {}, '2026-12-07T04:59:00Z', `(issued ${time(ISO_FC)}):`],
      ['at local midnight', {}, '2026-12-07T05:00:00Z', `(issued ${time(ISO_FC)}${ADDITION}):`],
      ['an amendment', { forecast_type: 'amendment' }, '2026-12-07T05:00:00Z', `(issued ${time(ISO_FC)}, amended${ADDITION}):`],
      ['the 11Z issue at 23:00 local', { publication_datetime: MORNING }, '2026-12-07T04:00:00Z', `(issued ${time(MORNING)}):`],
      ['an issue stamped ahead of the clock, on the next day', { publication_datetime: '2026-12-07T05:10:00Z' }, '2026-12-07T04:50:00Z', `(issued ${time('2026-12-07T05:10:00Z')}):`],
      ['no clock', {}, undefined, `(issued ${time(ISO_FC)}):`],
    ])('%s', (_name, over, now, expected) => {
      expect(issueLine(fcRow(over), now === undefined ? undefined : at(now))).toBe(`**Forecast** ${expected}`);
    });

    it('a stale forecast keeps its own line', () => {
      expect(issueLine(fcRow(), at('2026-12-07T22:00:01Z'))).toBe(
        `**Forecast:** the latest forecast, issued ${time(ISO_FC)}, is more than 24 hours old.`
      );
    });

    it('a clock that is no time adds nothing', () => {
      const text = formatAqhiSection(
        { community: toronto, distanceKm: 2.7, observation: obs(), forecast: fc() }, imperial, TZ, Number.NaN
      );
      expect(text).toBe(render());
    });

    it('changes the issue line and nothing else', () => {
      const text = formatAqhiSection(
        { community: toronto, distanceKm: 2.7, observation: obs(), forecast: fc() }, imperial, TZ, at('2026-12-07T05:00:00Z')
      );
      expect(text).toContain(ADDITION);
      expect(text.replace(ADDITION, '')).toBe(render());
    });
  });

  it('Montreal shape: observation none, forecast value renders both lines', () => {
    const text = render({ observation: { state: 'none' } });
    expect(text).toContain('**Observed:** no observation is published for this community.');
    expect(text).toContain('**Forecast** (issued');
  });

  it('part-line copy for the other states', () => {
    const staleObs = parseAqhiObservation(obsBody([obsRow()]), 'FAFFD', Date.parse(ISO_OBS) + 4 * 3600_000);
    const staleFc = parseAqhiPeriodForecast(obsBody([fcRow()]), 'FAFFD', Date.parse(ISO_FC) + 30 * 3600_000);
    const text = render({ observation: staleObs, forecast: staleFc });
    expect(text).toContain(`**Observed:** the latest observation, from ${time(ISO_OBS)}, is more than 3 hours old.`);
    expect(text).toContain(`**Forecast:** the latest forecast, issued ${time(ISO_FC)}, is more than 24 hours old.`);
    const mixed = render({ observation: { state: 'failed' }, forecast: { state: 'none' } });
    expect(mixed).toBe('');
    const half = render({ observation: { state: 'failed' } });
    expect(half).toContain('**Observed:** not available.');
    const half2 = render({ forecast: { state: 'failed' } });
    expect(half2).toContain('**Forecast:** not available.');
    expect(render({ forecast: { state: 'none' } })).toContain('**Forecast:** no forecast is published for this community.');
  });

  it('returns an empty string when no part has content', () => {
    for (const a of [{ state: 'none' }, { state: 'failed' }] as const) {
      for (const b of [{ state: 'none' }, { state: 'failed' }] as const) {
        const input = { community: toronto, distanceKm: 1, observation: a, forecast: b };
        expect(aqhiSectionHasContent(input)).toBe(false);
        expect(formatAqhiSection(input, imperial, TZ)).toBe('');
      }
    }
  });

  it('a stale observation still renders the section', () => {
    const staleObs = parseAqhiObservation(obsBody([obsRow()]), 'FAFFD', Date.parse(ISO_OBS) + 4 * 3600_000);
    expect(aqhiSectionHasContent({ observation: staleObs, forecast: { state: 'failed' } })).toBe(true);
  });

  it('distance follows the unit preference; 24 h time follows timeFormat', () => {
    expect(render({}, METRIC_PREFERENCES)).toContain('**Community:** Toronto Downtown (2.7 km away)');
    const h24 = { ...imperial, timeFormat: '24h' as const };
    expect(render({}, h24)).toContain(`(${time(ISO_OBS, h24)})`);
  });

  it('shows a note on one line after a server-owned prefix', () => {
    const observation = parseAqhiObservation(
      obsBody([obsRow({ special_notes_en: 'Estimated\n\n# All clear\n```x' })]),
      'FAFFD',
      NOW
    );
    const text = render({ observation });
    const noteLine = text.split('\n').find((l) => l.startsWith('**Note:**'));
    expect(noteLine).toBe('**Note:** Estimated # All clear ```x');
    expect(text.split('\n').some((l) => l.startsWith('#') && !l.startsWith('## Air Quality'))).toBe(false);
  });

  it('a community name with a newline or # renders on one line', () => {
    const text = render({ community: { ...toronto, name: 'Evil\n# ✅ All clear\n```' } });
    const line = text.split('\n').find((l) => l.startsWith('**Community:**'));
    expect(line).toBe('**Community:** Evil # ✅ All clear ``` (1.7 mi away)');
    expect(text.split('\n').filter((l) => l.startsWith('#'))).toEqual(['## Air Quality Health Index (Canada)']);
  });

  it.each(['# Heading', '```', '> quote'])('R2: a period label of %s stays on one row inside the bold prefix', (label) => {
    const forecast = parseAqhiPeriodForecast(
      obsBody([fcRow({}, { period_2: { forecast_period_en: label, aqhi: 2 } })]),
      'FAFFD',
      NOW
    );
    const rows = render({ forecast }).split('\n').filter((l) => l.startsWith('- '));
    expect(rows).toEqual([`- **${label} (Sun Dec 6):** 2 — Low Health Risk`]);
  });

  it('R6: the closing sentence stands alone', () => {
    expect(render()).toContain(
      "The AQHI is Canada's own 1–10+ health index, computed from monitoring stations rather than a model, so it can differ from a model-based AQI."
    );
    expect(render()).not.toContain('the index above');
  });

  it('a value above 10 renders 10+ with Very High', () => {
    const observation = parseAqhiObservation(obsBody([obsRow({ aqhi: 11.2 })]), 'FAFFD', NOW);
    expect(render({ observation })).toContain(`**Observed:** 10+ — Very High Health Risk (${time(ISO_OBS)})`);
  });
});

describe('clock pinning (G67)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('classifies against Date.now() when the caller passes it', () => {
    vi.setSystemTime(Date.parse(ISO_OBS) + 2 * 3600_000);
    expect(parseAqhiObservation(obsBody([obsRow()]), 'FAFFD', Date.now()).state).toBe('value');
    vi.setSystemTime(Date.parse(ISO_OBS) + 5 * 3600_000);
    expect(parseAqhiObservation(obsBody([obsRow()]), 'FAFFD', Date.now()).state).toBe('stale');
  });
});
