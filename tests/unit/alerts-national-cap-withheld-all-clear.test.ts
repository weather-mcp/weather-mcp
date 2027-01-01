/**
 * `withholdAllClear`: a feed whose empty list proves nothing. No answer of such a feed has a ✅, and
 * its reason is printed exactly once: in the scope line of an empty answer that was fully read, else
 * in a note directly under the header, also above a list of warnings.
 *
 * The field is set on copies of shipped entries, which are put back after each test, because the
 * renderer reads the shipped map (G225): Belize (one language), Qatar (two languages), New Zealand
 * (areas are read, and it has remote places), Mexico (warnings drawn elsewhere are listed) and
 * Argentina (a warning that names Tierra del Fuego is listed there). Each row runs with the field and without it. Without it, the answer must have no trace of the rule.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NATIONAL_CAP_FEEDS, type NationalCapService } from '../../src/services/nationalCap.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { unservedAlertPlace } from '../../src/utils/unservedAlertPlaces.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
import { plainEntry } from '../helpers/plainNationalFeed.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const REASON = 'This publisher sends few warnings, so a warning can be missing here.';
const NOTE = `⚠️ *${REASON} This is not a complete list.*`;
const HEADLINE = 'ℹ️ **No active weather alert found for this point. This is not an all-clear.**';

type Code = 'bz' | 'qa' | 'nz' | 'mx' | 'ar';
type Detail = 'summary' | 'standard' | 'full';
const DETAILS: Detail[] = ['summary', 'standard', 'full'];
const POINTS: Record<Code, { latitude: number; longitude: number }> = {
  bz: { latitude: 17.251, longitude: -88.759 },
  qa: { latitude: 25.2854, longitude: 51.531 },
  nz: { latitude: -41.2866, longitude: 174.7756 },
  mx: { latitude: 19.4326, longitude: -99.1332 },
  ar: { latitude: -54.8, longitude: -68.3 }
};
const KERMADEC = { latitude: -29.25, longitude: -177.92 };

const RING_FAR_AWAY: Array<[number, number]> = [[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]];
const warning = (code: Code, over: Partial<NationalCapWarning> = {}): NationalCapWarning => ({
  identifier: 'w-1',
  references: [],
  event: 'Rain',
  headline: 'Heavy rain expected',
  severity: 'Moderate',
  areaDesc: ['Somewhere'],
  polygons: [],
  countryCode: code,
  ...over
});
const drawnElsewhere = (code: Code): NationalCapWarning => warning(code, { polygons: [RING_FAR_AWAY] });

const result = (over: Partial<NationalCapResult> = {}): NationalCapResult => ({
  warnings: [],
  unavailableCount: 0,
  polygonUnavailableCount: 0,
  indexTrimmed: false,
  ...over
});
const outcomes = (loaded: number, unreachable: number) => ({ loaded, unusable: 0, refused: 0, unreachable, unsettled: 0 });

interface Row {
  label: string;
  code: Code;
  answer: NationalCapResult;
  /** Everything was read and nothing is listed: the reason is in the scope line and there is no note. */
  inScope?: string;
  point?: { latitude: number; longitude: number };
}

const ROWS: Row[] = [
  { label: 'an empty list', code: 'bz', answer: result(), inScope: 'no active warnings nationwide' },
  { label: 'both editions empty', code: 'qa', answer: result(), inScope: 'no active warnings nationwide' },
  {
    label: 'a warning drawn elsewhere',
    code: 'nz',
    answer: result({ warnings: [drawnElsewhere('nz')] }),
    inScope: '1 active warning elsewhere in New Zealand, none covering this point'
  },
  { label: 'an unread document beside a read one', code: 'bz', answer: result({ unavailableCount: 1, documentOutcomes: outcomes(1, 1) }) },
  { label: 'nothing loaded', code: 'bz', answer: result({ unavailableCount: 2, documentOutcomes: outcomes(0, 2) }) },
  { label: 'an unread edition', code: 'qa', answer: result({ unreadLanguages: ['Arabic'] }) },
  { label: 'a list cut at its limit', code: 'bz', answer: result({ indexTrimmed: true }) },
  { label: 'a warning in force', code: 'bz', answer: result({ warnings: [warning('bz')] }) },
  {
    label: 'a warning elsewhere with an uncertain end',
    code: 'nz',
    answer: result({ warnings: [drawnElsewhere('nz')], uncertainEndCount: 1 })
  },
  { label: 'a list of undrawn warnings', code: 'mx', answer: result({ warnings: [drawnElsewhere('mx')] }) },
  { label: 'a warning in force at a remote place', code: 'nz', answer: result({ warnings: [warning('nz')] }), point: KERMADEC },
  {
    label: 'only a warning that names the place and draws another one',
    code: 'ar',
    answer: result({ warnings: [warning('ar', { polygons: [RING_FAR_AWAY], description: 'Viento en Tierra del Fuego.' })] })
  }
];

