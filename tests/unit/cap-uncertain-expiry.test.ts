/**
 * An `expires` that names no certain moment never ends a warning, and an `Update` with one ends no
 * older warning (plan-cap-expiry-reading, D12, D13; triage codex-R1, codex-R2).
 *
 * The clock is just after the date that `Date` makes of the impossible one, or a row would pass on both
 * rules (G272). Zone rows switch `process.env.TZ` with a control (G162).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { filterCapLifecycle, judgeCapLifecycle, type CapLifecycleFields } from '../../src/utils/capActiveFilter.js';
import {
  filterActiveCapWarnings,
  flattenCapAlert,
  judgeActiveCapWarnings,
  parseCapDocument
} from '../../src/utils/capParse.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NationalCapWarning } from '../../src/types/cap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

/** `Date` reads 30 February 10:00 UTC as 2 March 10:00 UTC, which is before this. */
const NOW = new Date('2026-03-03T12:00:00Z');
const FEBRUARY_30 = '2026-02-30T10:00:00Z';
/** Ended at NOW for a server in UTC or Tokyo, in force for one in New York. */
const NO_ZONE = '2026-03-03T10:00:00';
const IN_FORCE = '2026-03-04T00:00:00Z';
const ENDED = '2026-03-03T11:00:00Z';
const DAMAGED = 'Actu\uFFFDl';

function record(
  identifier: string,
  msgType: string,
  expires: unknown,
  names: string[] = [],
  status: unknown = 'Actual'
): CapLifecycleFields {
  return {
    identifier,
    status: status as string | undefined,
    msgType,
    expires: expires as string | undefined,
    references: names
  };
}

const ids = (records: CapLifecycleFields[]): string[] => records.map(r => r.identifier);
const active = (...records: CapLifecycleFields[]): string[] => ids(filterCapLifecycle(records, NOW));

const savedZone = process.env.TZ;

