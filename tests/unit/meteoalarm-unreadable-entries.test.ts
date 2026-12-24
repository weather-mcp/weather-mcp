/**
 * A MeteoAlarm entry that holds a warning but no identifier cannot be used:
 * the cancel and update rules need the identifier. `getWarnings` leaves it out
 * and gives the number of such entries, on the fresh and the cached path, so
 * an empty list is not read as an all-clear.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: mockGet,
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { isMeteoAlarmNonWarning, MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { MeteoAlarmCapAlert, MeteoAlarmCapInfo } from '../../src/types/meteoalarm.js';
import { logger } from '../../src/utils/logger.js';

const NOW = new Date('2026-12-22T12:00:00Z');
const FUTURE = '2026-12-23T12:00:00Z';

function info(overrides: Partial<MeteoAlarmCapInfo> = {}): MeteoAlarmCapInfo {
  return {
    language: 'en',
    event: 'Orange wind warning',
    severity: 'Severe',
    expires: FUTURE,
    headline: 'Sentinel headline',
    area: [{ areaDesc: 'Bavaria' }],
    ...overrides
  };
}

/** An entry in the live shape with every field present but `identifier`. */
function unnamed(overrides: Partial<MeteoAlarmCapAlert> = {}): MeteoAlarmCapAlert {
  return {
    sender: 'https://www.dwd.de/',
    sent: '2026-12-22T09:00:00+01:00',
    status: 'Actual',
    msgType: 'Alert',
    scope: 'Public',
    info: [info()],
    ...overrides
  };
}

function named(identifier: string, overrides: Partial<MeteoAlarmCapAlert> = {}): MeteoAlarmCapAlert {
  return { ...unnamed(overrides), identifier };
}

function without(key: keyof MeteoAlarmCapAlert): MeteoAlarmCapAlert {
  const entry = unnamed();
  delete entry[key];
  return entry;
}

function serveEntries(...warnings: unknown[]): void {
  mockGet.mockResolvedValue({ data: { warnings }, status: 200 });
}

function serve(...alerts: MeteoAlarmCapAlert[]): void {
  serveEntries(...alerts.map((alert, i) => ({ alert, uuid: `u-${i}` })));
}

