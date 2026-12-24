/**
 * The exact address and the cache key of four NOAA reads (T2 of
 * .devdocs/plan-untested-paths-impl.md; D2 of the design).
 *
 * The real `NOAAService` runs behind a mocked `axios.create`. Each client records its base address
 * and the address it is asked for, and the answer is made from both, so an answer that a wrong
 * cache key hands to another request is seen. A fresh service for each test (G166).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

const { sent } = vi.hoisted(() => {
  process.env.CACHE_ENABLED = 'true';
  return { sent: [] as string[] };
});

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      create: vi.fn((config: { baseURL?: string }) => ({
        get: async (url: string) => {
          const address = `${config.baseURL}${url}`;
          sent.push(address);
          return {
            // A forecast needs one period with a temperature and a unit, or it is refused.
            data: {
              id: address,
              properties: { periods: [{ name: address, temperature: 70, temperatureUnit: 'F' }] }
            }
          };
        },
        interceptors: { response: { use: () => undefined } }
      }))
    }
  };
});

import { NOAAService } from '../../src/services/noaa.js';

const API = 'https://api.weather.gov';
const NWPS = 'https://api.water.noaa.gov/nwps/v1';

interface Request {
  ask: (service: NOAAService) => Promise<unknown>;
  address: string;
}

/** Five grids and unit settings that differ from the first in one part alone. */
function gridRequests(method: 'getForecast' | 'getHourlyForecast', path: string): Request[] {
  const rows: [string, number, number, 'us' | 'si'][] = [
    ['BOU', 62, 60, 'us'],
    ['BOU', 63, 60, 'us'],
    ['BOU', 62, 61, 'us'],
    ['PUB', 62, 60, 'us'],
    ['BOU', 62, 60, 'si']
  ];
  return rows.map(([office, x, y, units]) => ({
    ask: service => service[method](office, x, y, units),
    address: `${API}/gridpoints/${office}/${x},${y}/${path}?units=${units}`
  }));
}

const TABLE: [string, Request[]][] = [
  ['getForecast', gridRequests('getForecast', 'forecast')],
  ['getHourlyForecast', gridRequests('getHourlyForecast', 'forecast/hourly')],
  ['getLatestObservation', ['KDEN', 'KBOU'].map(station => ({
    ask: (service: NOAAService) => service.getLatestObservation(station),
    address: `${API}/stations/${station}/observations/latest`
  }))],
  ['getNWPSGauge', ['MEMT1', 'TOPK1'].map(lid => ({
    ask: (service: NOAAService) => service.getNWPSGauge(lid),
    address: `${NWPS}/gauges/${lid}`
  }))]
];

/** The address that each answer was made for. */
async function askAll(service: NOAAService, requests: Request[]): Promise<string[]> {
  const answers: string[] = [];
  for (const request of requests) {
    answers.push(((await request.ask(service)) as { id: string }).id);
  }
  return answers;
}

beforeEach(() => {
  sent.length = 0;
});

describe('NOAA request identity', () => {
  it.each(TABLE)('%s sends each request to its own address once and keeps the answers apart', async (_method, requests) => {
    const service = new NOAAService();
    const addresses = requests.map(request => request.address);

    expect(await askAll(service, requests)).toEqual(addresses);
    expect(sent).toEqual(addresses);

    expect(await askAll(service, requests)).toEqual(addresses);
    expect(sent).toEqual(addresses);
  });

  it('keeps the daily and the hourly forecast of one grid apart', async () => {
    const service = new NOAAService();
    const daily = await service.getForecast('BOU', 62, 60);
    const hourly = await service.getHourlyForecast('BOU', 62, 60);

    expect((daily as unknown as { id: string }).id).toBe(`${API}/gridpoints/BOU/62,60/forecast?units=us`);
    expect((hourly as unknown as { id: string }).id).toBe(`${API}/gridpoints/BOU/62,60/forecast/hourly?units=us`);
    expect(sent).toHaveLength(2);
  });
});

// Each read has a second copy of its address for the cache that is off. The setting is read at
// load, so the service is imported again.
describe('NOAA request identity with the cache off', () => {
  let Uncached: typeof NOAAService;

  beforeAll(async () => {
    process.env.CACHE_ENABLED = 'false';
    vi.resetModules();
    ({ NOAAService: Uncached } = await import('../../src/services/noaa.js'));
  });

  afterAll(() => {
    process.env.CACHE_ENABLED = 'true';
  });

  it.each(TABLE)('%s sends every request to its own address each time', async (_method, requests) => {
    const service = new Uncached();
    const addresses = requests.map(request => request.address);

    expect(await askAll(service, requests)).toEqual(addresses);
    expect(await askAll(service, requests)).toEqual(addresses);
    expect(sent).toEqual([...addresses, ...addresses]);
  });
});
