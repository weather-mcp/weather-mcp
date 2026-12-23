/**
 * `get_alerts` and `get_weather_summary` for MeteoAlarm countries when the feed
 * holds a warning with no identifier: a line above the verdict says that an
 * entry could not be read, and an answer that lists nothing has no ✅ for
 * MeteoAlarm. Every row runs the real `MeteoAlarmService` on a stubbed feed
 * body, so the count travels the whole path.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { MeteoAlarmCapAlert } from '../../src/types/meteoalarm.js';
import { logger } from '../../src/utils/logger.js';

const BERLIN = { latitude: 52.52, longitude: 13.405 };
const TETBURY = { latitude: 51.638, longitude: -2.159 };
const DETAILS = ['summary', 'standard', 'full'];

const ONE = '⚠️ *1 entry in the MeteoAlarm feed could not be read and is not shown — this is not an all-clear.*';
const TWO = '⚠️ *2 entries in the MeteoAlarm feed could not be read and are not shown — this is not an all-clear.*';
const INFO_DE = 'ℹ️ **No active weather alert for Germany among the entries that could be read.**';
const INFO_GB =
  'ℹ️ **No active MeteoAlarm weather warning for United Kingdom among the entries that could be read.**\n' +
  '*Flood warnings are reported separately, in the Environment Agency section below.*';
const GREEN_LINE =
  "*1 entry not listed: Deutscher Wetterdienst marks it as no warning (green on MeteoAlarm's scale) or as over.*";

function entry(event: string, identifier: string | undefined, level = '3; orange; Severe'): MeteoAlarmCapAlert {
  return {
    ...(identifier !== undefined ? { identifier } : {}),
    sender: 'https://www.example.org/',
    sent: '2026-12-22T09:00:00+01:00',
    status: 'Actual',
    msgType: 'Alert',
    scope: 'Public',
    info: [{
      language: 'en',
      event,
      severity: 'Severe',
      urgency: 'Immediate',
      certainty: 'Likely',
      expires: '2099-01-01T00:00:00+00:00',
      headline: event,
      area: [{ areaDesc: 'Bavaria' }],
      parameter: [{ valueName: 'awareness_level', value: level }]
    }]
  };
}

const UNREADABLE = entry('Unnamed storm', undefined);
const REAL = entry('Named storm', 'A');
const GREEN = entry('Green entry', 'G', '1; green; Minor');

const noaa = {} as unknown as NOAAService;
const geocoding = {} as unknown as GeocodingService;

/** The country is passed as known, so the reverse lookup must never be reached. */
const nominatim = {
  reverseCountry: async (): Promise<string | null> => {
    throw new Error('reverse lookup reached');
  }
} satisfies Pick<NominatimService, 'reverseCountry'>;

const ea = {
  getFloodWarnings: async () => ({ items: [], unreadable: 0 })
} satisfies Pick<EnvironmentAgencyService, 'getFloodWarnings'>;

/** The real service; only its HTTP request is replaced. */
function serviceWith(alerts: MeteoAlarmCapAlert[]): MeteoAlarmService {
  const service = new MeteoAlarmService();
  vi.spyOn(service as unknown as { makeRequest: (url: string) => Promise<unknown> }, 'makeRequest')
    .mockResolvedValue({ warnings: alerts.map((alert, i) => ({ alert, uuid: `u-${i}` })) });
  return service;
}

interface Options {
  detail?: string;
  gb?: 'with-ea' | 'without-ea';
  active_only?: boolean;
}

async function render(alerts: MeteoAlarmCapAlert[], options: Options = {}): Promise<string> {
  const { gb, ...args } = options;
  const result = await handleGetAlerts(
    { ...(gb ? TETBURY : BERLIN), ...args },
    noaa,
    {} as unknown as LocationStore,
    geocoding,
    serviceWith(alerts),
    undefined,
    nominatim,
    undefined,
    undefined,
    undefined,
    gb ? 'gb' : 'de',
    gb === 'with-ea' ? ea : undefined
  );
  expect(result).not.toHaveProperty('isError');
  const [block] = result.content;
  return block?.type === 'text' ? block.text : '';
}

