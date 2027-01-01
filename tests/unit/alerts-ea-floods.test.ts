/**
 * `get_alerts` for `gb` points: the Environment Agency flood warnings section on the MeteoAlarm arm
 * (plan-ea-flood-warnings T3, GD5).
 *
 * Every case drives the real `handleGetAlerts` with a MeteoAlarm fake, a Nominatim fake answering
 * `gb` (or `de`), and an Environment Agency fake (G45: the gate, the concurrency and the placement
 * live in the handler, so the contracts enter it). The Tetbury list is parsed from the captured
 * fixture (G206), and every rendered answer is pinned whole (G65).
 *
 * Mutation rows (each red when its line is mutated):
 * - remove the `countryCode === 'gb'` gate → "de with a service passed" fails;
 * - remove `settle` → "MeteoAlarm rejects while EA is pending" fails (unhandled rejection);
 * - move the section below the footer → the order and whole-text rows fail.
 *
 * Source-scoped head (plan-gb-alert-source-scope T1). With the EA section the MeteoAlarm head is a
 * `##` section of its own whose note, verdict and count line name MeteoAlarm (`UK_HEAD_EA`); without
 * it (`UK_HEAD`, and every other country) the head is unchanged. Mutation rows:
 * - gate the scoped head on `countryCode === 'gb'` → "gb with no service passed" (first half) fails;
 * - gate it on the service being passed → "de with an EA service passed" fails;
 * - scoped wording for every country → alerts-title-rule and alert-feed-body-shape-dispatch fail;
 * - drop the ✅ from the scoped empty verdict → the scoped-verdict contract rows fail;
 * - keep the unscoped coverage note inside the gate → the negative-phrase contract rows fail.
 */

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { MeteoAlarmWarning } from '../../src/types/meteoalarm.js';
import { parseEaFloods, EA_FLOOD_MATCH_DIST_KM, type EaFlood, type EaFloodList } from '../../src/utils/eaFloodWarnings.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TETBURY = { latitude: 51.638, longitude: -2.159 };
const BERLIN = { latitude: 52.52, longitude: 13.405 };

const TETBURY_LIST: EaFloodList = parseEaFloods(
  JSON.parse(
    readFileSync(new URL('../fixtures/ea-floods-tetbury-20261204.json', import.meta.url), 'utf8')
  ) as unknown
);

const TETBURY_MESSAGE =
  'High river levels may lead to flooding today (04/12/26). Areas most at risk include low lying areas in Tetbury, Badminton, Brook End at Luckington, Corsham, Lacock and the road at Reybridge. We are closely monitoring the situation and will issue further alerts and warnings if required. Please avoid using low lying footpaths and any bridges near local watercourses. This message will be updated by 09:30AM on 05 December 2026 or as the situation changes.';

function lines(...parts: string[]): string {
  return parts.join('\n');
}

/** The MeteoAlarm head for an empty United Kingdom feed at a coordinate-only Tetbury request. */
const UK_HEAD = lines(
  '# Weather Alerts — United Kingdom',
  '',
  '**Location:** 51.6380, -2.1590',
  '**Coverage note:** European alerts are matched at country level — regional filtering is not yet available. Warnings below may not affect your exact location.',
  '',
  '✅ **No active weather alerts for United Kingdom.**',
  '',
  ''
);

/**
 * The source-scoped MeteoAlarm head for the same empty feed when the EA section renders: its own
 * `##` heading, a note naming both sources' match rules, and a verdict that names MeteoAlarm.
 */
const UK_HEADING_EA = '## Weather warnings — MeteoAlarm (UK Met Office)';
const UK_NOTE_EA =
  '**Coverage note:** MeteoAlarm warnings are matched at country level — regional filtering is not yet available — so the warnings in this section may not affect your exact location. Flood warnings from the Environment Agency (England only) are matched separately to flood areas within 1 km of the point, in their own section below.';
