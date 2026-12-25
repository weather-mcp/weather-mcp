/**
 * The red and orange warnings that a cut MeteoAlarm list leaves out, in its "…and N more warnings" line
 * (plan-small-faults-1225b D1). The list goes by colour and the line named severities only, so orange
 * warnings could be left out unseen.
 *
 * Through `get_alerts`: MeteoAlarm with the real service and a stubbed adapter, the other three sources
 * with service fakes. Expected lines are whole literals.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'meteoalarm-more-line-colours-test';
});

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { JmaService } from '../../src/services/jma.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { exchange, SAVED_AT } from '../helpers/meteoAlarmShortList.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

interface Entry {
  severity: string;
  /** Left out of the body when absent (G95). */
  colour?: string;
}

const made = (count: number, severity: string, colour?: string): Entry[] =>
  Array.from({ length: count }, () => ({ severity, ...(colour === undefined ? {} : { colour }) }));

/** Each entry is a message of its own, or the copy rule would join them. */
function body(entries: Entry[]): string {
  return JSON.stringify({
    warnings: entries.map(({ severity, colour }, i) => ({
      uuid: `uuid-${i}`,
      alert: {
        identifier: `M-${i}`,
        sender: 'https://met.example/',
        sent: '2026-12-24T08:00:00+00:00',
        status: 'Actual',
        msgType: 'Alert',
        scope: 'Public',
        info: [
          {
            language: 'en-GB',
            event: `Event ${i}`,
            severity,
            urgency: 'Expected',
            certainty: 'Likely',
            expires: `2026-12-25T09:${String(i).padStart(2, '0')}:00+00:00`,
            area: [{ areaDesc: 'Zone' }],
            ...(colour === undefined ? {} : { parameter: [{ valueName: 'awareness_level', value: `2; ${colour}; x` }] })
          }
        ]
      }
    }))
  });
}

/** The lines of an answer that say how many more there are. */
const moreLines = (text: string): string[] => text.split('\n').filter(line => line.startsWith('*…and'));

async function european(entries: Entry[], detail = 'standard'): Promise<string> {
  const result = await handleGetAlerts(
    { latitude: 55.68, longitude: 12.57, detail },
    {} as unknown as NOAAService,
    { get: () => undefined } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    exchange({ '/api/v1/warnings/feeds-denmark': body(entries) }).service,
    undefined,
    nominatimAnswering('dk')
  );
  const text = result.content[0].text;
  expect(text).toContain(`⚠️ **${entries.length} active warnings for Denmark**`);
  return text;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(SAVED_AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the MeteoAlarm line names the red and orange warnings left out', () => {
  it('12 orange ones: the two that are left out, not all', async () => {
    expect(moreLines(await european(made(12, 'Minor', 'orange')))).toEqual([
      '*…and 2 more warnings (2 orange), mostly Minor. Use detail="full" to see more.*'
    ]);
  });

  it('a red one that is shown is not counted', async () => {
    const text = await european([...made(12, 'Minor', 'orange'), ...made(1, 'Minor', 'red')]);
    expect(text).toContain('**Event 12** — Red (Minor)');
    expect(moreLines(text)).toEqual(['*…and 3 more warnings (3 orange), mostly Minor. Use detail="full" to see more.*']);
  });

  it('red before orange, at full too', async () => {
    expect(moreLines(await european([...made(2, 'Moderate', 'orange'), ...made(26, 'Severe', 'red')], 'full'))).toEqual([
      '*…and 3 more warnings (1 red, 2 orange), mostly Moderate, including 1 Severe.*'
    ]);
  });

  it('one warning left out', async () => {
    expect(moreLines(await european(made(11, 'Moderate', 'orange')))).toEqual([
      '*…and 1 more warning (1 orange), mostly Moderate. Use detail="full" to see more.*'
    ]);
  });

  it('beside yellow ones, which it does not name', async () => {
    expect(moreLines(await european([...made(11, 'Moderate', 'orange'), ...made(4, 'Minor', 'yellow')]))).toEqual([
      '*…and 5 more warnings (1 orange), mostly Minor, including 1 Moderate. Use detail="full" to see more.*'
    ]);
  });
});

