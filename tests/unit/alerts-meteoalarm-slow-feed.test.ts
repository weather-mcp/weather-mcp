/**
 * What a MeteoAlarm answer says when the full feed of a country did not arrive: from the short list it is
 * **never a ✅** and says what the list leaves out, and an error says that it is no all-clear and where to look.
 * The service is a stub here; when it takes the list is in `meteoalarm-slow-feed.test.ts`.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Before the static imports (GOTCHAS G61, G26).
vi.hoisted(() => {
  process.env.CACHE_ENABLED = 'false';
  process.env.ENABLED_TOOLS = 'all';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'meteoalarm-slow-feed-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { REMOTE_INTERNAL_ERROR_MESSAGE } from '../../src/errors/ApiError.js';
import { clearServiceCaches, createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { COUNTRY_FEEDS, MeteoAlarmRequestError, MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { NominatimService } from '../../src/services/nominatim.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import { logger } from '../../src/utils/logger.js';
import {
  alertsAnswer as fullAnswer,
  madeWarning,
  meteoAlarmPoint,
  summaryAnswer as fullSummary,
  warningList,
  type ListFacts
} from '../helpers/meteoAlarmAnswer.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';

const alertsAnswer = async (...args: Parameters<typeof fullAnswer>): Promise<string> => withoutHazardCounts(await fullAnswer(...args));
const summaryAnswer = async (...args: Parameters<typeof fullSummary>): Promise<string> => withoutHazardCounts(await fullSummary(...args));

const DETAILS = ['summary', 'standard', 'full'];
const UPDATED = '2026-12-25T08:35:00Z';
const OTHERS = Object.keys(COUNTRY_FEEDS).filter(code => code !== 'nl');

const HEAD =
  '# Weather Alerts — Switzerland\n\n**Location:** 47.3700, 8.5400\n' +
  '**Coverage note:** European alerts are matched at country level — regional filtering is not yet available. ' +
  'Warnings below may not affect your exact location.\n\n';
/** Above a list that holds a warning: Swiss warnings are grouped by the point, and these have no outline. */
const POINT_HEAD =
  '# Weather Alerts — Switzerland\n\n**Location:** 47.3700, 8.5400\n\n' +
  '**Coverage note:** The MeteoAlarm warnings we could read for Switzerland are grouped below, those for your point first. ' +
  'They are matched by the areas that the warning services draw. These areas are rough, so a warning drawn within 5 km of ' +
  'your point is listed with those for your point. Some Swiss warnings are for certain heights only, for example for the ' +
  'mountains, and this answer does not always say which.\n\n';
const NOTE =
  "*MeteoAlarm's full list for Switzerland did not arrive, so this answer uses its short list (updated 2026-12-25 08:35 (UTC)). " +
  'The list covers today and normally tomorrow; warnings that start later and warnings with no end time are not in it. ' +
  'For all warnings, see https://www.meteoalarm.org or MeteoSwiss.*\n\n';
const NONE =
  "ℹ️ **MeteoAlarm's short list has no active weather warning for Switzerland.** This is not an all-clear.\n\n";
const NONE_READ = 'ℹ️ **No active weather alert for Switzerland among the entries that could be read.**\n\n';
const ONE_UNREAD =
  '⚠️ *1 entry in the MeteoAlarm feed could not be read and is not shown — this is not an all-clear.*\n\n';
const NOTICE =
  '*MeteoAlarm: https://www.meteoalarm.org — "Time delays between this website and the www.meteoalarm.org website are ' +
  'possible. For the most up-to-date awareness information as published by the participating National Meteorological and ' +
  'Hydrological Services, please refer to www.meteoalarm.org."*\n';
const FOOTER =
  '---\n*Data source: EUMETNET – MeteoAlarm (national warnings: MeteoSwiss). Alerts shown unmodified as issued; times as published.*\n' +
  NOTICE;

