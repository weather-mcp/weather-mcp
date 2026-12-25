import { describe, it, expect, beforeEach, vi } from 'vitest';

// The same axios seam as tests/unit/meteoalarm.test.ts (G70): the service's
// own axios instance is mocked, so every seam row below goes through the real
// `MeteoAlarmService.getWarnings` → `parseFeed` → cache → lifecycle filter.
const { mockGet } = vi.hoisted(() => ({
  mockGet: vi.fn()
}));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          mockGet(...args).catch((error: unknown) => {
            if (errorInterceptor) {
              return errorInterceptor(error);
            }
            throw error;
          }),
        interceptors: {
          response: {
            use: (_onFulfilled: unknown, onRejected: (error: unknown) => Promise<never>) => {
              errorInterceptor = onRejected;
            }
          }
        }
      };
    })
  }
}));

import { MeteoAlarmService, isMeteoAlarmNonWarning } from '../../src/services/meteoalarm.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type {
  MeteoAlarmCapAlert,
  MeteoAlarmCapInfo,
  MeteoAlarmWarning
} from '../../src/types/meteoalarm.js';

function jsonResponse(data: unknown, status = 200) {
  return Promise.resolve({ data, status });
}

/** Far-future instant so no fixture ages out mid-run (G67). */
const FUTURE = '2099-01-01T00:00:00+00:00';

/**
 * Awareness strings and `responseType` shapes as measured live on 2026-12-09
 * (G48): every level-1 entry across the 38 feeds was `'1; green; Minor'`;
 * Croatia and Hungary send green with `['None']`, Israel green with no
 * `responseType` key, Estonia and France green with `['AllClear']`, Germany
 * one yellow `['AllClear']`.
 */
const GREEN = '1; green; Minor';
const YELLOW = '2; yellow; Moderate';
const ORANGE = '3; orange; Severe';
const RED = '4; red; Extreme';

function makeInfo(overrides: Partial<MeteoAlarmCapInfo> = {}): MeteoAlarmCapInfo {
  return {
    language: 'en',
    category: ['Met'],
    event: 'Yellow thunderstorm warning',
    severity: 'Moderate',
    urgency: 'Immediate',
    certainty: 'Possible',
    onset: '2026-08-13T10:00:00+00:00',
    expires: FUTURE,
    headline: 'Showers and thunderstorms bringing some disruption',
    description: 'Scattered heavy showers and thunderstorms.',
    instruction: 'Consider if your location is at risk of flash flooding.',
    senderName: 'UK Met Office',
    web: 'https://www.metoffice.gov.uk/',
    responseType: ['Prepare'],
    area: [{ areaDesc: 'Northern Ireland' }],
    parameter: [
      { valueName: 'awareness_level', value: YELLOW },
      { valueName: 'awareness_type', value: '3; Thunderstorm' }
    ],
    ...overrides
  };
}

/** An info carrying the given awareness string, with `responseType` set or (when `'absent'`) left out. */
function infoAt(
  awareness: string,
  responseType: string[] | 'absent',
  overrides: Partial<MeteoAlarmCapInfo> = {}
): MeteoAlarmCapInfo {
  const info = makeInfo({
    parameter: [
      { valueName: 'awareness_level', value: awareness },
      { valueName: 'awareness_type', value: '1; Wind' }
    ],
    ...overrides
  });
  if (responseType === 'absent') {
    delete info.responseType;
  } else {
    info.responseType = responseType;
  }
  return info;
}

function makeAlert(overrides: Partial<MeteoAlarmCapAlert> = {}): MeteoAlarmCapAlert {
  return {
    identifier: 'TEST-ID-1',
    sender: 'https://www.metoffice.gov.uk/',
    sent: '2026-08-13T09:20:02+00:00',
    status: 'Actual',
    msgType: 'Alert',
    scope: 'Public',
    info: [makeInfo()],
    ...overrides
  };
}

function feedOf(...alerts: MeteoAlarmCapAlert[]) {
  return { warnings: alerts.map((alert, index) => ({ alert, uuid: `uuid-${index}` })) };
}

