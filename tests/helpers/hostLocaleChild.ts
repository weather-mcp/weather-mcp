/**
 * Child of tests/integration/host-locale.test.ts. It prints, as JSON, the language that Node took
 * from `LC_ALL` and a set of rendered answers. The parent compares the answers across languages.
 *
 * It imports the server factory as both entries do, and never `src/config/locale.ts` itself: with
 * that import here, the test would pass although the server does not set the language.
 */
import '../../src/server/weatherServer.js';
import { DateTime } from 'luxon';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleSearchLocation } from '../../src/handlers/locationHandler.js';
import { handleGetMarineConditions } from '../../src/handlers/marineConditionsHandler.js';
import { formatCriticalAlertBanner } from '../../src/utils/criticalAlert.js';
import { formatInTimezone, formatInTimezoneWithZone, getTimezoneAbbreviation } from '../../src/utils/timezone.js';
import { formatLuxonTime } from '../../src/utils/unitFormat.js';
import { textOf } from './toolResult.js';

// One fixed clock: the hourly forecast and the next moon quarters read it, so two children on
// either side of an hour would differ for that reason alone.
const NOW = '2026-12-21T15:45:00Z';
const RealDate = Date;
const NOW_MS = RealDate.parse(NOW);
globalThis.Date = class extends RealDate {
  constructor(...args: []) {
    if (args.length === 0) super(NOW_MS);
    else super(...args);
  }
  static override now(): number {
    return NOW_MS;
  }
} as DateConstructor;

const ZONE = 'Europe/Berlin';
const BERLIN = { latitude: 52.52, longitude: 13.41 };
const place = { ...BERLIN, elevation: 38, timezone: ZONE };
const days = ['2026-12-21', '2026-12-22'];
const hours = days.flatMap(day => Array.from({ length: 24 }, (_, hour) => `${day}T${String(hour).padStart(2, '0')}:00`));
const none = {} as never;

const openMeteo = {
  getForecast: async () => ({
    ...place,
    daily: {
      time: days,
      temperature_2m_max: [5, 6],
      temperature_2m_min: [1, 2],
      sunrise: ['2026-12-21T08:15', '2026-12-22T08:15'],
      sunset: ['2026-12-21T15:54', '2026-12-22T15:55']
    },
    hourly: { time: hours, temperature_2m: hours.map(() => 3) }
  }),
  getMarine: async () => ({
    ...place,
    current: { time: '2026-12-21T16:45', interval: 3600, wave_height: 1 },
    daily: { time: days, wave_height_max: [1, 2] },
    hourly: { time: hours, wave_height: hours.map(() => 1) }
  }),
  getWeatherDescription: () => 'Clear sky'
} as never;

const geocoder = {
  geocode: async () => [
    { name: 'Testville', display_name: 'Testville', ...BERLIN, confidence: 'high', source: 'nominatim', population: 1_234_567 }
  ]
} as never;

const sections: Record<string, string> = {};
for (const clock of ['12h', '24h'] as const) {
  for (const style of ['full', 'long', 'medium'] as const) {
    sections[`formatInTimezone ${style} ${clock}`] = formatInTimezone(NOW, ZONE, style, clock);
  }
  sections[`formatLuxonTime ${clock}`] = formatLuxonTime(DateTime.fromISO(NOW, { zone: ZONE }), { timeFormat: clock } as never);
}
sections['formatInTimezoneWithZone'] = formatInTimezoneWithZone(NOW, ZONE);
sections['getTimezoneAbbreviation'] = getTimezoneAbbreviation(ZONE, new Date(NOW));
for (const granularity of ['daily', 'hourly'] as const) {
  sections[`${granularity} forecast`] = textOf(
    (await handleGetForecast(
      { ...BERLIN, days: 2, source: 'openmeteo', granularity, include_astronomy: true },
      none, openMeteo, none, none
    )) as never
  );
}
sections['marine forecast'] = textOf(
  (await handleGetMarineConditions({ ...BERLIN, forecast: true }, none, openMeteo, none, none)) as never
);
sections['alert banner'] = formatCriticalAlertBanner(
  { event: 'Tornado Warning', senderName: 'NWS', expires: NOW, response: 'Shelter' } as never, 1, ZONE
);
sections['search_location'] = textOf((await handleSearchLocation({ query: 'Testville' }, geocoder)) as never);

const locale = Intl.DateTimeFormat().resolvedOptions().locale;
// The services hold timers, so the child ends itself once the pipe has the whole text (G37).
process.stdout.write(JSON.stringify({ locale, sections }), () => process.exit(0));
