/**
 * get_historical_weather's RCC ACIS observed station-days section
 * (`src/handlers/observedDaysSection.ts`, plan-acis-observed-daily T4): the gate, the
 * garnish failure posture (never rejects, `''` and one log line), and the tool-budget
 * skips (decision 10, G220). The budget rows run under the real `runWithToolBudget`
 * with fake timers; the worst-case rows go through a real `AcisService` whose axios is
 * mocked to hang to the per-request cap the service passes.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock, type MockInstance } from 'vitest';
import { readFileSync } from 'node:fs';

// Only the real-service rows reach axios; their transport is this mock.
const { mockPost } = vi.hoisted(() => ({ mockPost: vi.fn() }));
vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      post: mockPost,
      defaults: { headers: { common: {} as Record<string, string> } },
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { resolveObservedDaysSection } from '../../src/handlers/observedDaysSection.js';
import { AcisService } from '../../src/services/acis.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { runWithToolBudget, remainingToolBudgetMs } from '../../src/utils/toolBudget.js';
import {
  formatObservedSection,
  parseObservedDays,
  summarizeObservedDays,
  type AcisObservedCandidate,
  type AcisObservedDay
} from '../../src/utils/acisObserved.js';
import { calculateDistance } from '../../src/utils/distance.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES, type UnitPreferences } from '../../src/config/units.js';

const DCA_BODY: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/acis-stndata-dca-observed.json', import.meta.url), 'utf8')
);
const START = '2026-11-28';
const END = '2026-12-04';
const TODAY_ISO = '2026-12-05T12:00:00Z';
const DCA_DAYS: AcisObservedDay[] = parseObservedDays(DCA_BODY, START, END);

const WASHINGTON = { latitude: 38.8951, longitude: -77.0364 };
/** isInUS is true at Toronto: only the country code keeps a US station off it. */
const TORONTO = { latitude: 43.6532, longitude: -79.3832 };
const PARIS = { latitude: 48.8566, longitude: 2.3522 };
/** Windsor, Ontario: inside the isInUS box, across the river from Detroit. */
const WINDSOR = { latitude: 42.3149, longitude: -83.0364 };

/** Reagan National, about 5.3 km south of WASHINGTON. 6 of the 7 days reported. */
const DCA: AcisObservedCandidate = {
  sid: 'DCAthr 9',
  name: 'Washington Area',
  latitude: 38.8472,
  longitude: -77.0345,
  elevationFt: 10,
  tempCount: 6,
  precipCount: 6
};

/** A qualifying candidate about 5.6 km north of `point`. */
function candidateNear(point: { latitude: number; longitude: number }, name = 'NEARBY STATION'): AcisObservedCandidate {
  return { ...DCA, name, latitude: point.latitude + 0.05, longitude: point.longitude };
}

/** The MultiStnData body that parses to DCA. */
const DCA_LIST_BODY = {
  data: [{ meta: { name: 'Washington Area', sids: ['DCAthr 9'], ll: [-77.0345, 38.8472], elev: 10 }, smry: ['6', '6'] }]
};

function expectedSection(
  candidate: AcisObservedCandidate,
  point: { latitude: number; longitude: number },
  prefs: UnitPreferences
): string {
  // The distance the section prints is measured from the caller's exact coordinate.
  const km = calculateDistance(point.latitude, point.longitude, candidate.latitude, candidate.longitude);
  return formatObservedSection(candidate, km, false, summarizeObservedDays(DCA_DAYS, '2026-12-05'), 7, prefs);
}

type FindStations = (lat: number, lon: number, start: string, end: string) => Promise<AcisObservedCandidate[]>;
type GetDays = (sid: string, start: string, end: string) => Promise<AcisObservedDay[]>;
interface FakeAcis {
  findObservedStations: Mock<FindStations>;
  getObservedDays: Mock<GetDays>;
}

