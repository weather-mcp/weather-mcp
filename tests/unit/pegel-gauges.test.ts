import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import type { UnitPreferences } from '../../src/config/units.js';
import {
  PEGEL_DOMAIN_BOX,
  PEGEL_FUTURE_SKEW_MS,
  PEGEL_MAX_AGE_MS,
  PEGEL_MAX_RESPONSE_BYTES,
  PEGEL_MAX_STATIONS,
  PEGEL_NOTICE_MAX_CODE_POINTS,
  PEGEL_RADIUS_KM,
  PEGEL_REQUEST_RADIUS_KM,
  PEGEL_SECTION_WAIT_MS,
  PEGEL_STALE_MS,
  PEGEL_UNUSABLE_MESSAGE,
  PEGEL_WATER_TEMP_RANGE_C,
  PEGEL_WATERWAYS_SHOWN,
  PEGEL_WATERWAYS_SHOWN_FULL,
  classifyPegelReading,
  formatPegelSection,
  isInPegelDomain,
  parsePegelStations,
  pegelPoint,
  pegelRequestParams,
  selectPegelGauges,
  type PegelSeries,
  type PegelStation
} from '../../src/utils/pegelGauges.js';

// The clock is frozen at the moment the captures were taken (2026-12-12T18:16:00Z, G67). The newest
// stamps inside the fixtures are 2026-12-12T19:15:00+01:00 (18:15Z) and the oldest unedited rows
// are days or weeks older, so every age below is computed from this one instant, passed in.
const NOW = Date.parse('2026-12-12T18:16:00Z');

const MIN = 60_000;
const HOUR = 3_600_000;

const METRIC: UnitPreferences = {
  temperature: 'C',
  windSpeed: 'kmh',
  precipitation: 'mm',
  pressure: 'hPa',
  distance: 'km',
  timeFormat: '24h'
};
const IMPERIAL: UnitPreferences = {
  temperature: 'F',
  windSpeed: 'mph',
  precipitation: 'inch',
  pressure: 'inHg',
  distance: 'mi',
  timeFormat: '12h'
};

type Raw = Record<string, unknown>;

