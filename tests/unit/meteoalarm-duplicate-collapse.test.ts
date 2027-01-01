/**
 * A MeteoAlarm country feed can list one CAP message more than once (same `sender`,
 * `identifier` and `sent`, each copy under its own feed `uuid`). `getWarnings` merges the copies
 * into one record before the cache write, so the handler's count and display cap see one message.
 * Rows run through `MeteoAlarmService.getWarnings` with the axios seam mocked (G159), and the
 * handler rows through `handleGetAlerts` at a Danish point. Each service row builds its own
 * `MeteoAlarmService` (the cache is per instance), so no cache leaks between rows (G158 does not
 * bite here).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'meteoalarm-duplicate-collapse-test';
  return { mockGet: vi.fn() };
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => {
      let errorInterceptor: ((error: unknown) => Promise<never>) | undefined;
      return {
        get: (...args: unknown[]) =>
          (mockGet(...args) as Promise<unknown>).catch((error: unknown) => {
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

import { MeteoAlarmService, mergeMeteoAlarmAreas, collapseAgreeingCopies } from '../../src/services/meteoalarm.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type {
  MeteoAlarmCapAlert,
  MeteoAlarmCapInfo,
  MeteoAlarmWarning
} from '../../src/types/meteoalarm.js';

const FUTURE = '2099-01-01T00:00:00+00:00';
const DMI = 'https://www.dmi.dk/';
const OTHER = 'https://www.other-issuer.example/';
const T0 = '2026-12-09T09:00:00+01:00';
const T1 = '2026-12-09T10:00:00+01:00';

/** No default parameters: an absent field is built by an explicit override (G95). */
function makeInfo(overrides: Partial<MeteoAlarmCapInfo>): MeteoAlarmCapInfo {
  return {
    language: 'en',
    event: 'Heavy rain',
    severity: 'Moderate',
    urgency: 'Immediate',
    certainty: 'Possible',
    expires: FUTURE,
    headline: 'Heavy rain headline',
    senderName: 'Danish Meteorological Institute',
    area: [{ areaDesc: 'Nordjylland' }],
    parameter: [{ valueName: 'awareness_level', value: '2; yellow; Moderate' }],
    ...overrides
  };
}

function makeAlert(overrides: Partial<MeteoAlarmCapAlert>): MeteoAlarmCapAlert {
  return {
    identifier: 'DK-1',
    sender: DMI,
    sent: T0,
    status: 'Actual',
    msgType: 'Alert',
    scope: 'Public',
    info: [makeInfo({})],
    ...overrides
  };
}

/** `areas` builds the English `info` for the alert; `infoOverrides` set the rest of it. */
function withAreas(
  overrides: Partial<MeteoAlarmCapAlert>,
  areas: string[],
  infoOverrides: Partial<MeteoAlarmCapInfo>
): MeteoAlarmCapAlert {
  return makeAlert({
    ...overrides,
    info: [makeInfo({ ...infoOverrides, area: areas.map(areaDesc => ({ areaDesc })) })]
  });
}

/** Each entry gets its own `uuid`: the live Danish shape. */
function feedOf(...alerts: MeteoAlarmCapAlert[]) {
  return { warnings: alerts.map((alert, index) => ({ alert, uuid: `uuid-${index}` })) };
}

function serve(...alerts: MeteoAlarmCapAlert[]): void {
  mockGet.mockImplementation(() => Promise.resolve({ data: feedOf(...alerts), status: 200 }));
}

async function warningsOf(...alerts: MeteoAlarmCapAlert[]): Promise<MeteoAlarmWarning[]> {
  serve(...alerts);
  return new MeteoAlarmService().getWarnings('dk');
}