const WARNING = madeWarning();
const SECOND = madeWarning({ identifier: 'made.2', event: 'Snow', severity: 'Severe', colour: 'orange', sent: '2026-12-25T07:55:00+01:00' });
const GREEN = madeWarning({ identifier: 'made.3', event: 'Calm', colour: 'green' });
const WIND_TEXT =
  '🟡 **Wind** — Yellow (Moderate)\n\n---\n**Severity:** Moderate | **Urgency:** Expected | **Certainty:** Likely\n' +
  '**Area:** Valley\n**Area note:** no usable area published; it may apply to your point\n**Issued:** 2026-12-24 08:16 (+01:00)\n**Expires:** 2099-12-31 23:00 (+01:00)\n\n';
const SNOW_TEXT =
  '🟠 **Snow** — Orange (Severe)\n\n---\n**Severity:** Severe | **Urgency:** Expected | **Certainty:** Likely\n' +
  '**Area:** Valley\n**Area note:** no usable area published; it may apply to your point\n**Issued:** 2026-12-25 07:55 (+01:00)\n**Expires:** 2099-12-31 23:00 (+01:00)\n\n';
const STANDARD_HINT = '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n';

/** What the service gives when the full feed did not arrive. */
const fromList = (warnings: MeteoAlarmWarning[], facts: ListFacts = {}) =>
  warningList(warnings, { listUpdated: UPDATED, ...facts });
const noFloods = { getFloodWarnings: async () => ({ items: [], unreadable: 0 }) };

describe('the whole Swiss answer from the short list', () => {
  it('no warning, at each detail level', async () => {
    for (const detail of DETAILS) {
      expect(await alertsAnswer('ch', fromList([]), { detail })).toBe(HEAD + NOTE + NONE + FOOTER);
    }
  });

  it('two warnings', async () => {
    const list = fromList([WARNING, SECOND]);
    const count = '⚠️ **2 active warnings for Switzerland**\n\n';
    const forPoint =
      '**For your point: 2** (Orange: 1 | Yellow: 1)\n\n' +
      '*2 of them have no usable area published, so they may apply to your point.*\n\n';
    expect(await alertsAnswer('ch', list, { detail: 'summary' })).toBe(
      POINT_HEAD + NOTE + count +
        '**By severity:** Severe: 1 | Moderate: 1\n**By colour:** Orange: 1 | Yellow: 1\n' +
        '**Issued:** 2026-12-24 08:16 (+01:00) to 2026-12-25 07:55 (+01:00)\n\n' +
        forPoint +
        '*1 orange warning listed for your point (with no usable area published, may apply), in force or still to come. Area: Valley. Onset: not given or not clear. Expires: 2099-12-31 23:00 (+01:00).*\n\n' +
        '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n\n' +
        FOOTER
    );
    expect(await alertsAnswer('ch', list, { detail: 'standard' })).toBe(
      POINT_HEAD + NOTE + count + forPoint + SNOW_TEXT + WIND_TEXT + STANDARD_HINT + FOOTER
    );
    expect(await alertsAnswer('ch', list, { detail: 'full' })).toBe(
      POINT_HEAD + NOTE + count + forPoint + SNOW_TEXT + WIND_TEXT + FOOTER
    );
  });

  it('an unread entry, with and without a warning', async () => {
    expect(await alertsAnswer('ch', fromList([], { unreadableCount: 1 }))).toBe(
      HEAD + ONE_UNREAD + NOTE + NONE_READ + FOOTER
    );
    expect(await alertsAnswer('ch', fromList([WARNING], { unreadableCount: 1 }))).toBe(
      POINT_HEAD + ONE_UNREAD + NOTE + '⚠️ **1 active warning for Switzerland**\n\n**For your point: 1** (Yellow: 1)\n\n' +
        '*1 of them has no usable area published, so it may apply to your point.*\n\n' +
        WIND_TEXT + STANDARD_HINT + FOOTER
    );
  });

  it('a green entry', async () => {
    expect(await alertsAnswer('ch', fromList([GREEN]))).toBe(
      HEAD + NOTE + NONE +
        "*1 entry not listed: MeteoSwiss marks it as no warning (green on MeteoAlarm's scale) or as over.*\n\n" +
        FOOTER
    );
  });

  it('active_only: false', async () => {
    expect(await alertsAnswer('ch', fromList([]), { active_only: false })).toBe(
      HEAD +
        '*Note: historical alerts are not available for this region — showing current warnings only.*\n\n' +
        NOTE + NONE + FOOTER
    );
  });

  it('a list without a time says none', async () => {
    expect(await alertsAnswer('ch', fromList([], { listUpdated: '' }))).toBe(
      HEAD + NOTE.replace(' (updated 2026-12-25 08:35 (UTC))', '') + NONE + FOOTER
    );
  });
});

