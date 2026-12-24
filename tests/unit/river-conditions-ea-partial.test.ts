/**
 * The England report on a long station list, and on one over the limit.
 *
 * The Environment Agency does not sort its list by distance. The old 1,000-station cut kept the first
 * rows, so a wide search named the wrong nearest gauges. These tests run the real
 * `EnvironmentAgencyService` behind the real handler; only `axios` is replaced.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: { create: vi.fn(() => ({ get: (...args: unknown[]) => mockGet(...args) })) }
}));

import { handleGetRiverConditions } from '../../src/handlers/riverConditionsHandler.js';
import { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { EABulkReadingItem, EAStation } from '../../src/types/environmentAgency.js';
import { logger } from '../../src/utils/logger.js';
import { textOf } from '../helpers/toolResult.js';

const POINT = { latitude: 52.5, longitude: -1.5 };
const NOTE =
  '*Note: the Environment Agency sent more readings than this server reads, so a gauge listed without a level may have one.*';

const measureId = (ref: string) => `http://environment.data.gov.uk/flood-monitoring/id/measures/${ref}-level-stage-m`;

function river(ref: string, step: number): EAStation {
  return {
    notation: ref,
    stationReference: ref,
    riverName: `River ${ref}`,
    label: `River ${ref}`,
    lat: 52.5 + step * 0.0005,
    long: -1.5 + step * 0.0007,
    measures: [{ '@id': measureId(ref), qualifier: 'Stage', unitName: 'm', parameter: 'level' }]
  };
}

function tide(ref: string): EAStation {
  return { notation: ref, stationReference: ref, label: `Tide ${ref}`, lat: 52.6, long: -1.4 };
}

const reading = (ref: string): EABulkReadingItem => ({
  measure: measureId(ref),
  dateTime: new Date(Date.now() - 10 * 60_000).toISOString(),
  value: 1.25
});

/** Answer each request by its path; `readings` may be an error to reject with. */
function upstream(stations: EAStation[], readings: EABulkReadingItem[] | Error): void {
  mockGet.mockImplementation((url: string) => {
    if (url.endsWith('/id/stations')) return Promise.resolve({ status: 200, data: { items: stations } });
    if (url.endsWith('/data/readings')) {
      return readings instanceof Error
        ? Promise.reject(readings)
        : Promise.resolve({ status: 200, data: { items: readings } });
    }
    return Promise.resolve({ status: 200, data: { items: {} } });
  });
}

const detailRequests = () => mockGet.mock.calls.filter(([url]) => /\/id\/stations\/./.test(String(url)));

function call(args: Record<string, unknown> = {}) {
  return handleGetRiverConditions(
    { ...POINT, source: 'ea', radius: 200, units: 'metric', ...args },
    {} as NOAAService,
    {} as LocationStore,
    {} as GeocodingService,
    {} as OpenMeteoService,
    undefined,
    new EnvironmentAgencyService()
  );
}

beforeEach(() => {
  mockGet.mockReset();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

describe('a wide England search', () => {
  it('names the nearest gauge first when it is the last of 3,622 rows, and counts them all', async () => {
    const far = Array.from({ length: 3621 }, (_u, i) => river(`F${i}`, 100 + i));
    upstream([...far, river('NEAR', 1)], [reading('NEAR')]);

    const text = textOf(await call({ radius: 500 }));
    expect(text).toContain('📊 **Found 3622 river gauges**');
    expect([...text.matchAll(/^### (.*)$/gm)].map(m => m[1])).toEqual([
      'River NEAR', 'River F0', 'River F1', 'River F2', 'River F3'
    ]);
    expect(text).toContain('- **Level:** 1.25 m');
    expect(text).not.toContain('sent more');
    expect(text).not.toContain('may be incomplete');
  });
});

describe('an England list over the limit', () => {
  const WHOLE_ANSWER = `# River Conditions Report

**Location:** 52.5000, -1.5000
**Search Radius:** 200 km (124.3 miles)
**Source:** Environment Agency real-time river level gauges (observed, 15-minute)

**The Environment Agency returned more stations than this server reads, so this report cannot name the nearest river gauges or count them.**

River gauges may be present within 200 km. That is not an all-clear: rivers here may be in flood. Try a smaller \`radius\`, or use \`source: "openmeteo"\` for Open-Meteo Flood (GloFAS) modeled river discharge, which is global.

---
*this uses Environment Agency flood and river level data from the real-time data API (Beta)*
`;

  it.each([
    ['river gauges', () => Array.from({ length: 10_001 }, (_u, i) => river(`R${i}`, i % 4000))],
    [
      'tide gauges and one river gauge past the limit',
      () => [...Array.from({ length: 10_000 }, (_u, i) => tide(`T${i}`)), river('LAST', 1)]
    ],
    ['tide gauges only', () => Array.from({ length: 10_001 }, (_u, i) => tide(`T${i}`))]
  ])('says that it can name no gauge, for %s', async (_name, stations) => {
    upstream(stations(), [reading('R1')]);

    const result = await call();
    const text = textOf(result);
    expect(text).toBe(WHOLE_ANSWER);
    expect(text).not.toMatch(/Found|No Environment Agency|###|✅/);
    expect(detailRequests()).toHaveLength(0);
    expect(result).not.toHaveProperty('isError');
  });

  it('still fails when the readings request fails', async () => {
    upstream(Array.from({ length: 10_001 }, (_u, i) => river(`R${i}`, i)), new Error('boom'));
    await expect(call()).rejects.toThrow('Environment Agency');
  });
});

describe('an England readings list over the limit', () => {
  it('says once that a gauge without a level may have one, and still names and counts the gauges', async () => {
    const filler = Array.from({ length: 25_000 }, (_u, i) => reading(`X${i}`));
    upstream([river('A', 1), river('B', 2)], [reading('A'), ...filler, reading('B')]);

    const text = textOf(await call());
    expect(text.split(NOTE)).toHaveLength(2);
    expect(text).toContain(`\n\n${NOTE}\n\n---\n`);
    expect(text).not.toContain('may be incomplete');
    expect(text).toContain('Found 2 river gauges');
    expect(text).toMatch(/### River A\n- \*\*Distance:\*\* .*\n- \*\*Level:\*\* 1\.25 m/);
    expect(text).toMatch(/### River B\n- \*\*Distance:\*\* .*\n- \*\*Level:\*\* not currently reported/);
  });

  it('has no note at exactly 25,000 readings', async () => {
    const filler = Array.from({ length: 24_999 }, (_u, i) => reading(`X${i}`));
    upstream([river('A', 1)], [...filler, reading('A')]);

    const text = textOf(await call());
    expect(text).toContain('- **Level:** 1.25 m');
    expect(text).not.toContain('sent more');
  });
});