/** The note above a list that holds a warning: those are grouped by the point. */
const UK_POINT_NOTE_EA =
  "**Coverage note:** This section has all warnings in MeteoAlarm's list for the United Kingdom, those for your point first. They are matched by the areas that the warning services draw. These areas are rough, so a warning drawn within 5 km of your point is listed with those for your point. Flood warnings from the Environment Agency (England only) are matched separately to flood areas within 1 km of the point, in their own section below.";
const UK_VERDICT_EA = '✅ **No active MeteoAlarm weather warnings for United Kingdom.**';
const UK_POINTER_EA = '*Flood warnings are reported separately, in the Environment Agency section below.*';
const UK_HEAD_EA = lines(
  '# Weather Alerts — United Kingdom',
  '',
  '**Location:** 51.6380, -2.1590',
  '',
  UK_HEADING_EA,
  '',
  UK_NOTE_EA,
  '',
  UK_VERDICT_EA,
  UK_POINTER_EA,
  '',
  ''
);

/** The unscoped GB strings that must never appear beside the EA section (full phrases, G62). */
const UNSCOPED_VERDICT = '✅ **No active weather alerts for United Kingdom.**';
const UNSCOPED_NOTE = 'Warnings below may not affect';

const MA_FOOTER =
  '---\n*Data source: EUMETNET – MeteoAlarm (national warnings: UK Met Office). Alerts shown unmodified as issued; times as published.*\n' +
  '*MeteoAlarm: https://www.meteoalarm.org — "Time delays between this website and the www.meteoalarm.org website are ' +
  'possible. For the most up-to-date awareness information as published by the participating National Meteorological and ' +
  'Hydrological Services, please refer to www.meteoalarm.org."*\n';

const EA_FOOTER_LINE =
  '*Flood warnings: Environment Agency, Open Government Licence v3.0; this uses Environment Agency flood and river level data from the real-time data API (Beta)*\n';

const SECTION_HEAD = lines(
  '## Flood warnings — Environment Agency (England)',
  '',
  '*Flood areas within 1 km of this point, as matched by the Environment Agency. Times are as published by the Environment Agency, which states no time zone.*',
  '',
  ''
);

const TETBURY_ITEM = lines(
  '🟡 **Flood Alert** — Upper Bristol Avon area',
  '**River or sea:** Bristol River Avon · **Tidal:** no',
  '**County:** Gloucestershire, South Gloucestershire, Wiltshire',
  '**Last reviewed:** 2026-12-04 09:07 · **Severity changed:** 2026-11-28 20:56 · **Message changed:** 2026-12-04 09:07',
  '**Flood area:** 112WAFTUBA',
  ''
);

const FAILURE_SECTION =
  SECTION_HEAD +
  '⚠️ Environment Agency flood warnings could not be retrieved — this is not an all-clear.\n\n';

// ---------------------------------------------------------------------------
// Fakes (G103: typed against the methods the handler reads)
// ---------------------------------------------------------------------------

const noaa = {} as unknown as NOAAService;
const store = {} as unknown as LocationStore;
const geocoding = {} as unknown as GeocodingService;

function meteoAlarmFake(impl: () => Promise<MeteoAlarmWarning[]> = async () => []) {
  const fake = { getWarnings: vi.fn(impl) } satisfies Pick<MeteoAlarmService, 'getWarnings'>;
  return fake;
}

function nominatimFake(code: string) {
  return {
    reverseCountry: vi.fn(async () => code)
  } satisfies Pick<NominatimService, 'reverseCountry'>;
}

