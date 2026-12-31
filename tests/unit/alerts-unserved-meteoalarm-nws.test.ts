/**
 * get_alerts at places that MeteoAlarm, NWS or IDEAM answers for but is not seen to serve
 * (plan-alert-coverage-leftovers D1 to D4, plan-arctic-warnings D10 and D11): the Golan Heights, Malta, Wake
 * Island, San Andrés and Providencia.
 * The source is still read and its warnings are still listed; an empty answer gives no ✅.
 *
 * Whole answers are compared (G96), and every expected text is a literal, never built from
 * src/utils/unservedAlertPlaces.ts. Countries come from a Nominatim fake.
 */

import { describe, it, expect, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { NwsAlertsPointOutOfBoundsError, type NOAAService } from '../../src/services/noaa.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NationalCapWarning } from '../../src/types/cap.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

interface Point {
  latitude: number;
  longitude: number;
}

const MAJDAL_SHAMS: Point = { latitude: 33.27, longitude: 35.77 };
const WAKE: Point = { latitude: 19.28, longitude: 166.65 };
const SAN_ANDRES: Point = { latitude: 12.58, longitude: -81.7 };
const BOGOTA: Point = { latitude: 4.71, longitude: -74.07 };

const NOT_ALL_CLEAR = 'ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n';
const GOLAN_REASON =
  "*Checked against MeteoAlarm's feed for Israel. In an earlier check of this feed, no warning area was drawn over the Golan Heights, so a warning for this place may be missing here.*\n\n";
/** The reason alone, below a headline that already names the feed. */
const GOLAN_REASON_LINE =
  '*In an earlier check of this feed, no warning area was drawn over the Golan Heights, so a warning for this place may be missing here.*\n\n';
const MALTA_REASON_LINE =
  '*In an earlier check, no list of this feed was seen to hold a warning, so a warning for this place may be missing here.*\n\n';
const MALTA_REASON =
  "*Checked against MeteoAlarm's feed for Malta. In an earlier check, no list of this feed was seen to hold a warning, so a warning for this place may be missing here.*\n\n";
const WAKE_REASON =
  '*Checked against the National Weather Service. NWS has a marine zone around Wake Island but no public forecast zone for the island, so a warning for this place may be missing here.*\n\n';
const SAN_ANDRES_REASON =
  "IDEAM's sea warnings cover San Andrés and Providencia, but in an earlier check of this feed no land warning named this place, so a warning for this place may be missing here.*\n\n";

const COVERAGE_NOTE =
  '**Coverage note:** European alerts are matched at country level — regional filtering is not yet available. Warnings below may not affect your exact location.\n\n';
const meteoAlarmFooter = (service?: string): string =>
  `---\n*Data source: EUMETNET – MeteoAlarm${service ? ` (national warnings: ${service})` : ''}. Alerts shown unmodified as issued; times as published.*\n` +
  '*MeteoAlarm: https://www.meteoalarm.org — "Time delays between this website and the www.meteoalarm.org website are ' +
  'possible. For the most up-to-date awareness information as published by the participating National Meteorological and ' +
  'Hydrological Services, please refer to www.meteoalarm.org."*\n';
const IL_FOOTER = meteoAlarmFooter('Israel Meteorological Service');
const NWS_FOOTER = '---\n*Data source: NOAA National Weather Service*\n';
const CO_FOOTER =
  '---\n*Data source: IDEAM (Instituto de Hidrología, Meteorología y Estudios Ambientales), via its public CAP feed (CC BY 4.0); alerts shown unmodified as issued, times as published.*\n';

const headFor = (country: string, { latitude, longitude }: Point): string =>
  `# Weather Alerts — ${country}\n\n**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;
const nwsHead = ({ latitude, longitude }: Point, status: string): string =>
  `# Weather Alerts\n\n**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n**Status:** ${status}\n\n`;

const noaaUnused = {} as unknown as NOAAService;
const store = { get: vi.fn(() => undefined) } as unknown as LocationStore;
const geocoding = {} as unknown as GeocodingService;

interface Sources {
  noaa?: NOAAService;
  meteoAlarm?: MeteoAlarmService;
  national?: NationalCapService;
}

/** The answer's text. Every answer here is a disclosure or a list, so none is an error result. */
async function ask(point: Point, country: string, sources: Sources, args: Record<string, unknown> = {}): Promise<string> {
  const result = await handleGetAlerts(
    { ...point, ...args },
    sources.noaa ?? noaaUnused,
    store,
    geocoding,
    sources.meteoAlarm,
    undefined,
    nominatimAnswering(country),
    undefined,
    sources.national
  );
  expect(result).not.toHaveProperty('isError');
  return result.content.map(block => block.text).join('');
}

async function summaryOf(point: Point, country: string, sources: Sources): Promise<string> {
  const result = await handleGetWeatherSummary(
    { ...point, include: ['alerts'] },
    sources.noaa ?? noaaUnused,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    store,
    geocoding,
    sources.meteoAlarm,
    undefined,
    nominatimAnswering(country),
    undefined,
    sources.national
  );
  return result.content[0].text;
}

// ---------------------------------------------------------------------------
// MeteoAlarm
// ---------------------------------------------------------------------------

function european(identifier: string, over: Partial<MeteoAlarmWarning> = {}): MeteoAlarmWarning {
  return {
    identifier,
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: 'Strong wind',
    severity: 'Moderate',
    colour: 'yellow',
    sent: '2026-12-24T06:00:00+02:00',
    expires: '2026-12-25T06:00:00+02:00',
    areaDesc: ['Upper Galilee'],
    ...over
  };
}

function meteoAlarm(
  warnings: MeteoAlarmWarning[],
  over: { unreadableCount?: number; listUpdated?: string } = {}
): { meteoAlarm: MeteoAlarmService } {
  const list = Object.assign([...warnings], over);
  return { meteoAlarm: { getWarnings: vi.fn(async () => list) } as unknown as MeteoAlarmService };
}

const GREEN = [european('G-1', { colour: 'green', severity: 'Minor' }), european('G-2', { colour: 'green', severity: 'Minor' })];
const GREEN_LINE =
  "*2 entries not listed: Israel Meteorological Service marks them as no warning (green on MeteoAlarm's scale) or as over.*\n\n";
const UNREADABLE_LINE =
  '⚠️ *1 entry in the MeteoAlarm feed could not be read and is not shown — this is not an all-clear.*\n\n';
const SHORT_LIST_NOTE =
  "*MeteoAlarm's full list for Israel did not arrive, so this answer uses its short list (updated 2026-12-24 10:10 (UTC)). " +
  'The list covers today and normally tomorrow; warnings that start later and warnings with no end time are not in it. ' +
  'For all warnings, see https://www.meteoalarm.org or Israel Meteorological Service.*\n\n';

describe('MeteoAlarm: the Golan Heights', () => {
  const places: Array<[string, Point]> = [
    ['Majdal Shams', MAJDAL_SHAMS],
    ['Katzrin', { latitude: 32.99, longitude: 35.69 }],
    ['Banias', { latitude: 33.248, longitude: 35.697 }]
  ];

  it.each(places)('%s, a quiet feed: no ✅, and the reason', async (_place, point) => {
    for (const detail of ['summary', 'standard', 'full']) {
      expect(await ask(point, 'il', meteoAlarm([]), { detail }), detail).toBe(
        headFor('Israel', point) + COVERAGE_NOTE + NOT_ALL_CLEAR + GOLAN_REASON + IL_FOOTER
      );
    }
  });

  it('green entries only: the line about them follows the reason', async () => {
    expect(await ask(MAJDAL_SHAMS, 'il', meteoAlarm(GREEN))).toBe(
      headFor('Israel', MAJDAL_SHAMS) + COVERAGE_NOTE + NOT_ALL_CLEAR + GOLAN_REASON + GREEN_LINE + IL_FOOTER
    );
  });

  it('a warning in force in the country: listed as before', async () => {
    expect(await ask(MAJDAL_SHAMS, 'il', meteoAlarm([european('W-1')]))).toBe(
      headFor('Israel', MAJDAL_SHAMS) +
        COVERAGE_NOTE +
        '⚠️ **1 active warning for Israel**\n\n' +
        '🟡 **Strong wind** — Yellow (Moderate)\n\n---\n' +
        '**Severity:** Moderate | **Urgency:** Unknown | **Certainty:** Unknown\n**Area:** Upper Galilee\n' +
        '**Issued:** 2026-12-24 06:00 (+02:00)\n**Expires:** 2026-12-25 06:00 (+02:00)\n\n' +
        '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n' +
        IL_FOOTER
    );
  });

  it('an unreadable entry: its text, then the reason', async () => {
    expect(await ask(MAJDAL_SHAMS, 'il', meteoAlarm([], { unreadableCount: 1 }))).toBe(
      headFor('Israel', MAJDAL_SHAMS) +
        COVERAGE_NOTE +
        UNREADABLE_LINE +
        'ℹ️ **No active weather alert for Israel among the entries that could be read.**\n\n' +
        GOLAN_REASON_LINE +
        IL_FOOTER
    );
  });

  it('the short list: what that list leaves out, then the reason', async () => {
    expect(await ask(MAJDAL_SHAMS, 'il', meteoAlarm([], { listUpdated: '2026-12-24T10:10:40Z' }))).toBe(
      headFor('Israel', MAJDAL_SHAMS) +
        COVERAGE_NOTE +
        SHORT_LIST_NOTE +
        "ℹ️ **MeteoAlarm's short list has no active weather warning for Israel.** This is not an all-clear.\n\n" +
        GOLAN_REASON_LINE +
        IL_FOOTER
    );
  });

  it('the short list with an unreadable document: both disclosures, then the reason once', async () => {
    expect(await ask(MAJDAL_SHAMS, 'il', meteoAlarm([], { listUpdated: '2026-12-24T10:10:40Z', unreadableCount: 1 }))).toBe(
      headFor('Israel', MAJDAL_SHAMS) +
        COVERAGE_NOTE +
        UNREADABLE_LINE +
        SHORT_LIST_NOTE +
        'ℹ️ **No active weather alert for Israel among the entries that could be read.**\n\n' +
        GOLAN_REASON_LINE +
        IL_FOOTER
    );
  });

  it('get_weather_summary prints the same answer', async () => {
    const text = await summaryOf(MAJDAL_SHAMS, 'il', meteoAlarm([]));
    expect(text).toContain(NOT_ALL_CLEAR + GOLAN_REASON);
    expect(text).not.toContain('✅');
  });
});

describe('MeteoAlarm: Malta', () => {
  const VALLETTA: Point = { latitude: 35.9, longitude: 14.51 };
  const GOZO: Point = { latitude: 36.05, longitude: 14.25 };

  it.each([
    ['Valletta', VALLETTA],
    ['Gozo', GOZO]
  ])('%s, a quiet feed: no ✅, and the reason', async (_place, point) => {
    for (const detail of ['summary', 'standard', 'full']) {
      expect(await ask(point, 'mt', meteoAlarm([]), { detail }), detail).toBe(
        headFor('Malta', point) + COVERAGE_NOTE + NOT_ALL_CLEAR + MALTA_REASON + meteoAlarmFooter()
      );
    }
  });

  it('an unreadable entry: its text, then the reason', async () => {
    expect(await ask(VALLETTA, 'mt', meteoAlarm([], { unreadableCount: 1 }))).toBe(
      headFor('Malta', VALLETTA) +
        COVERAGE_NOTE +
        UNREADABLE_LINE +
        'ℹ️ **No active weather alert for Malta among the entries that could be read.**\n\n' +
        MALTA_REASON_LINE +
        meteoAlarmFooter()
    );
  });

  it('a warning in force, with an unreadable entry too: listed, and no reason', async () => {
    for (const unreadableCount of [0, 1]) {
      const text = await ask(VALLETTA, 'mt', meteoAlarm([european('W-1', { areaDesc: ['Malta'] })], { unreadableCount }));
      expect(text).toContain('⚠️ **1 active warning for Malta**\n\n🟡 **Strong wind** — Yellow (Moderate)\n');
      expect(text).not.toContain('In an earlier check');
    }
  });

  it('get_weather_summary prints the same answer', async () => {
    const text = await summaryOf(VALLETTA, 'mt', meteoAlarm([]));
    expect(text).toContain(NOT_ALL_CLEAR + MALTA_REASON);
    expect(text).not.toContain('✅');
  });
});

describe('MeteoAlarm: every other place keeps its answer', () => {
  const rows: Array<[string, string, Point, string, string]> = [
    ['Tiberias', 'il', { latitude: 32.79, longitude: 35.53 }, 'Israel', IL_FOOTER],
    ['Ein Gev', 'il', { latitude: 32.783, longitude: 35.64 }, 'Israel', IL_FOOTER],
    ['Dan', 'il', { latitude: 33.24, longitude: 35.652 }, 'Israel', IL_FOOTER],
    ['Metula', 'il', { latitude: 33.28, longitude: 35.578 }, 'Israel', IL_FOOTER],
    ['Jerusalem', 'il', { latitude: 31.77, longitude: 35.21 }, 'Israel', IL_FOOTER],
    ['Simferopol', 'ua', { latitude: 44.95, longitude: 34.1 }, 'Ukraine', meteoAlarmFooter('Ukrainian Hydrometeorological Center')],
    ['Limassol', 'cy', { latitude: 34.68, longitude: 33.04 }, 'Cyprus', meteoAlarmFooter()],
    ['Pozzallo', 'it', { latitude: 36.73, longitude: 14.85 }, 'Italy', meteoAlarmFooter('Italian Air Force National Meteorological Service')],
    ['Kyrenia', 'cy', { latitude: 35.34, longitude: 33.32 }, 'Cyprus', meteoAlarmFooter()]
  ];

  it.each(rows)('%s: ✅ on a quiet feed', async (_place, code, point, country, footer) => {
    expect(await ask(point, code, meteoAlarm([]))).toBe(
      headFor(country, point) + COVERAGE_NOTE + `✅ **No active weather alerts for ${country}.**\n\n` + footer
    );
  });

  it('Majdal Shams with the country code sy: not covered, and MeteoAlarm is not asked', async () => {
    const sources = meteoAlarm([]);
    const text = await ask(MAJDAL_SHAMS, 'sy', sources);
    expect(sources.meteoAlarm.getWarnings).not.toHaveBeenCalled();
    expect(text).toContain(
      'Weather alerts are not yet available for Syria.\n\nNo public weather warnings were checked here. **This is not an all-clear.**\n\n'
    );
    expect(text).not.toContain('the Golan Heights');
    expect(text).not.toContain('✅');
  });
});

// ---------------------------------------------------------------------------
// NWS
// ---------------------------------------------------------------------------

type Props = Record<string, unknown>;

const GALE: Props = {
  event: 'Gale Warning',
  headline: 'Gale Warning in effect',
  severity: 'Severe',
  urgency: 'Expected',
  certainty: 'Likely',
  status: 'Actual',
  messageType: 'Alert',
  areaDesc: 'Waters out to 40 Nautical Miles',
  effective: '2026-12-24T06:00:00+12:00',
  expires: '2026-12-25T06:00:00+12:00',
  senderName: 'NWS Tiyan GU'
};

/** The entry of `GALE` with the status Test, down to its area. */
const TEST_GALE =
  'ℹ️ **TEST, not a real alert: Gale Warning**\n\n*NWS sent this message with the status Test. It is not a real alert.*\n\n---\n' +
  '**Headline:** Gale Warning in effect\n\n**Severity:** Severe | **Urgency:** Expected | **Certainty:** Likely\n' +
  '**Area:** Waters out to 40 Nautical Miles\n';

function nws(answer: Props[] | Error): { noaa: NOAAService } {
  return {
    noaa: {
      getStations: vi.fn(async () => ({ features: [] })),
      getAlerts: vi.fn(async () => {
        if (answer instanceof Error) {
          throw answer;
        }
        return { features: answer.map(properties => ({ properties })) };
      })
    } as unknown as NOAAService
  };
}

const ACTIVE = 'Active alerts only';
const ALL = 'All alerts';
const CLEAR_LINE = 'The area is currently clear of weather warnings, watches, and advisories.\n\n';

describe('NWS: Wake Island', () => {
  it.each([
    [true, ACTIVE],
    [false, ALL]
  ])('an empty list, active_only %s: no ✅ and no "currently clear"', async (active_only, status) => {
    expect(await ask(WAKE, 'us', nws([]), { active_only })).toBe(nwsHead(WAKE, status) + NOT_ALL_CLEAR + WAKE_REASON + NWS_FOOTER);
  });

  it('a refusal by NWS: the not-covered text as before', async () => {
    expect(await ask(WAKE, 'us', nws(new NwsAlertsPointOutOfBoundsError()))).toBe(
      '# Weather Alerts\n\n**Location:** 19.2800, 166.6500\n\n' +
        'The National Weather Service answered that this point is outside its alert area. ' +
        'No other official alert source was checked for this answer.\n\n' +
        '⚠️ **This is not an all-clear.** This answer cannot tell you whether alerts are in effect at this point.\n\n' +
        'Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.\n\n' +
        NWS_FOOTER
    );
  });

  it('a warning in the list: shown as before', async () => {
    const text = await ask(WAKE, 'us', nws([GALE]));
    expect(text).toContain(nwsHead(WAKE, ACTIVE) + '⚠️ **1 active alert found**\n\n🟠 **Gale Warning**\n');
    expect(text).not.toContain('This is not an all-clear');
    expect(text).not.toContain('public forecast zone');
  });

  it('only a test message: its own line as before', async () => {
    const text = await ask(WAKE, 'us', nws([{ ...GALE, status: 'Test' }]));
    expect(text).toContain(
      nwsHead(WAKE, 'Active messages only') +
        'ℹ️ **Every message that NWS sent for this location is marked Test (1 message).** *It is listed below. This is not an all-clear.*\n\n' +
        TEST_GALE
    );
    expect(text).not.toContain('public forecast zone');
  });

  it('a real warning and a test message: both listed, the real one first', async () => {
    const text = await ask(WAKE, 'us', nws([{ ...GALE, status: 'Test' }, { ...GALE, event: 'Storm Warning' }]));
    const real = text.indexOf('🟠 **Storm Warning**\n');
    expect(real).toBeGreaterThan(-1);
    expect(text.indexOf(TEST_GALE)).toBeGreaterThan(real);
    expect(text).toContain('⚠️ **1 active alert found**');
    expect(text).not.toContain('public forecast zone');
  });

  it('get_weather_summary prints the same answer', async () => {
    const text = await summaryOf(WAKE, 'us', nws([]));
    expect(text).toContain(NOT_ALL_CLEAR + WAKE_REASON);
    expect(text).not.toContain('✅');
    expect(text).not.toContain('currently clear');
  });

  it.each<[string, Point]>([
    ['Guam', { latitude: 13.4443, longitude: 144.7937 }],
    ['Honolulu', { latitude: 21.3069, longitude: -157.8583 }],
    ['Seattle', { latitude: 47.6062, longitude: -122.3321 }]
  ])('%s keeps its ✅', async (_place, point) => {
    expect(await ask(point, 'us', nws([]))).toBe(
      nwsHead(point, ACTIVE) + '✅ **No active weather alerts for this location.**\n\n' + CLEAR_LINE + NWS_FOOTER
    );
    expect(await ask(point, 'us', nws([]), { active_only: false })).toBe(
      nwsHead(point, ALL) + '✅ **No weather alerts for this location.**\n\n' + CLEAR_LINE + NWS_FOOTER
    );
  });
});

// ---------------------------------------------------------------------------
// IDEAM
// ---------------------------------------------------------------------------

function colombian({ latitude, longitude }: Point): { national: NationalCapService } {
  const warning: NationalCapWarning = {
    identifier: 'CO-1',
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: 'High waves',
    severity: 'Severe',
    sent: '2026-12-24T06:00:00-05:00',
    expires: '2026-12-25T06:00:00-05:00',
    areaDesc: ['Caribbean western north'],
    polygons: [
      [
        [latitude - 1, longitude - 1],
        [latitude - 1, longitude + 1],
        [latitude + 1, longitude + 1],
        [latitude + 1, longitude - 1],
        [latitude - 1, longitude - 1]
      ]
    ],
    countryCode: 'co'
  };
  return national([warning]);
}

function national(warnings: NationalCapWarning[]): { national: NationalCapService } {
  const result = { warnings, unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false };
  return { national: { getWarnings: vi.fn(async () => result) } as unknown as NationalCapService };
}

describe('IDEAM: San Andrés and Providencia', () => {
  describe.each<[string, Point]>([
    ['San Andrés', SAN_ANDRES],
    ['Providencia', { latitude: 13.35, longitude: -81.37 }]
  ])('%s', (_place, point) => {
    const head = `${headFor('Colombia', point)}\n`;

    it('a quiet feed: no ✅, and the reason', async () => {
      expect(await ask(point, 'co', national([]))).toBe(
        head + NOT_ALL_CLEAR + "*Checked against IDEAM's public CAP feed — no active warnings nationwide. " + SAN_ANDRES_REASON + CO_FOOTER
      );
    });

    it('a warning elsewhere: none drawn over this point', async () => {
      expect(await ask(point, 'co', colombian(BOGOTA))).toBe(
        head +
          NOT_ALL_CLEAR +
          "*Checked against IDEAM's public CAP feed — 1 active warning in Colombia, none drawn over this point. " +
          SAN_ANDRES_REASON +
          CO_FOOTER
      );
    });

    it('a sea warning drawn over the island: matched to the point', async () => {
      const text = await ask(point, 'co', colombian(point));
      expect(text).toContain(`${head}⚠️ **1 active warning matched to your location**\n\n🟠 **High waves**\n`);
      expect(text).toContain('**Area:** Caribbean western north\n');
      expect(text).not.toContain('No active weather alert');
    });
  });
});
