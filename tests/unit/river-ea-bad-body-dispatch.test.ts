/**
 * What `get_river_conditions` tells a caller when the Environment Agency answers 200 with a body
 * that has no usable list: an error result, never "no stations here".
 *
 * Drives the real MCP dispatch and a real `EnvironmentAgencyService`. No socket: `axios.create` is
 * wrapped so the service's instance gets `adapter: withRequestDeadline(inner)`. Every body is handed
 * over as a string, so axios's own parsing runs. Each row checks which requests reached `inner`.
 */

import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { AxiosAdapter, AxiosResponse, InternalAxiosRequestConfig } from 'axios';

// Pinned before the static imports evaluate. The factory's services are module singletons, so the
// cache is off to keep one row's answer out of the next.
vi.hoisted(() => {
  process.env.CACHE_ENABLED = 'false';
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'river-ea-bad-body-dispatch-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

// The adapter the wrapped client's seam delegates to; set per test.
const { innerRef } = vi.hoisted(() => ({
  innerRef: { current: undefined as undefined | ((config: unknown) => Promise<unknown>) }
}));

vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  const { withRequestDeadline } = await import('../../src/utils/httpDeadline.js');
  const create = (config?: Record<string, unknown>) =>
    actual.default.create({
      ...config,
      adapter: withRequestDeadline(((c: InternalAxiosRequestConfig) =>
        innerRef.current!(c) as Promise<AxiosResponse>) as AxiosAdapter)
    });
  return { ...actual, default: Object.assign(Object.create(null), actual.default, { create }) };
});

import { createWeatherServer, clearServiceCaches } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

const YORK = { latitude: 53.96, longitude: -1.08 };
const MEASURE = 'https://environment.data.gov.uk/flood-monitoring/id/measures/DET1-level-stage-m';
const MESSAGE = 'Environment Agency flood-monitoring response is not usable';
const HTML = '<!DOCTYPE html><html><body>Down for maintenance</body></html>';
const NOT_RETRIEVED_LINE =
  "- **Against typical range:** not checked — the Environment Agency's typical range for this gauge could not be retrieved";

const L2412 = (
  JSON.parse(readFileSync(new URL('../fixtures/ea-stations-york.json', import.meta.url), 'utf8')) as {
    items: Array<{ notation?: string }>;
  }
).items.find(station => station.notation === 'L2412');

/** A tidal station: L2412 itself has only a `Stage` measure. */
const TIDAL = { ...L2412, measures: [{ '@id': `${MEASURE}-tidal`, qualifier: 'Tidal Level', unitName: 'mAOD', parameter: 'level' }] };

/** 22 km north and 22 km east of York: in the Agency's square, outside the 25 km circle. */
const CORNER_RIVER = { notation: 'CORNER', riverName: 'River Corner', label: 'Corner', lat: 54.16, long: -0.75 };

const GOOD_STATIONS = JSON.stringify({
  items: [
    {
      notation: 'DET1',
      stationReference: 'DET1',
      riverName: 'River Detail',
      label: 'River Detail',
      lat: YORK.latitude + 0.01,
      long: YORK.longitude,
      measures: [{ '@id': MEASURE, qualifier: 'Stage', unitName: 'm', parameter: 'level', period: 900 }]
    }
  ]
});

// Read at call time, so the reading is never older than the staleness cutoff.
const goodReadings = () =>
  JSON.stringify({
    items: [{ measure: MEASURE, dateTime: new Date(Date.now() - 10 * 60_000).toISOString(), value: 1.5 }]
  });

const GOOD_DETAIL = JSON.stringify({
  items: { stageScale: { typicalRangeLow: 0.4, typicalRangeHigh: 2.0, datum: 0, scaleMax: 3 } }
});

interface Bodies {
  stations?: string;
  readings?: string;
  detail?: string;
}

/** Answer the three requests with status 200; returns the names of the requests seen, in order. */
function installInner(bodies: Bodies = {}): string[] {
  const seen: string[] = [];
  innerRef.current = (c: unknown) => {
    const config = c as InternalAxiosRequestConfig;
    const url = config.url ?? '';
    let name: string;
    let data: string;
    if (url.endsWith('/id/stations')) {
      name = 'stations';
      data = bodies.stations ?? GOOD_STATIONS;
    } else if (url.endsWith('/data/readings')) {
      name = 'readings';
      data = bodies.readings ?? goodReadings();
    } else if (url.endsWith('/id/stations/DET1')) {
      name = 'detail';
      data = bodies.detail ?? GOOD_DETAIL;
    } else {
      seen.push(url);
      return Promise.reject(new Error('unexpected request'));
    }
    seen.push(name);
    return Promise.resolve({ data, status: 200, statusText: 'OK', headers: {}, config } as AxiosResponse);
  };
  return seen;
}