describe('Great Britain from the short list', () => {
  const UK_NOTE =
    "*MeteoAlarm's full list for the United Kingdom did not arrive, so this answer uses its short list (updated 2026-12-25 08:35 (UTC)). " +
    'The list covers today and normally tomorrow; warnings that start later and warnings with no end time are not in it. ' +
    'For all warnings, see https://www.meteoalarm.org or UK Met Office.*\n\n';
  const UK_NONE =
    "ℹ️ **MeteoAlarm's short list has no active weather warning for the United Kingdom.** This is not an all-clear.\n";
  const FLOODS = '*Flood warnings are reported separately, in the Environment Agency section below.*\n\n';
  const FLOOD_SECTION = '## Flood warnings — Environment Agency (England)\n\n';

  it('points to the flood section, also when that one failed', async () => {
    for (const floods of [
      noFloods,
      { getFloodWarnings: async () => { throw new Error('down'); } }
    ]) {
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const text = await alertsAnswer('gb', fromList([]), { floods });
      expect(text).toContain(UK_NOTE + UK_NONE + FLOODS + FLOOD_SECTION);
      expect(text).not.toContain('✅');
    }
    vi.restoreAllMocks();
  });

  it('with an unread entry', async () => {
    expect(await alertsAnswer('gb', fromList([], { unreadableCount: 1 }), { floods: noFloods })).toContain(
      ONE_UNREAD + UK_NOTE +
        'ℹ️ **No active MeteoAlarm weather warning for United Kingdom among the entries that could be read.**\n' +
        FLOODS + FLOOD_SECTION
    );
  });

  it('without the flood section', async () => {
    const text = await alertsAnswer('gb', fromList([]));
    expect(text).toContain(`${UK_NOTE}${UK_NONE}\n---\n`);
    expect(text).not.toContain('Flood');
  });
});

describe('no ✅ from the short list, and today\'s ✅ from the full feed', () => {
  it.each(OTHERS)('%s', async country => {
    for (const detail of DETAILS) {
      for (const list of [fromList([]), fromList([], { unreadableCount: 1 }), fromList([GREEN]), fromList([WARNING])]) {
        for (const text of [
          await alertsAnswer(country, list, { detail }),
          await alertsAnswer(country, list, { detail, floods: country === 'gb' ? noFloods : undefined }),
          await summaryAnswer(country, list, detail)
        ]) {
          expect(text).toContain('did not arrive, so this answer uses its short list (updated');
          expect(text).not.toContain('✅');
        }
      }
      const whole = await alertsAnswer(country, warningList([]), { detail });
      expect(whole).toContain('✅');
      expect(whole).not.toMatch(/short list|did not arrive/);
    }
  });
});

