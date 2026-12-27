/**
 * A MeteoAlarm `info` block whose `language` is no text (plan-alert-damaged-input T3). It made the whole list
 * of the country fail. It now reads as a block with no language: English is still found, and the first block is
 * still the fallback.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { MeteoAlarmService, selectEnglishInfo } from '../../src/services/meteoalarm.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { MeteoAlarmCapInfo } from '../../src/types/meteoalarm.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const block = (language: unknown, event = 'Sturm'): MeteoAlarmCapInfo =>
  ({ ...(language === undefined ? {} : { language }), event }) as unknown as MeteoAlarmCapInfo;

const DAMAGED: unknown[] = [7, null, {}, [], true, ['en']];

describe('selectEnglishInfo', () => {
  it.each(DAMAGED)('a language of %j: English is found on either side of it', language => {
    const english = block('en-GB', 'Storm');
    expect(selectEnglishInfo([block(language), english])).toBe(english);
    expect(selectEnglishInfo([english, block(language)])).toBe(english);
  });

  it.each(DAMAGED)('a language of %j: the first block is the fallback', language => {
    const only = block(language);
    expect(selectEnglishInfo([only])).toBe(only);
    expect(selectEnglishInfo([only, block('de')])).toBe(only);
  });

  it.each(['en', 'en-GB', 'EN'])('%s is English', language => {
    const english = block(language);
    expect(selectEnglishInfo([block(undefined), block('de'), english])).toBe(english);
  });

  it('with no English block, the first one', () => {
    const first = block(undefined);
    expect(selectEnglishInfo([first, block('de')])).toBe(first);
  });
});

describe('get_alerts', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:00:00Z') });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(DAMAGED)('lists a warning with a language of %j beside a sound one', async language => {
    const alert = (identifier: string, lang: unknown, event: string) => ({
      uuid: identifier,
      alert: {
        identifier,
        sender: 'https://www.zamg.ac.at/',
        sent: '2026-12-26T09:00:00+01:00',
        status: 'Actual',
        msgType: 'Alert',
        info: [
          {
            language: lang,
            event,
            severity: 'Severe',
            expires: '2026-12-27T12:00:00Z',
            area: [{ areaDesc: 'Wien' }]
          }
        ]
      }
    });
    const service = new MeteoAlarmService();
    vi.spyOn(service as unknown as { makeRequest: (url: string) => Promise<unknown> }, 'makeRequest').mockResolvedValue({
      warnings: [alert('A', language, 'Orange wind warning'), alert('B', 'en', 'Orange snow warning')]
    });
    const result = await handleGetAlerts(
      { latitude: 48.2082, longitude: 16.3738 },
      {} as unknown as NOAAService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService,
      service,
      undefined,
      nominatimAnswering('at')
    );
    const text = result.content.map(part => part.text).join('');
    expect(text).toContain('⚠️ **2 active warnings for Austria**');
    expect(text).toContain('Orange wind warning');
    expect(text).toContain('Orange snow warning');
  });
});
