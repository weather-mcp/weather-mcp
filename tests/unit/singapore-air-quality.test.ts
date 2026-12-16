/**
 * The pure Singapore air quality module (`src/utils/singaporeAirQuality.ts`): parse, age, PSI words
 * and the section copy. No network, no clock but the one each row hands in.
 *
 * `psi.json` and `pm25.json` are undated live captures (2026-12-16 12:00 +08:00). `psi-haze.json`
 * and `pm25-haze.json` are the haze day 2026-09-15, 24 hourly items each, newest first. Thresholds
 * are literals, never the imported constants (G160).
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import type { UnitPreferences } from '../../src/config/units.js';
import {
  NEA_AIR_MAX_AGE_MS,
  NEA_AIR_RANGE,
  NEA_REGIONS,
  formatSingaporeAirSection,
  parseNeaRegionFile,
  selectNeaRegionReading,
  type NeaAirProduct,
  type NeaRegionFeed
} from '../../src/utils/singaporeAirQuality.js';
import { NEA_UNUSABLE_MESSAGE } from '../../src/utils/singaporeReadings.js';

function raw(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/nea-singapore/${name}.json`, import.meta.url), 'utf8')) as unknown;
}
type Body = { code: number; data: { items: Array<Record<string, unknown>> } & Record<string, unknown> };
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const BASE: UnitPreferences = {
  temperature: 'C',
  windSpeed: 'kmh',
  precipitation: 'mm',
  pressure: 'hPa',
  distance: 'km',
  timeFormat: '12h'
};
const H12 = BASE;
const H24: UnitPreferences = { ...BASE, timeFormat: '24h' };

const HAZE_NOW = Date.parse('2026-09-15T15:51:00Z');
const PSI_HAZE = parseNeaRegionFile('psi', raw('psi-haze'));
const PM25_HAZE = parseNeaRegionFile('pm25', raw('pm25-haze'));
const hazeReadings = () => ({
  psi: selectNeaRegionReading(PSI_HAZE, HAZE_NOW),
  pm25: selectNeaRegionReading(PM25_HAZE, HAZE_NOW)
});

/** A file built around one item with the stamp and group values handed in. */
function bodyOf(product: NeaAirProduct, group: Record<string, unknown>, timestamp = '2026-12-16T12:00:00+08:00'): Body {
  const name = product === 'psi' ? 'psi_twenty_four_hourly' : 'pm25_one_hourly';
  return {
    code: 0,
    data: { regionMetadata: [], items: [{ timestamp, updatedTimestamp: timestamp, readings: { [name]: group } }] }
  };
}
const FIVE = { north: 1, south: 2, east: 3, west: 4, central: 5 };

describe('constants', () => {
  it('pins the limits to literals (G160)', () => {
    expect(NEA_AIR_MAX_AGE_MS).toBe(7_200_000);
    expect(NEA_AIR_RANGE).toEqual({ min: 0, max: 1000 });
    expect([...NEA_REGIONS]).toEqual(['north', 'south', 'east', 'west', 'central']);
  });
});

