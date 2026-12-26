/**
 * What the England river report says about the tide: a river gauge with a tidal measure says so and
 * is never set beside a typical range.
 *
 * Raw bodies go through the real `EnvironmentAgencyService` and the real handler; only the HTTP
 * client's `get` is replaced (G286). Distances, limits, names and texts are literals (G160). The
 * clock is fixed, and every station is off the meridian of the query (G269).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

const NOW = Date.parse('2026-12-26T12:00:00Z');

/** Positions around 52.5, -1.5. */
const AT_17_5 = { lat: 52.6, long: -1.3 }; // 17.5 km (10.9 mi)
const AT_23_7 = { lat: 52.5, long: -1.15 }; // 23.7 km (14.7 mi)

interface Measure {
  qualifier: string;
  unitName: string;
  /** Absent: the measure has no reading. */
  value?: number;
  /** Age of the reading in minutes. */
  age: number;
}
const measure = (qualifier: string, unitName: string, value: number, age = 5): Measure => ({ qualifier, unitName, value, age });
const silent = (qualifier: string, unitName: string): Measure => ({ qualifier, unitName, age: 0 });

/** One raw station with its readings. */
interface Sent {
  station: Record<string, unknown>;
  readings: Array<{ measure: string; dateTime: string; value: number }>;
}
function raw(id: string, measures: Measure[], fields: Record<string, unknown>): Sent {
  const readings: Sent['readings'] = [];
  const list = measures.map(({ qualifier, unitName, value, age }, i) => {
    const measureId = `${id}-${i}`;
    if (value !== undefined) {
      readings.push({ measure: measureId, dateTime: new Date(NOW - age * 60_000).toISOString(), value });
    }
    return { '@id': measureId, qualifier, unitName, parameter: 'level' };
  });
  return { station: { notation: id, measures: list, ...fields }, readings };
}

/** A real service whose client answers from `sent`, plus `extra` raw list entries first. */
function serviceFor(sent: Sent[], { extra = [], detailFails = false }: { extra?: unknown[]; detailFails?: boolean } = {}) {
  const service = new EnvironmentAgencyService();
  const get = vi.fn(async (url: string) => {
    if (url.endsWith('/id/stations')) return { data: { items: [...extra, ...sent.map(({ station }) => station)] } };
    if (url.endsWith('/data/readings')) {
      return { data: { items: [...sent.flatMap(({ readings }) => readings), { measure: 'other', dateTime: '2026-12-26T11:50:00Z', value: 1 }] } };
    }
    if (detailFails) throw Object.assign(new Error('down'), { isAxiosError: true, code: 'ECONNABORTED' });
    return { data: { items: { stageScale: { typicalRangeLow: -0.44, typicalRangeHigh: 3.95 } } } };
  });
  (service as unknown as { client: { get: typeof get } }).client.get = get;
  /** The stations whose typical range was asked for. */
  const detailRefs = (): string[] =>
    get.mock.calls.map(([url]) => /\/id\/stations\/([^/?]+)/.exec(url)?.[1]).filter((ref): ref is string => ref !== undefined);
  return { service, get, detailRefs };
}

async function ask(service: EnvironmentAgencyService, args: Record<string, unknown> = {}): Promise<string> {
  const result = await handleGetRiverConditions(
    { latitude: 52.5, longitude: -1.5, source: 'ea', units: 'metric', ...args },
    {} as NOAAService,
    {} as LocationStore,
    {} as GeocodingService,
    {} as OpenMeteoService,
    undefined,
    service
  );
  expect(result.isError).toBeUndefined();
  return textOf(result);
}
const report = (sent: Sent[], args: Record<string, unknown> = {}, options: Parameters<typeof serviceFor>[1] = {}): Promise<string> =>
  ask(serviceFor(sent, options).service, args);