async function parsedVia(...alerts: MeteoAlarmCapAlert[]): Promise<MeteoAlarmWarning[]> {
  mockGet.mockImplementation(() => jsonResponse(feedOf(...alerts)));
  return new MeteoAlarmService().getWarnings('hr');
}

/**
 * The German shape of a cancellation: it names an earlier message, and its validity (`FUTURE` in `makeInfo`)
 * ends when it was sent. `sent` is ahead of the clock, so the entry passes the lifecycle filter.
 */
const ENDED_AT_ISSUE = {
  msgType: 'Update',
  sent: FUTURE,
  references: 'https://www.metoffice.gov.uk/,TEST-ID-0,2026-08-13T08:20:02+00:00'
};
const ENDED_RECORD = { sent: FUTURE, expires: FUTURE, references: ['TEST-ID-0'] };

/** Parse one alert through the real seam and judge the parsed record. */
async function judged(info: MeteoAlarmCapInfo, alert: Partial<MeteoAlarmCapAlert> = {}): Promise<boolean> {
  const warnings = await parsedVia(makeAlert({ ...alert, info: [info] }));
  expect(warnings).toHaveLength(1);
  return isMeteoAlarmNonWarning(warnings[0]);
}

beforeEach(() => {
  mockGet.mockReset();
});

describe('isMeteoAlarmNonWarning — row 1: non-warning entries', () => {
  it('green with responseType None (Croatia / Hungary shape)', async () => {
    expect(isMeteoAlarmNonWarning({ colour: 'green', responseType: ['None'] })).toBe(true);
    expect(await judged(infoAt(GREEN, ['None']))).toBe(true);
  });

  it('green with no responseType (Israel shape)', async () => {
    expect(isMeteoAlarmNonWarning({ colour: 'green' })).toBe(true);
    expect(await judged(infoAt(GREEN, 'absent'))).toBe(true);
  });

  it('green with AllClear (Estonia / France shape)', async () => {
    expect(isMeteoAlarmNonWarning({ colour: 'green', responseType: ['AllClear'] })).toBe(true);
    expect(await judged(infoAt(GREEN, ['AllClear']))).toBe(true);
  });

  it('yellow with AllClear (Germany shape)', async () => {
    expect(isMeteoAlarmNonWarning({ ...ENDED_RECORD, colour: 'yellow', responseType: ['AllClear'] })).toBe(true);
    expect(await judged(infoAt(YELLOW, ['AllClear']), ENDED_AT_ISSUE)).toBe(true);
  });

  it('AllClear anywhere in a longer responseType list', async () => {
    expect(isMeteoAlarmNonWarning({ ...ENDED_RECORD, colour: 'yellow', responseType: ['Monitor', 'AllClear'] })).toBe(true);
    expect(await judged(infoAt(YELLOW, ['Monitor', 'AllClear']), ENDED_AT_ISSUE)).toBe(true);
  });
});

describe('isMeteoAlarmNonWarning — row 2: warnings stay warnings', () => {
  it.each([
    ['yellow', YELLOW],
    ['orange', ORANGE],
    ['red', RED]
  ])('%s with responseType None is a warning', async (colour, awareness) => {
    expect(isMeteoAlarmNonWarning({ colour, responseType: ['None'] })).toBe(false);
    expect(await judged(infoAt(awareness, ['None']))).toBe(false);
  });

  it('yellow with Prepare is a warning', async () => {
    expect(isMeteoAlarmNonWarning({ colour: 'yellow', responseType: ['Prepare'] })).toBe(false);
    // Ended when it was sent, but the record holds no reference in either form: no proof of an end (G371)
    expect(isMeteoAlarmNonWarning({ sent: FUTURE, expires: FUTURE, colour: 'yellow', responseType: ['AllClear'] })).toBe(false);
    expect(await judged(infoAt(YELLOW, ['Prepare']))).toBe(false);
  });

  it('no colour is a warning (no awareness_level parameter)', async () => {
    expect(isMeteoAlarmNonWarning({})).toBe(false);
    expect(isMeteoAlarmNonWarning({ responseType: ['None'] })).toBe(false);
    expect(await judged(makeInfo({ parameter: [], responseType: ['None'] }))).toBe(false);
  });

  it('an unparsable awareness_level is a warning', async () => {
    expect(await judged(makeInfo({ parameter: [{ valueName: 'awareness_level', value: '1; gr33n; Minor' }] }))).toBe(
      false
    );
  });

  it('an unknown colour token is a warning', async () => {
    expect(isMeteoAlarmNonWarning({ colour: 'blue', responseType: ['None'] })).toBe(false);
    expect(await judged(infoAt('2; blue; Moderate', ['None']))).toBe(false);
  });

  it('a green-sounding event text on a yellow entry is a warning', async () => {
    expect(await judged(infoAt(YELLOW, ['None'], { event: 'Green wind warning' }))).toBe(false);
  });

  it('an identifier ending _ALL_NOWARNING on a yellow entry is a warning', async () => {
    expect(
      await judged(infoAt(YELLOW, ['None'], { description: 'There are currently no active warnings or risks.' }), {
        identifier: '2.49.0.0.208.0.DMI_20261209_ALL_NOWARNING'
      })
    ).toBe(false);
  });
});