describe('section copy, pinned whole from the haze day', () => {
  const NOTE =
    "*Measured by NEA and reported for five regions, not for this point. Use the row for the region your town is in (NEA's list: https://www.nea.gov.sg/resources/faqs/pollution-control). Any AQI or PM2.5 elsewhere in this report comes from a model.";
  const NOTE_PSI = " The PSI is Singapore's own index and its words are NEA's. Do not compare it with a US or European AQI.*";
  const licence = (datasets: string) =>
    `*Contains information from the National Environment Agency's ${datasets}, accessed on 2026-09-15 from data.gov.sg, which is made available under the terms of the Singapore Open Data Licence version 1.0 (https://data.gov.sg/open-data-licence).*`;

  it('renders both products on a 12-hour clock', () => {
    expect(formatSingaporeAirSection(hazeReadings(), H12, HAZE_NOW)).toBe(
      [
        '## Air Quality Measured in Singapore (NEA)',
        '',
        '| Region | 24-hour PSI | 1-hour PM2.5 |',
        '|---|---|---|',
        '| North | 86 (Moderate) | 30 μg/m³ |',
        '| South | 82 (Moderate) | 32 μg/m³ |',
        '| East | 95 (Moderate) | 34 μg/m³ |',
        '| West | 101 (Unhealthy) | 31 μg/m³ |',
        '| Central | 115 (Unhealthy) | 41 μg/m³ |',
        '',
        '- **24-hour PSI:** covers the 24 hours to 11:00 PM, Singapore time (51 minutes ago)',
        '- **1-hour PM2.5:** one-hour average, stamped 11:00 PM, Singapore time (51 minutes ago)',
        '',
        NOTE + NOTE_PSI,
        '',
        licence('24-hour PSI and one-hour PM2.5 readings')
      ].join('\n')
    );
  });

  it('renders a 24-hour clock', () => {
    const text = formatSingaporeAirSection(hazeReadings(), H24, HAZE_NOW) ?? '';
    expect(text).toContain('- **24-hour PSI:** covers the 24 hours to 23:00, Singapore time (51 minutes ago)');
    expect(text).toContain('- **1-hour PM2.5:** one-hour average, stamped 23:00, Singapore time (51 minutes ago)');
  });

  it('renders the PSI alone: no PM2.5 column or line, licence names the PSI only', () => {
    expect(formatSingaporeAirSection({ psi: hazeReadings().psi }, H12, HAZE_NOW)).toBe(
      [
        '## Air Quality Measured in Singapore (NEA)',
        '',
        '| Region | 24-hour PSI |',
        '|---|---|',
        '| North | 86 (Moderate) |',
        '| South | 82 (Moderate) |',
        '| East | 95 (Moderate) |',
        '| West | 101 (Unhealthy) |',
        '| Central | 115 (Unhealthy) |',
        '',
        '- **24-hour PSI:** covers the 24 hours to 11:00 PM, Singapore time (51 minutes ago)',
        '',
        NOTE + NOTE_PSI,
        '',
        licence('24-hour PSI readings')
      ].join('\n')
    );
  });

  it('renders PM2.5 alone: no PSI column, line or PSI sentences, licence names PM2.5 only', () => {
    expect(formatSingaporeAirSection({ pm25: hazeReadings().pm25 }, H12, HAZE_NOW)).toBe(
      [
        '## Air Quality Measured in Singapore (NEA)',
        '',
        '| Region | 1-hour PM2.5 |',
        '|---|---|',
        '| North | 30 μg/m³ |',
        '| South | 32 μg/m³ |',
        '| East | 34 μg/m³ |',
        '| West | 31 μg/m³ |',
        '| Central | 41 μg/m³ |',
        '',
        '- **1-hour PM2.5:** one-hour average, stamped 11:00 PM, Singapore time (51 minutes ago)',
        '',
        NOTE + '*',
        '',
        licence('one-hour PM2.5 readings')
      ].join('\n')
    );
  });

  it('is null when neither product has a reading, and has no blank line at either end', () => {
    expect(formatSingaporeAirSection({}, H12, HAZE_NOW)).toBeNull();
    expect(formatSingaporeAirSection({ psi: null, pm25: undefined }, H12, HAZE_NOW)).toBeNull();
    const text = formatSingaporeAirSection(hazeReadings(), H12, HAZE_NOW) ?? '';
    expect(text.startsWith('## ')).toBe(true);
    expect(text.endsWith('*')).toBe(true);
  });

  it('names no distance and calls nothing an AQI inside the table or the time lines', () => {
    const text = formatSingaporeAirSection(hazeReadings(), H12, HAZE_NOW) ?? '';
    for (const line of text.split('\n')) {
      expect(line).not.toMatch(/nearest|\bkm\b|\bmi /);
      if (line.startsWith('|') || line.startsWith('- ')) expect(line).not.toContain('AQI');
    }
    expect(text.toLowerCase()).not.toContain('nearest');
  });
});