beforeEach(() => {
  mockGet.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('MeteoAlarm duplicate collapse (getWarnings)', () => {
  it('row 1: two entries of one triple are one warning, areas unioned in order, first copy elsewhere', async () => {
    const a = withAreas({ identifier: 'DK-1' }, ['Nordjylland'], { instruction: 'First instruction' });
    const b = withAreas({ identifier: 'DK-2' }, ['Sjaelland'], { headline: 'Other headline' });
    const aCopy = withAreas({ identifier: 'DK-1' }, ['Nordjylland', 'Vestjylland'], {
      headline: 'Later headline',
      instruction: 'Later instruction'
    });

    const out = await warningsOf(a, b, aCopy);
    expect(out.map(w => w.identifier)).toEqual(['DK-1', 'DK-2']);
    expect(out[0].areaDesc).toEqual(['Nordjylland', 'Vestjylland']);
    expect(out[0].headline).toBe('Heavy rain headline');
    expect(out[0].instruction).toBe('First instruction');

    const alone = await warningsOf(a);
    expect(alone).toHaveLength(1);
    expect({ ...out[0], areaDesc: [] }).toEqual({ ...alone[0], areaDesc: [] });
  });

  it('row 2: the same result on a cache hit, with one request', async () => {
    serve(
      withAreas({ identifier: 'DK-1' }, ['Nordjylland'], {}),
      withAreas({ identifier: 'DK-2' }, ['Sjaelland'], {}),
      withAreas({ identifier: 'DK-1' }, ['Nordjylland', 'Vestjylland'], {})
    );
    const service = new MeteoAlarmService();
    const first = await service.getWarnings('dk');
    const second = await service.getWarnings('dk');
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(first.map(w => w.identifier)).toEqual(['DK-1', 'DK-2']);
    expect(second).toEqual(first);
    expect(second[0].areaDesc).toEqual(['Nordjylland', 'Vestjylland']);
  });

  it('row 3: a different sender, or a different sent, with one identifier is two warnings', async () => {
    const bySender = await warningsOf(
      makeAlert({ identifier: 'DK-1', sender: DMI }),
      makeAlert({ identifier: 'DK-1', sender: OTHER })
    );
    expect(bySender.map(w => w.sender)).toEqual([DMI, OTHER]);

    const bySent = await warningsOf(
      makeAlert({ identifier: 'DK-1', sent: T0 }),
      makeAlert({ identifier: 'DK-1', sent: T1 })
    );
    expect(bySent.map(w => w.sent)).toEqual([T0, T1]);
  });

  describe('row 4: a missing part of the triple is never merged', () => {
    it('both lack sender', async () => {
      const out = await warningsOf(
        makeAlert({ identifier: 'DK-1', sender: undefined }),
        makeAlert({ identifier: 'DK-1', sender: undefined })
      );
      expect(out).toHaveLength(2);
      expect(out.every(w => w.sender === undefined)).toBe(true);
    });

    it('both lack sent', async () => {
      const out = await warningsOf(
        makeAlert({ identifier: 'DK-1', sent: undefined }),
        makeAlert({ identifier: 'DK-1', sent: undefined })
      );
      expect(out).toHaveLength(2);
      expect(out.every(w => w.sent === undefined)).toBe(true);
    });

    it('a numeric sent on both is narrowed away, so two different headlines both survive', async () => {
      const numeric = 12345 as unknown as string;
      const out = await warningsOf(
        withAreas({ identifier: 'DK-1', sent: numeric }, ['Nordjylland'], { headline: 'First headline' }),
        withAreas({ identifier: 'DK-1', sent: numeric }, ['Sjaelland'], { headline: 'Second headline' })
      );
      expect(out).toHaveLength(2);
      expect(out.map(w => w.headline)).toEqual(['First headline', 'Second headline']);
      expect(out.every(w => w.sent === undefined)).toBe(true);
    });

    it('an info-less Cancel with a bare reference retires neither of two ambiguous warnings', async () => {
      const numeric = 12345 as unknown as string;
      const out = await warningsOf(
        withAreas({ identifier: 'DK-1', sent: numeric }, ['Nordjylland'], { headline: 'First headline' }),
        withAreas({ identifier: 'DK-1', sent: numeric }, ['Sjaelland'], { headline: 'Second headline' }),
        makeAlert({ identifier: 'DK-C', msgType: 'Cancel', references: 'DK-1', sent: T1, info: undefined })
      );
      expect(out.map(w => w.headline)).toEqual(['First headline', 'Second headline']);
    });
  });

  it('row 5: byte-identical copies (the live Danish shape) are one warning with no repeated area', async () => {
    const copy = (): MeteoAlarmCapAlert =>
      withAreas({ identifier: 'DK-1' }, ['Nordjylland', 'Vestjylland'], {});
    const out = await warningsOf(copy(), copy());
    expect(out).toHaveLength(1);
    expect(out[0].areaDesc).toEqual(['Nordjylland', 'Vestjylland']);
  });

  it('row 6: mergeMeteoAlarmAreas mutates neither input', () => {
    const first: MeteoAlarmWarning = Object.freeze({
      identifier: 'DK-1',
      sender: DMI,
      sent: T0,
      areaDesc: Object.freeze(['Nordjylland']) as unknown as string[],
      references: []
    });
    const duplicate: MeteoAlarmWarning = Object.freeze({
      identifier: 'DK-1',
      sender: DMI,
      sent: T0,
      areaDesc: Object.freeze(['Nordjylland', 'Vestjylland']) as unknown as string[],
      references: []
    });
    const merged = mergeMeteoAlarmAreas(first, duplicate);
    expect(merged).not.toBe(first);
    expect(merged.areaDesc).toEqual(['Nordjylland', 'Vestjylland']);
    expect(first.areaDesc).toEqual(['Nordjylland']);
    expect(duplicate.areaDesc).toEqual(['Nordjylland', 'Vestjylland']);
  });

  it('row 7: a collapsed pair that expired since it was cached is not served (G6)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T12:00:00+00:00'));
    const soon = (): MeteoAlarmCapAlert =>
      makeAlert({
        identifier: 'DK-soon',
        info: [makeInfo({ expires: '2026-12-09T12:02:00+00:00' })]
      });
    serve(makeAlert({ identifier: 'DK-long' }), soon(), soon());
    const service = new MeteoAlarmService();

    const first = await service.getWarnings('dk');
    expect(first.map(w => w.identifier)).toEqual(['DK-long', 'DK-soon']);

    vi.setSystemTime(new Date('2026-12-09T12:04:00+00:00'));
    const second = await service.getWarnings('dk');
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(second.map(w => w.identifier)).toEqual(['DK-long']);
  });

  it('row 8: two copies of an Update retire their target once, and the pair is one warning', async () => {
    const update = (): MeteoAlarmCapAlert =>
      makeAlert({
        identifier: 'DK-U',
        msgType: 'Update',
        sent: T1,
        references: `${DMI},DK-A,${T0}`
      });
    const out = await warningsOf(makeAlert({ identifier: 'DK-A', sent: T0 }), update(), update());
    expect(out.map(w => w.identifier)).toEqual(['DK-U']);
    expect(out).toHaveLength(1);
  });

  describe('row 12: copies that disagree on lifecycle fields are never merged (B1)', () => {
    const PAST = '2020-01-01T00:00:00+00:00';
    const expired = (): MeteoAlarmCapAlert =>
      withAreas({ identifier: 'DK-X' }, ['Nordjylland'], { expires: PAST });
    const active = (): MeteoAlarmCapAlert => withAreas({ identifier: 'DK-X' }, ['Sjaelland'], {});

    it('expired copy first, active copy second: the active warning is returned', async () => {
      const out = await warningsOf(expired(), active());
      expect(out.map(w => w.areaDesc)).toEqual([['Sjaelland']]);
    });

    it('active copy first, expired copy second: the active warning is returned', async () => {
      const out = await warningsOf(active(), expired());
      expect(out.map(w => w.areaDesc)).toEqual([['Sjaelland']]);
    });

    it.each([
      ['expired first', (): MeteoAlarmCapAlert[] => [expired(), active()]],
      ['active first', (): MeteoAlarmCapAlert[] => [active(), expired()]]
    ])('on a cache hit, %s: the active warning is returned', async (_label, build) => {
      serve(...build());
      const service = new MeteoAlarmService();
      await service.getWarnings('dk');
      const second = await service.getWarnings('dk');
      expect(mockGet).toHaveBeenCalledTimes(1);
      expect(second.map(w => w.areaDesc)).toEqual([['Sjaelland']]);
    });

    it('two same-triple Cancel copies with disjoint references retire both targets', async () => {
      const cancel = (references: string): MeteoAlarmCapAlert =>
        makeAlert({
          identifier: 'DK-C',
          msgType: 'Cancel',
          sent: T1,
          references,
          info: undefined
        });
      const out = await warningsOf(
        makeAlert({ identifier: 'DK-A', sent: T0 }),
        makeAlert({ identifier: 'DK-B', sent: T0 }),
        cancel(`${DMI},DK-A,${T0}`),
        cancel(`${DMI},DK-B,${T0}`)
      );
      expect(out.map(w => w.identifier)).toEqual([]);
    });

    it('collapseAgreeingCopies keeps every copy of a disagreeing group at its position, and still merges an agreeing one', () => {
      const w = (identifier: string, expires: string, area: string): MeteoAlarmWarning => ({
        identifier,
        sender: DMI,
        sent: T0,
        expires,
        references: [],
        areaDesc: [area]
      });
      const disagree = [w('A', PAST, 'x'), w('B', FUTURE, 'y'), w('A', FUTURE, 'z')];
      expect(collapseAgreeingCopies(disagree)).toEqual(disagree);
      const agree = collapseAgreeingCopies([w('A', FUTURE, 'x'), w('B', FUTURE, 'y'), w('A', FUTURE, 'z')]);
      expect(agree.map(r => r.areaDesc)).toEqual([['x', 'z'], ['y']]);
    });
  });
});

