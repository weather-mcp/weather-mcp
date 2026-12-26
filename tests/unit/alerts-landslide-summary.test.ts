/**
 * NVE's landslide warnings through the real MCP dispatch: `get_alerts` and `get_weather_summary` both show them, so
 * neither the server nor the summary can forget to pass the service on. The services are stubbed at the prototype (G70).
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

vi.hoisted(() => {
  process.env.CACHE_ENABLED = 'false';
  process.env.ENABLED_TOOLS = 'basic';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'alerts-landslide-summary-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { createWeatherServer } from '../../src/server/weatherServer.js';
import { AvalancheForecastService } from '../../src/services/avalancheForecast.js';
import { LandslideWarningsError, LandslideWarningsService, readLandslideDocument } from '../../src/services/landslideWarnings.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { MetAlertsService } from '../../src/services/metAlerts.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { LandslideWarning } from '../../src/types/landslide.js';
import { logger } from '../../src/utils/logger.js';
import { DOKKA, ID, landslideXml } from '../helpers/landslideFixture.js';
import { warningList } from '../helpers/meteoAlarmAnswer.js';

const HEADING = '## Landslide warnings (NVE)\n\n';
const TOP = '⚠️ **NVE landslide warnings for your point: 1** (Orange: 1).';
const HINT = 'Use detail="standard" or detail="full" for the warnings themselves.';
const TITLE = 'Debris avalanches and debris flows warning orange level for Sør-Aurdal, Etnedal, Nordre Land og Søndre land kommuner 2025-10-24';

/** The recorded warning over Dokka, without an end, because the clock here is the real one. */
const orange = {
  ...(readLandslideDocument(landslideXml('584701'), { identifier: ID.orange }) as LandslideWarning),
  allExpires: ['2099-12-31T23:00:00+01:00']
};

/** From the heading of the landslides to that of the avalanche danger. */
const sectionOf = (text: string): string => {
  const parts = text.split(HEADING);
  expect(parts).toHaveLength(2);
  return parts[1].split('## Avalanche danger (NVE)')[0];
};

describe('NVE landslide warnings through the dispatch', () => {
  let directory: string;
  let client: Client;
  let warnings: MockInstance<LandslideWarningsService['getWarnings']>;

  beforeEach(async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(MeteoAlarmService.prototype, 'getWarnings').mockResolvedValue(warningList([]));
    vi.spyOn(MetAlertsService.prototype, 'getWarnings').mockResolvedValue({ entries: [], trimmed: false, updated: new Date().toISOString() });
    vi.spyOn(AvalancheForecastService.prototype, 'getForecastAt').mockResolvedValue({ state: 'outside' });
    warnings = vi.spyOn(LandslideWarningsService.prototype, 'getWarnings')
      .mockResolvedValue({ warnings: [orange], unread: [], notCounted: [], trimmed: false });

    directory = mkdtempSync(join(tmpdir(), 'weather-mcp-landslide-'));
    const file = join(directory, 'locations.json');
    writeFileSync(file, JSON.stringify({ dokka: { name: 'Dokka', ...DOKKA, country_code: 'NO', saved_at: 'x', updated_at: 'x' } }));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await createWeatherServer({ locationStore: new LocationStore(file) }).connect(serverTransport);
    client = new Client({ name: 'alerts-landslide-summary-test', version: '0.0.0' });
    await client.connect(clientTransport);
  });
  afterEach(async () => {
    await client.close();
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  async function call(name: string, args: Record<string, unknown>): Promise<string> {
    const result = await client.callTool({ name, arguments: { location_name: 'dokka', ...args } });
    expect(result).not.toHaveProperty('isError');
    return (result.content as Array<{ text: string }>)[0].text;
  }

  it.each(['summary', 'standard', 'full'])('the summary has the section of get_alerts at %s', async detail => {
    const alerts = await call('get_alerts', { detail });
    expect(warnings).toHaveBeenCalledTimes(1);
    const whole = await call('get_weather_summary', { include: ['alerts'], detail });
    expect(warnings).toHaveBeenCalledTimes(2);

    expect(sectionOf(alerts)).toContain('**For your point: 1** (Orange: 1)');
    // In the whole answer the labelled lines are list items (`separateLines`, G233).
    expect(sectionOf(alerts).includes(`- **Headline:** ${TITLE}\n`)).toBe(detail !== 'summary');
    expect(sectionOf(whole).trim()).toBe(sectionOf(alerts).trim());
    for (const text of [alerts, whole]) {
      expect(text).toContain(`${TOP} ${detail === 'summary' ? HINT : 'Details below.'}\n`);
      expect(text.split(HINT)).toHaveLength(detail === 'summary' ? 2 : 1);
      expect(text).not.toContain('✅');
    }
  });

  it('at 08:00 both say why a warning whose English text ended at 06:59 is still listed', async () => {
    vi.useFakeTimers({ now: Date.parse('2025-10-25T08:00:00+02:00'), toFake: ['Date'] });
    try {
      vi.mocked(MetAlertsService.prototype.getWarnings).mockResolvedValue({ entries: [], trimmed: false, updated: new Date().toISOString() });
      const LATER = '2025-10-25T12:00:00+02:00';
      for (const [change, text] of [
        [['2025-10-25T06:59:00+02:00', LATER], '2025-10-25 12:00 (+02:00)'],
        [['<expires>2025-10-25T06:59:00+02:00</expires>', ''], 'not clear, so this warning is still listed']
      ] as const) {
        const warning = readLandslideDocument(landslideXml('584701', change), { identifier: ID.orange }) as LandslideWarning;
        warnings.mockResolvedValue({ warnings: [warning], unread: [], notCounted: [], trimmed: false });
        for (const answer of [await call('get_alerts', {}), await call('get_weather_summary', { include: ['alerts'], detail: 'standard' })]) {
          expect(answer).toContain(`- **Expires:** 2025-10-25 06:59 (+02:00)\n- **Expires (Norwegian text):** ${text}\n`);
          expect(answer).toContain(TOP);
          expect(answer).not.toContain('✅');
        }
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failed read of NVE is the stated line in both, and the alerts are not unavailable', async () => {
    warnings.mockRejectedValue(new LandslideWarningsError('rate limit'));
    for (const text of [await call('get_alerts', {}), await call('get_weather_summary', { include: ['alerts'] })]) {
      expect(text).toContain("⚠️ **NVE's landslide warnings could not be read (rate limit), so a warning may be in force. This is not an all-clear.**");
      expect(text).not.toMatch(/✅|unavailable\)/);
    }
  });
});

it('without the service the summary is as before', async () => {
  const saved = { name: 'Place', ...DOKKA, country_code: 'NO', saved_at: 'x', updated_at: 'x' };
  const nothing = {} as never;
  const result = await handleGetWeatherSummary(
    { location_name: 'place', include: ['alerts'] }, nothing, nothing, nothing,
    { get: () => saved, getAll: () => ({}) } as never, nothing,
    { getWarnings: async () => warningList([]) } as never,
    undefined, undefined, undefined, undefined, undefined, true, undefined, undefined,
    { getWarnings: async () => ({ entries: [], trimmed: false, updated: new Date().toISOString() }) } as never
  );
  expect(result.content[0].text).toContain('✅ **No active weather alerts for Norway.**');
  expect(result.content[0].text).not.toContain('Landslide warnings (NVE)');
});