describe('a MeteoAlarm error, through the MCP dispatch', () => {
  let client: Client;
  let folder: string;

  beforeEach(async () => {
    clearServiceCaches();
    folder = mkdtempSync(join(tmpdir(), 'weather-mcp-slow-feed-'));
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await client.close();
    vi.restoreAllMocks();
    rmSync(folder, { recursive: true, force: true });
  });

  async function connect(remoteCallers = false): Promise<void> {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({
      locationStore: new LocationStore(join(folder, 'locations.json')),
      remoteCallers
    });
    await server.connect(serverTransport);
    client = new Client({ name: 'slow-feed-test', version: '0.0.0' });
    await client.connect(clientTransport);
  }

  async function call(name: string, country: string, error: Error, args: Record<string, unknown> = {}) {
    vi.spyOn(NominatimService.prototype, 'reverseCountry').mockResolvedValue(country);
    const spy = vi.spyOn(MeteoAlarmService.prototype, 'getWarnings').mockRejectedValue(error);
    const result = await client.callTool({ name, arguments: { ...meteoAlarmPoint(country), ...args } });
    expect(spy).toHaveBeenCalledExactlyOnceWith(country);
    return { result, text: (result.content as Array<{ text: string }>)[0].text };
  }

  it.each([
    'MeteoAlarm API rate limit exceeded',
    'MeteoAlarm API server error (status 503)',
    'MeteoAlarm API returned status 404',
    'MeteoAlarm request timed out',
    'Unable to connect to the MeteoAlarm feed service',
    'MeteoAlarm response too large',
    'MeteoAlarm request failed',
    'Unknown error occurred while contacting MeteoAlarm',
    'MeteoAlarm feed returned an unexpected shape'
  ])('%s', async message => {
    await connect();
    const named = await call('get_alerts', 'ch', new MeteoAlarmRequestError(message, false));
    expect(named.result.isError).toBe(true);
    expect(named.text).toBe(
      `Error: ${message}. This is not an all-clear. For the official warnings, see https://www.meteoalarm.org or MeteoSwiss.`
    );
    vi.mocked(MeteoAlarmService.prototype.getWarnings).mockRestore();
    const unnamed = await call('get_alerts', 'cy', new MeteoAlarmRequestError(message, false));
    expect(unnamed.text).toBe(
      `Error: ${message}. This is not an all-clear. For the official warnings, see https://www.meteoalarm.org or the national weather service.`
    );
  });

  it('in the summary: the section is unavailable, with the same text', async () => {
    await connect();
    const { text } = await call('get_weather_summary', 'ch', new MeteoAlarmRequestError('MeteoAlarm request timed out', false), {
      include: ['alerts']
    });
    expect(text).toContain('## alerts (unavailable)');
    expect(text).toContain(
      'MeteoAlarm request timed out. This is not an all-clear. For the official warnings, see https://www.meteoalarm.org or MeteoSwiss.'
    );
    expect(text).not.toContain('✅');
  });

  it('the Dutch text stays as the service wrote it', async () => {
    await connect();
    const dutch = 'MeteoAlarm request timed out. This is not an all-clear. See the official warnings of KNMI: here';
    expect((await call('get_alerts', 'nl', new MeteoAlarmRequestError(dutch, false))).text).toBe(`Error: ${dutch}`);
  });

  it('keeps the retry flag and the kind of the failure', async () => {
    await connect();
    const rejected = alertsAnswer('ch', new MeteoAlarmRequestError('MeteoAlarm API returned status 404', true, 'refused'));
    await expect(rejected).rejects.toMatchObject({ name: 'MeteoAlarmRequestError', transient: true, fault: 'refused' });
  });

  it('any other error is the same object, and a remote caller reads the fixed sentence', async () => {
    for (const error of [new Error('plain'), new TypeError('SENTINEL')]) {
      await expect(alertsAnswer('ch', error)).rejects.toBe(error);
    }
    await connect(true);
    const { text } = await call('get_alerts', 'ch', new TypeError('SENTINEL'));
    expect(text).toContain(REMOTE_INTERNAL_ERROR_MESSAGE);
    expect(text).not.toContain('SENTINEL');
  });
});