describe('get_river_conditions with an unusable Environment Agency body', () => {
  let tempDir: string;
  let client: Client;

  beforeEach(async () => {
    clearServiceCaches();
    tempDir = mkdtempSync(join(tmpdir(), 'weather-mcp-ea-bad-body-'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(tempDir, 'locations.json'))
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'river-ea-bad-body-dispatch-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    vi.restoreAllMocks();
    innerRef.current = undefined;
    clearServiceCaches();
    rmSync(tempDir, { recursive: true, force: true });
  });

  async function call(args: Record<string, unknown> = {}) {
    const result = await client.callTool({
      name: 'get_river_conditions',
      arguments: { ...YORK, source: 'ea', units: 'metric', ...args }
    });
    const content = result.content as Array<{ type: string; text: string }>;
    return { isError: result.isError, text: content[0].text };
  }

  it('bad station list: an error result, with no claim about stations or gauges', async () => {
    const seen = installInner({ stations: HTML });
    const { isError, text } = await call();

    expect(seen).toEqual(['stations', 'readings']);
    expect(isError).toBe(true);
    expect(text).toContain(MESSAGE);
    expect(text).not.toContain('were found');
    expect(text).not.toContain('not currently reported');
  });

  it('station list [null, a station with no river name]: an error result, not an absence of gauging', async () => {
    expect(L2412).toBeDefined();
    const seen = installInner({ stations: JSON.stringify({ items: [null, L2412] }) });
    const { isError, text } = await call();

    expect(seen).toEqual(['stations', 'readings']);
    expect(isError).toBe(true);
    expect(text).toContain(MESSAGE);
    expect(text).not.toContain('were found');
    expect(text).not.toContain('absence of');
  });

  it('control: a tidal station alone still gives the tidal or coastal answer', async () => {
    const seen = installInner({ stations: JSON.stringify({ items: [TIDAL] }) });
    const { isError, text } = await call();

    expect(seen).toEqual(['stations', 'readings']);
    expect(isError).toBeUndefined();
    expect(text).toContain('they are tidal or coastal gauges');
  });

  it.each([
    ['alone', [null, CORNER_RIVER]],
    ['with a tidal station inside the radius', [null, CORNER_RIVER, TIDAL]]
  ])('an unreadable entry and a river gauge outside the radius, %s: an error result, not an absence', async (_name, items) => {
    const seen = installInner({ stations: JSON.stringify({ items }) });
    const { isError, text } = await call();

    expect(seen).toEqual(['stations', 'readings']);
    expect(isError).toBe(true);
    expect(text).toContain(MESSAGE);
    expect(text).not.toContain('were found');
    expect(text).not.toContain('absence of');
  });

  it('control: a readable river gauge outside the radius gives the empty answer and its distance', async () => {
    const seen = installInner({ stations: JSON.stringify({ items: [CORNER_RIVER] }) });
    const { isError, text } = await call();

    expect(seen).toEqual(['stations', 'readings']);
    expect(isError).toBeUndefined();
    expect(text).toContain('No Environment Agency monitoring stations were found within 25 km.');
    expect(text).toContain('A river gauge was found outside the radius, 31.0 km (19.2 mi) away; another may be nearer.');
  });

  it.each([
    ['alone', []],
    ['with a river gauge outside the radius', [CORNER_RIVER]],
    ['with a tidal station inside the radius', [TIDAL]]
  ])('a gauge whose river name is an object, %s: an error result, not an absence or a tidal gauge', async (_name, others) => {
    const bad = { notation: 'BAD', riverName: { name: 'River Ouse' }, label: 'Bad', lat: 53.97, long: -1 };
    const seen = installInner({ stations: JSON.stringify({ items: [bad, ...others] }) });
    const { isError, text } = await call();

    expect(seen).toEqual(['stations', 'readings']);
    expect(isError).toBe(true);
    expect(text).toContain(MESSAGE);
    expect(text).not.toContain('were found');
    expect(text).not.toContain('tidal');
  });

  it.each([
    ['alone', []],
    ['with a river gauge outside the radius', [CORNER_RIVER]],
    ['with a tidal station inside the radius', [TIDAL]]
  ])('a gauge whose river name is an array, %s: it is listed', async (_name, others) => {
    const two = { notation: 'TWO', riverName: ['River Ouse', 'River Foss'], label: 'Meeting', lat: 53.97, long: -1 };
    installInner({ stations: JSON.stringify({ items: [two, ...others] }) });
    const { isError, text } = await call();

    expect(isError).toBeUndefined();
    expect(text).toContain('Found 1 river gauge**');
    expect(text.match(/^### .*$/gm)).toEqual(['### River Ouse / River Foss — Meeting']);
    expect(text).toContain('- **Distance:** 5.3 km (3.3 mi)');
    // A tidal station gets no note; one that is not taken for tidal does.
    expect(text).not.toContain('more level station');
  });

  it('control: a tidal station whose river name is null still gives the tidal answer', async () => {
    installInner({ stations: JSON.stringify({ items: [{ ...TIDAL, riverName: null }] }) });
    const { isError, text } = await call();

    expect(isError).toBeUndefined();
    expect(text).toContain('1 Environment Agency monitoring station was found nearby');
    expect(text).toContain('they are tidal or coastal gauges');
  });

  describe('a radius that is not the default', () => {
    /** 12.4 km from York: outside a 10 km search, inside the default 25 km one. */
    const AT_12_4 = { notation: 'NEAR', riverName: 'River Near', label: 'Near', lat: 54.04, long: -0.948 };

    it('refuses a damaged list whose one river gauge is outside 10 km, on each call', async () => {
      const seen = installInner({ stations: JSON.stringify({ items: [null, AT_12_4] }) });
      for (const requests of [1, 2]) {
        const { isError, text } = await call({ radius: 10 });
        expect(isError).toBe(true);
        expect(text).toContain(MESSAGE);
        expect(text).not.toContain('were found');
        expect(seen.filter(name => name === 'stations')).toHaveLength(requests);
      }
    });

    it('leaves the gauge out at 10 km and says how far away it is', async () => {
      installInner({ stations: JSON.stringify({ items: [AT_12_4] }) });
      const { isError, text } = await call({ radius: 10 });
      expect(isError).toBeUndefined();
      expect(text).toContain('**No Environment Agency monitoring stations were found within 10 km.**');
      expect(text).toContain('A river gauge was found outside the radius, 12.4 km (7.7 mi) away; another may be nearer.');
    });

    it.each([
      ['readable', []],
      ['damaged', [null]]
    ])('control: lists a gauge 31.0 km away at 40 km, from a %s list', async (_name, damage) => {
      installInner({ stations: JSON.stringify({ items: [...damage, CORNER_RIVER] }) });
      const { isError, text } = await call({ radius: 40 });
      expect(isError).toBeUndefined();
      expect(text.match(/^### .*$/gm)).toEqual(['### River Corner — Corner']);
      expect(text).toContain('- **Distance:** 31.0 km (19.2 mi)');
    });
  });

  it('a level station with no river name and no tidal measure: named with its distance, not called tidal', async () => {
    installInner({ stations: JSON.stringify({ items: [L2412, TIDAL] }) });
    const { isError, text } = await call();

    expect(isError).toBeUndefined();
    expect(text).toContain(
      '2 level stations were found, 1 of them marked as tidal. The other one is Selby Wistow Sluices, 17.6 km (10.9 mi) away.'
    );
    expect(text).not.toMatch(/tidal or coastal|does not monitor|No Environment Agency/);
  });

  it.each([
    ['0, 0', { lat: 0, long: 0 }],
    ['latitude and longitude swapped', { lat: -1, long: 53.97 }],
    ['90 km away at 25 km', { lat: 54.77, long: -1.08 }]
  ])('a river gauge with an impossible position (%s): an error result, not "outside the radius"', async (_name, position) => {
    const bad = { notation: 'BAD', riverName: 'River Ouse', label: 'Bad', ...position };
    const seen = installInner({ stations: JSON.stringify({ items: [bad] }) });
    const { isError, text } = await call();

    expect(seen).toEqual(['stations', 'readings']);
    expect(isError).toBe(true);
    expect(text).toContain(MESSAGE);
    expect(text).not.toMatch(/were found|outside the radius|does not monitor/);
  });

  it('bad readings: an error result, with no claim about stations or gauges', async () => {
    const seen = installInner({ readings: HTML });
    const { isError, text } = await call();

    expect(seen).toEqual(['stations', 'readings']);
    expect(isError).toBe(true);
    expect(text).toContain(MESSAGE);
    expect(text).not.toContain('were found');
    expect(text).not.toContain('not currently reported');
  });

  it('bad detail: the level renders and the typical range is stated as not checked', async () => {
    const seen = installInner({ detail: HTML });
    const { isError, text } = await call();

    expect(seen).toEqual(['stations', 'readings', 'detail']);
    expect(isError).toBeUndefined();
    expect(text).toContain('- **Level:** 1.50 m');
    expect(text).toContain(NOT_RETRIEVED_LINE + '\n');
    expect(text).not.toContain('**Typical range:**');
  });

  it('control: all good gives the level and the published range', async () => {
    const seen = installInner();
    const { isError, text } = await call();

    expect(seen).toEqual(['stations', 'readings', 'detail']);
    expect(isError).toBeUndefined();
    expect(text).toContain('- **Level:** 1.50 m');
    expect(text).toContain('- **Typical range:** 0.40 m to 2.00 m\n');
    expect(text).not.toContain('not checked');
  });

  it('control: an empty station list is a real empty answer', async () => {
    const seen = installInner({ stations: '{"items": []}' });
    const { isError, text } = await call();

    expect(seen).toEqual(['stations', 'readings']);
    expect(isError).toBeUndefined();
    expect(text).toContain('No Environment Agency monitoring stations were found');
  });
});