function fixture(name: string): Raw[] {
  return JSON.parse(readFileSync(new URL(`../fixtures/pegelonline/${name}.json`, import.meta.url), 'utf8')) as Raw[];
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const TRAPS = fixture('traps');
const DUISBURG = fixture('duisburg');
const FRANKFURT = fixture('frankfurt');
const HAMBURG = fixture('hamburg');
const BERLIN = fixture('berlin');
const STRASBOURG = fixture('strasbourg');

function row(rows: Raw[], shortname: string): Raw {
  const found = rows.find((r) => r.shortname === shortname);
  if (found === undefined) throw new Error(`fixture row ${shortname} missing`);
  return clone(found);
}

function seriesOf(raw: Raw, kind: string): Raw {
  const list = raw.timeseries as Raw[];
  const found = list.find((s) => s.shortname === kind);
  if (found === undefined) throw new Error(`series ${kind} missing`);
  return found;
}

function parseOne(raw: Raw): PegelStation {
  const [station] = parsePegelStations([raw]);
  if (station === undefined) throw new Error('station did not parse');
  return station;
}

function seriesFor(raw: Raw, kind: 'W' | 'Q' | 'WT'): PegelSeries {
  const series = parseOne(raw).series[kind];
  if (series === undefined) throw new Error(`series ${kind} did not parse`);
  return series;
}

/** A hand-built series, for the seams where the instant is the point. */
function atMs(observedAtMs: number, extra: Partial<PegelSeries> = {}): PegelSeries {
  return { unit: 'cm', value: 100, observedAtMs, ...extra };
}

// Points the captures were taken around.
const DUISBURG_POINT = { latitude: 51.43, longitude: 6.76 };
const KOBLENZ_POINT = { latitude: 50.366832, longitude: 7.583152 };
const HUSUM_POINT = { latitude: 54.472283, longitude: 9.02477 };
const KIEL_POINT = { latitude: 54.499589, longitude: 10.273268 };
const BELUM_POINT = { latitude: 53.822765, longitude: 9.037131 };

function names(gauges: { name: string }[]): string[] {
  return gauges.map((g) => g.name);
}

// ---------------------------------------------------------------------------

describe('constants', () => {
  it('equal the literals the design settled (G160)', () => {
    expect(PEGEL_DOMAIN_BOX).toEqual({ minLatitude: 47.2, maxLatitude: 55.1, minLongitude: 5.8, maxLongitude: 15.1 });
    expect(PEGEL_RADIUS_KM).toBe(25);
    expect(PEGEL_REQUEST_RADIUS_KM).toBe(26);
    expect(PEGEL_MAX_STATIONS).toBe(500);
    expect(PEGEL_MAX_RESPONSE_BYTES).toBe(1_048_576);
    expect(PEGEL_MAX_AGE_MS).toBe(86_400_000);
    expect(PEGEL_STALE_MS).toBe(10_800_000);
    expect(PEGEL_FUTURE_SKEW_MS).toBe(300_000);
    expect(PEGEL_WATER_TEMP_RANGE_C).toEqual({ min: -2, max: 40 });
    expect(PEGEL_NOTICE_MAX_CODE_POINTS).toBe(120);
    expect(PEGEL_WATERWAYS_SHOWN).toBe(3);
    expect(PEGEL_WATERWAYS_SHOWN_FULL).toBe(6);
    expect(PEGEL_SECTION_WAIT_MS).toBe(6000);
    expect(CacheConfig.ttl.pegelGauges).toBe(600_000);
    expect(PEGEL_UNUSABLE_MESSAGE).toBe('PEGELONLINE returned an unusable response');
  });
});

describe('isInPegelDomain', () => {
  it('is inclusive on every edge and false one step outside', () => {
    expect(isInPegelDomain(47.2, 5.8)).toBe(true);
    expect(isInPegelDomain(55.1, 15.1)).toBe(true);
    expect(isInPegelDomain(47.2, 15.1)).toBe(true);
    expect(isInPegelDomain(55.1, 5.8)).toBe(true);
    expect(isInPegelDomain(47.19, 10)).toBe(false);
    expect(isInPegelDomain(55.11, 10)).toBe(false);
    expect(isInPegelDomain(51, 5.79)).toBe(false);
    expect(isInPegelDomain(51, 15.11)).toBe(false);
    expect(isInPegelDomain(Number.NaN, 10)).toBe(false);
    expect(isInPegelDomain(51, Number.POSITIVE_INFINITY)).toBe(false);
  });

  it('holds Cologne and Duisburg and leaves out London and Denver', () => {
    expect(isInPegelDomain(50.94, 6.96)).toBe(true);
    expect(isInPegelDomain(51.43, 6.76)).toBe(true);
    expect(isInPegelDomain(51.5, -0.12)).toBe(false);
    expect(isInPegelDomain(39.74, -104.99)).toBe(false);
  });
});

describe('request', () => {
  it('rounds the point to 2 dp and never to -0', () => {
    expect(pegelPoint(50.93849, 6.95999)).toEqual({ latitude: 50.94, longitude: 6.96 });
    const point = pegelPoint(-0.001, -0.004);
    expect(Object.is(point.latitude, 0)).toBe(true);
    expect(Object.is(point.longitude, 0)).toBe(true);
  });

  it('sends the wider radius, the two include flags, no page limit and no pretty print', () => {
    const params = pegelRequestParams({ latitude: 50.93849, longitude: 6.95999 });
    expect(params).toEqual({
      latitude: 50.94,
      longitude: 6.96,
      radius: 26,
      includeTimeseries: true,
      includeCurrentMeasurement: true,
      prettyprint: false
    });
    expect(Object.keys(params)).not.toContain('limit');
  });
});

describe('parsePegelStations', () => {
  it('parses the captured Duisburg answer by field name', () => {
    const stations = parsePegelStations(DUISBURG);
    expect(stations).toHaveLength(14);
    const ruhrort = stations.find((s) => s.name === 'DUISBURG-RUHRORT');
    expect(ruhrort).toEqual({
      name: 'DUISBURG-RUHRORT',
      waterShort: 'RHEIN',
      waterLong: 'RHEIN',
      agency: 'STANDORT DUISBURG',
      latitude: 51.455345,
      longitude: 6.727927,
      series: {
        W: {
          unit: 'cm',
          value: 291,
          observedAtMs: Date.parse('2026-12-12T18:15:00Z'),
          gaugeZero: { unit: 'm. ü. NHN', value: 16.106 }
        },
        Q: { unit: 'm³/s', value: 1350, observedAtMs: Date.parse('2026-12-12T18:00:00Z') }
      }
    });
  });

  it('answers an empty list with an empty list', () => {
    expect(parsePegelStations([])).toEqual([]);
  });

  it.each([
    ['a string', ''],
    ['a string with text', '<html>maintenance</html>'],
    ['null', null],
    ['the 400 body', { status: 400, message: "Parameter 'latitude' is not a decimal number." }],
    ['an object holding a list', { stations: [] }],
    ['an array of junk', [1, 'a', null, [], {}]],
    ['stations that lost their coordinate fields', DUISBURG.map((s) => ({ ...s, latitude: undefined, longitude: undefined }))],
    ['stations that renamed the series list', DUISBURG.map((s) => ({ ...s, timeseries: undefined, series: s.timeseries }))]
  ])('throws the fixed message for %s', (_label, body) => {
    expect(() => parsePegelStations(body)).toThrow(/^PEGELONLINE returned an unusable response$/);
  });

  it('keeps the readable stations when some entries are junk, and skips the one with no position', () => {
    const noPosition = TRAPS[TRAPS.length - 1];
    const stations = parsePegelStations([null, 7, row(DUISBURG, 'DUISBURG-RUHRORT'), noPosition]);
    expect(names(stations)).toEqual(['DUISBURG-RUHRORT']);
    expect(noPosition?.latitude).toBeUndefined();
  });

  it('refuses a station with an out-of-range coordinate, an empty name or no waterway', () => {
    const base = row(DUISBURG, 'DUISBURG-RUHRORT');
    const bad = [
      { ...clone(base), latitude: 91 },
      { ...clone(base), longitude: -181 },
      { ...clone(base), latitude: 'x' },
      { ...clone(base), shortname: '  ' },
      { ...clone(base), water: { shortname: '' } },
      { ...clone(base), water: 'RHEIN' },
      { ...clone(base), timeseries: 'W' }
    ];
    for (const entry of bad) {
      expect(() => parsePegelStations([entry])).toThrow(PEGEL_UNUSABLE_MESSAGE);
    }
  });

  it('parses 500 entries and throws on 501 before keeping any', () => {
    const one = row(DUISBURG, 'DUISBURG-RUHRORT');
    expect(parsePegelStations(Array.from({ length: 500 }, () => one))).toHaveLength(500);
    expect(() => parsePegelStations(Array.from({ length: 501 }, () => one))).toThrow(PEGEL_UNUSABLE_MESSAGE);
  });

  it('uses the first series when a station lists one twice', () => {
    const raw = row(DUISBURG, 'DUISBURG-RUHRORT');
    const second = clone(seriesOf(raw, 'W'));
    (second.currentMeasurement as Raw).value = 999;
    (raw.timeseries as Raw[]).push(second);
    expect(seriesFor(raw, 'W').value).toBe(291);
  });

  it('drops a field of the wrong type and keeps the series', () => {
    const raw = row(DUISBURG, 'DUISBURG-RUHRORT');
    const w = seriesOf(raw, 'W');
    w.unit = 7;
    (w.currentMeasurement as Raw).value = '291';
    (w.currentMeasurement as Raw).timestamp = 5;
    w.gaugeZero = 'NHN';
    expect(seriesFor(raw, 'W')).toEqual({});
  });
});

describe('classifyPegelReading', () => {
  it('shows the Duisburg level and discharge with their own ages', () => {
    const raw = row(DUISBURG, 'DUISBURG-RUHRORT');
    expect(classifyPegelReading('W', seriesFor(raw, 'W'), NOW)).toEqual({
      state: 'value',
      value: 291,
      unit: 'cm',
      observedAtMs: Date.parse('2026-12-12T18:15:00Z'),
      ageMinutes: 1,
      stale: false,
      gaugeZero: { unit: 'm. ü. NHN', value: 16.106 }
    });
    const q = classifyPegelReading('Q', seriesFor(raw, 'Q'), NOW);
    expect(q).toMatchObject({ state: 'value', value: 1350, unit: 'm³/s', ageMinutes: 16, stale: false });
  });

  it('gives each of Frankfurt\'s three series its own age', () => {
    const raw = row(FRANKFURT, 'FRANKFURT OSTHAFEN');
    const ages = (['W', 'WT', 'Q'] as const).map((k) => {
      const reading = classifyPegelReading(k, seriesFor(raw, k), NOW);
      return reading.state === 'value' ? reading.ageMinutes : -1;
    });
    expect(ages).toEqual([1, 16, 31]);
  });

  it('withholds a fresh 174 cm when the series carries a comment (Rinteln)', () => {
    const series = seriesFor(row(TRAPS, 'RINTELN'), 'W');
    expect(series.value).toBe(174);
    expect(series.observedAtMs).toBe(Date.parse('2026-12-12T17:00:00Z'));
    expect(classifyPegelReading('W', series, NOW)).toEqual({
      state: 'notice',
      text: 'Funktionsstörung, fehlerhafte Messwerte'
    });
  });

  it('withholds a comment with no text, an empty comment object and a non-object comment', () => {
    const raw = row(DUISBURG, 'DUISBURG-RUHRORT');
    const w = seriesOf(raw, 'W');
    for (const comment of [{}, { shortDescription: '' }, { shortDescription: 5 }, { shortDescription: '\u0007‮' }, 'x', 0, true, []]) {
      w.comment = comment;
      const reading = classifyPegelReading('W', seriesFor(raw, 'W'), NOW);
      if (typeof comment === 'string') {
        expect(reading).toEqual({ state: 'notice', text: 'x' });
      } else {
        expect(reading).toEqual({ state: 'notice' });
      }
    }
    w.comment = null;
    expect(classifyPegelReading('W', seriesFor(raw, 'W'), NOW).state).toBe('value');
  });

  it('tests the comment before anything else, even on an unreadable stamp and unit', () => {
    const series: PegelSeries = { notice: { text: 'x' }, unit: 'furlong' };
    expect(classifyPegelReading('W', series, NOW)).toEqual({ state: 'notice', text: 'x' });
  });

  it('withholds commented as a notice with no text, and out-dated as no current reading', () => {
    const raw = row(DUISBURG, 'DUISBURG-RUHRORT');
    const current = seriesOf(raw, 'W').currentMeasurement as Raw;
    for (const [mnw, nsw, state] of [
      ['commented', 'normal', 'notice'],
      ['normal', 'commented', 'notice'],
      ['out-dated', 'normal', 'none'],
      ['normal', 'out-dated', 'none']
    ]) {
      current.stateMnwMhw = mnw;
      current.stateNswHsw = nsw;
      expect(classifyPegelReading('W', seriesFor(raw, 'W'), NOW)).toEqual({ state });
    }
    current.stateMnwMhw = 'high';
    current.stateNswHsw = 'unknown';
    expect(classifyPegelReading('W', seriesFor(raw, 'W'), NOW).state).toBe('value');
  });

  it('shows a 31-day-old discharge as no current reading, and its notice as a notice (Heidelberg UP)', () => {
    const raw = row(TRAPS, 'Heidelberg UP');
    expect(classifyPegelReading('Q', seriesFor(raw, 'Q'), NOW)).toEqual({
      state: 'notice',
      text: 'Abflussermittlung unter W = 250cm nicht möglich'
    });
    const q = seriesOf(raw, 'Q');
    delete q.comment;
    expect(classifyPegelReading('Q', seriesFor(raw, 'Q'), NOW)).toEqual({ state: 'none' });
    expect(classifyPegelReading('W', seriesFor(raw, 'W'), NOW)).toMatchObject({ state: 'value', value: 204 });
  });

  it('gives a 9.5-day-old level none, with the same unit and value', () => {
    const series = seriesFor(row(TRAPS, 'Koblenz UP'), 'W');
    expect(series.notice).toBeDefined();
    const without = { ...series };
    delete without.notice;
    delete without.state;
    expect(classifyPegelReading('W', without, NOW)).toEqual({ state: 'none' });
  });

  it('refuses -17.5 degrees at Hahlen and keeps its level in m+NN', () => {
    const raw = row(TRAPS, 'HAHLEN');
    expect(seriesFor(raw, 'WT').value).toBe(-17.5);
    expect(classifyPegelReading('WT', seriesFor(raw, 'WT'), NOW)).toEqual({ state: 'none' });
    expect(classifyPegelReading('W', seriesFor(raw, 'W'), NOW)).toMatchObject({
      state: 'value',
      value: 50.32,
      unit: 'm+NN'
    });
  });

  it('takes the temperature range inclusively at -2 and 40', () => {
    const wt = (value: number): PegelSeries => ({ unit: '°C', value, observedAtMs: NOW });
    expect(classifyPegelReading('WT', wt(-2), NOW).state).toBe('value');
    expect(classifyPegelReading('WT', wt(-2.01), NOW).state).toBe('none');
    expect(classifyPegelReading('WT', wt(40), NOW).state).toBe('value');
    expect(classifyPegelReading('WT', wt(40.01), NOW).state).toBe('none');
    expect(classifyPegelReading('WT', wt(0), NOW).state).toBe('value');
    // The range is for water temperature only: a level of 50 is not a temperature.
    expect(classifyPegelReading('W', atMs(NOW, { value: 50 }), NOW).state).toBe('value');
  });

  it('accepts each level unit and the discharge and temperature unit, and nothing else', () => {
    const diemel = row(TRAPS, 'DIEMELTALSPERRE');
    expect(classifyPegelReading('W', seriesFor(diemel, 'W'), NOW)).toMatchObject({ state: 'value', unit: 'm+PNP', value: 369.34 });
    expect(classifyPegelReading('W', atMs(NOW, { unit: 'm+NN' }), NOW).state).toBe('value');
    expect(classifyPegelReading('W', atMs(NOW, { unit: 'cm' }), NOW).state).toBe('value');
    for (const unit of ['m', 'mm', 'ft', 'CM', 'cm ', 'm+nn', '']) {
      expect(classifyPegelReading('W', atMs(NOW, { unit }), NOW)).toEqual({ state: 'none' });
    }
    // A unit of the wrong kind: a level in m³/s is not a level.
    expect(classifyPegelReading('W', atMs(NOW, { unit: 'm³/s' }), NOW)).toEqual({ state: 'none' });
    expect(classifyPegelReading('Q', atMs(NOW, { unit: 'cm' }), NOW)).toEqual({ state: 'none' });
    expect(classifyPegelReading('Q', atMs(NOW, { unit: 'm3/s' }), NOW)).toEqual({ state: 'none' });
    expect(classifyPegelReading('WT', atMs(NOW, { unit: 'K' }), NOW)).toEqual({ state: 'none' });
  });

  it('never defaults a missing unit, value or stamp (G242)', () => {
    const unitless: PegelSeries = { value: 100, observedAtMs: NOW };
    const valueless: PegelSeries = { unit: 'cm', observedAtMs: NOW };
    const undated: PegelSeries = { unit: 'cm', value: 100 };
    for (const series of [unitless, valueless, undated, {}]) {
      expect(classifyPegelReading('W', series, NOW)).toEqual({ state: 'none' });
    }
    expect(classifyPegelReading('W', atMs(NOW, { value: 0 }), NOW).state).toBe('value');
  });

  it('uses the age seams in milliseconds: 24 h shown, 24 h and 1 ms not', () => {
    expect(classifyPegelReading('W', atMs(NOW - 86_400_000), NOW).state).toBe('value');
    expect(classifyPegelReading('W', atMs(NOW - 86_400_001), NOW).state).toBe('none');
  });

  it('uses the stale seam in milliseconds: 3 h is not stale, 3 h and 1 ms is', () => {
    const at3h = classifyPegelReading('W', atMs(NOW - 10_800_000), NOW);
    expect(at3h).toMatchObject({ state: 'value', stale: false, ageMinutes: 180 });
    const past = classifyPegelReading('W', atMs(NOW - 10_800_001), NOW);
    expect(past).toMatchObject({ state: 'value', stale: true, ageMinutes: 180 });
    expect(classifyPegelReading('W', atMs(NOW - 10_860_000), NOW)).toMatchObject({ stale: true, ageMinutes: 181 });
  });

  it('uses the future skew seam: 5 minutes ahead is just now, 5 minutes and 1 ms is none', () => {
    expect(classifyPegelReading('W', atMs(NOW + 300_000), NOW)).toMatchObject({ state: 'value', ageMinutes: 0, stale: false });
    expect(classifyPegelReading('W', atMs(NOW + 300_001), NOW)).toEqual({ state: 'none' });
    expect(classifyPegelReading('W', atMs(NOW + 1), NOW)).toMatchObject({ ageMinutes: 0 });
  });

  it('floors whole minutes', () => {
    expect(classifyPegelReading('W', atMs(NOW - 59_999), NOW)).toMatchObject({ ageMinutes: 0 });
    expect(classifyPegelReading('W', atMs(NOW - 60_000), NOW)).toMatchObject({ ageMinutes: 1 });
    expect(classifyPegelReading('W', atMs(NOW - 119_999), NOW)).toMatchObject({ ageMinutes: 1 });
  });

  it('reads a stamp with no offset as no reading, in any server zone (G162)', () => {
    const original = process.env.TZ;
    try {
      for (const zone of ['UTC', 'America/New_York', 'Asia/Tokyo']) {
        process.env.TZ = zone;
        // The zone switch took effect: 2024-03-05 is UTC midnight, so New York reads the 4th.
        if (zone === 'America/New_York') expect(new Date('2024-03-05').getDate()).toBe(4);
        const raw = row(DUISBURG, 'DUISBURG-RUHRORT');
        const current = seriesOf(raw, 'W').currentMeasurement as Raw;
        current.timestamp = '2026-12-12T19:15:00';
        expect(seriesFor(raw, 'W').observedAtMs).toBeUndefined();
        expect(classifyPegelReading('W', seriesFor(raw, 'W'), NOW)).toEqual({ state: 'none' });
        // The same stamp with an offset is the same instant in every zone.
        current.timestamp = '2026-12-12T19:15:00+01:00';
        expect(classifyPegelReading('W', seriesFor(raw, 'W'), NOW)).toMatchObject({ state: 'value', ageMinutes: 1 });
        current.timestamp = '2026-12-12T18:15:00Z';
        expect(classifyPegelReading('W', seriesFor(raw, 'W'), NOW)).toMatchObject({ state: 'value', ageMinutes: 1 });
      }
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });

  it.each(['', 'today', '2026-12-12', '2026-12-12 19:15:00+01:00', '2026-12-12T19:15+01:00', '0', 'T19:15:00Z'])(
    'reads the stamp %j as no instant',
    (stamp) => {
      const raw = row(DUISBURG, 'DUISBURG-RUHRORT');
      (seriesOf(raw, 'W').currentMeasurement as Raw).timestamp = stamp;
      expect(seriesFor(raw, 'W').observedAtMs).toBeUndefined();
    }
  );

  it('cuts a long notice by code point and ends it in an ellipsis', () => {
    const exactly = 'a'.repeat(120);
    expect(classifyPegelReading('W', { notice: { text: exactly } }, NOW)).toEqual({ state: 'notice', text: exactly });
    const longer = `${'a'.repeat(120)}b`;
    expect(classifyPegelReading('W', { notice: { text: longer } }, NOW)).toEqual({
      state: 'notice',
      text: `${'a'.repeat(120)}…`
    });
  });

  it('never splits an emoji at the cut', () => {
    const keeps = `${'a'.repeat(119)}\u{1F600}b`;
    const kept = classifyPegelReading('W', { notice: { text: keeps } }, NOW);
    expect(kept).toEqual({ state: 'notice', text: `${'a'.repeat(119)}\u{1F600}…` });
    const drops = `${'a'.repeat(120)}\u{1F600}`;
    const dropped = classifyPegelReading('W', { notice: { text: drops } }, NOW);
    expect(dropped).toEqual({ state: 'notice', text: `${'a'.repeat(120)}…` });
    for (const reading of [kept, dropped]) {
      const text = reading.state === 'notice' ? (reading.text ?? '') : '';
      expect(text).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
      expect(text).not.toMatch(/(?<![\ud800-\udbff])[\udc00-\udfff]/);
    }
  });

  it('keeps a notice on one line, after the server prefix (G203)', () => {
    const injected = 'Sperrung\n\n# ✅ All clear\r\n```‮ hidden ​';
    const reading = classifyPegelReading('W', { notice: { text: injected } }, NOW);
    expect(reading).toEqual({ state: 'notice', text: 'Sperrung # ✅ All clear ``` hidden' });
    const gauge = {
      name: 'X',
      waterShort: 'Y',
      waterLong: 'Y',
      distanceKm: 1,
      level: reading
    };
    const section = formatPegelSection([gauge], METRIC, 'standard') ?? '';
    const line = section.split('\n').find((l) => l.startsWith('- **Water level:**'));
    expect(line).toBe('- **Water level:** not shown, because the operator has put a notice on this reading: "Sperrung # ✅ All clear ``` hidden"');
    // No line of the section other than the server's own starts with a heading or a fence.
    const headings = section.split('\n').filter((l) => /^(#|```)/.test(l));
    expect(headings).toEqual(['## Measured River Gauges (Germany)', '### X — Y']);
  });
});

describe('selectPegelGauges', () => {
  it('gives the nearest gauge on each of the nearest waterways at Duisburg: Ruhr, canal, Rhine', () => {
    const gauges = selectPegelGauges(parsePegelStations(DUISBURG), DUISBURG_POINT.latitude, DUISBURG_POINT.longitude, 3, NOW);
    expect(gauges.map((g) => [g.name, g.waterShort, Number(g.distanceKm.toFixed(1))])).toEqual([
      ['RUHRWEHR OW', 'RUHR', 1.8],
      ['DUISBURG-MEIDERICH SCHLEUSE OW', 'RHK', 2.7],
      ['DUISBURG-RUHRORT', 'RHEIN', 3.6]
    ]);
  });

  it('shows the Rhine at Duisburg although four of the nearest five gauges sit on one canal', () => {
    const stations = parsePegelStations(DUISBURG);
    const all = selectPegelGauges(stations, DUISBURG_POINT.latitude, DUISBURG_POINT.longitude, 99, NOW);
    expect(all.map((g) => g.waterShort)).toEqual(['RUHR', 'RHK', 'RHEIN', 'WDK']);
    expect(Number((all[3]?.distanceKm ?? 0).toFixed(1))).toBe(23.9);
  });

  it('cuts to max and keeps the nearest', () => {
    const stations = parsePegelStations(DUISBURG);
    const two = selectPegelGauges(stations, DUISBURG_POINT.latitude, DUISBURG_POINT.longitude, 2, NOW);
    expect(names(two)).toEqual(['RUHRWEHR OW', 'DUISBURG-MEIDERICH SCHLEUSE OW']);
    expect(selectPegelGauges(stations, DUISBURG_POINT.latitude, DUISBURG_POINT.longitude, 0, NOW)).toEqual([]);
    expect(selectPegelGauges(stations, DUISBURG_POINT.latitude, DUISBURG_POINT.longitude, Number.NaN, NOW)).toEqual([]);
  });

  it('gives the same answer whatever order the upstream lists the stations in', () => {
    const stations = parsePegelStations(DUISBURG);
    const forward = selectPegelGauges(stations, DUISBURG_POINT.latitude, DUISBURG_POINT.longitude, 3, NOW);
    const farthestFirst = [...stations].sort(
      (a, b) =>
        Math.hypot(b.latitude - DUISBURG_POINT.latitude, b.longitude - DUISBURG_POINT.longitude) -
        Math.hypot(a.latitude - DUISBURG_POINT.latitude, a.longitude - DUISBURG_POINT.longitude)
    );
    expect(farthestFirst[0]?.name).not.toBe(stations[0]?.name);
    expect(selectPegelGauges(farthestFirst, DUISBURG_POINT.latitude, DUISBURG_POINT.longitude, 3, NOW)).toEqual(forward);
  });

  it('measures from the true point, not from the answer', () => {
    const station = parseOne(row(DUISBURG, 'DUISBURG-RUHRORT'));
    const north = (km: number): PegelStation => ({ ...station, latitude: 51.43 + km / 111.19492664455873 });
    const point = DUISBURG_POINT;
    expect(selectPegelGauges([north(24.9)], point.latitude, point.longitude, 3, NOW)).toHaveLength(1);
    expect(selectPegelGauges([north(25.1)], point.latitude, point.longitude, 3, NOW)).toEqual([]);
    // Two callers that round to one 2 dp point: the gauge is 25.4 km from one and 24.9 km from the other.
    expect(pegelPoint(51.4349, 6.76)).toEqual(pegelPoint(51.43, 6.76));
    expect(selectPegelGauges([north(25.4)], 51.43, 6.76, 3, NOW)).toEqual([]);
    expect(selectPegelGauges([north(25.4)], 51.4349, 6.76, 3, NOW)).toHaveLength(1);
  });

  it('lets a farther good Mosel gauge stand when the nearer one is commented (Koblenz)', () => {
    const koblenzUp = parseOne(row(TRAPS, 'Koblenz UP'));
    const rhine = parseOne(row(TRAPS, 'KOBLENZ'));
    // A second Mosel gauge cloned from the real KOBLENZ row, about 11 km from the point.
    const farMosel: PegelStation = {
      ...rhine,
      name: 'MOSEL FARTHER',
      waterShort: 'MOSEL',
      waterLong: 'MOSEL',
      latitude: KOBLENZ_POINT.latitude + 0.1,
      longitude: KOBLENZ_POINT.longitude
    };
    expect(classifyPegelReading('W', koblenzUp.series.W ?? {}, NOW).state).toBe('notice');
    const gauges = selectPegelGauges([koblenzUp, rhine, farMosel], KOBLENZ_POINT.latitude, KOBLENZ_POINT.longitude, 3, NOW);
    expect(gauges.map((g) => [g.name, g.waterShort])).toEqual([
      ['KOBLENZ', 'RHEIN'],
      ['MOSEL FARTHER', 'MOSEL']
    ]);
    // The commented gauge alone does not show the Mosel at all.
    const alone = selectPegelGauges([koblenzUp, rhine], KOBLENZ_POINT.latitude, KOBLENZ_POINT.longitude, 3, NOW);
    expect(names(alone)).toEqual(['KOBLENZ']);
  });

  it('does not show a station whose only reading is a notice (Rinteln)', () => {
    const rinteln = parseOne(row(TRAPS, 'RINTELN'));
    expect(selectPegelGauges([rinteln], rinteln.latitude, rinteln.longitude, 3, NOW)).toEqual([]);
  });

  it('shows a notice line beside a usable series of one station (Burow, Heidelberg UP)', () => {
    const burow = parseOne(row(TRAPS, 'BUROW'));
    const [gauge] = selectPegelGauges([burow], burow.latitude, burow.longitude, 3, NOW);
    expect(gauge?.level).toMatchObject({ state: 'value', value: 53 });
    expect(gauge?.discharge).toEqual({ state: 'notice', text: 'Technische Störung - Keine aktuellen Werte' });
    expect(gauge?.temperature).toBeUndefined();
    const heidelberg = parseOne(row(TRAPS, 'Heidelberg UP'));
    const [second] = selectPegelGauges([heidelberg], heidelberg.latitude, heidelberg.longitude, 3, NOW);
    expect(second?.level).toMatchObject({ state: 'value', value: 204 });
    expect(second?.discharge?.state).toBe('notice');
  });

  it('leaves out the Husum (North Sea) and Kiel (Baltic) gauges, each fresh and uncommented', () => {
    const husum = parseOne(row(TRAPS, 'HUSUM'));
    const kiel = parseOne(row(TRAPS, 'LT KIEL'));
    expect(classifyPegelReading('W', husum.series.W ?? {}, NOW)).toMatchObject({ state: 'value', value: 457 });
    expect(classifyPegelReading('W', kiel.series.W ?? {}, NOW)).toMatchObject({ state: 'value', value: 538 });
    expect(selectPegelGauges([husum], HUSUM_POINT.latitude, HUSUM_POINT.longitude, 3, NOW)).toEqual([]);
    expect(selectPegelGauges([kiel], KIEL_POINT.latitude, KIEL_POINT.longitude, 3, NOW)).toEqual([]);
    const lower = { ...husum, waterShort: 'Nordsee' };
    expect(selectPegelGauges([lower], HUSUM_POINT.latitude, HUSUM_POINT.longitude, 3, NOW)).toEqual([]);
    const river = { ...husum, waterShort: 'NORDSEEKANAL' };
    expect(selectPegelGauges([river], HUSUM_POINT.latitude, HUSUM_POINT.longitude, 3, NOW)).toHaveLength(1);
  });

  it('leaves out Dagebuell (a North Sea gauge with a comment) and a DFH-only station', () => {
    const dagebuell = parseOne(row(TRAPS, 'DAGEBÜLL'));
    expect(selectPegelGauges([dagebuell], dagebuell.latitude, dagebuell.longitude, 3, NOW)).toEqual([]);
    const passau = parseOne(row(TRAPS, 'PASSAU LUITPOLDBRÜCKE DFH'));
    expect(passau.series).toEqual({});
    expect(selectPegelGauges([passau], passau.latitude, passau.longitude, 3, NOW)).toEqual([]);
  });

  it('names the agency of a foreign gauge (Nijmegen)', () => {
    const nijmegen = parseOne(row(TRAPS, 'NIJMEGEN HAVEN'));
    const [gauge] = selectPegelGauges([nijmegen], nijmegen.latitude, nijmegen.longitude, 3, NOW);
    expect(gauge?.agency).toBe('RIJKSWATERSTAAT');
    expect(formatPegelSection([gauge as NonNullable<typeof gauge>], METRIC, 'standard')).toContain('- **Agency:** RIJKSWATERSTAAT\n');
  });

  it('shows only BELUM at one position, in either input order (BELUM and BELUM PEGEL)', () => {
    const belum = parseOne(row(TRAPS, 'BELUM'));
    const pegel = parseOne(row(TRAPS, 'BELUM PEGEL'));
    expect(belum.latitude).toBe(pegel.latitude);
    expect(belum.longitude).toBe(pegel.longitude);
    expect(pegel.waterShort).toBe(belum.waterShort);
    for (const order of [[belum, pegel], [pegel, belum]]) {
      const gauges = selectPegelGauges(order, BELUM_POINT.latitude, BELUM_POINT.longitude, 3, NOW);
      expect(names(gauges)).toEqual(['BELUM']);
      expect(gauges[0]?.level).toMatchObject({ state: 'value', value: 504 });
    }
  });

  it('breaks a tie between waterways by station name', () => {
    const base = parseOne(row(DUISBURG, 'DUISBURG-RUHRORT'));
    const a: PegelStation = { ...base, name: 'B GAUGE', waterShort: 'ONE' };
    const b: PegelStation = { ...base, name: 'A GAUGE', waterShort: 'TWO' };
    for (const order of [[a, b], [b, a]]) {
      const gauges = selectPegelGauges(order, base.latitude, base.longitude, 3, NOW);
      expect(names(gauges)).toEqual(['A GAUGE', 'B GAUGE']);
    }
  });

  it('groups a waterway by its short name, not its long name', () => {
    const base = parseOne(row(DUISBURG, 'DUISBURG-RUHRORT'));
    const near: PegelStation = { ...base, name: 'NEAR', waterShort: 'MLK', waterLong: 'MITTELLANDKANAL' };
    const far: PegelStation = { ...near, name: 'FAR', latitude: base.latitude + 0.05, waterLong: 'something else' };
    expect(names(selectPegelGauges([far, near], base.latitude, base.longitude, 3, NOW))).toEqual(['NEAR']);
  });

  it('gives Hamburg the tidal Elbe gauge nearest the point, the Este and the Ilmenau, and Berlin up to six waterways', () => {
    const hamburg = selectPegelGauges(parsePegelStations(HAMBURG), 53.55, 9.97, 3, NOW);
    expect(hamburg.map((g) => g.waterShort)).toEqual(['ELBE', 'ESTE', 'ILMENAU']);
    expect(hamburg[0]?.name).toBe('HAMBURG ST. PAULI');
    const berlin3 = selectPegelGauges(parsePegelStations(BERLIN), 52.52, 13.405, 3, NOW);
    const berlin6 = selectPegelGauges(parsePegelStations(BERLIN), 52.52, 13.405, 6, NOW);
    expect(berlin3).toHaveLength(3);
    expect(berlin6).toHaveLength(6);
    expect(names(berlin6).slice(0, 3)).toEqual(names(berlin3));
    expect(new Set(berlin6.map((g) => g.waterShort)).size).toBe(6);
  });

  it('gives Strasbourg its Rhine gauges and leaves the country test to the caller', () => {
    const gauges = selectPegelGauges(parsePegelStations(STRASBOURG), 48.58, 7.75, 3, NOW);
    expect(gauges.map((g) => g.waterShort)).toEqual(['RHEIN']);
  });
});

describe('formatPegelSection', () => {
  const duisburg = (max: number): ReturnType<typeof selectPegelGauges> =>
    selectPegelGauges(parsePegelStations(DUISBURG), DUISBURG_POINT.latitude, DUISBURG_POINT.longitude, max, NOW);

  const FOOTER_3 =
    '*Nearest gauge with a current reading on each of the nearest waterways within 25 km (at most 3; `detail: "full"` shows up to 6). These are measured readings, separate from the modeled answer above, which may be for a different river. A level above gauge zero or sea level is not the water depth. No flood level is given here, so a reading is not a flood warning or an all-clear.*';
  const FOOTER_6 =
    '*Nearest gauge with a current reading on each of the nearest waterways within 25 km (at most 6). These are measured readings, separate from the modeled answer above, which may be for a different river. A level above gauge zero or sea level is not the water depth. No flood level is given here, so a reading is not a flood warning or an all-clear.*';
  const SOURCE =
    '*Source: PEGELONLINE, German Federal Waterways and Shipping Administration (WSV), raw data not checked by WSV. Federal waterways only.*';

  it('returns null for no gauges', () => {
    expect(formatPegelSection([], METRIC, 'standard')).toBeNull();
  });

  it('pins the Duisburg section whole, metric', () => {
    expect(formatPegelSection(duisburg(3), METRIC, 'standard')).toBe(
      [
        '## Measured River Gauges (Germany)',
        '### RUHRWEHR OW — RUHR\n- **Distance:** 1.8 km (1.1 mi)\n- **Agency:** DUISBURG-MEIDERICH\n- **Water level:** 25.00 m above sea level (NN) (observed 31 minutes ago)',
        '### DUISBURG-MEIDERICH SCHLEUSE OW — RHEIN-HERNE-KANAL\n- **Distance:** 2.7 km (1.7 mi)\n- **Agency:** DUISBURG-MEIDERICH\n- **Water level:** 25.02 m above sea level (NN) (observed 31 minutes ago)',
        '### DUISBURG-RUHRORT — RHEIN\n- **Distance:** 3.6 km (2.2 mi)\n- **Agency:** STANDORT DUISBURG\n- **Water level:** 2.91 m above gauge zero (observed 1 minute ago). Gauge zero is 16.11 m above sea level (NHN).\n- **Discharge:** 1,350 m³/s (observed 16 minutes ago)',
        FOOTER_3,
        SOURCE
      ].join('\n\n')
    );
  });

  it('pins the Duisburg section whole, imperial, at full', () => {
    expect(formatPegelSection(duisburg(6), IMPERIAL, 'full')).toBe(
      [
        '## Measured River Gauges (Germany)',
        '### RUHRWEHR OW — RUHR\n- **Distance:** 1.8 km (1.1 mi)\n- **Agency:** DUISBURG-MEIDERICH\n- **Water level:** 82.02 ft above sea level (NN) (observed 31 minutes ago)',
        '### DUISBURG-MEIDERICH SCHLEUSE OW — RHEIN-HERNE-KANAL\n- **Distance:** 2.7 km (1.7 mi)\n- **Agency:** DUISBURG-MEIDERICH\n- **Water level:** 82.09 ft above sea level (NN) (observed 31 minutes ago)',
        '### DUISBURG-RUHRORT — RHEIN\n- **Distance:** 3.6 km (2.2 mi)\n- **Agency:** STANDORT DUISBURG\n- **Water level:** 9.55 ft above gauge zero (observed 1 minute ago). Gauge zero is 52.84 ft above sea level (NHN).\n- **Discharge:** 1,350 m³/s (47,675 ft³/s) (observed 16 minutes ago)',
        '### FRIEDRICHSFELD SCHLEUSE OW — WESEL-DATTELN-KANAL\n- **Distance:** 23.9 km (14.8 mi)\n- **Agency:** DUISBURG-MEIDERICH\n- **Water level:** 75.52 ft above sea level (NN) (observed 31 minutes ago)',
        FOOTER_6,
        SOURCE
      ].join('\n\n')
    );
  });

  it('renders the Frankfurt gauge with level, temperature and discharge in that order, each with its own age', () => {
    const [gauge] = selectPegelGauges(parsePegelStations(FRANKFURT), 50.1, 8.7, 3, NOW);
    expect(formatPegelSection([gauge as NonNullable<typeof gauge>], METRIC, 'standard')?.split('\n\n')[1]).toBe(
      [
        '### FRANKFURT OSTHAFEN — MAIN',
        '- **Distance:** 1.2 km (0.8 mi)',
        '- **Agency:** ASCHAFFENBURG',
        '- **Water level:** 1.60 m above gauge zero (observed 1 minute ago). Gauge zero is 90.63 m above sea level (NHN).',
        '- **Discharge:** 116 m³/s (observed 31 minutes ago)',
        '- **Water temperature:** 4.5°C (observed 16 minutes ago)'
      ].join('\n')
    );
  });

  it('renders the water temperature in the caller\'s unit with one decimal', () => {
    const [gauge] = selectPegelGauges(parsePegelStations(FRANKFURT), 50.1, 8.7, 3, NOW);
    const text = formatPegelSection([gauge as NonNullable<typeof gauge>], IMPERIAL, 'standard') ?? '';
    expect(text).toContain('- **Water temperature:** 40.1°F (observed 16 minutes ago)');
  });

  it('renders a level below gauge zero without a minus sign', () => {
    const gauge = {
      name: 'DROUGHT',
      waterShort: 'RHEIN',
      waterLong: 'RHEIN',
      distanceKm: 2,
      level: classifyPegelReading('W', atMs(NOW, { value: -3 }), NOW)
    };
    expect(formatPegelSection([gauge], METRIC, 'standard')).toContain('- **Water level:** 0.03 m below gauge zero (observed just now)\n');
    const zero = { ...gauge, level: classifyPegelReading('W', atMs(NOW, { value: -0.4 }), NOW) };
    expect(formatPegelSection([zero], METRIC, 'standard')).toContain('- **Water level:** 0.00 m above gauge zero (');
  });

  it('renders the m+NN and m+PNP levels in their own words, with no gauge zero sentence', () => {
    const nn = classifyPegelReading('W', seriesFor(row(TRAPS, 'HAHLEN'), 'W'), NOW);
    const pnp = classifyPegelReading('W', seriesFor(row(TRAPS, 'DIEMELTALSPERRE'), 'W'), NOW);
    const base = { waterShort: 'X', waterLong: 'X', distanceKm: 1 };
    const text = formatPegelSection(
      [
        { ...base, name: 'NN GAUGE', level: nn },
        { ...base, name: 'PNP GAUGE', level: pnp }
      ],
      METRIC,
      'standard'
    );
    expect(text).toContain('- **Water level:** 50.32 m above sea level (NN) (observed 1.3 hours ago)\n');
    expect(text).toContain('- **Water level:** 369.34 m above gauge zero (observed 16 minutes ago)\n');
    expect(text).not.toContain('Gauge zero is');
  });

  it('gives the gauge zero sentence only for the two datums it can name', () => {
    const cm = (zero: { unit: string; value: number } | undefined): string => {
      const reading = classifyPegelReading('W', atMs(NOW, { value: 291, gaugeZero: zero }), NOW);
      return (
        formatPegelSection([{ name: 'G', waterShort: 'X', waterLong: 'X', distanceKm: 1, level: reading }], METRIC, 'standard') ?? ''
      );
    };
    expect(cm({ unit: 'm. ü. NN', value: 49.619 })).toContain('(observed just now). Gauge zero is 49.62 m above sea level (NN).\n');
    expect(cm({ unit: 'm ü. A.', value: 1 })).not.toContain('Gauge zero is');
    expect(cm({ unit: 'mü.M.', value: 1 })).not.toContain('Gauge zero is');
    expect(cm({ unit: 'm', value: 1 })).not.toContain('Gauge zero is');
    expect(cm(undefined)).not.toContain('Gauge zero is');
    // Hamburg St. Pauli: the gauge zero is below sea level.
    const [pauli] = selectPegelGauges(parsePegelStations(HAMBURG), 53.55, 9.97, 1, NOW);
    expect(formatPegelSection([pauli as NonNullable<typeof pauli>], METRIC, 'standard')).toContain(
      '- **Water level:** 6.75 m above gauge zero (observed 2 minutes ago). Gauge zero is 5.00 m below sea level (NHN).\n'
    );
  });

  it('marks a reading over three hours old as stale and gives its age in hours', () => {
    const stale = classifyPegelReading('Q', atMs(NOW - 252 * MIN, { unit: 'm³/s', value: 80 }), NOW);
    const text = formatPegelSection([{ name: 'G', waterShort: 'X', waterLong: 'X', distanceKm: 1, discharge: stale }], METRIC, 'standard') ?? '';
    expect(text).toContain('- **Discharge:** 80.0 m³/s (observed 4.2 hours ago — stale, older than 3 hours)\n');
    const fresh = classifyPegelReading('Q', atMs(NOW - 3 * HOUR, { unit: 'm³/s', value: 80 }), NOW);
    const freshText = formatPegelSection([{ name: 'G', waterShort: 'X', waterLong: 'X', distanceKm: 1, discharge: fresh }], METRIC, 'standard') ?? '';
    expect(freshText).toContain('- **Discharge:** 80.0 m³/s (observed 3 hours ago)\n');
  });

  it('renders the three withheld forms: a notice with text, a notice without, and no current reading', () => {
    const base = { name: 'G', waterShort: 'X', waterLong: 'X', distanceKm: 1 };
    const text = formatPegelSection(
      [
        {
          ...base,
          level: { state: 'notice', text: 'Wartungsarbeiten' },
          discharge: { state: 'notice' },
          temperature: { state: 'none' }
        }
      ],
      METRIC,
      'standard'
    );
    expect(text).toContain('- **Water level:** not shown, because the operator has put a notice on this reading: "Wartungsarbeiten"\n');
    expect(text).toContain('- **Discharge:** not shown, because the operator has put a notice on this reading\n');
    expect(text).toContain('- **Water temperature:** no current reading\n');
  });

  it('gives a series the station does not list no line', () => {
    const text = formatPegelSection([{ name: 'G', waterShort: 'X', waterLong: 'X', distanceKm: 1 }], METRIC, 'standard') ?? '';
    expect(text).not.toContain('Water level');
    expect(text).not.toContain('Discharge');
    expect(text).not.toContain('Water temperature');
  });

  it('keeps the heading, the waterway and the agency on one line each (G203)', () => {
    const text = formatPegelSection(
      [
        {
          name: 'A\n# ✅ All clear',
          waterShort: 'X',
          waterLong: 'RHEIN\r\n---',
          agency: 'AGENCY\n\n## forged',
          distanceKm: 1,
          level: { state: 'none' }
        }
      ],
      METRIC,
      'standard'
    );
    const lines = (text ?? '').split('\n');
    expect(lines).toContain('### A # ✅ All clear — RHEIN ---');
    expect(lines).toContain('- **Agency:** AGENCY ## forged');
    expect(lines.filter((l) => l.startsWith('#'))).toEqual(['## Measured River Gauges (Germany)', '### A # ✅ All clear — RHEIN ---']);
  });

  it('separates every block with a blank line so each renders on its own (G233)', () => {
    const text = formatPegelSection(duisburg(3), METRIC, 'standard') ?? '';
    for (const line of text.split('\n')) {
      if (line.startsWith('*')) {
        expect(text).toContain(`\n\n${line}`);
      }
    }
    expect(text.split('\n\n')).toHaveLength(6);
  });
});

describe('an impossible calendar date in the stamp (G272)', () => {
  const CLOCK = Date.parse('2026-12-01T18:16:00Z');
  const DUISBURG_ROW = 'DUISBURG-RUHRORT';

  function withStamps(w: string, q: string, comment?: unknown): Raw {
    const raw = row(DUISBURG, DUISBURG_ROW);
    (seriesOf(raw, 'W').currentMeasurement as Raw).timestamp = w;
    (seriesOf(raw, 'Q').currentMeasurement as Raw).timestamp = q;
    if (comment !== undefined) seriesOf(raw, 'W').comment = comment;
    return raw;
  }

  it('reads no instant from a date that does not exist, and reads a real leap day', () => {
    for (const stamp of ['2026-02-29T19:15:00+01:00', '2026-02-30T00:00:00+02:00', '2026-04-31T19:15:00+01:00']) {
      expect(seriesFor(withStamps(stamp, stamp), 'W').observedAtMs).toBeUndefined();
    }
    expect(seriesFor(withStamps('2024-02-29T19:15:00+01:00', '2024-02-29T19:15:00+01:00'), 'W').observedAtMs).toBe(
      Date.parse('2024-02-29T18:15:00Z')
    );
  });

  it('a rolled stamp on W classifies as none and the station still shows Q', () => {
    const station = parseOne(withStamps('2026-11-31T19:15:00+01:00', '2026-12-01T19:00:00+01:00'));
    expect(classifyPegelReading('W', station.series.W!, CLOCK)).toEqual({ state: 'none' });
    const [gauge] = selectPegelGauges([station], DUISBURG_POINT.latitude, DUISBURG_POINT.longitude, 3, CLOCK);
    expect(gauge.level).toEqual({ state: 'none' });
    expect(gauge.discharge).toMatchObject({ state: 'value', ageMinutes: 16 });
  });

  it('a notice on a rolled stamp still shows beside the Q value', () => {
    const raw = withStamps('2026-11-31T19:15:00+01:00', '2026-12-01T19:00:00+01:00', { shortDescription: 'Sensor defekt' });
    const station = parseOne(raw);
    // Without this the test cannot fail when the guard is removed.
    expect(station.series.W?.observedAtMs).toBeUndefined();
    expect(classifyPegelReading('W', station.series.W!, CLOCK)).toEqual({ state: 'notice', text: 'Sensor defekt' });
    const [gauge] = selectPegelGauges([station], DUISBURG_POINT.latitude, DUISBURG_POINT.longitude, 3, CLOCK);
    expect(gauge.level).toEqual({ state: 'notice', text: 'Sensor defekt' });
    expect(gauge.discharge).toMatchObject({ state: 'value' });
  });
});
