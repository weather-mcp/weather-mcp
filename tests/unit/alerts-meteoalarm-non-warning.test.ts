/**
 * `get_alerts` and `get_weather_summary` for MeteoAlarm countries: entries in which the publisher states there
 * is no warning (green, MeteoAlarm's own "no warning" level) or that the warning is over (`responseType`
 * `AllClear`) are never listed or counted; one line under the verdict states how many there were
 * (plan-meteoalarm-no-warning-entries T2).
 *
 * Every case drives the real `handleGetAlerts` (or `handleGetWeatherSummary`, G19) with a MeteoAlarm fake whose
 * `getWarnings` returns hand-built records: the service seam is T1's (`meteoalarm-non-warning.test.ts`), and here
 * the stub is the honest seam (G70). Countries are real MeteoAlarm codes (G225), passed as known so the reverse
 * lookup is never reached: Serbia (`rs`), Denmark, Germany, and the United Kingdom with
 * an Environment Agency fake. Rendered lines are pinned whole (G65).
 *
 * Mutation rows (each red when its line is mutated, then reverted):
 * - (a) list the non-warning entries as warnings ("relabel as information") → the mix and display-cap rows fail;
 * - (b) drop the disclosure line → the mix, only-green and gb rows fail;
 * - (c) keep the headline on the unpartitioned length → the mix row fails;
 * - (d) count the summary on the unpartitioned list → the detail="summary" mix row fails;
 * - (e) render the line when the count is 0 → the byte-identity rows fail.
 */