function fakeAcis(candidates: AcisObservedCandidate[] = [DCA], days: AcisObservedDay[] = DCA_DAYS): FakeAcis {
  return {
    findObservedStations: vi.fn<FindStations>(() => Promise.resolve(candidates)),
    getObservedDays: vi.fn<GetDays>(() => Promise.resolve(days))
  };
}

function section(
  acis: FakeAcis | AcisService,
  point: { latitude: number; longitude: number },
  countryCode: string | undefined,
  prefs: UnitPreferences = IMPERIAL_PREFERENCES,
  start = START,
  end = END
): Promise<string> {
  return resolveObservedDaysSection(
    acis as unknown as AcisService,
    point.latitude,
    point.longitude,
    start,
    end,
    countryCode,
    prefs
  );
}

let warnSpy: MockInstance;
let infoSpy: MockInstance;

const calls = (spy: MockInstance, message: string): unknown[][] => spy.mock.calls.filter(c => c[0] === message);
const WARN = 'ACIS observed section failed; omitted';
const NO_STATION = 'No ACIS observed station qualifies; section omitted';
const SKIP = 'Skipping ACIS observed section; too little tool budget left';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(new Date(TODAY_ISO));
  warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  mockPost.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('renders at a US point', () => {
  it('raw coordinates in Washington: the section, imperial', async () => {
    const acis = fakeAcis();
    const text = await section(acis, WASHINGTON, undefined);
    expect(text).toBe(expectedSection(DCA, WASHINGTON, IMPERIAL_PREFERENCES));
    expect(text.startsWith('\n## Observed at Washington Area (official daily record)\n')).toBe(true);
    expect(text).toContain('*3.3 mi from the point');
    expect(acis.findObservedStations).toHaveBeenCalledWith(WASHINGTON.latitude, WASHINGTON.longitude, START, END);
    expect(acis.getObservedDays).toHaveBeenCalledWith('DCAthr 9', START, END);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('metric follows the prefs', async () => {
    const text = await section(fakeAcis(), WASHINGTON, undefined, METRIC_PREFERENCES);
    expect(text).toBe(expectedSection(DCA, WASHINGTON, METRIC_PREFERENCES));
    expect(text).toContain('*5.3 km from the point');
  });

  it.each(['us', 'US', 'Us', ''])('country code %j renders', async (code) => {
    const acis = fakeAcis();
    const text = await section(acis, WASHINGTON, code);
    expect(text).toBe(expectedSection(DCA, WASHINGTON, IMPERIAL_PREFERENCES));
  });

  it('raw coordinates at Windsor still render (the deliberate residual: no country, inside the box)', async () => {
    const station = candidateNear(WINDSOR, 'DETROIT CITY AP');
    const acis = fakeAcis([station]);
    const text = await section(acis, WINDSOR, undefined);
    expect(text).toContain('\n## Observed at DETROIT CITY AP (official daily record)\n');
    expect(acis.findObservedStations).toHaveBeenCalledTimes(1);
  });
});

describe('the gate: no request outside it', () => {
  it('San Juan with country pr (an NWS-served territory, as the storm section admits): the section is requested', async () => {
    const SAN_JUAN = { latitude: 18.4655, longitude: -66.1057 };
    const acis = fakeAcis([candidateNear(SAN_JUAN)]);
    await section(acis, SAN_JUAN, 'pr');
    expect(acis.findObservedStations).toHaveBeenCalledTimes(1);
  });

  it('Toronto with country ca: isInUS is true, no call, nothing rendered', async () => {
    const acis = fakeAcis([candidateNear(TORONTO)]);
    expect(await section(acis, TORONTO, 'ca')).toBe('');
    expect(acis.findObservedStations).not.toHaveBeenCalled();
    expect(acis.getObservedDays).not.toHaveBeenCalled();
  });

  it('Windsor with country CA: no call', async () => {
    const acis = fakeAcis([candidateNear(WINDSOR)]);
    expect(await section(acis, WINDSOR, 'CA')).toBe('');
    expect(acis.findObservedStations).not.toHaveBeenCalled();
  });

  it('Paris with no country: outside isInUS, no call', async () => {
    const acis = fakeAcis([candidateNear(PARIS)]);
    expect(await section(acis, PARIS, undefined)).toBe('');
    expect(acis.findObservedStations).not.toHaveBeenCalled();
  });

  it('a range that is only today: no call', async () => {
    const acis = fakeAcis();
    expect(await section(acis, WASHINGTON, 'us', IMPERIAL_PREFERENCES, '2026-12-05', '2026-12-05')).toBe('');
    expect(acis.findObservedStations).not.toHaveBeenCalled();
    expect(acis.getObservedDays).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe('garnish: every failure is "" and one log line', () => {
  it('the pick throwing: one warn, class only', async () => {
    const acis = fakeAcis();
    acis.findObservedStations.mockRejectedValue(new Error('ACIS request failed (HTTP 503)'));
    expect(await section(acis, WASHINGTON, undefined)).toBe('');
    expect(acis.getObservedDays).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]).toEqual([WARN, { service: 'ACIS', errorClass: 'Error' }]);
  });

  it('the days throwing: one warn, class only', async () => {
    const acis = fakeAcis();
    acis.getObservedDays.mockRejectedValue(new TypeError('boom at 38.8951,-77.0364'));
    expect(await section(acis, WASHINGTON, undefined)).toBe('');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]).toEqual([WARN, { service: 'ACIS', errorClass: 'TypeError' }]);
  });

  it('an unusable body through the real service: one warn, class only, no coordinate', async () => {
    mockPost.mockResolvedValue({ data: { error: 'bad args' } });
    const service = new AcisService();
    expect(await section(service, WASHINGTON, undefined)).toBe('');
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0]).toEqual([WARN, { service: 'ACIS', errorClass: 'Error' }]);
  });

  it('an error the service already logged: no second warn', async () => {
    const acis = fakeAcis();
    const error = new Error('logged upstream');
    markLogged(error);
    acis.findObservedStations.mockRejectedValue(error);
    expect(await section(acis, WASHINGTON, undefined)).toBe('');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('no qualifying station: "", one info with 2 dp coordinates and the count, no days request', async () => {
    const thin = { ...DCA, tempCount: 5, precipCount: 5 };
    const far = { ...DCA, sid: 'FAR', latitude: 40.5 };
    const acis = fakeAcis([thin, far]);
    expect(await section(acis, WASHINGTON, undefined)).toBe('');
    expect(acis.getObservedDays).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(calls(infoSpy, NO_STATION)).toEqual([[NO_STATION, { lat: 38.9, lon: -77.04, candidates: 2 }]]);
    expect(infoSpy).toHaveBeenCalledTimes(1);
  });

  it('a station whose shown days are all missing: "" and no warn', async () => {
    const allMissing = DCA_DAYS.map(d => ({
      date: d.date,
      maxt: { kind: 'missing' as const },
      mint: { kind: 'missing' as const },
      pcpn: { kind: 'missing' as const },
      snow: { kind: 'missing' as const },
      snwd: { kind: 'missing' as const }
    }));
    expect(await section(fakeAcis([DCA], allMissing), WASHINGTON, undefined)).toBe('');
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

describe('the tool budget (decision 10, G220)', () => {
  /** A fake whose pick answers after `pickMs` of fake time. */
  function slowPick(pickMs: number): FakeAcis {
    const acis = fakeAcis();
    acis.findObservedStations.mockImplementation(
      () => new Promise<AcisObservedCandidate[]>(resolve => {
        setTimeout(() => resolve([DCA]), pickMs);
      })
    );
    return acis;
  }

  async function underBudget(budgetMs: number, acis: FakeAcis | AcisService): Promise<{ text: string; after: number | undefined }> {
    const pending = runWithToolBudget(budgetMs, async () => {
      const text = await section(acis, WASHINGTON, undefined);
      return { text, after: remainingToolBudgetMs() };
    }, { now: () => Date.now() });
    await vi.advanceTimersByTimeAsync(30_000);
    return pending;
  }

  for (const budgetMs of [14_000, 15_000]) {
    it(`${budgetMs} ms left: the pick is skipped, one info, no warn`, async () => {
      const acis = fakeAcis();
      const { text } = await underBudget(budgetMs, acis);
      expect(text).toBe('');
      expect(acis.findObservedStations).not.toHaveBeenCalled();
      expect(acis.getObservedDays).not.toHaveBeenCalled();
      expect(calls(infoSpy, SKIP)).toEqual([[SKIP, { lat: 38.9, lon: -77.04, step: 'pick', remainingMs: budgetMs }]]);
      expect(infoSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).not.toHaveBeenCalled();
    });
  }

  it('15,001 ms left: the pick and the days run', async () => {
    const acis = fakeAcis();
    const { text } = await underBudget(15_001, acis);
    expect(text).toBe(expectedSection(DCA, WASHINGTON, IMPERIAL_PREFERENCES));
    expect(calls(infoSpy, SKIP)).toEqual([]);
  });

  // Admitted at 20,000 ms; the pick takes 10,000 or 11,000 ms, leaving 10,000 or 9,000 at the day step.
  for (const pickMs of [10_000, 11_000]) {
    const left = 20_000 - pickMs;
    it(`${left} ms left at the day step: the days are skipped, one info, no warn`, async () => {
      const acis = slowPick(pickMs);
      const { text } = await underBudget(20_000, acis);
      expect(text).toBe('');
      expect(acis.findObservedStations).toHaveBeenCalledTimes(1);
      expect(acis.getObservedDays).not.toHaveBeenCalled();
      expect(calls(infoSpy, SKIP)).toEqual([[SKIP, { lat: 38.9, lon: -77.04, step: 'days', remainingMs: left }]]);
      expect(infoSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).not.toHaveBeenCalled();
    });
  }

  it('10,001 ms left at the day step: the days run', async () => {
    const acis = slowPick(9_999);
    const { text } = await underBudget(20_000, acis);
    expect(acis.getObservedDays).toHaveBeenCalledTimes(1);
    expect(text).toBe(expectedSection(DCA, WASHINGTON, IMPERIAL_PREFERENCES));
  });

  it('outside a tool budget: runs', async () => {
    const acis = fakeAcis();
    expect(await section(acis, WASHINGTON, undefined)).toBe(expectedSection(DCA, WASHINGTON, IMPERIAL_PREFERENCES));
  });

  describe('worst case through the real AcisService (axios hangs to the cap it is given)', () => {
    const savedEnabled = CacheConfig.enabled;
    beforeEach(() => {
      (CacheConfig as { enabled: boolean }).enabled = true;
    });
    afterEach(() => {
      (CacheConfig as { enabled: boolean }).enabled = savedEnabled;
    });

    interface Sent { url: string; at: number; config: unknown }

    /**
     * Each POST takes the whole timeout its own config carries. MultiStnData answers at that
     * instant with DCA; StnData answers with the DCA week or rejects with axios's timeout.
     */
    function hangToCap(daysOutcome: 'answer' | 'timeout', start: number, sent: Sent[]): void {
      mockPost.mockImplementation((url: string, _body: unknown, config?: { timeout?: number }) => {
        sent.push({ url, at: Date.now() - start, config });
        const cap = config?.timeout ?? 30_000;
        return new Promise((resolve, reject) => {
          setTimeout(() => {
            if (url === '/MultiStnData') resolve({ data: DCA_LIST_BODY });
            else if (daysOutcome === 'answer') resolve({ data: DCA_BODY });
            else reject(Object.assign(new Error(`timeout of ${cap}ms exceeded`), { code: 'ECONNABORTED' }));
          }, cap);
        });
      });
    }

    for (const daysOutcome of ['answer', 'timeout'] as const) {
      it(`admitted at 15,001 ms, days ${daysOutcome}: both POSTs capped at 5 s, and 5 s is left after the section`, async () => {
        const start = Date.now();
        const sent: Sent[] = [];
        hangToCap(daysOutcome, start, sent);
        const service = new AcisService();

        const { text, after } = await underBudget(15_001, service);

        expect(sent.map(r => [r.url, r.at])).toEqual([['/MultiStnData', 0], ['/StnData', 5_000]]);
        expect(sent.map(r => r.config)).toEqual([{ timeout: 5_000 }, { timeout: 5_000 }]);
        // Any section after this one would start with at least one full attempt left.
        expect(after).toBe(5_001);
        expect(after).toBeGreaterThanOrEqual(5_000);
        if (daysOutcome === 'answer') {
          expect(text).toBe(expectedSection(DCA, WASHINGTON, IMPERIAL_PREFERENCES));
          expect(warnSpy).not.toHaveBeenCalled();
        } else {
          expect(text).toBe('');
          expect(warnSpy.mock.calls).toEqual([[WARN, { service: 'ACIS', errorClass: 'Error' }]]);
        }
        expect(calls(infoSpy, SKIP)).toEqual([]);
      });
    }

    it('at 15,000 ms: no POST at all, and the whole budget is left', async () => {
      const start = Date.now();
      const sent: Sent[] = [];
      hangToCap('timeout', start, sent);
      const { text, after } = await underBudget(15_000, new AcisService());
      expect(text).toBe('');
      expect(sent).toEqual([]);
      expect(after).toBe(15_000);
    });
  });
});

describe('the range end is clamped to yesterday UTC (codex B2, M3)', () => {
  /** Qualifies on a 31-day range (needs 25). */
  const FULL_MONTH: AcisObservedCandidate = { ...DCA, tempCount: 31, precipCount: 31 };

  it('a range ending today: both requests end on yesterday, so the pick counts and the rows match the threshold', async () => {
    const acis = fakeAcis();
    const text = await section(acis, WASHINGTON, undefined, IMPERIAL_PREFERENCES, '2026-11-28', '2026-12-05');
    expect(acis.findObservedStations).toHaveBeenCalledWith(WASHINGTON.latitude, WASHINGTON.longitude, '2026-11-28', '2026-12-04');
    expect(acis.getObservedDays).toHaveBeenCalledWith('DCAthr 9', '2026-11-28', '2026-12-04');
    expect(text).toContain('\n## Observed at Washington Area (official daily record)\n');
  });

  it('a range ending after today clamps the same way', async () => {
    const acis = fakeAcis();
    await section(acis, WASHINGTON, undefined, IMPERIAL_PREFERENCES, '2026-11-28', '2026-12-09');
    expect(acis.findObservedStations).toHaveBeenCalledWith(WASHINGTON.latitude, WASHINGTON.longitude, '2026-11-28', '2026-12-04');
    expect(acis.getObservedDays).toHaveBeenCalledWith('DCAthr 9', '2026-11-28', '2026-12-04');
  });

  it('a range ending before yesterday is unchanged', async () => {
    const acis = fakeAcis();
    await section(acis, WASHINGTON, undefined, IMPERIAL_PREFERENCES, '2026-11-28', '2026-12-02');
    expect(acis.findObservedStations).toHaveBeenCalledWith(WASHINGTON.latitude, WASHINGTON.longitude, '2026-11-28', '2026-12-02');
    expect(acis.getObservedDays).toHaveBeenCalledWith('DCAthr 9', '2026-11-28', '2026-12-02');
  });

  it('a 32-day request ending today shows no table: the cap reads the requested span, not the clamped 31 days', async () => {
    const text = await section(fakeAcis([FULL_MONTH]), WASHINGTON, undefined, IMPERIAL_PREFERENCES, '2026-11-04', '2026-12-05');
    expect(text).toContain('\n## Observed at Washington Area (official daily record)\n');
    expect(text).not.toContain('| Date');
    expect(text).toContain('Daily rows are shown for ranges up to 31 days.');
  });

  it('a 31-day request ending today shows the table', async () => {
    const text = await section(fakeAcis([FULL_MONTH]), WASHINGTON, undefined, IMPERIAL_PREFERENCES, '2026-11-05', '2026-12-05');
    expect(text).toContain('| Date | High | Low | Precip | Snow | Depth |');
  });
});