const google = {
  isKeyAvailable: vi.fn(() => true),
  getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
};

type Caller = (row: Pick<Row, 'code' | 'answer' | 'point'>, detail: Detail) => Promise<string>;

function deps(code: Code, answer: NationalCapResult) {
  return {
    noaa: { getAlerts: vi.fn(async () => ({ features: [] })) } as unknown as NOAAService,
    store: { get: vi.fn(() => undefined), getAll: vi.fn(() => ({})) } as unknown as LocationStore,
    geocoding: { search: vi.fn(async () => []) } as unknown as GeocodingService,
    meteoAlarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    geoMet: { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    nominatim: nominatimAnswering(code),
    google: google as unknown as GoogleWeatherService,
    cap: { getWarnings: vi.fn(async () => structuredClone(answer)) } as unknown as NationalCapService
  };
}

const getAlerts: Caller = async ({ code, answer, point = POINTS[code] }, detail) => {
  const d = deps(code, answer);
  const out = await handleGetAlerts(
    { ...point, detail }, d.noaa, d.store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, d.google, d.cap
  );
  expect(out).not.toHaveProperty('isError');
  return out.content[0].text;
};

const getSummary: Caller = async ({ code, answer, point = POINTS[code] }, detail) => {
  const d = deps(code, answer);
  const out = await handleGetWeatherSummary(
    { ...point, include: ['alerts'], detail }, d.noaa, {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService, d.store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, d.google, d.cap
  );
  return out.content[0].text;
};

const count = (text: string, needle: string): number => text.split(needle).length - 1;
const saved = { ...NATIONAL_CAP_FEEDS };
const withhold = (code: Code): void => {
  NATIONAL_CAP_FEEDS[code] = { ...plainEntry(code), withholdAllClear: REASON };
};

beforeEach(() => {
  // Without what the shipped entry of each country says itself.
  for (const code of Object.keys(POINTS)) NATIONAL_CAP_FEEDS[code] = plainEntry(code);
  google.isKeyAvailable.mockClear();
  google.getPublicAlerts.mockClear();
});

afterEach(() => {
  Object.assign(NATIONAL_CAP_FEEDS, saved);
  // No national feed asks Google, or for its key, with the field or without it.
  expect(google.isKeyAvailable).not.toHaveBeenCalled();
  expect(google.getPublicAlerts).not.toHaveBeenCalled();
});

describe.each<[string, Caller]>([['get_alerts', getAlerts], ['get_weather_summary', getSummary]])('through %s', (_name, call) => {
  describe.each(ROWS)('$label ($code)', row => {
    it.each(DETAILS)('has no ✅ and gives the reason once, at %s', async detail => {
      withhold(row.code);
      const text = await call(row, detail);
      expect(text).not.toContain('✅');
      expect(count(text, REASON)).toBe(1);
      if (row.inScope !== undefined) {
        expect(text).toContain(`\n\n${HEADLINE}\n\n*Checked against `);
        expect(text).toContain(` — ${row.inScope}. ${REASON}*\n\n`);
        expect(text).not.toContain('This is not a complete list.');
      } else {
        const { latitude, longitude } = row.point ?? POINTS[row.code];
        // Directly under the header, and a paragraph of its own.
        expect(text).toContain(`\n**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n\n${NOTE}\n\n`);
      }
    });

    it.each(DETAILS)('control: without the field the answer is the same but for the rule, at %s', async detail => {
      const plain = await call(row, detail);
      expect(plain).not.toContain(REASON);
      expect(plain).not.toContain('This is not a complete list.');
      withhold(row.code);
      const text = await call(row, detail);
      if (row.inScope === undefined) {
        expect(text.replace(`${NOTE}\n\n`, '')).toBe(plain);
      } else {
        const phrase = { bz: 'Belize', qa: 'Qatar', nz: 'New Zealand', mx: 'Mexico', ar: 'Argentina' }[row.code];
        expect(plain).toContain(`✅ **No active weather alerts for your location in ${phrase}.**\n\n`);
        expect(
          text.replace(HEADLINE, `✅ **No active weather alerts for your location in ${phrase}.**`).replace(`. ${REASON}*`, '.*')
        ).toBe(plain);
      }
    });
  });

  it.each<[Code, { latitude: number; longitude: number }]>([
    ['nz', KERMADEC],
    ['ar', POINTS.ar]
  ])('at a remote place with an empty list the reason of the place comes first, then the reason of the feed (%s)', async (code, point) => {
    withhold(code);
    const place = unservedAlertPlace(code, point.latitude, point.longitude);
    expect(place).toBeDefined();
    const text = await call({ code, answer: result(), point }, 'standard');
    expect(text).toContain(` — no active warnings nationwide. ${place?.reason} ${REASON}*\n\n`);
    expect(count(text, REASON)).toBe(1);
    expect(text).not.toContain('This is not a complete list.');
    expect(text).not.toContain('✅');
  });
});