import { describe, expect, it, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import type { EaFloodList } from '../../src/utils/eaFloodWarnings.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const BELGRADE = { latitude: 44.7866, longitude: 20.4489 };
const COPENHAGEN = { latitude: 55.6761, longitude: 12.5683 };
const BERLIN = { latitude: 52.52, longitude: 13.405 };
const TETBURY = { latitude: 51.638, longitude: -2.159 };

let serial = 0;
function warning(overrides: Partial<MeteoAlarmWarning>): MeteoAlarmWarning {
  serial++;
  return {
    identifier: `test-${serial}`,
    references: [],
    event: 'Yellow wind warning',
    severity: 'Moderate',
    colour: 'yellow',
    urgency: 'Future',
    certainty: 'Likely',
    sent: '2026-12-09T06:00:00+00:00',
    expires: '2099-12-31T23:00:00+00:00',
    areaDesc: ['Banat'],
    ...overrides
  };
}

/** A real warning: yellow, `None` (the Serbian shape for a real warning). */
function yellow(event: string, overrides: Partial<MeteoAlarmWarning> = {}): MeteoAlarmWarning {
  return warning({ event, responseType: ['None'], ...overrides });
}

/** A green entry, the Serbian / Croatian shape: level 1, `None`. */
function green(event: string, overrides: Partial<MeteoAlarmWarning> = {}): MeteoAlarmWarning {
  return warning({ event, severity: 'Minor', colour: 'green', responseType: ['None'], ...overrides });
}

const Y1 = yellow('Yellow wind warning Banat');
const Y2 = yellow('Yellow snow-ice warning Sumadija', { areaDesc: ['Sumadija'] });
const G1 = green('Wind Banat green');
const G2 = green('Snow-ice Sumadija green', { areaDesc: ['Sumadija'] });
const G3 = green('Fog Backa green', { responseType: undefined, areaDesc: ['Backa'] }); // Israel shape: no responseType
/** The German shape of a cancellation: it names an earlier message, and its validity ends when it was sent. */
const ENDED_AT_ISSUE: Partial<MeteoAlarmWarning> = {
  references: ['test-earlier'],
  sent: '2026-12-09T06:00:00+00:00',
  expires: '2026-12-09T06:00:00+00:00'
};
const ALL_CLEAR = yellow('Thunderstorm Srem all clear', { ...ENDED_AT_ISSUE, responseType: ['AllClear'], areaDesc: ['Srem'] });
const NON_WARNING_EVENTS = [G1, G2, G3, ALL_CLEAR].map((entry) => entry.event as string);

const MIX: MeteoAlarmWarning[] = [G1, Y1, G2, ALL_CLEAR, G3, Y2];

const SERBIA_LINE_4 =
  "*4 entries not listed: RHMS Serbia marks them as no warning (green on MeteoAlarm's scale) or as over.*";

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

const noaa = {} as unknown as NOAAService;
const store = {} as unknown as LocationStore;
const geocoding = {} as unknown as GeocodingService;

function meteoAlarmFake(list: MeteoAlarmWarning[]) {
  return { getWarnings: vi.fn(async () => list) } satisfies Pick<MeteoAlarmService, 'getWarnings'>;
}

/** The country is passed as known, so the reverse lookup must never be reached. */
function nominatimUnreached() {
  return {
    reverseCountry: vi.fn(async (): Promise<string | null> => {
      throw new Error('reverse lookup reached');
    })
  } satisfies Pick<NominatimService, 'reverseCountry'>;
}

const EMPTY_EA: EaFloodList = { items: [], unreadable: 0 };

function eaFake() {
  return { getFloodWarnings: vi.fn(async () => EMPTY_EA) } satisfies Pick<EnvironmentAgencyService, 'getFloodWarnings'>;
}

interface CallOptions {
  point: { latitude: number; longitude: number };
  country: string;
  list: MeteoAlarmWarning[];
  detail?: string;
  ea?: ReturnType<typeof eaFake>;
}

async function callAlerts(options: CallOptions): Promise<string> {
  const nominatim = nominatimUnreached();
  const result = await handleGetAlerts(
    { ...options.point, ...(options.detail ? { detail: options.detail } : {}) },
    noaa,
    store,
    geocoding,
    meteoAlarmFake(options.list) as unknown as MeteoAlarmService,
    undefined,
    nominatim,
    undefined,
    undefined,
    undefined,
    options.country,
    options.ea
  );
  expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  expect(result.content).toHaveLength(1);
  const [block] = result.content;
  return withoutHazardCounts(block?.type === 'text' ? block.text : '');
}

function serbia(list: MeteoAlarmWarning[], detail?: string): Promise<string> {
  return callAlerts({ point: BELGRADE, country: 'rs', list, detail });
}

// ---------------------------------------------------------------------------
// A mix of warnings and non-warning entries
// ---------------------------------------------------------------------------

describe('MeteoAlarm: a mix of warnings and non-warning entries', () => {
  it('detail="standard": counts and lists the 2 warnings only, then states the 4 entries left out', async () => {
    const text = await serbia(MIX, 'standard');

    expect(text).toContain(`\n\n⚠️ **2 active warnings for Serbia**\n\n${SERBIA_LINE_4}\n\n`);
    for (const event of NON_WARNING_EVENTS) {
      expect(text).not.toContain(event);
    }
    expect(text).toContain('**Yellow wind warning Banat** — Yellow (Moderate)');
    expect(text).toContain('**Yellow snow-ice warning Sumadija** — Yellow (Moderate)');
    expect(text).not.toContain('Green');
    expect(text).not.toContain('more warning');

    // The only difference from the warnings-only render is the disclosure line.
    const warningsOnly = await serbia([Y1, Y2], 'standard');
    expect(warningsOnly).toContain('⚠️ **2 active warnings for Serbia**');
    expect(text).toBe(
      warningsOnly.replace('⚠️ **2 active warnings for Serbia**\n\n', `⚠️ **2 active warnings for Serbia**\n\n${SERBIA_LINE_4}\n\n`)
    );
  });

  it('detail="summary": the counts hold the warnings only, and the line is present', async () => {
    const text = await serbia(MIX, 'summary');

    expect(text).toContain(
      `⚠️ **2 active warnings for Serbia**\n\n${SERBIA_LINE_4}\n\n` +
        '**By severity:** Moderate: 2\n' +
        '**By colour:** Yellow: 2\n' +
        '**Issued:** 2026-12-09 06:00 (+00:00)\n' +
        '\n*Counts only at detail="summary".'
    );
    expect(text).not.toContain('Green');
    expect(text).not.toContain('Minor');
  });

  it('detail="full": lists the warnings only, and the line is present', async () => {
    const text = await serbia(MIX, 'full');

    expect(text).toContain(`\n\n⚠️ **2 active warnings for Serbia**\n\n${SERBIA_LINE_4}\n\n`);
    for (const event of NON_WARNING_EVENTS) {
      expect(text).not.toContain(event);
    }
    expect(text.match(/^🟡 \*\*/gm)).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Only non-warning entries
// ---------------------------------------------------------------------------

const DK_GREENS = [1, 2, 3].map((n) =>
  green(`No warnings ${n}`, { identifier: `DK_ALL_NOWARNING_${n}`, areaDesc: ['Denmark'] })
);
const DK_VERDICT = '✅ **No active weather alerts for Denmark.**';
const DK_LINE_3 =
  "*3 entries not listed: Danish Meteorological Institute marks them as no warning (green on MeteoAlarm's scale) or as over.*";

describe('MeteoAlarm: only non-warning entries', () => {
  it.each(['summary', 'standard', 'full'])('detail="%s": the ✅ verdict, then the line naming the publisher', async (detail) => {
    const text = await callAlerts({ point: COPENHAGEN, country: 'dk', list: DK_GREENS, detail });

    expect(text).toContain(`\n\n${DK_VERDICT}\n\n${DK_LINE_3}\n\n---\n*Data source: EUMETNET – MeteoAlarm`);
    expect(text).not.toContain('⚠️');
    expect(text).not.toContain('No warnings 1');
    expect(text).not.toContain('By severity');
  });

  it('through get_weather_summary (default detail and detail="full"): the ✅ verdict and the line', async () => {
    const saved: LocationStore = {
      get: vi.fn((alias: string) => (alias === 'cph'
        ? {
            name: 'Copenhagen, Denmark',
            ...COPENHAGEN,
            country_code: 'DK',
            saved_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-01T00:00:00.000Z'
          }
        : undefined)),
      getAll: vi.fn(() => ({}))
    } as unknown as LocationStore;

    for (const detail of [undefined, 'full']) {
      const nominatim = nominatimUnreached();
      const meteoAlarm = meteoAlarmFake(DK_GREENS);
      const result = await handleGetWeatherSummary(
        { location_name: 'cph', include: ['alerts'], ...(detail ? { detail } : {}) },
        noaa,
        {} as unknown as OpenMeteoService,
        {} as unknown as NCEIService,
        saved,
        geocoding,
        meteoAlarm as unknown as MeteoAlarmService,
        undefined,
        nominatim as unknown as NominatimService
      );
      const text = result.content[0]?.type === 'text' ? result.content[0].text : '';

      expect(meteoAlarm.getWarnings).toHaveBeenCalledWith('dk');
      expect(nominatim.reverseCountry).not.toHaveBeenCalled();
      expect(text).toContain(`${DK_VERDICT}\n\n${DK_LINE_3}\n\n`);
      expect(text).not.toContain('⚠️');
      expect(text).not.toContain('No warnings 1');
    }
  });

  it('gb with the EA section: the scoped ✅ verdict, its flood pointer, then the line; the EA section as before', async () => {
    const ukGreens = [green('Wind green', { areaDesc: ['Scotland'] })];
    const text = await callAlerts({ point: TETBURY, country: 'gb', list: ukGreens, ea: eaFake() });
    const without = await callAlerts({ point: TETBURY, country: 'gb', list: [], ea: eaFake() });

    const verdict =
      '✅ **No active MeteoAlarm weather warnings for United Kingdom.**\n' +
      '*Flood warnings are reported separately, in the Environment Agency section below.*\n\n';
    const line =
      "*1 entry not listed: UK Met Office marks it as no warning (green on MeteoAlarm's scale) or as over.*\n\n";
    expect(without).toContain(verdict + '## Flood warnings — Environment Agency (England)');
    expect(text).toBe(without.replace(verdict, verdict + line));
    expect(text).not.toContain('Wind green');
  });

  it('gb without the EA section: the plain ✅ verdict, then the line', async () => {
    const text = await callAlerts({ point: TETBURY, country: 'gb', list: [green('Wind green')] });
    expect(text).toContain(
      "\n\n✅ **No active weather alerts for United Kingdom.**\n\n*1 entry not listed: UK Met Office marks it as no warning (green on MeteoAlarm's scale) or as over.*\n\n---\n"
    );
  });
});

// ---------------------------------------------------------------------------
// What counts as a warning
// ---------------------------------------------------------------------------

describe('MeteoAlarm: which entries are warnings', () => {
  it('a level-2 AllClear entry alone (de): ✅ and "1 entry not listed"', async () => {
    const text = await callAlerts({
      point: BERLIN,
      country: 'de',
      list: [yellow('Thunderstorm warning ended', { ...ENDED_AT_ISSUE, responseType: ['AllClear'] })]
    });

    expect(text).toContain(
      "\n\n✅ **No active weather alerts for Germany.**\n\n*1 entry not listed: Deutscher Wetterdienst marks it as no warning (green on MeteoAlarm's scale) or as over.*\n\n---\n"
    );
    expect(text).not.toContain('Thunderstorm warning ended');
  });

  it('a level-2 None entry and a Severe red None entry are counted and listed, beside one AllClear left out', async () => {
    const text = await callAlerts({
      point: BERLIN,
      country: 'de',
      list: [
        yellow('Wind gusts'),
        warning({ event: 'Extreme storm', severity: 'Severe', colour: 'red', responseType: ['None'] }),
        yellow('Frost ended', { ...ENDED_AT_ISSUE, responseType: ['Monitor', 'AllClear'] })
      ]
    });

    expect(text).toContain(
      "⚠️ **2 active warnings for Germany**\n\n*1 entry not listed: Deutscher Wetterdienst marks it as no warning (green on MeteoAlarm's scale) or as over.*\n\n"
    );
    expect(text).toContain('**Extreme storm** — Red (Severe)');
    expect(text).toContain('**Wind gusts** — Yellow (Moderate)');
    expect(text).not.toContain('Frost ended');
  });

  it('an entry with no colour is counted and listed, and nothing is disclosed', async () => {
    const text = await serbia([warning({ event: 'Unlabelled warning', colour: undefined, responseType: undefined })]);

    expect(text).toContain('⚠️ **1 active warning for Serbia**\n\n');
    expect(text).toContain('**Unlabelled warning**\n');
    expect(text).not.toContain('not listed');
  });
});

// ---------------------------------------------------------------------------
// The display cap counts warnings only
// ---------------------------------------------------------------------------

describe('MeteoAlarm: the display cap with many non-warning entries', () => {
  it('12 warnings + 30 green entries: 10 shown, and the remainder line counts the 2 other warnings only', async () => {
    const yellows = Array.from({ length: 12 }, (_, i) => yellow(`Yellow warning ${String(i + 1).padStart(2, '0')}`));
    const greens = Array.from({ length: 30 }, (_, i) => green(`Green entry ${i + 1}`));
    const text = await serbia([...greens, ...yellows]);

    expect(text).toContain(
      "⚠️ **12 active warnings for Serbia**\n\n*30 entries not listed: RHMS Serbia marks them as no warning (green on MeteoAlarm's scale) or as over.*\n\n"
    );
    expect(text.match(/^🟡 \*\*Yellow warning/gm)).toHaveLength(10);
    expect(text).toContain('*…and 2 more warnings, mostly Moderate. Use detail="full" to see more.*\n\n');
    expect(text).not.toContain('Green entry');
  });
});

// ---------------------------------------------------------------------------
// Byte identity when no entry is a non-warning
// ---------------------------------------------------------------------------

describe('MeteoAlarm: no non-warning entry renders as before', () => {
  const SERBIA_ONE =
    '# Weather Alerts — Serbia\n' +
    '\n' +
    '**Location:** 44.7866, 20.4489\n' +
    '**Coverage note:** European alerts are matched at country level — regional filtering is not yet available. Warnings below may not affect your exact location.\n' +
    '\n' +
    '⚠️ **1 active warning for Serbia**\n' +
    '\n' +
    '🟡 **Yellow wind warning** — Yellow (Moderate)\n' +
    '\n' +
    '---\n' +
    '**Severity:** Moderate | **Urgency:** Future | **Certainty:** Likely\n' +
    '**Area:** Banat\n' +
    '**Issued:** 2026-12-09 06:00 (+00:00)\n' +
    '**Expires:** 2099-12-31 23:00 (+00:00)\n' +
    '\n' +
    '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n' +
    '\n' +
    '---\n' +
    '*Data source: EUMETNET – MeteoAlarm (national warnings: RHMS Serbia). Alerts shown unmodified as issued; times as published.*\n' +
    '*MeteoAlarm: https://www.meteoalarm.org — "Time delays between this website and the www.meteoalarm.org website are ' +
    'possible. For the most up-to-date awareness information as published by the participating National Meteorological and ' +
    'Hydrological Services, please refer to www.meteoalarm.org."*\n';

  it('plain: a yellow-only list renders the whole answer exactly, with no disclosure line', async () => {
    const text = await serbia([warning({ responseType: ['None'] })]);
    expect(text).toBe(SERBIA_ONE);
    expect(text).not.toContain('not listed');
  });

  it('plain: an empty list renders the whole ✅ answer exactly', async () => {
    const text = await serbia([]);
    expect(text).toBe(
      '# Weather Alerts — Serbia\n' +
        '\n' +
        '**Location:** 44.7866, 20.4489\n' +
        '**Coverage note:** European alerts are matched at country level — regional filtering is not yet available. Warnings below may not affect your exact location.\n' +
        '\n' +
        '✅ **No active weather alerts for Serbia.**\n' +
        '\n' +
        '---\n' +
        '*Data source: EUMETNET – MeteoAlarm (national warnings: RHMS Serbia). Alerts shown unmodified as issued; times as published.*\n' +
        '*MeteoAlarm: https://www.meteoalarm.org — "Time delays between this website and the www.meteoalarm.org website are ' +
        'possible. For the most up-to-date awareness information as published by the participating National Meteorological and ' +
        'Hydrological Services, please refer to www.meteoalarm.org."*\n'
    );
  });

  it.each(['summary', 'standard', 'full'])('gb with the EA section, detail="%s": empty and yellow-only renders carry no line', async (detail) => {
    const empty = await callAlerts({ point: TETBURY, country: 'gb', list: [], ea: eaFake(), detail });
    const yellowOnly = await callAlerts({ point: TETBURY, country: 'gb', list: [yellow('Wind')], ea: eaFake(), detail });

    expect(empty).toContain(
      '\n\n✅ **No active MeteoAlarm weather warnings for United Kingdom.**\n' +
        '*Flood warnings are reported separately, in the Environment Agency section below.*\n\n' +
        '## Flood warnings — Environment Agency (England)'
    );
    expect(yellowOnly).toContain('⚠️ **1 active MeteoAlarm warning for United Kingdom**\n\n');
    expect(yellowOnly).not.toMatch(/warning for United Kingdom\*\*\n\n\*\d/);
    for (const text of [empty, yellowOnly]) {
      expect(text).not.toContain('not listed');
    }
  });
});