describe('parseNeaRegionFile', () => {
  it('parses both undated captures with all five regions', () => {
    const psi = parseNeaRegionFile('psi', raw('psi'));
    const pm25 = parseNeaRegionFile('pm25', raw('pm25'));
    expect(psi.observedAtMs).toBe(Date.parse('2026-12-16T12:00:00+08:00'));
    expect(psi.regions).toEqual({ north: 31, south: 33, east: 34, west: 38, central: 40 });
    expect(pm25.regions).toEqual({ north: 6, south: 9, east: 9, west: 9, central: 6 });
  });

  it('picks the 23:00 item of a 24-item file, also with the list reversed', () => {
    expect(PSI_HAZE.observedAtMs).toBe(Date.parse('2026-09-15T23:00:00+08:00'));
    const reversed = clone(raw('psi-haze')) as Body;
    expect(reversed.data.items).toHaveLength(24);
    reversed.data.items.reverse();
    expect(parseNeaRegionFile('psi', reversed)).toEqual(PSI_HAZE);
    expect(PSI_HAZE.regions).toEqual({ north: 86, south: 82, east: 95, west: 101, central: 115 });
    expect(PM25_HAZE.regions).toEqual({ north: 30, south: 32, east: 34, west: 31, central: 41 });
  });

  it('shows a null, absent, "NA", empty, negative or too-large region as absent, and keeps the other four', () => {
    for (const bad of [null, 'NA', '', -1, 1001, '-1', '1001', true, {}]) {
      const feed = parseNeaRegionFile('psi', bodyOf('psi', { ...FIVE, east: bad }));
      expect(feed.regions).toEqual({ north: 1, south: 2, west: 4, central: 5 });
    }
    const withoutEast: Record<string, unknown> = { ...FIVE };
    delete withoutEast.east;
    expect(parseNeaRegionFile('psi', bodyOf('psi', withoutEast)).regions).toEqual({ north: 1, south: 2, west: 4, central: 5 });
  });

  it('keeps 0, a plain decimal string and 1000', () => {
    const feed = parseNeaRegionFile('pm25', bodyOf('pm25', { north: 0, south: '42', east: 1000, west: '7.5', central: 1 }));
    expect(feed.regions).toEqual({ north: 0, south: 42, east: 1000, west: 7.5, central: 1 });
  });

  it('parses a group of five nulls as a file with nothing to show', () => {
    const feed = parseNeaRegionFile('psi', bodyOf('psi', { north: null, south: null, east: null, west: null, central: null }));
    expect(feed.regions).toEqual({});
    expect(selectNeaRegionReading(feed, feed.observedAtMs)).toBeNull();
    const other = parseNeaRegionFile('pm25', raw('pm25'));
    const now = other.observedAtMs;
    expect(
      formatSingaporeAirSection({ psi: selectNeaRegionReading(feed, now), pm25: null }, H12, now)
    ).toBeNull();
  });

  it('never reads updatedTimestamp or regionMetadata (G180)', () => {
    const body = clone(raw('psi')) as Body;
    let updatedReads = 0;
    let metadataReads = 0;
    const item = body.data.items[0] as Record<string, unknown>;
    Object.defineProperty(item, 'updatedTimestamp', {
      enumerable: true,
      get() {
        updatedReads += 1;
        return '2026-12-16T13:00:00+08:00';
      }
    });
    Object.defineProperty(body.data, 'regionMetadata', {
      enumerable: true,
      get() {
        metadataReads += 1;
        return [];
      }
    });
    parseNeaRegionFile('psi', body);
    expect(updatedReads).toBe(0);
    expect(metadataReads).toBe(0);
  });

  it('refuses a file whose timestamp is gone even when updatedTimestamp is there', () => {
    const body = clone(raw('psi')) as Body;
    delete body.data.items[0]?.timestamp;
    expect(() => parseNeaRegionFile('psi', body)).toThrow('NEA Singapore returned an unusable response');
  });

  it('refuses a stamp with no offset (G162)', () => {
    expect(() => parseNeaRegionFile('psi', bodyOf('psi', FIVE, '2026-12-16T12:00:00'))).toThrow();
  });

  it('reads the PSI group and never a sub-index, which equals it in every capture', () => {
    const body = clone(raw('psi')) as Body;
    const readings = body.data.items[0].readings as Record<string, Record<string, unknown>>;
    readings.psi_twenty_four_hourly.north = 101;
    readings.pm25_sub_index.north = 50;
    expect(parseNeaRegionFile('psi', body).regions.north).toBe(101);
    delete (readings as Record<string, unknown>).psi_twenty_four_hourly;
    expect(() => parseNeaRegionFile('psi', body)).toThrow(NEA_UNUSABLE_MESSAGE);
  });

  it('takes the first item when two share the newest stamp (G13)', () => {
    const item = (north: number, timestamp: string) =>
      bodyOf('psi', { ...FIVE, north }, timestamp).data.items[0];
    const older = item(70, '2026-12-16T11:00:00+08:00');
    const a = item(80, '2026-12-16T12:00:00+08:00');
    const b = item(90, '2026-12-16T12:00:00+08:00');
    const north = (items: Array<Record<string, unknown>>) =>
      parseNeaRegionFile('psi', { code: 0, data: { items } }).regions.north;
    expect(north([older, a, b])).toBe(80);
    expect(north([older, b, a])).toBe(90);
  });

  it('refuses a date that does not exist, and reads a real 29 February (G272)', () => {
    for (const stamp of ['2026-02-29T12:00:00+08:00', '2026-04-31T12:00:00+08:00']) {
      expect(() => parseNeaRegionFile('psi', bodyOf('psi', FIVE, stamp)), stamp).toThrow(NEA_UNUSABLE_MESSAGE);
    }
    expect(parseNeaRegionFile('psi', bodyOf('psi', FIVE, '2024-02-29T12:00:00+08:00')).observedAtMs).toBe(
      Date.parse('2024-02-29T04:00:00Z')
    );
  });

  describe('refusals', () => {
    const refused: Array<[string, () => unknown]> = [
      ['the 404 body', () => raw('not-found')],
      ['an empty string', () => ''],
      ['null', () => null],
      ['an array', () => []],
      ['code 1 beside good data', () => ({ ...(clone(raw('psi')) as Body), code: 1 })],
      ['no items', () => ({ code: 0, data: { items: [] } })],
      [
        '501 items',
        () => {
          const body = clone(raw('psi')) as Body;
          body.data.items = Array.from({ length: 501 }, () => clone(body.data.items[0] as Record<string, unknown>));
          return body;
        }
      ],
      [
        'an item with no readings',
        () => ({ code: 0, data: { items: [{ timestamp: '2026-12-16T12:00:00+08:00' }] } })
      ],
      [
        'a missing group',
        () => ({ code: 0, data: { items: [{ timestamp: '2026-12-16T12:00:00+08:00', readings: { other: FIVE } }] } })
      ],
      ['a group of unknown keys', () => bodyOf('psi', { a: 1, b: 2 })],
      ['a group that is not an object', () => bodyOf('psi', 5 as unknown as Record<string, unknown>)]
    ];
    for (const [name, make] of refused) {
      it(`refuses ${name}`, () => {
        expect(() => parseNeaRegionFile('psi', make())).toThrow('NEA Singapore returned an unusable response');
      });
    }

    it('refuses the pm25 body read as psi, and the psi body read as pm25', () => {
      expect(() => parseNeaRegionFile('psi', raw('pm25'))).toThrow();
      expect(() => parseNeaRegionFile('pm25', raw('psi'))).toThrow();
    });

    it('accepts exactly 500 items', () => {
      const body = clone(raw('psi')) as Body;
      body.data.items = Array.from({ length: 500 }, () => clone(body.data.items[0] as Record<string, unknown>));
      expect(parseNeaRegionFile('psi', body).regions.north).toBe(31);
    });
  });
});