describe('the line stays as it was', () => {
  it('when only yellow ones are left out', async () => {
    expect(moreLines(await european([...made(10, 'Moderate', 'orange'), ...made(3, 'Minor', 'yellow')]))).toEqual([
      '*…and 3 more warnings, mostly Minor. Use detail="full" to see more.*'
    ]);
  });

  it.each([[undefined], ['white'], ['constructor']])('when the colour of a Severe one is %s', async colour => {
    // The ten red ones come first, so the unreadable ones are really left out.
    const text = await european([...made(3, 'Severe', colour), ...made(10, 'Extreme', 'red')]);
    expect(text.match(/ — Red \(Extreme\)/g)).toHaveLength(10);
    expect(moreLines(text)).toEqual(['*…and 3 more warnings, mostly Severe. Use detail="full" to see more.*']);
  });
});

describe('the other sources name no colour, also when a record has one', () => {
  const noWarnings = { getWarnings: async () => [] } as unknown as MeteoAlarmService;
  const noCanada = { getAlerts: async () => [], getMarineZones: async () => [] } as unknown as GeoMetService;

  async function other(
    country: string,
    point: { latitude: number; longitude: number },
    services: { google?: object; national?: object; jma?: object }
  ): Promise<string[]> {
    const result = await handleGetAlerts(
      point,
      {} as unknown as NOAAService,
      { get: () => undefined } as unknown as LocationStore,
      {} as unknown as GeocodingService,
      noWarnings,
      noCanada,
      nominatimAnswering(country),
      { isKeyAvailable: () => services.google !== undefined, ...services.google } as unknown as GoogleWeatherService,
      services.national as unknown as NationalCapService,
      services.jma as unknown as JmaService
    );
    return moreLines(result.content[0].text);
  }

  // The one source that hands its records to the line with every field.
  it('national CAP', async () => {
    const ring = [[28, 77], [28, 78], [29, 78], [29, 77], [28, 77]];
    const warnings = Array.from({ length: 12 }, (_, i) => ({
      identifier: `in-${i}`,
      references: [],
      event: `Warning ${i}`,
      severity: 'Moderate',
      colour: 'orange',
      areaDesc: ['Delhi'],
      polygons: [ring],
      countryCode: 'in'
    }));
    const national = {
      getWarnings: async () => ({ warnings, unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false })
    };
    expect(await other('in', { latitude: 28.61, longitude: 77.21 }, { national })).toEqual([
      '*…and 2 more warnings, mostly Moderate. Use detail="full" to see more.*'
    ]);
  });

  it('Google', async () => {
    const alerts = Array.from({ length: 12 }, (_, i) => ({
      alertId: `g-${i}`,
      alertTitle: `Alert ${i}`,
      eventType: 'FLOOD',
      severity: 'MODERATE',
      colour: 'orange'
    }));
    const google = { getPublicAlerts: async () => ({ alerts, covered: true }) };
    expect(await other('au', { latitude: -33.87, longitude: 151.21 }, { google })).toEqual([
      '*…and 2 more alerts, mostly Moderate. Use detail="full" to see more.*'
    ]);
  });

  it('Japan', async () => {
    const kinds = Array.from({ length: 12 }, (_, i) => ({ name: `強風${i}警報`, status: '継続', colour: 'orange' }));
    const jma = {
      getWarnings: async (officeCode: string) => ({
        officeCode,
        indexStale: false,
        indexClockUnknown: false,
        indexTrimmed: false,
        indexUnparsedEntries: 0,
        document: { publishingOffice: '気象庁', areas: [{ code: '130010', name: 'テスト地方', kinds }] }
      })
    };
    expect(await other('jp', { latitude: 35.6895, longitude: 139.6917 }, { jma })).toEqual([
      '*…and 2 more warnings, mostly Warning. Use detail="full" to see more.*'
    ]);
  });
});