beforeEach(() => {
  mockGet.mockReset();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('MeteoAlarm entries with a warning and no identifier', () => {
  it.each<[string, MeteoAlarmCapAlert[], number]>([
    ['no identifier', [unnamed()], 1],
    ['an empty identifier', [unnamed({ identifier: '' })], 1],
    ['an identifier of spaces', [unnamed({ identifier: '   ' })], 1],
    ['an identifier of a tab', [unnamed({ identifier: '\t' })], 1],
    ['no status', [without('status')], 1],
    ['no msgType', [without('msgType')], 1],
    ['an Update', [unnamed({ msgType: 'Update' })], 1],
    ['an expired green entry (no expiry or colour test)', [
      unnamed({
        info: [info({
          expires: '2026-12-21T00:00:00Z',
          parameter: [{ valueName: 'awareness_level', value: '1; green; Minor' }]
        })]
      })
    ], 1],
    ['two equal entries', [unnamed(), unnamed()], 2]
  ])('counts %s, and does not list it', async (_label, alerts, count) => {
    serve(...alerts);
    const result = await new MeteoAlarmService().getWarnings('de');
    expect(result).toHaveLength(0);
    expect(result.unreadableCount).toBe(count);
  });

  it('counts it beside a real warning, which is still listed', async () => {
    serve(unnamed(), named('A'));
    const result = await new MeteoAlarmService().getWarnings('de');
    expect(result.map(w => w.identifier)).toEqual(['A']);
    expect(result.unreadableCount).toBe(1);
  });

  it('keeps the count when copies of a real warning are merged', async () => {
    serve(named('A'), unnamed(), named('A', { info: [info({ area: [{ areaDesc: 'Saxony' }] })] }));
    const result = await new MeteoAlarmService().getWarnings('de');
    expect(result.map(w => w.areaDesc)).toEqual([['Bavaria', 'Saxony']]);
    expect(result.unreadableCount).toBe(1);
  });

  it.each<[string, MeteoAlarmCapAlert]>([
    ['no info', without('info')],
    ['an empty info', unnamed({ info: [] })],
    ['a Cancel', unnamed({ msgType: 'Cancel' })],
    ['a Test', unnamed({ status: 'Test' })],
    ['an Exercise', unnamed({ status: 'Exercise' })]
  ])('does not count %s: the answer is a plain empty array', async (_label, alert) => {
    serve(alert);
    const result = await new MeteoAlarmService().getWarnings('de');
    expect(result).toEqual([]);
    expect(result).not.toHaveProperty('unreadableCount');
  });

  it('does not count an entry with no alert', async () => {
    serveEntries({ uuid: 'u-0' });
    const result = await new MeteoAlarmService().getWarnings('de');
    expect(result).toEqual([]);
    expect(result).not.toHaveProperty('unreadableCount');
  });

  it('a feed of readable warnings has no count', async () => {
    serve(named('A'));
    const result = await new MeteoAlarmService().getWarnings('de');
    expect(result).toHaveLength(1);
    expect(result).not.toHaveProperty('unreadableCount');
  });

  it('an identifier of the wrong type still fails the feed', async () => {
    serveEntries({ alert: { ...unnamed(), identifier: 7 }, uuid: 'u-0' });
    await expect(new MeteoAlarmService().getWarnings('de')).rejects.toThrow('unexpected shape');
  });
});

describe('MeteoAlarm entries whose info has no content', () => {
  const OLD = named('OLD');
  const names = { references: `${OLD.sender},OLD,${OLD.sent}` };

  it.each<[string, MeteoAlarmCapInfo[]]>([
    ['a language only', [{ language: 'en' }]],
    ['nothing at all', [{}]],
    ['blank texts', [{ language: 'en', event: ' ', headline: '', severity: '' }]],
    ['an area with nothing in it', [{ language: 'en', area: [{}] }]],
    ['an area of empty parts', [{ language: 'en', area: [{ areaDesc: '', geocode: [], polygon: [] }] }]]
  ])('an Update with %s leaves the old warning and is counted', async (_label, blocks) => {
    serve(OLD, named('NEW', { msgType: 'Update', ...names, info: blocks }));
    const result = await new MeteoAlarmService().getWarnings('de');
    expect(result.map(w => w.identifier)).toEqual(['OLD']);
    expect(result.unreadableCount).toBe(1);
  });

  it('a Cancel with a language only ends the old warning and is not counted', async () => {
    serve(OLD, named('NEW', { msgType: 'Cancel', ...names, info: [{ language: 'en' }] }));
    const result = await new MeteoAlarmService().getWarnings('de');
    expect(result).toEqual([]);
    expect(result).not.toHaveProperty('unreadableCount');
  });

  it('a Test with a language only is not counted', async () => {
    serve(named('NEW', { status: 'Test', info: [{ language: 'en' }] }));
    const result = await new MeteoAlarmService().getWarnings('de');
    expect(result).toEqual([]);
    expect(result).not.toHaveProperty('unreadableCount');
  });

  it('a language and a green level is a record that holds no warning, and is not counted', async () => {
    serve(named('NEW', {
      info: [{ language: 'en', parameter: [{ valueName: 'awareness_level', value: '1; green; Minor' }] }]
    }));
    const result = await new MeteoAlarmService().getWarnings('de');
    expect(result.map(isMeteoAlarmNonWarning)).toEqual([true]);
    expect(result).not.toHaveProperty('unreadableCount');
  });

  it('only a geocode is content', async () => {
    serve(named('NEW', { info: [{ language: 'en', area: [{ geocode: [{ valueName: 'EMMA_ID', value: 'DE1' }] }] }] }));
    const result = await new MeteoAlarmService().getWarnings('de');
    expect(result.map(w => w.identifier)).toEqual(['NEW']);
    expect(result).not.toHaveProperty('unreadableCount');
  });
});

describe('the count on the cached path', () => {
  it('a second call has the count from one request, also after a real warning expired', async () => {
    serve(unnamed(), named('A', { info: [info({ expires: '2026-12-22T12:02:00Z' })] }));
    const service = new MeteoAlarmService();

    const first = await service.getWarnings('de');
    expect(first.map(w => w.identifier)).toEqual(['A']);
    expect(first.unreadableCount).toBe(1);

    vi.setSystemTime(new Date(NOW.getTime() + 3 * 60_000));
    const second = await service.getWarnings('de');
    expect(second).toHaveLength(0);
    expect(second.unreadableCount).toBe(1);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('two different warnings with the same blank identifier are both counted, and neither is listed', async () => {
    const blank = (event: string): MeteoAlarmCapAlert => unnamed({ identifier: '  ', info: [info({ event })] });
    serve(blank('Wind'), blank('Flood'));
    const service = new MeteoAlarmService();
    for (let i = 0; i < 2; i++) {
      const result = await service.getWarnings('de');
      expect(result).toHaveLength(0);
      expect(result.unreadableCount).toBe(2);
    }
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('an identifier with spaces around it is used as published', async () => {
    serve(named(' A '));
    const result = await new MeteoAlarmService().getWarnings('de');
    expect(result.map(w => w.identifier)).toEqual([' A ']);
    expect(result).not.toHaveProperty('unreadableCount');
  });

  it('the count of one country is not given for another', async () => {
    const service = new MeteoAlarmService();
    serve(unnamed());
    expect((await service.getWarnings('de')).unreadableCount).toBe(1);
    serve(named('A'));
    expect(await service.getWarnings('fr')).not.toHaveProperty('unreadableCount');
    expect((await service.getWarnings('de')).unreadableCount).toBe(1);
  });
});

describe('the log', () => {
  it('warns once per fetch with the country and the count, and no feed text', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    serve(unnamed(), unnamed());
    const service = new MeteoAlarmService();
    await service.getWarnings('de');
    await service.getWarnings('de');

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][1]).toEqual({ country: 'de', count: 2, securityEvent: true });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('Sentinel');
  });

  it('is silent when nothing is counted', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    serve(named('A'), unnamed({ status: 'Test' }));
    await new MeteoAlarmService().getWarnings('de');
    expect(warn).not.toHaveBeenCalled();
  });
});