describe('MeteoAlarm responseType parse — row 3', () => {
  it('getWarnings keeps green and AllClear entries (no service-side drop)', async () => {
    const warnings = await parsedVia(
      makeAlert({ identifier: 'GREEN-1', info: [infoAt(GREEN, ['None'])] }),
      makeAlert({ identifier: 'ALLCLEAR-1', info: [infoAt(YELLOW, ['AllClear'])] }),
      makeAlert({ identifier: 'YELLOW-1', info: [infoAt(YELLOW, ['Prepare'])] })
    );
    expect(warnings.map(warning => warning.identifier)).toEqual(['GREEN-1', 'ALLCLEAR-1', 'YELLOW-1']);
    expect(warnings[0].colour).toBe('green');
    expect(warnings[1].responseType).toEqual(['AllClear']);
  });

  it('carries the selected info array as published', async () => {
    const [warning] = await parsedVia(makeAlert({ info: [infoAt(YELLOW, ['Monitor', 'AllClear'])] }));
    expect(warning.responseType).toEqual(['Monitor', 'AllClear']);
  });

  it('reads responseType from the English variant when the first info is not English', async () => {
    const [warning] = await parsedVia(
      makeAlert({
        info: [
          infoAt(YELLOW, ['Prepare'], { language: 'de-DE', event: 'Sturmböen' }),
          infoAt(YELLOW, ['AllClear'], { language: 'en-GB', event: 'Wind gusts' })
        ]
      })
    );
    expect(warning.event).toBe('Wind gusts');
    expect(warning.responseType).toEqual(['AllClear']);
  });

  it('drops non-string elements of a mixed responseType', async () => {
    const mixed = ['AllClear', 7, null, { kind: 'x' }, 'Monitor'] as unknown as string[];
    const [warning] = await parsedVia(makeAlert({ info: [infoAt(YELLOW, mixed)] }));
    expect(warning.responseType).toEqual(['AllClear', 'Monitor']);
  });

  it('omits the key for a non-array responseType', async () => {
    const scalar = 'AllClear' as unknown as string[];
    const [warning] = await parsedVia(makeAlert({ info: [infoAt(YELLOW, scalar)] }));
    expect('responseType' in warning).toBe(false);
    expect(isMeteoAlarmNonWarning(warning)).toBe(false);
  });

  it('omits the key when no element is a string', async () => {
    const numbers = [1, 2] as unknown as string[];
    const [warning] = await parsedVia(makeAlert({ info: [infoAt(YELLOW, numbers)] }));
    expect('responseType' in warning).toBe(false);
  });

  it('omits the key for an empty array and for no responseType', async () => {
    const warnings = await parsedVia(
      makeAlert({ identifier: 'EMPTY', info: [infoAt(YELLOW, [])] }),
      makeAlert({ identifier: 'ABSENT', info: [infoAt(YELLOW, 'absent')] })
    );
    expect(warnings).toHaveLength(2);
    for (const warning of warnings) {
      expect('responseType' in warning).toBe(false);
    }
  });

  it('gives an info-less Cancel record no responseType (G159)', async () => {
    mockGet.mockImplementation(() =>
      jsonResponse(
        feedOf(
          makeAlert({ identifier: 'KEEP', info: [infoAt(YELLOW, ['Prepare'])] }),
          makeAlert({
            identifier: 'CANCEL-1',
            msgType: 'Cancel',
            references: 'https://www.metoffice.gov.uk/,GONE,2026-08-13T09:20:02+00:00',
            info: []
          }),
          makeAlert({ identifier: 'GONE', info: [infoAt(YELLOW, ['Prepare'])] })
        )
      )
    );
    const warnings = await new MeteoAlarmService().getWarnings('hr');
    // The info-less Cancel still reaches the filter and retires its target.
    expect(warnings.map(warning => warning.identifier)).toEqual(['KEEP']);
  });
});