async function summary(alerts: MeteoAlarmCapAlert[], detail?: string): Promise<string> {
  const saved = {
    get: (alias: string) => (alias === 'berlin'
      ? {
          name: 'Berlin, Germany',
          ...BERLIN,
          country_code: 'DE',
          saved_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z'
        }
      : undefined),
    getAll: () => ({})
  } as unknown as LocationStore;
  const result = await handleGetWeatherSummary(
    { location_name: 'berlin', include: ['alerts'], ...(detail ? { detail } : {}) },
    noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    saved,
    geocoding,
    serviceWith(alerts),
    undefined,
    nominatim as unknown as NominatimService
  );
  expect(result).not.toHaveProperty('isError');
  const [block] = result.content;
  return block?.type === 'text' ? block.text : '';
}

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(DETAILS)('an unreadable MeteoAlarm entry at detail="%s"', (detail) => {
  it('alone: the line, then ℹ️ and no ✅', async () => {
    const text = await render([UNREADABLE], { detail });
    expect(text).toContain(`may not affect your exact location.\n\n${ONE}\n\n${INFO_DE}\n\n---\n*Data source:`);
    expect(text).not.toContain('✅');
    expect(text).not.toContain('Unnamed storm');
  });

  it('two entries: the plural line', async () => {
    const text = await render([UNREADABLE, UNREADABLE], { detail });
    expect(text).toContain(`\n\n${TWO}\n\n${INFO_DE}\n\n---\n`);
    expect(text).not.toContain('✅');
  });

  it('beside a real warning: the line is the only difference, and the count is of readable warnings', async () => {
    const text = await render([UNREADABLE, REAL], { detail });
    const verdict = '⚠️ **1 active warning for Germany**\n\n';
    expect(text).toContain(`\n\n${ONE}\n\n${verdict}`);
    expect(text.replace(`${ONE}\n\n`, '')).toBe(await render([REAL], { detail }));
  });

  it('beside a green entry only: ℹ️, and the green line counts the green entry only', async () => {
    const text = await render([UNREADABLE, GREEN], { detail });
    expect(text).toContain(`\n\n${ONE}\n\n${INFO_DE}\n\n${GREEN_LINE}\n\n---\n`);
    expect(text).not.toContain('✅');
  });

  it('Great Britain with the Environment Agency section: line and ℹ️ are in the MeteoAlarm section', async () => {
    const text = await render([UNREADABLE], { detail, gb: 'with-ea' });
    const start = text.indexOf('## Weather warnings — MeteoAlarm');
    const end = text.indexOf('## Flood warnings — Environment Agency (England)');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const section = text.slice(start, end);
    expect(section.endsWith(`\n\n${ONE}\n\n${INFO_GB}\n\n`)).toBe(true);
    expect(section).not.toContain('✅');
    // The flood section keeps its own verdict and text.
    const clean = await render([], { detail, gb: 'with-ea' });
    expect(text.slice(end)).toBe(clean.slice(clean.indexOf('## Flood warnings — Environment Agency (England)')));
  });

  it('through get_weather_summary: alone, and beside a real warning', async () => {
    const alone = await summary([UNREADABLE], detail);
    expect(alone).toContain(`\n\n${ONE}\n\n${INFO_DE}\n\n`);
    expect(alone).not.toContain('✅');
    expect(await summary([UNREADABLE, REAL], detail)).toContain(`\n\n${ONE}\n\n⚠️ **1 active warning for Germany**\n\n`);
  });
});

describe('placement and the answer without an unreadable entry', () => {
  it('Great Britain without the Environment Agency service: the plain ℹ️ verdict', async () => {
    const text = await render([UNREADABLE], { gb: 'without-ea' });
    expect(text).toContain(
      `\n\n${ONE}\n\nℹ️ **No active weather alert for United Kingdom among the entries that could be read.**\n\n---\n`
    );
    expect(text).not.toContain('✅');
  });

  it('the line is below the historical note', async () => {
    const text = await render([UNREADABLE], { active_only: false });
    expect(text).toContain(`showing current warnings only.*\n\n${ONE}\n\n${INFO_DE}\n\n`);
  });

  it('through get_weather_summary with the default detail', async () => {
    const text = await summary([UNREADABLE]);
    expect(text).toContain(`\n\n${ONE}\n\n${INFO_DE}\n\n`);
    expect(text).not.toContain('✅');
  });

  it('a second question answered from the cache still has the line', async () => {
    const service = serviceWith([UNREADABLE]);
    for (let i = 0; i < 2; i++) {
      const result = await handleGetAlerts(
        BERLIN, noaa, {} as unknown as LocationStore, geocoding, service,
        undefined, nominatim, undefined, undefined, undefined, 'de'
      );
      const [block] = result.content;
      expect(block?.type === 'text' ? block.text : '').toContain(`${ONE}\n\n${INFO_DE}`);
    }
  });

  it('an empty feed and a green-only feed keep the ✅', async () => {
    for (const alerts of [[], [GREEN]]) {
      const text = await render(alerts);
      expect(text).toContain('✅ **No active weather alerts for Germany.**');
      expect(text).not.toContain('could not be read');
    }
  });
});