/** One gauge block, from its heading to the empty line that ends it. */
function block(text: string, heading: string): string {
  const start = text.indexOf(`### ${heading}\n`);
  expect(start, `no block "${heading}"`).toBeGreaterThanOrEqual(0);
  return text.slice(start, text.indexOf('\n\n', start));
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const TIDAL_SHOWN =
  '- **Tidal:** the Environment Agency marks this as a tidal level. It can rise and fall with the tide, so it does not show by itself whether the river is high';
const TIDAL_BESIDE = '- **Tidal:** this station also measures a tidal level, so the level above can rise and fall with the tide';

describe('a river gauge with a tidal measure', () => {
  const berwick = raw('BERW', [measure('Tidal Level', 'mAOD', 2.36)], { riverName: 'River Tweed', label: 'Berwick', ...AT_17_5 });

  it('says that the level it shows is a tidal one', async () => {
    expect(block(await report([berwick]), 'River Tweed — Berwick')).toBe(
      [
        '### River Tweed — Berwick',
        '- **Distance:** 17.5 km (10.9 mi)',
        '- **Level:** 2.36 m above Ordnance Datum (a water-surface elevation, not river depth)',
        '- **Observed:** 5 minutes ago',
        TIDAL_SHOWN
      ].join('\n')
    );
    expect(block(await report([berwick], { units: 'imperial' }), 'River Tweed — Berwick')).toBe(
      [
        '### River Tweed — Berwick',
        '- **Distance:** 17.5 km (10.9 mi)',
        '- **Level:** 7.74 ft above Ordnance Datum (a water-surface elevation, not river depth)',
        '- **Observed:** 5 minutes ago',
        TIDAL_SHOWN
      ].join('\n')
    );
  });

  it('says that the station also measures the tide when it shows another level', async () => {
    const hull = raw('HULL', [measure('Stage', 'mAOD', 1.2), silent('Tidal Level', 'mAOD')], {
      riverName: 'River Hull', label: 'Hull Barrier Victoria Pier', ...AT_17_5
    });
    expect(block(await report([hull]), 'River Hull — Hull Barrier Victoria Pier')).toBe(
      [
        '### River Hull — Hull Barrier Victoria Pier',
        '- **Distance:** 17.5 km (10.9 mi)',
        '- **Level:** 1.20 m above Ordnance Datum (a water-surface elevation, not river depth)',
        '- **Observed:** 5 minutes ago',
        TIDAL_BESIDE
      ].join('\n')
    );
  });

  describe('Keadby, a Stage with a published range beside tidal measures', () => {
    const stages = [measure('Stage', 'mASD', 2), silent('Stage', 'mASD')];
    const fields = { riverName: 'River Trent', label: 'Keadby', ...AT_17_5 };
    const keadby = raw('KEAD', [...stages, silent('Tidal Level', 'mAOD'), silent('Tidal Level', 'mASD')], fields);
    const HEAD = [
      '### River Trent — Keadby',
      '- **Distance:** 17.5 km (10.9 mi)',
      "- **Level:** 2.00 m above the gauge datum (the gauge's own zero; may not be the water depth)",
      '- **Observed:** 5 minutes ago'
    ];

    it.each([false, true])('is not compared, and nothing is said about a range (detail request fails: %s)', async (detailFails) => {
      const { service, detailRefs } = serviceFor([keadby], { detailFails });
      expect(block(await ask(service), 'River Trent — Keadby')).toBe([...HEAD, TIDAL_BESIDE].join('\n'));
      // The request stays: the design leaves every request as it is.
      expect(detailRefs()).toEqual(['KEAD']);
    });

    it('is compared without its tidal measures', async () => {
      const plain = raw('KEAD', stages, fields);
      expect(block(await report([plain]), 'River Trent — Keadby')).toBe(
        [...HEAD, '- **Typical range:** -0.44 m to 3.95 m', '- **Against typical range:** within the published typical range'].join('\n')
      );
      expect(block(await report([plain], {}, { detailFails: true }), 'River Trent — Keadby')).toBe(
        [...HEAD, "- **Against typical range:** not checked — the Environment Agency's typical range for this gauge could not be retrieved"].join('\n')
      );
    });
  });

  it('has no Tidal line when it shows no level', async () => {
    const fields = { riverName: 'River Tweed', label: 'Berwick', ...AT_17_5 };
    expect(block(await report([raw('NONE', [silent('Tidal Level', 'mAOD')], fields)]), 'River Tweed — Berwick')).toBe(
      '### River Tweed — Berwick\n- **Distance:** 17.5 km (10.9 mi)\n- **Level:** not currently reported by this gauge'
    );
    expect(block(await report([raw('BAD', [measure('Tidal Level', 'mAOD', 5000)], fields)]), 'River Tweed — Berwick')).toBe(
      '### River Tweed — Berwick\n- **Distance:** 17.5 km (10.9 mi)\n- **Level:** not shown. The Environment Agency sent a reading for this gauge, ' +
        'but its date, value or unit cannot be right. This does not mean that the level is normal.'
    );
  });

  it('has the Tidal line before the one on a reading that is left out', async () => {
    const text = await report([
      raw('B', [measure('Stage', 'mAOD', 5000), measure('Tidal Level', 'mAOD', 2.36)], { riverName: 'River Tweed', label: 'Berwick', ...AT_17_5 })
    ]);
    expect(block(text, 'River Tweed — Berwick').split('\n').slice(3)).toEqual([
      '- **Observed:** 5 minutes ago',
      TIDAL_SHOWN,
      '- **Not shown:** a reading that this tool would use first, because its date, value or unit cannot be right'
    ]);
  });

  it.each(['Thames Tideway', 'Exe Estuary', 'River Caen (Tidal)'])('stays a river gauge under the name %s', async (riverName) => {
    const { service, detailRefs } = serviceFor([raw('W', [measure('Tidal Level', 'mAOD', 2.36)], { riverName, label: 'Weir', ...AT_17_5 })]);
    const text = await ask(service);
    expect(text).toContain('**Found 1 river gauge**');
    expect(block(text, `${riverName} — Weir`).split('\n').at(-1)).toBe(TIDAL_SHOWN);
    expect(detailRefs()).toEqual(['W']);
  });
});

describe('a river gauge with no tidal measure', () => {
  it('shows a downstream level with no range and no word on a failed lookup', async () => {
    const { service, detailRefs } = serviceFor(
      [raw('D', [measure('Downstream Stage', 'mAOD', 2.36)], { riverName: 'River Ouse', label: 'Lock', ...AT_23_7 })],
      { detailFails: true }
    );
    expect(block(await ask(service), 'River Ouse — Lock')).toBe(
      [
        '### River Ouse — Lock',
        '- **Distance:** 23.7 km (14.7 mi)',
        '- **Level:** 2.36 m, downstream of the structure, above Ordnance Datum (a water-surface elevation, not river depth)',
        '- **Observed:** 5 minutes ago'
      ].join('\n')
    );
    expect(detailRefs()).toEqual(['D']);
  });
});