describe('MeteoAlarm non-warning entries and the cache — row 4 (G6)', () => {
  it('a cache hit still returns the green entry', async () => {
    mockGet.mockImplementation(() =>
      jsonResponse(
        feedOf(
          makeAlert({ identifier: 'GREEN-1', info: [infoAt(GREEN, 'absent')] }),
          makeAlert({ identifier: 'YELLOW-1', info: [infoAt(YELLOW, ['Prepare'])] })
        )
      )
    );
    const service = new MeteoAlarmService();
    const first = await service.getWarnings('il');
    const second = await service.getWarnings('il');
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(first.map(warning => warning.identifier)).toEqual(['GREEN-1', 'YELLOW-1']);
    expect(second.map(warning => warning.identifier)).toEqual(['GREEN-1', 'YELLOW-1']);
    expect(isMeteoAlarmNonWarning(second[0])).toBe(true);
  });
});

describe('MeteoAlarm copy agreement reads the warning disposition — row 5', () => {
  it('a warning copy and an AllClear copy of one message both stay', async () => {
    const warnings = await parsedVia(
      makeAlert({ ...ENDED_AT_ISSUE, identifier: 'COPY-1', info: [infoAt(YELLOW, ['Prepare'], { area: [{ areaDesc: 'North' }] })] }),
      makeAlert({ ...ENDED_AT_ISSUE, identifier: 'COPY-1', info: [infoAt(YELLOW, ['AllClear'], { area: [{ areaDesc: 'South' }] })] })
    );
    expect(warnings).toHaveLength(2);
    expect(warnings.map(warning => warning.responseType)).toEqual([['Prepare'], ['AllClear']]);
    expect(warnings.map(warning => isMeteoAlarmNonWarning(warning))).toEqual([false, true]);
  });

  it('two agreeing copies still collapse, areas unioned', async () => {
    const warnings = await parsedVia(
      makeAlert({ identifier: 'COPY-1', info: [infoAt(YELLOW, ['Prepare'], { area: [{ areaDesc: 'North' }] })] }),
      makeAlert({ identifier: 'COPY-1', info: [infoAt(YELLOW, ['Prepare'], { area: [{ areaDesc: 'South' }] })] })
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0].areaDesc).toEqual(['North', 'South']);
    expect(warnings[0].responseType).toEqual(['Prepare']);
  });
});

// ---------------------------------------------------------------------------
// Copy agreement reads the warning disposition, not the raw responseType
// (diff-review codex-B1, codex-M1). Every row drives the real service seam,
// then the same service through both tools.
// ---------------------------------------------------------------------------

const ZAGREB = { latitude: 45.815, longitude: 15.982 };
const CROATIA_LINE_1 =
  "*1 entry not listed: DHMZ marks it as no warning (green on MeteoAlarm's scale) or as over.*";

const noaaUnused = {} as unknown as NOAAService;
const geocodingUnused = {} as unknown as GeocodingService;

/** The country is passed as known, so the reverse lookup must never be reached. */
function nominatimUnreached() {
  return {
    reverseCountry: vi.fn(async (): Promise<string | null> => {
      throw new Error('reverse lookup reached');
    })
  } satisfies Pick<NominatimService, 'reverseCountry'>;
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  const [block] = result.content;
  return block?.type === 'text' ? (block.text ?? '') : '';
}

