/**
 * NVE's flood warnings through the real MCP dispatch when MeteoAlarm failed: `get_alerts` and `get_weather_summary` both
 * have them, so neither the server nor the summary can forget to pass the second instance on, or pass the first one
 * twice. Both instances share one prototype, so NVE is stubbed at the request, by its address (G48, G70).
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { nve } = vi.hoisted(() => {
  process.env.CACHE_ENABLED = 'false';
  process.env.ENABLED_TOOLS = 'basic';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-norway-floods-summary-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
  return { nve: vi.fn<(url: string) => Promise<{ status: number; data: string }>>() };
});
vi.mock('axios', async importOriginal => {
  const original = await importOriginal<typeof import('axios')>();
  return { ...original, default: { ...original.default, create: () => ({ get: nve, interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } } }) } };
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { AvalancheForecastService } from '../../src/services/avalancheForecast.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { MetAlertsService } from '../../src/services/metAlerts.js';
import { MeteoAlarmRequestError, MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { logger } from '../../src/utils/logger.js';
import { FLOOD_ID, HONEFOSS, floodXml, threeFloods } from '../helpers/floodFixture.js';
import { landslideXml } from '../helpers/landslideFixture.js';
import { warningList } from '../helpers/meteoAlarmAnswer.js';

const HEADING = '## Flood warnings (NVE)\n\n';
const NOON = Date.parse('2023-08-08T12:00:00+02:00');
const sectionOf = (text: string): string => {
  const parts = text.split(HEADING);
  expect(parts).toHaveLength(2);
  return parts[1].split('## Avalanche danger (NVE)')[0].trim();
};

describe('NVE flood warnings through the dispatch', () => {
  let directory: string;
  let client: Client;

  beforeEach(async () => {
    vi.useFakeTimers({ now: NOON, toFake: ['Date'] });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(MeteoAlarmService.prototype, 'getWarnings').mockRejectedValue(new MeteoAlarmRequestError('MeteoAlarm is down', true));
    vi.spyOn(MetAlertsService.prototype, 'getWarnings').mockResolvedValue({ entries: [], trimmed: false, updated: new Date().toISOString() });
    vi.spyOn(AvalancheForecastService.prototype, 'getForecastAt').mockResolvedValue({ state: 'outside' });
    nve.mockReset();
    nve.mockImplementation(async url => {
      const data = url.includes('/landslide/') ? landslideXml('feed-quiet')
        : url.includes('/flood/v1.0.10/api/Cap/Feed/2023-08-07/2023-08-10') ? threeFloods()
          : url.endsWith(FLOOD_ID.red) ? floodXml('525543')
            : url.endsWith(FLOOD_ID.orange) ? floodXml('525537')
              : url.endsWith(FLOOD_ID.yellow) ? floodXml('525535') : undefined;
      if (data === undefined) throw new Error(`not expected: ${url}`);
      return { status: 200, data };
    });

    directory = mkdtempSync(join(tmpdir(), 'weather-mcp-flood-'));
    const file = join(directory, 'locations.json');
    writeFileSync(file, JSON.stringify({ honefoss: { name: 'Hønefoss', ...HONEFOSS, country_code: 'NO', saved_at: 'x', updated_at: 'x' } }));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: new LocationStore(file) }).connect(serverTransport);
    client = new Client({ name: 'alerts-norway-floods-summary-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });
  afterEach(async () => {
    await client.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError?: unknown }> {
    const result = await client.callTool({ name, arguments: { location_name: 'honefoss', ...args } });
    return { text: (result.content as Array<{ text: string }>)[0].text, ...('isError' in result ? { isError: result.isError } : {}) };
  }

  it.each(['summary', 'standard', 'full'])('the summary has the section of get_alerts at %s', async detail => {
    const alerts = await call('get_alerts', { detail });
    const whole = await call('get_weather_summary', { include: ['alerts'], detail });
    expect(sectionOf(alerts.text)).toContain('**For your point: 1** (Red: 1)');
    expect(sectionOf(alerts.text)).toContain("**NVE's list has no landslide warning in force or announced.**");
    expect(sectionOf(whole.text)).toBe(sectionOf(alerts.text));
    for (const result of [alerts, whole]) {
      expect(result).not.toHaveProperty('isError');
      expect(result.text).toContain('⚠️ **NVE flood warnings for your point: 1** (Red: 1).');
      expect(result.text).not.toMatch(/✅|unavailable\)/);
    }
    const paths = nve.mock.calls.map(([url]) => /forecast\/(\w+)\//.exec(url)?.[1]);
    expect(paths.filter(path => path === 'flood')).toHaveLength(8);
    expect(paths.filter(path => path === 'landslide')).toHaveLength(2);
  });

  it('MeteoAlarm answers: neither tool asks for floods', async () => {
    vi.mocked(MeteoAlarmService.prototype.getWarnings).mockResolvedValue(warningList([]));
    for (const { text } of [await call('get_alerts', {}), await call('get_weather_summary', { include: ['alerts'] })]) {
      expect(text).toContain('✅ **No active weather alerts for Norway.**');
      expect(text).not.toContain('Flood warnings (NVE)');
    }
    expect(nve.mock.calls.filter(([url]) => !url.includes('/landslide/'))).toEqual([]);
  });

  it('no list has a warning: the error in one, and the section that is not available in the other', async () => {
    nve.mockImplementation(async url => ({ status: 200, data: url.includes('/landslide/') ? landslideXml('feed-quiet') : floodXml('feed-quiet') }));
    const alerts = await call('get_alerts', {});
    expect(alerts.isError).toBe(true);
    expect(alerts.text).toContain('MeteoAlarm is down. This is not an all-clear.');
    const whole = await call('get_weather_summary', { include: ['alerts'] });
    expect(whole.text).toContain('(unavailable)');
    expect(alerts.text + whole.text).not.toMatch(/✅|Flood warnings \(NVE\)/);
  });
});