describe('MeteoAlarm duplicate collapse (handleGetAlerts)', () => {
  const UNUSED = {} as never;
  const nominatim = { reverseCountry: async () => 'dk' } as unknown as NominatimService;

  async function render(detail: 'summary' | 'standard' | 'full', ...alerts: MeteoAlarmCapAlert[]): Promise<string> {
    serve(...alerts);
    const result = await handleGetAlerts(
      { latitude: 55.6761, longitude: 12.5683, detail },
      UNUSED as NOAAService,
      UNUSED as LocationStore,
      UNUSED as GeocodingService,
      new MeteoAlarmService(),
      undefined,
      nominatim
    );
    return result.content[0].text as string;
  }

  function expiring(day: number): string {
    return `2099-01-${String(day).padStart(2, '0')}T00:00:00+00:00`;
  }

  /** D-1 … D-10, earliest expiry first, with D-1 listed twice (the live Danish shape). */
  function tenWithOneRepeated(): MeteoAlarmCapAlert[] {
    const one = (n: number): MeteoAlarmCapAlert =>
      makeAlert({
        identifier: `D-${n}`,
        info: [makeInfo({ severity: 'Moderate', expires: expiring(n), headline: `Headline D-${n}` })]
      });
    const alerts: MeteoAlarmCapAlert[] = [one(1)];
    for (let n = 1; n <= 10; n++) {
      alerts.push(one(n));
    }
    return alerts;
  }

  it('row 9: the headline counts three messages when one of them is listed twice', async () => {
    const text = await render(
      'standard',
      withAreas({ identifier: 'H-1' }, ['Fyn'], {}),
      makeAlert({ identifier: 'H-2' }),
      makeAlert({ identifier: 'H-2' }),
      withAreas({ identifier: 'H-3' }, ['Bornholm'], {})
    );
    expect(text.split('\n')).toContain('⚠️ **3 active warnings for Denmark**');
  });

  it('row 10: a repeated early warning does not take a standard display slot from the tenth', async () => {
    const text = await render('standard', ...tenWithOneRepeated());
    expect(text.split('\n')).toContain('⚠️ **10 active warnings for Denmark**');
    expect(text).toContain('**Headline:** Headline D-10\n');
    expect(text.match(/\*\*Headline:\*\* Headline D-1\n/g)).toHaveLength(1);
    expect(text.match(/\*\*Headline:\*\*/g)).toHaveLength(10);
    expect(text).not.toMatch(/…and \d+ more warning/);
  });

  it('row 11: the summary counts a repeated warning once', async () => {
    const text = await render('summary', ...tenWithOneRepeated());
    expect(text.split('\n')).toContain('**By severity:** Moderate: 10');
    expect(text.split('\n')).toContain('**By colour:** Yellow: 10');
  });
});
