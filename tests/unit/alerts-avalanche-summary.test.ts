/**
 * NVE's avalanche danger through the real MCP dispatch: `get_alerts` and `get_weather_summary` both show it, so
 * neither the server nor the summary can forget to pass the service on. The services are stubbed at the prototype
 * (G70). The banner is not touched: it reads NWS alerts only.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

vi.hoisted(() => {
  process.env.CACHE_ENABLED = 'false';
  process.env.ENABLED_TOOLS = 'basic';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-avalanche-summary-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { AvalancheForecastError, AvalancheForecastService, type AvalancheForecast } from '../../src/services/avalancheForecast.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { MetAlertsService } from '../../src/services/metAlerts.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { readDays } from '../../src/utils/avalancheForecast.js';
import { logger } from '../../src/utils/logger.js';
import { DECEMBER, LONGYEARBYEN, TROMSO, recordedNve } from '../helpers/avalancheFixture.js';
import { warningList } from '../helpers/meteoAlarmAnswer.js';

const HEADING = '## Avalanche danger (NVE)\n\n';
const PLACES = { tromso: TROMSO, longyearbyen: LONGYEARBYEN };
type Place = keyof typeof PLACES;

const recorded = (latitude: number): AvalancheForecast =>
  latitude > 75
    ? { state: 'region', region: { id: 3003, name: 'Nordenskiöld Land', type: 'A' }, days: readDays(recordedNve().nordenskioldLand, 3003, DECEMBER)! }
    : { state: 'region', region: { id: 3011, name: 'Tromsø', type: 'A' }, days: readDays(recordedNve().tromso, 3011, DECEMBER)! };

/** From the heading to the rule of the footer. */
const sectionOf = (text: string): string => {
  const parts = text.split(HEADING);
  expect(parts).toHaveLength(2);
  return parts[1].split('\n---\n')[0];
};

describe('NVE avalanche danger through the dispatch', () => {
  let directory: string;
  let client: Client;
  let forecast: MockInstance<AvalancheForecastService['getForecastAt']>;

  beforeEach(async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(MeteoAlarmService.prototype, 'getWarnings').mockResolvedValue(warningList([]));
    vi.spyOn(MetAlertsService.prototype, 'getWarnings').mockResolvedValue({ entries: [], trimmed: false, updated: new Date().toISOString() });
    forecast = vi.spyOn(AvalancheForecastService.prototype, 'getForecastAt').mockImplementation(async latitude => recorded(latitude));

    directory = mkdtempSync(join(tmpdir(), 'weather-mcp-avalanche-'));
    const file = join(directory, 'locations.json');
    writeFileSync(file, JSON.stringify(Object.fromEntries(
      Object.entries(PLACES).map(([alias, point]) => [alias, { name: alias, ...point, country_code: 'NO', saved_at: 'x', updated_at: 'x' }])
    )));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: new LocationStore(file) }).connect(serverTransport);
    client = new Client({ name: 'alerts-avalanche-summary-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });
  afterEach(async () => {
    await client.close();
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await client.callTool({ name, arguments: args });
    expect(result).not.toHaveProperty('isError');
    return (result.content as Array<{ text: string }>)[0].text;
  }
  const summary = (place: Place, detail: string): Promise<string> =>
    call('get_weather_summary', { location_name: place, include: ['alerts'], detail });

  it.each<[Place, string]>([['tromso', '1 Low'], ['longyearbyen', '3 Considerable']])(
    '%s: the summary has the section of get_alerts, at every detail',
    async (place, level) => {
      for (const detail of ['summary', 'standard', 'full']) {
        forecast.mockClear();
        const alerts = await call('get_alerts', { location_name: place, detail });
        expect(forecast).toHaveBeenCalledTimes(1);
        const whole = await summary(place, detail);
        expect(forecast).toHaveBeenCalledTimes(2);

        expect(sectionOf(alerts)).toContain(`, 2026-12-26: ${level}**`);
        expect(sectionOf(whole).trim()).toContain(sectionOf(alerts).trim());
        expect(alerts + whole).not.toContain('✅');
      }
    }
  );

  it('a failed read of NVE is the stated line in both, and the alerts are not unavailable', async () => {
    forecast.mockRejectedValue(new AvalancheForecastError('rate limit'));
    for (const text of [await call('get_alerts', { location_name: 'tromso' }), await summary('tromso', 'standard')]) {
      expect(text).toContain("⚠️ **NVE's avalanche forecast could not be read (rate limit), so a warning may be in force. This is not an all-clear.**");
      expect(text).not.toMatch(/✅|unavailable\)/);
    }
  });
});

it('without the service the summary is as before', async () => {
  const saved = { name: 'Place', ...TROMSO, country_code: 'NO', saved_at: 'x', updated_at: 'x' };
  const nothing = {} as never;
  const result = await handleGetWeatherSummary(
    { location_name: 'place', include: ['alerts'] }, nothing, nothing, nothing,
    { get: () => saved, getAll: () => ({}) } as never, nothing,
    { getWarnings: async () => warningList([]) } as never,
    undefined, undefined, undefined, undefined, undefined, true, undefined, undefined,
    { getWarnings: async () => ({ entries: [], trimmed: false, updated: new Date().toISOString() }) } as never
  );
  expect(result.content[0].text).toContain('✅ **No active weather alerts for Norway.**');
  expect(result.content[0].text).not.toContain('Avalanche danger');
});