/** `get_alerts` for Zagreb over a real `MeteoAlarmService` serving the given alerts. */
async function alertsVia(alerts: MeteoAlarmCapAlert[], detail?: string): Promise<string> {
  mockGet.mockImplementation(() => jsonResponse(feedOf(...alerts)));
  const nominatim = nominatimUnreached();
  const result = await handleGetAlerts(
    { ...ZAGREB, ...(detail ? { detail } : {}) },
    noaaUnused,
    {} as unknown as LocationStore,
    geocodingUnused,
    new MeteoAlarmService(),
    undefined,
    nominatim,
    undefined,
    undefined,
    undefined,
    'hr'
  );
  expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  return textOf(result);
}

/** `get_weather_summary` (alerts only) for a saved Zagreb over a real `MeteoAlarmService`. */
async function summaryVia(alerts: MeteoAlarmCapAlert[]): Promise<string> {
  mockGet.mockImplementation(() => jsonResponse(feedOf(...alerts)));
  const saved = {
    get: vi.fn((alias: string) => (alias === 'zg'
      ? {
          name: 'Zagreb, Croatia',
          ...ZAGREB,
          country_code: 'HR',
          saved_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-01T00:00:00.000Z'
        }
      : undefined)),
    getAll: vi.fn(() => ({}))
  } as unknown as LocationStore;
  const nominatim = nominatimUnreached();
  const result = await handleGetWeatherSummary(
    { location_name: 'zg', include: ['alerts'] },
    noaaUnused,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    saved,
    geocodingUnused,
    new MeteoAlarmService(),
    undefined,
    nominatim as unknown as NominatimService
  );
  expect(nominatim.reverseCountry).not.toHaveBeenCalled();
  return textOf(result);
}

/** One CAP message (one identity triple), its copies differing only in what each test sets. */
function copyOf(info: MeteoAlarmCapInfo): MeteoAlarmCapAlert {
  return makeAlert({ identifier: 'HR-COPY-1', info: [info] });
}

const GREEN_COPY = copyOf(
  infoAt(GREEN, ['None'], { event: 'Wind Zagreb green', severity: 'Minor', area: [{ areaDesc: 'Zagreb' }] })
);
const YELLOW_COPY = copyOf(
  infoAt(YELLOW, ['None'], { event: 'Yellow wind warning Zagreb', area: [{ areaDesc: 'Zagreb' }] })
);

describe('MeteoAlarm copy agreement: a green copy never hides a warning copy (codex-B1)', () => {
  it.each([
    ['green first', [GREEN_COPY, YELLOW_COPY], ['green', 'yellow']],
    ['yellow first', [YELLOW_COPY, GREEN_COPY], ['yellow', 'green']]
  ])('%s: getWarnings keeps both copies, each with its own colour', async (_label, alerts, colours) => {
    const warnings = await parsedVia(...alerts);
    expect(warnings.map(warning => warning.colour)).toEqual(colours);
    expect(warnings.map(warning => isMeteoAlarmNonWarning(warning))).toEqual(colours.map(colour => colour === 'green'));
  });

  it.each([
    ['green first', [GREEN_COPY, YELLOW_COPY]],
    ['yellow first', [YELLOW_COPY, GREEN_COPY]]
  ])('%s: get_alerts counts and lists the yellow warning and discloses the green copy', async (_label, alerts) => {
    const text = await alertsVia(alerts);
    expect(text).toContain(`\n\n⚠️ **1 active warning for Croatia**\n\n${CROATIA_LINE_1}\n\n`);
    expect(text).toContain('**Yellow wind warning Zagreb** — Yellow (Moderate)');
    expect(text).not.toContain('✅');
    expect(text).not.toContain('Wind Zagreb green');
  });

  it.each([
    ['green first', [GREEN_COPY, YELLOW_COPY]],
    ['yellow first', [YELLOW_COPY, GREEN_COPY]]
  ])('%s: get_weather_summary counts the yellow warning and discloses the green copy', async (_label, alerts) => {
    const text = await summaryVia(alerts);
    expect(text).toContain(
      `⚠️ **1 active warning for Croatia**\n\n${CROATIA_LINE_1}\n\n` +
        '**By severity:** Moderate: 1\n**By colour:** Yellow: 1\n'
    );
    expect(text).not.toContain('✅ **No active weather alerts');
    expect(text).not.toContain('Wind Zagreb green');
  });
});