describe('selectNeaRegionReading', () => {
  const T = Date.parse('2026-12-16T04:00:00Z');
  const feed: NeaRegionFeed = { observedAtMs: T, regions: { north: 10 } };

  it('shows exactly 2 h old and not 1 ms more (literals, G160)', () => {
    expect(selectNeaRegionReading(feed, T + 7_200_000)?.ageMinutes).toBe(120);
    expect(selectNeaRegionReading(feed, T + 7_200_001)).toBeNull();
  });

  it('shows exactly 5 min ahead as just now and not 1 ms more', () => {
    expect(selectNeaRegionReading(feed, T - 300_000)?.ageMinutes).toBe(0);
    expect(selectNeaRegionReading(feed, T - 300_001)).toBeNull();
  });

  it('floors the age in whole minutes', () => {
    expect(selectNeaRegionReading(feed, T + 59_999)?.ageMinutes).toBe(0);
    expect(selectNeaRegionReading(feed, T + 3_060_000)?.ageMinutes).toBe(51);
  });

  it('is null for a non-finite clock and when no region has a value', () => {
    expect(selectNeaRegionReading(feed, Number.NaN)).toBeNull();
    expect(selectNeaRegionReading({ observedAtMs: T, regions: {} }, T)).toBeNull();
  });

  it('does not replace a future newest item with an older one', () => {
    const body = clone(raw('psi-haze')) as Body;
    const future = clone(body.data.items[0] as Record<string, unknown>);
    future.timestamp = '2026-09-16T00:00:00+08:00';
    body.data.items.unshift(future);
    const parsed = parseNeaRegionFile('psi', body);
    expect(parsed.observedAtMs).toBe(Date.parse('2026-09-16T00:00:00+08:00'));
    expect(selectNeaRegionReading(parsed, Date.parse('2026-09-15T00:00:00Z'))).toBeNull();
  });
});