afterEach(() => {
  if (savedZone === undefined) delete process.env.TZ;
  else process.env.TZ = savedZone;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const UNCERTAIN: Array<[string, unknown]> = [
  ['30 February', FEBRUARY_30],
  ['no zone', NO_ZONE],
  ['a date alone', '2026-03-03'],
  ['RFC 822', 'Tue, 03 Mar 2026 10:00:00 GMT'],
  ['a number', 5]
];

describe('an expiry that names no certain moment', () => {
  it.each(UNCERTAIN)('%s: the warning stays, where Date would end it', (_name, expires) => {
    process.env.TZ = 'UTC';
    expect(new Date(expires as string).getTime()).toBeLessThanOrEqual(NOW.getTime());
    expect(active(record('a', 'Alert', expires), record('b', 'Alert', ENDED))).toEqual(['a']);
  });

  it.each([['UTC', 10], ['America/New_York', 15], ['Asia/Tokyo', 1]])(
    'the answer is the same on a server in %s',
    (zone, utcHour) => {
      process.env.TZ = zone;
      expect(new Date(NO_ZONE).getUTCHours()).toBe(utcHour);
      expect(active(record('a', 'Alert', NO_ZONE), record('b', 'Alert', FEBRUARY_30))).toEqual(['a', 'b']);
    }
  );

  it.each([...UNCERTAIN, ['empty', ''], ['a space', ' ']] as Array<[string, unknown]>)(
    '%s on an Update: it and the warning it names both stay',
    (_name, expires) => {
      expect(active(record('old', 'Alert', IN_FORCE), record('u', 'Update', expires, ['old']))).toEqual(['old', 'u']);
    }
  );

  it.each([['no expires', undefined], ['null', null], ['a readable one', IN_FORCE]])(
    'an Update with %s retires the old warning',
    (_name, expires) => {
      expect(active(record('old', 'Alert', IN_FORCE), record('u', 'Update', expires, ['old']))).toEqual(['u']);
    }
  );

  it.each([[FEBRUARY_30], [NO_ZONE], ['']])('a Cancel with expires %j still ends the warning', expires => {
    expect(active(record('old', 'Alert', IN_FORCE), record('c', 'Cancel', expires, ['old']))).toEqual([]);
  });

  it('a message with an unreadable status and an uncertain expiry stays in unread', () => {
    const { active: shown, unread } = judgeCapLifecycle([record('a', 'Alert', FEBRUARY_30, [], DAMAGED)], NOW);
    expect(ids(shown)).toEqual([]);
    expect(ids(unread)).toEqual(['a']);
  });
});

describe('the expires element of a national document', () => {
  function parsed(id: string, msgType: string, expires: string, extra = ''): NationalCapWarning {
    const names = msgType === 'Alert' ? '' : '<references>met@example.org,old,2026-03-03T08:00:00Z</references>';
    const warning = flattenCapAlert(
      parseCapDocument(
        `<alert><identifier>${id}</identifier><sender>met@example.org</sender><sent>2026-03-03T08:00:00Z</sent>` +
          `<status>Actual</status><msgType>${msgType}</msgType>${names}<info><language>en</language><event>Storm</event>` +
          `${extra}${expires}<area><areaDesc>Zone</areaDesc></area></info></alert>`
      ),
      { preferLanguage: 'en', polygonSource: 'none' },
      'ph'
    );
    if (!warning) throw new Error('the document gave no record');
    return warning;
  }
  const old = parsed('old', 'Alert', `<expires>${IN_FORCE}</expires>`);
  const ALL_CLEAR = '<responseType>AllClear</responseType>';

  it.each([
    ['30 February', `<expires>${FEBRUARY_30}</expires>`],
    ['no zone', `<expires>${NO_ZONE}</expires>`],
    ['an attribute', `<expires x="1">${IN_FORCE}</expires>`],
    ['a repeat', `<expires>${IN_FORCE}</expires><expires>${IN_FORCE}</expires>`],
    ['a child', `<expires>${IN_FORCE}<b/></expires>`],
    ['no text', '<expires/>']
  ])('%s: an all-clear Update does not hide the old warning', (_name, expires) => {
    const list = filterActiveCapWarnings([old, parsed('u', 'Update', expires, ALL_CLEAR)], NOW);
    expect(list.map(w => w.identifier)).toEqual(['old']);
  });

  it.each([['none', ''], ['a readable one', `<expires>${IN_FORCE}</expires>`]])(
    '%s: an all-clear Update retires it, as before',
    (_name, expires) => {
      expect(filterActiveCapWarnings([old, parsed('u', 'Update', expires, ALL_CLEAR)], NOW)).toEqual([]);
    }
  );

  it('an unusual element never ends its own warning', () => {
    const warning = parsed('a', 'Alert', `<expires x="1">${ENDED}</expires>`);
    expect(judgeActiveCapWarnings([warning], NOW)).toEqual({ active: [warning], unread: [] });
  });
});

describe('the expires value of a MeteoAlarm entry', () => {
  // The last one makes `String()` throw, and with it the filter and the render.
  it.each([[5], [[ENDED]], [{}], [{ toString: null }]])('%j: listed, and get_alerts does not throw', async expires => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const service = new MeteoAlarmService();
    vi.spyOn(service as unknown as { makeRequest: () => Promise<unknown> }, 'makeRequest').mockResolvedValue({
      warnings: [{ alert: { identifier: 'A', status: 'Actual', msgType: 'Alert', info: [{ event: 'Storm', expires }] } }]
    });
    const result = await handleGetAlerts(
      { latitude: 52.52, longitude: 13.405 },
      {} as unknown as NOAAService,
      {} as unknown as LocationStore,
      {} as unknown as GeocodingService,
      service,
      undefined,
      { reverseCountry: async () => 'de' }
    );
    expect(result).not.toHaveProperty('isError');
    expect(result.content[0].text).toContain('⚠️ **1 active warning for Germany**');
  });
});

/** The rule before this plan, for records with no full triple and unique identifiers. */
function oldRule(records: CapLifecycleFields[], now: Date): CapLifecycleFields[] {
  const isActual = (r: CapLifecycleFields): boolean => r.status === undefined || r.status === 'Actual';
  const namedBy = (holders: CapLifecycleFields[]): Set<string> => new Set(holders.flatMap(r => r.references));
  const cancelled = namedBy(records.filter(r => r.msgType === 'Cancel' && isActual(r)));
  const current = records.filter(r => {
    if (!isActual(r) || r.msgType === 'Cancel') return false;
    const time = r.expires ? new Date(r.expires).getTime() : NaN;
    return Number.isNaN(time) || time > now.getTime();
  });
  const superseded = namedBy(current.filter(r => r.msgType === 'Update'));
  return current.filter(r => !cancelled.has(r.identifier) && !superseded.has(r.identifier));
}

describe('against the rule before', () => {
  it('no record set gives fewer warnings, and some give more', () => {
    process.env.TZ = 'UTC';
    const expiries = [undefined, '', IN_FORCE, ENDED, FEBRUARY_30, NO_ZONE, 'soon'];
    const statuses = ['Actual', undefined, 'Test', DAMAGED];
    let sets = 0;
    let longer = 0;
    for (const oldExpires of expiries) {
      for (const expires of expiries) {
        for (const status of statuses) {
          for (const oldStatus of statuses) {
            for (const msgType of ['Alert', 'Update', 'Cancel']) {
              const records = [
                record('old', 'Alert', oldExpires, [], oldStatus),
                record('new', msgType, expires, ['old'], status),
                record('last', 'Update', IN_FORCE, ['new'])
              ];
              for (const list of [records, records.slice(0, 2)]) {
                const before = ids(oldRule(list, NOW));
                const after = ids(filterCapLifecycle(list, NOW));
                expect(before.filter(id => !after.includes(id))).toEqual([]);
                sets += 1;
                longer += after.length > before.length ? 1 : 0;
              }
            }
          }
        }
      }
    }
    expect(sets).toBe(7 * 7 * 4 * 4 * 3 * 2);
    expect(longer).toBeGreaterThan(0);
  });
});