const PREPARE_NORTH = copyOf(infoAt(YELLOW, ['Prepare'], { event: 'Yellow wind warning', area: [{ areaDesc: 'North' }] }));
const NONE_SOUTH = copyOf(infoAt(YELLOW, ['None'], { event: 'Yellow wind warning', area: [{ areaDesc: 'South' }] }));

describe('MeteoAlarm copy agreement: warning copies differing only in a non-AllClear responseType merge (codex-M1)', () => {
  it('getWarnings: one warning, areas unioned, the first copy kept', async () => {
    const warnings = await parsedVia(PREPARE_NORTH, NONE_SOUTH);
    expect(warnings).toHaveLength(1);
    expect(warnings[0].areaDesc).toEqual(['North', 'South']);
    expect(warnings[0].responseType).toEqual(['Prepare']);
  });

  it('get_alerts: one warning over both areas, nothing disclosed', async () => {
    const text = await alertsVia([PREPARE_NORTH, NONE_SOUTH]);
    expect(text).toContain('\n\n⚠️ **1 active warning for Croatia**\n\n🟡 **Yellow wind warning** — Yellow (Moderate)\n');
    expect(text).toContain('**Area:** North; South\n');
    expect(text).not.toContain('not listed');
  });

  it('get_weather_summary: one warning, nothing disclosed', async () => {
    const text = await summaryVia([PREPARE_NORTH, NONE_SOUTH]);
    expect(text).toContain('⚠️ **1 active warning for Croatia**\n\n**By severity:** Moderate: 1\n**By colour:** Yellow: 1\n');
    expect(text).not.toContain('2 active warnings');
    expect(text).not.toContain('not listed');
  });
});

// ---------------------------------------------------------------------------
// A non-string awareness_level value (diff-review codex-M2)
// ---------------------------------------------------------------------------

const NUMERIC_LEVEL = makeAlert({
  identifier: 'HR-NUMERIC',
  info: [makeInfo({
    event: 'Numeric level warning',
    parameter: [{ valueName: 'awareness_level', value: 2 }]
  })]
});
const OBJECT_LEVEL = makeAlert({
  identifier: 'HR-OBJECT',
  info: [makeInfo({
    event: 'Object level warning',
    parameter: [{ valueName: 'awareness_level', value: { level: 2, colour: 'yellow' } }]
  })]
});
const ORDINARY = makeAlert({ identifier: 'HR-ORDINARY', info: [makeInfo({ event: 'Ordinary yellow warning' })] });

describe('MeteoAlarm: a non-string awareness_level value has no colour and is a warning (codex-M2)', () => {
  it('getWarnings parses the whole feed; the numeric and object entries have no colour', async () => {
    const warnings = await parsedVia(NUMERIC_LEVEL, OBJECT_LEVEL, ORDINARY);
    expect(warnings.map(warning => [warning.identifier, warning.colour])).toEqual([
      ['HR-NUMERIC', undefined],
      ['HR-OBJECT', undefined],
      ['HR-ORDINARY', 'yellow']
    ]);
    expect(warnings.map(warning => isMeteoAlarmNonWarning(warning))).toEqual([false, false, false]);
  });

  it('get_alerts counts and lists all three, with nothing disclosed', async () => {
    const text = await alertsVia([NUMERIC_LEVEL, OBJECT_LEVEL, ORDINARY]);
    expect(text).toContain('\n\n⚠️ **3 active warnings for Croatia**\n\n');
    expect(text).toContain('**Numeric level warning**\n');
    expect(text).toContain('**Object level warning**\n');
    expect(text).toContain('**Ordinary yellow warning** — Yellow (Moderate)');
    expect(text).not.toContain('not listed');
  });

  it('get_weather_summary counts all three', async () => {
    const text = await summaryVia([NUMERIC_LEVEL, OBJECT_LEVEL, ORDINARY]);
    expect(text).toContain('⚠️ **3 active warnings for Croatia**\n\n**By severity:** Moderate: 3\n');
    expect(text).not.toContain('unavailable');
  });
});