function eaFake(impl: () => Promise<EaFloodList> = async () => TETBURY_LIST) {
  return {
    getFloodWarnings: vi.fn(impl)
  } satisfies Pick<EnvironmentAgencyService, 'getFloodWarnings'>;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

interface CallOptions {
  point?: { latitude: number; longitude: number };
  country?: string;
  meteoAlarm?: ReturnType<typeof meteoAlarmFake>;
  ea?: ReturnType<typeof eaFake>;
  args?: Record<string, unknown>;
}

function callAlerts(options: CallOptions = {}) {
  const point = options.point ?? TETBURY;
  return handleGetAlerts(
    { ...point, ...options.args },
    noaa,
    store,
    geocoding,
    (options.meteoAlarm ?? meteoAlarmFake()) as unknown as MeteoAlarmService,
    undefined,
    nominatimFake(options.country ?? 'gb'),
    undefined,
    undefined,
    undefined,
    undefined,
    options.ea
  );
}

function textOf(result: { content: Array<{ type: string; text: string }> }): string {
  expect(result.content).toHaveLength(1);
  return result.content[0]?.text ?? '';
}

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Placement and the whole answer
// ---------------------------------------------------------------------------

describe('get_alerts gb: the Environment Agency flood warnings section', () => {
  it('Tetbury + an empty MeteoAlarm feed: the ✅ line, then the section, then both data-source lines (standard, whole)', async () => {
    const ea = eaFake();
    const text = textOf(await callAlerts({ ea }));

    expect(text).toBe(
      UK_HEAD_EA +
        SECTION_HEAD +
        '⚠️ **1 flood warning or alert in force**\n\n' +
        TETBURY_ITEM +
        '\n' +
        MA_FOOTER +
        EA_FOOTER_LINE
    );
    expect(ea.getFloodWarnings).toHaveBeenCalledTimes(1);
    expect(ea.getFloodWarnings).toHaveBeenCalledWith(TETBURY.latitude, TETBURY.longitude);
  });

  it('orders the MeteoAlarm heading, its note and verdict, the section and the footer', async () => {
    const text = textOf(await callAlerts({ ea: eaFake() }));
    const meteoAlarmHeading = text.indexOf(UK_HEADING_EA);
    const note = text.indexOf(UK_NOTE_EA);
    const meteoAlarmLine = text.indexOf(UK_VERDICT_EA);
    const heading = text.indexOf('## Flood warnings — Environment Agency (England)');
    const rule = text.indexOf('---\n*Data source: EUMETNET – MeteoAlarm');
    const eaFooter = text.indexOf('*Flood warnings: Environment Agency, Open Government Licence v3.0;');

    expect(meteoAlarmHeading).toBeGreaterThan(-1);
    expect(note).toBeGreaterThan(meteoAlarmHeading);
    expect(meteoAlarmLine).toBeGreaterThan(note);
    expect(heading).toBeGreaterThan(meteoAlarmLine);
    expect(rule).toBeGreaterThan(heading);
    expect(eaFooter).toBeGreaterThan(rule);
    expect(text.endsWith(EA_FOOTER_LINE)).toBe(true);
  });

  it('detail="summary" renders the counts variant', async () => {
    const text = textOf(await callAlerts({ ea: eaFake(), args: { detail: 'summary' } }));
    expect(text).toBe(
      UK_HEAD_EA +
        SECTION_HEAD +
        '⚠️ **1 flood warning or alert in force**\n\n' +
        '**By severity:** Flood Alert: 1\n\n' +
        '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n' +
        '\n' +
        MA_FOOTER +
        EA_FOOTER_LINE
    );
  });

  it('detail="full" adds the EA message, fenced verbatim', async () => {
    const text = textOf(await callAlerts({ ea: eaFake(), args: { detail: 'full' } }));
    expect(text).toBe(
      UK_HEAD_EA +
        SECTION_HEAD +
        '⚠️ **1 flood warning or alert in force**\n\n' +
        TETBURY_ITEM +
        '\n**Message:**\n```\n' +
        TETBURY_MESSAGE +
        '\n```\n' +
        '\n' +
        MA_FOOTER +
        EA_FOOTER_LINE
    );
  });

  it('passes the handler display caps: 10 at standard (with the remainder line), 25 at full', async () => {
    const [base] = TETBURY_LIST.items as [EaFlood];
    const items: EaFlood[] = Array.from({ length: 26 }, (_, i) => ({
      ...base,
      description: `Area ${String(i + 1).padStart(2, '0')}`,
      message: undefined
    }));
    const list: EaFloodList = { items, unreadable: 0 };

    const standard = textOf(await callAlerts({ ea: eaFake(async () => list) }));
    expect(standard.match(/^🟡 \*\*Flood Alert\*\*/gm)).toHaveLength(10);
    expect(standard).toContain(
      '\n*…and 16 more flood warnings or alerts. Use detail="full" to see more.*\n\n---\n'
    );

    const full = textOf(await callAlerts({ ea: eaFake(async () => list), args: { detail: 'full' } }));
    expect(full.match(/^🟡 \*\*Flood Alert\*\*/gm)).toHaveLength(25);
    expect(full).toContain('Area 25');
    expect(full).not.toContain('Area 26');
    expect(full).toContain('*…and 1 more flood warning or alert.');
  });

  it('active_only=false keeps the MeteoAlarm note and still renders the section', async () => {
    const text = textOf(await callAlerts({ ea: eaFake(), args: { active_only: false } }));
    const note =
      '*Note: historical alerts are not available for this region — showing current warnings only.*';
    expect(text).toContain(note);
    expect(text.indexOf(note)).toBeLessThan(text.indexOf('## Flood warnings — Environment Agency (England)'));
    expect(text).toContain(SECTION_HEAD + '⚠️ **1 flood warning or alert in force**\n\n' + TETBURY_ITEM);
    expect(text.endsWith(MA_FOOTER + EA_FOOTER_LINE)).toBe(true);
  });

  it('an empty EA list renders the England-only sentence', async () => {
    const text = textOf(await callAlerts({ ea: eaFake(async () => ({ items: [], unreadable: 0 })) }));
    expect(text).toBe(
      UK_HEAD_EA +
        SECTION_HEAD +
        'No Environment Agency flood warning or alert is in force for flood areas within 1 km of this point. The Environment Agency covers England only; Wales, Scotland and Northern Ireland have their own flood warning services (Natural Resources Wales, SEPA, the Department for Infrastructure).\n' +
        '\n' +
        MA_FOOTER +
        EA_FOOTER_LINE
    );
  });
});

// ---------------------------------------------------------------------------
// Failure posture
// ---------------------------------------------------------------------------

describe('get_alerts gb: an Environment Agency failure', () => {
  it.each([
    ['an unmarked error', false],
    ['a service-logged (marked) error', true]
  ])('%s renders the failure line beside an intact MeteoAlarm answer, with no isError', async (_label, marked) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const error = new Error('Environment Agency flood-monitoring request failed');
    if (marked) {
      markLogged(error);
    }

    const result = await callAlerts({ ea: eaFake(async () => Promise.reject(error)) });
    const text = textOf(result);

    expect(text).toBe(UK_HEAD_EA + FAILURE_SECTION + MA_FOOTER + EA_FOOTER_LINE);
    expect(Object.keys(result)).not.toContain('isError');
    // No error text reaches the answer.
    expect(text).not.toContain('flood-monitoring request failed');

    const ok = textOf(await callAlerts({ ea: eaFake() }));
    const heading = '## Flood warnings — Environment Agency (England)';
    expect(text.slice(0, text.indexOf(heading))).toBe(ok.slice(0, ok.indexOf(heading)));
    expect(text.slice(text.indexOf('---\n*Data source'))).toBe(ok.slice(ok.indexOf('---\n*Data source')));

    const eaWarns = warn.mock.calls.filter(([message]) => message === 'Environment Agency flood warnings unavailable');
    if (marked) {
      expect(eaWarns).toHaveLength(0);
    } else {
      expect(eaWarns).toHaveLength(1);
      expect(eaWarns[0]?.[1]).toEqual({ service: 'EnvironmentAgency', name: 'Error' });
    }
  });

  it.each([
    ['while EA is pending', 'pending'],
    ['while EA rejects', 'rejects']
  ])('MeteoAlarm rejects %s: the handler rejects with MeteoAlarm\'s error and leaves no unhandled rejection', async (_label, mode) => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const meteoAlarmError = new Error('MeteoAlarm feed unavailable');
      const eaDeferred = deferred<EaFloodList>();
      const ea = eaFake(() => eaDeferred.promise);
      if (mode === 'rejects') {
        eaDeferred.reject(new Error('Environment Agency flood-monitoring request failed'));
      }

      await expect(
        callAlerts({ ea, meteoAlarm: meteoAlarmFake(async () => Promise.reject(meteoAlarmError)) })
      ).rejects.toBe(meteoAlarmError);
      expect(ea.getFloodWarnings).toHaveBeenCalledTimes(1);

      if (mode === 'pending') {
        eaDeferred.reject(new Error('Environment Agency flood-monitoring request failed'));
      }
      await flush();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

// ---------------------------------------------------------------------------
// Concurrency
// ---------------------------------------------------------------------------

describe('get_alerts gb: both requests start before either resolves', () => {
  it('records both calls while both are still pending', async () => {
    const meteoAlarmDeferred = deferred<MeteoAlarmWarning[]>();
    const eaDeferred = deferred<EaFloodList>();
    const meteoAlarm = meteoAlarmFake(() => meteoAlarmDeferred.promise);
    const ea = eaFake(() => eaDeferred.promise);

    const pending = callAlerts({ ea, meteoAlarm });
    await flush();

    expect(meteoAlarm.getWarnings).toHaveBeenCalledTimes(1);
    expect(ea.getFloodWarnings).toHaveBeenCalledTimes(1);

    meteoAlarmDeferred.resolve([]);
    eaDeferred.resolve(TETBURY_LIST);
    const text = textOf(await pending);
    expect(text).toContain('⚠️ **1 flood warning or alert in force**');
  });
});

// ---------------------------------------------------------------------------
// The old path, by construction
// ---------------------------------------------------------------------------

describe('get_alerts: no flood section off gb or without the service', () => {
  it('de with an EA service passed: the service is never called and the text is byte-identical to the call without it', async () => {
    const ea = eaFake();
    const withService = textOf(await callAlerts({ point: BERLIN, country: 'de', ea }));
    const without = textOf(await callAlerts({ point: BERLIN, country: 'de' }));

    // G10: the compared renders are real MeteoAlarm answers, not two identical failures.
    expect(without).toContain('# Weather Alerts — Germany');
    expect(without).toContain('*Data source: EUMETNET – MeteoAlarm');
    expect(withService).toBe(without);
    expect(withService).not.toContain('Environment Agency');
    expect(ea.getFloodWarnings).not.toHaveBeenCalled();
  });

  it('gb with no service passed: the MeteoAlarm answer as it has always rendered (the lock case)', async () => {
    const without = textOf(await callAlerts());
    expect(without).toBe(UK_HEAD + MA_FOOTER);

    // With the service passed, the only differences are the source-scoped head, the section and the
    // EA footer line. Method: strip the section and the EA footer line, swap the scoped head back
    // for the unscoped one, and compare the result to the no-service render byte for byte.
    const withService = textOf(await callAlerts({ ea: eaFake() }));
    const heading = withService.indexOf('## Flood warnings — Environment Agency (England)');
    const rule = withService.indexOf('---\n*Data source');
    expect(heading).toBeGreaterThan(-1);
    expect(withService.startsWith(UK_HEAD_EA)).toBe(true);
    const stripped = withService.slice(0, heading) + withService.slice(rule).replace(EA_FOOTER_LINE, '');
    expect(UK_HEAD + stripped.slice(UK_HEAD_EA.length)).toBe(without);
  });
});

// ---------------------------------------------------------------------------
// The MeteoAlarm head is scoped to its source beside the EA section (plan-gb-alert-source-scope T1)
// ---------------------------------------------------------------------------

const UK_WARNING: MeteoAlarmWarning = {
  identifier: 'uk-wind-1',
  references: [],
  event: 'Yellow wind warning',
  severity: 'Moderate',
  colour: 'yellow',
  urgency: 'Future',
  certainty: 'Likely',
  sent: '2026-12-04T08:00:00+00:00',
  expires: '2026-12-05T18:00:00+00:00',
  areaDesc: ['South West England']
};

const EA_STATES: Array<[string, () => ReturnType<typeof eaFake>]> = [
  ['listed', () => eaFake()],
  ['empty', () => eaFake(async () => ({ items: [], unreadable: 0 }))],
  ['unreadable', () => eaFake(async () => ({ items: [], unreadable: 1 }))],
  ['failed', () => eaFake(async () => Promise.reject(new Error('Environment Agency flood-monitoring request failed')))]
];

function expectScopedHead(text: string, note = UK_NOTE_EA): void {
  expect(text.startsWith('# Weather Alerts — United Kingdom\n\n**Location:** 51.6380, -2.1590\n\n' + UK_HEADING_EA + '\n\n' + note + '\n\n')).toBe(true);
  expect(text).not.toContain(UNSCOPED_VERDICT);
  expect(text).not.toContain(UNSCOPED_NOTE);
  expect(text).not.toContain('European alerts are matched at country level');
  expect(text.indexOf(UK_HEADING_EA)).toBeLessThan(text.indexOf('## Flood warnings — Environment Agency (England)'));
}

describe('get_alerts gb with the EA section: the MeteoAlarm head names its source', () => {
  it.each(EA_STATES)('EA %s + an empty MeteoAlarm feed: heading, scoped note, ✅ MeteoAlarm verdict and the pointer line', async (_state, makeEa) => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const text = textOf(await callAlerts({ ea: makeEa() }));

    expect(text.startsWith(UK_HEAD_EA)).toBe(true);
    expectScopedHead(text);
    expect(text).toContain(`\n${UK_VERDICT_EA}\n${UK_POINTER_EA}\n\n## Flood warnings — Environment Agency (England)`);
  });

  it.each(EA_STATES)('EA %s + a non-empty MeteoAlarm feed: heading, scoped note and the MeteoAlarm count line', async (_state, makeEa) => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const text = textOf(
      await callAlerts({ ea: makeEa(), meteoAlarm: meteoAlarmFake(async () => [UK_WARNING]) })
    );

    expectScopedHead(text, UK_POINT_NOTE_EA);
    expect(text).toContain('\n\n⚠️ **1 active MeteoAlarm warning for United Kingdom**\n\n');
    expect(text).not.toContain('⚠️ **1 active warning for United Kingdom**');
    expect(text).not.toContain(UK_VERDICT_EA);
    expect(text).not.toContain(UK_POINTER_EA);
    expect(text).toContain('**Yellow wind warning** — Yellow (Moderate)');
  });

  it.each(['summary', 'standard', 'full'])('detail="%s": the count line names MeteoAlarm and pluralises', async (detail) => {
    const text = textOf(
      await callAlerts({
        ea: eaFake(),
        meteoAlarm: meteoAlarmFake(async () => [UK_WARNING, { ...UK_WARNING, identifier: 'uk-wind-2', headline: 'Another wind warning' }]),
        args: { detail }
      })
    );

    expectScopedHead(text, UK_POINT_NOTE_EA);
    expect(text).toContain(`${UK_POINT_NOTE_EA}\n\n⚠️ **2 active MeteoAlarm warnings for United Kingdom**\n\n`);
    expect(text).not.toContain('⚠️ **2 active warnings for United Kingdom**');
  });

  it('active_only=false: the history note sits between the scoped note and the verdict', async () => {
    const text = textOf(await callAlerts({ ea: eaFake(), args: { active_only: false } }));
    const historyNote =
      '*Note: historical alerts are not available for this region — showing current warnings only.*';

    expectScopedHead(text);
    expect(text).toContain(`${UK_NOTE_EA}\n\n${historyNote}\n\n${UK_VERDICT_EA}\n${UK_POINTER_EA}\n\n`);
  });

  it('the coverage note matches what the EA section says of itself (1 km, England only)', async () => {
    const text = textOf(await callAlerts({ ea: eaFake(async () => ({ items: [], unreadable: 0 })) }));
    // Read the rendered coverage note, not the test constant, so a drift in either the radius or the
    // jurisdiction of the shipped note goes red here.
    const note = text.split('\n').find((line) => line.startsWith('**Coverage note:**')) ?? '';
    expect(note).toContain(`flood areas within ${EA_FLOOD_MATCH_DIST_KM} km of the point`);
    expect(note).toContain('Environment Agency (England only)');
    expect(text).toContain('*Flood areas within 1 km of this point, as matched by the Environment Agency.');
    expect(text).toContain('The Environment Agency covers England only;');
  });
});