describe('PSI words', () => {
  const word = (value: number): string => {
    const feed: NeaRegionFeed = { observedAtMs: 0, regions: { north: value } };
    const text = formatSingaporeAirSection({ psi: { observedAtMs: 0, ageMinutes: 0, regions: feed.regions } }, H12, 0) ?? '';
    return /\| North \| ([^|]*) \|/.exec(text)?.[1] ?? '';
  };

  it('bands NEA table limits on the integer shown', () => {
    const cases: Array<[number, string]> = [
      [0, '0 (Good)'],
      [50, '50 (Good)'],
      [51, '51 (Moderate)'],
      [100, '100 (Moderate)'],
      [101, '101 (Unhealthy)'],
      [200, '200 (Unhealthy)'],
      [201, '201 (Very unhealthy)'],
      [300, '300 (Very unhealthy)'],
      [301, '301 (Hazardous)'],
      [1000, '1000 (Hazardous)']
    ];
    for (const [value, expected] of cases) expect(word(value)).toBe(expected);
  });

  it('bands the rounded value, not the raw one', () => {
    expect(word(50.4)).toBe('50 (Good)');
    expect(word(50.6)).toBe('51 (Moderate)');
  });

  it('shows not published for an absent region and 0 as 0, in both columns', () => {
    const reading = { observedAtMs: 0, ageMinutes: 0, regions: { north: 0, south: 5 } };
    const text = formatSingaporeAirSection({ psi: reading, pm25: reading }, H12, 0) ?? '';
    expect(text).toContain('| North | 0 (Good) | 0 μg/m³ |');
    expect(text).toContain('| East | not published | not published |');
  });
});
