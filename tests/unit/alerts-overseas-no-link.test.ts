/**
 * An overseas place whose official service is named without a link (plan-meteoalarm-overseas S5).
 *
 * Every place in the table has a link today, so the table is replaced here by one that has none. The
 * text must still name the service, and no answer may gain a ✅ (diff review codex-M1).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/utils/meteoAlarmArea.js', () => ({
  overseasArea: () => ({
    name: 'Test Island',
    parentName: 'Norway',
    feedCovers: 'mainland Norway and its coastal waters',
    service: 'MET Norway',
  }),
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { GoogleWeatherAlert } from '../../src/types/googleWeather.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const NOTE =
  '*This server does not read the official warnings for Test Island itself, so this is not an all-clear. Official warnings: MET Norway.*';

async function ask(answer?: { alerts: GoogleWeatherAlert[]; covered: boolean }): Promise<string> {
  const google = answer && ({
    isKeyAvailable: () => true,
    getPublicAlerts: async () => answer,
  } as unknown as GoogleWeatherService);
  const result = await handleGetAlerts(
    { latitude: 78.22, longitude: 15.65 },
    {} as unknown as NOAAService,
    { get: () => undefined } as unknown as LocationStore,
    {} as GeocodingService,
    undefined, // meteoAlarm
    undefined, // geoMet
    nominatimAnswering('no'),
    google
  );
  return result.content[0]?.text ?? '';
}

beforeEach(() => {
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a place with a service and no link', () => {
  it('without a key: the service ends the paragraph', async () => {
    const text = await ask();
    expect(text).toContain(
      'so no warnings were checked here. **This is not an all-clear.** Official warnings: MET Norway.\n\n' +
        'Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.\n\nThe countries whose official warnings this server reads are listed here: '
    );
    expect(text).not.toContain('✅');
  });

  it.each([
    ['empty', { alerts: [], covered: true }, 'ℹ️ **No active alerts listed for this location via the Google Weather API.**'],
    ['one alert', { alerts: [{ alertTitle: { text: 'Gale' } } as GoogleWeatherAlert], covered: true }, '⚠️ **1 active alert found**'],
    ['not covered', { alerts: [], covered: false }, 'may still be issuing warnings.'],
  ])('with a key, %s: the note follows, no all-clear', async (_state, answer, before) => {
    const text = await ask(answer);
    expect(text).toContain(`${before}\n\n${NOTE}\n\n`);
    expect(text).not.toContain('✅');
  });
});
