/**
 * MeteoAlarm records carry `sender` and their parsed references (`referenceIdentities`), so a
 * `Cancel` or `Update` retires the message its reference names, not every record that shares the
 * identifier. Rows run through `MeteoAlarmService.getWarnings` with the axios seam mocked (G159),
 * and the handler rows through `handleGetAlerts` at a MeteoAlarm country point.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'meteoalarm-reference-identity-test';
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

import { Cache } from '../../src/utils/cache.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { MeteoAlarmCapAlert, MeteoAlarmCapInfo } from '../../src/types/meteoalarm.js';

const FUTURE = '2099-01-01T00:00:00+00:00';
const S1 = 'https://www.dwd.de/';
const S2 = 'https://www.other-issuer.example/';
const T0 = '2026-08-13T09:00:00+02:00';
const T1 = '2026-08-13T10:00:00+02:00';
const T9 = '2026-08-13T20:00:00+02:00';

function info(event: string): MeteoAlarmCapInfo {
  return {
    language: 'en',
    event,
    severity: 'Moderate',
    urgency: 'Immediate',
    certainty: 'Possible',
    expires: FUTURE,
    headline: event,
    senderName: 'Deutscher Wetterdienst',
    area: [{ areaDesc: 'Bavaria' }],
    parameter: [{ valueName: 'awareness_level', value: '2; yellow; Moderate' }]
  };
}

function alert(overrides: Partial<MeteoAlarmCapAlert> & { event?: string }): MeteoAlarmCapAlert {
  const { event, ...rest } = overrides;
  return {
    identifier: 'X',
    sender: S1,
    sent: T0,
    status: 'Actual',
    msgType: 'Alert',
    scope: 'Public',
    info: [info(event ?? `Warning ${overrides.identifier ?? 'X'} ${overrides.sender ?? S1}`)],
    ...rest
  };
}

function cancel(references: string, extra: Partial<MeteoAlarmCapAlert> = {}): MeteoAlarmCapAlert {
  return alert({ identifier: 'C', msgType: 'Cancel', references, sent: T1, info: undefined, ...extra });
}

function feedOf(...alerts: MeteoAlarmCapAlert[]) {
  return { warnings: alerts.map((a, i) => ({ alert: a, uuid: `u-${i}` })) };
}

async function survivors(...alerts: MeteoAlarmCapAlert[]): Promise<string[]> {
  mockGet.mockImplementation(() => Promise.resolve({ data: feedOf(...alerts), status: 200 }));
  const result = await new MeteoAlarmService().getWarnings('de');
  return result.map(w => `${w.sender}|${w.identifier}|${w.sent}`);
}
const key = (sender: string, id: string, sent: string): string => `${sender}|${id}|${sent}`;

beforeEach(() => {
  mockGet.mockReset();
});

describe('MeteoAlarm records carry identities', () => {
  it('both branches carry sender and parsed references; a non-string sender or references is dropped', async () => {
    mockGet.mockImplementation(() =>
      Promise.resolve({
        data: feedOf(
          alert({ identifier: 'U', msgType: 'Update', references: `${S1},X,${T0} Y` }),
          cancel(`${S1},X,${T0}`),
          alert({ identifier: 'N', sender: 42 as unknown as string, references: 7 as unknown as string })
        ),
        status: 200
      })
    );
    const service = new MeteoAlarmService();
    const parsed = (await service.getWarnings('de')) as unknown as Array<Record<string, unknown>>;
    const update = parsed.find(w => w.identifier === 'U');
    expect(update?.sender).toBe(S1);
    expect(update?.referenceIdentities).toEqual([{ sender: S1, identifier: 'X', sent: T0 }, { identifier: 'Y' }]);
    const numeric = parsed.find(w => w.identifier === 'N');
    expect(numeric?.sender).toBeUndefined();
    expect(numeric?.references).toEqual([]);
    expect(numeric?.referenceIdentities).toEqual([]);
  });

  it('a numeric references value does not throw and the record still renders', async () => {
    const out = await survivors(alert({ identifier: 'N', references: 7 as unknown as string }));
    expect(out).toEqual([key(S1, 'N', T0)]);
  });
});

describe('MeteoAlarm reference identity (getWarnings)', () => {
  it('C1: a cross-issuer Cancel retires only the issuer it names', async () => {
    const out = await survivors(
      alert({ identifier: 'X', sender: S1 }),
      alert({ identifier: 'X', sender: S2 }),
      cancel(`${S1},X,${T0}`)
    );
    expect(out).toEqual([key(S2, 'X', T0)]);
  });

  it('C2: a self-reusing Update retires the earlier message, not itself', async () => {
    const out = await survivors(
      alert({ identifier: 'X', sent: T0 }),
      alert({ identifier: 'X', sent: T1, msgType: 'Update', references: `${S1},X,${T0}` })
    );
    expect(out).toEqual([key(S1, 'X', T1)]);
  });

  it('C2: a full-triple Update naming one issuer retires only that issuer among two', async () => {
    const out = await survivors(
      alert({ identifier: 'X', sender: S1, sent: T0 }),
      alert({ identifier: 'X', sender: S2, sent: T0 }),
      alert({ identifier: 'X', sender: S1, sent: T1, msgType: 'Update', references: `${S1},X,${T0}` })
    );
    expect(out).toEqual([key(S2, 'X', T0), key(S1, 'X', T1)]);
  });

  it('C3: a single-target Cancel retires it as a full triple and as a bare identifier', async () => {
    expect(await survivors(alert({ identifier: 'X' }), cancel(`${S1},X,${T0}`))).toEqual([]);
    expect(await survivors(alert({ identifier: 'X' }), cancel('X'))).toEqual([]);
  });

  it('C4: a bare reference with two candidates retires neither', async () => {
    const out = await survivors(
      alert({ identifier: 'X', sender: S1 }),
      alert({ identifier: 'X', sender: S2 }),
      cancel('X')
    );
    expect(out).toEqual([key(S1, 'X', T0), key(S2, 'X', T0)]);
  });

  it('C5: a full triple naming an absent message retires nothing', async () => {
    const out = await survivors(alert({ identifier: 'X', sent: T9 }), cancel(`${S1},X,${T0}`));
    expect(out).toEqual([key(S1, 'X', T9)]);
  });

  it("the old 'sender,v1,...' shape (placeholder sender, wrong sent) retires nothing", async () => {
    const out = await survivors(
      alert({ identifier: 'v1' }),
      alert({ identifier: 'v2', msgType: 'Update', references: 'sender,v1,2026-08-11T09:32:25+00:00' })
    );
    expect(out).toEqual([key(S1, 'v1', T0), key(S1, 'v2', T0)]);
  });

  it('an info-less Cancel record carries its sender and parsed references', async () => {
    mockGet.mockImplementation(() =>
      Promise.resolve({ data: feedOf(cancel(`${S1},X,${T0}`, { sender: S2 })), status: 200 })
    );
    const service = new MeteoAlarmService();
    await service.getWarnings('de');
    // Cancels never render, so read the cached unfiltered record.
    const cache = (service as unknown as { cache: { get: (k: string) => unknown } }).cache;
    const cached = cache.get(Cache.generateKey('meteoalarm', 'de')) as Array<Record<string, unknown>>;
    expect(cached).toHaveLength(1);
    expect(cached[0].msgType).toBe('Cancel');
    expect(cached[0].sender).toBe(S2);
    expect(cached[0].referenceIdentities).toEqual([{ sender: S1, identifier: 'X', sent: T0 }]);
  });
});

describe('MeteoAlarm reference identity (handleGetAlerts)', () => {
  const UNUSED = {} as never;
  const nominatim = { reverseCountry: async () => 'de' } as unknown as NominatimService;

  async function render(...alerts: MeteoAlarmCapAlert[]): Promise<string> {
    mockGet.mockImplementation(() => Promise.resolve({ data: feedOf(...alerts), status: 200 }));
    const result = await handleGetAlerts(
      { latitude: 48.1351, longitude: 11.582 },
      UNUSED as NOAAService,
      UNUSED as LocationStore,
      UNUSED as GeocodingService,
      new MeteoAlarmService(),
      undefined,
      nominatim
    );
    return result.content[0].text as string;
  }

  it('a cross-issuer Cancel renders the second issuer warning, not the all-clear', async () => {
    const text = await render(
      alert({ identifier: 'X', sender: S1, event: 'First Issuer Storm' }),
      alert({ identifier: 'X', sender: S2, event: 'Second Issuer Storm' }),
      cancel(`${S1},X,${T0}`)
    );
    expect(text).toContain('Second Issuer Storm');
    expect(text).not.toContain('First Issuer Storm');
    expect(text).toContain('1 active warning');
    expect(text).not.toMatch(/No active/i);
  });

  it('control: a Cancel naming the only message retires it and the all-clear renders', async () => {
    const text = await render(alert({ identifier: 'X', event: 'Lone Storm' }), cancel(`${S1},X,${T0}`));
    expect(text).not.toContain('Lone Storm');
    expect(text).toMatch(/No active/i);
  });
});
