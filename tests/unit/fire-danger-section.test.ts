/**
 * The EFFIS fire danger section (`src/handlers/fireDangerSection.ts`): the box gate, the three
 * local dates, the per-day results, and the failure posture (never rejects; one warn unless the
 * service logged a failed day). A plain fake stands in for `EffisService`; no axios.
 */

import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { buildFireDangerSection, type FireDangerSource } from '../../src/handlers/fireDangerSection.js';
import type { EffisParsed } from '../../src/utils/effisFireDanger.js';
import { markLogged } from '../../src/utils/loggedFailure.js';
import { logger } from '../../src/utils/logger.js';

// Seville. 23:30 UTC on 12 Dec is 00:30 on 13 Dec in Madrid, so the local day differs from the UTC day.
const SEVILLE = { latitude: 37.39, longitude: -5.98 };
const NOW = Date.parse('2026-12-12T23:30:00Z');

type Outcome = EffisParsed | Error;

function fake(outcomes: Outcome[]): { service: FireDangerSource; dates: string[]; calls: unknown[][] } {
  const dates: string[] = [];
  const calls: unknown[][] = [];
  const service: FireDangerSource = {
    getFireDanger: async (lat: number, lon: number, date: string): Promise<EffisParsed> => {
      calls.push([lat, lon, date]);
      const i = dates.length;
      dates.push(date);
      const o = outcomes[i] as Outcome;
      if (o instanceof Error) {
        throw o;
      }
      return o;
    },
  };
  return { service, dates, calls };
}

const value = (fwi: number): EffisParsed => ({ state: 'value', fwi });
const masked: EffisParsed = { state: 'masked' };
const absent: EffisParsed = { state: 'absent' };

describe('buildFireDangerSection', () => {
  let warn: MockInstance;

  beforeEach(() => {
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const run = (service: FireDangerSource): Promise<string> =>
    buildFireDangerSection(service, SEVILLE.latitude, SEVILLE.longitude, NOW);

  it('renders three values in date order, with no surrounding newline', async () => {
    const { service } = fake([value(4.8), value(5.7), value(12)]);
    const text = await run(service);
    expect(text.startsWith('## Fire Danger Forecast (EFFIS)')).toBe(true);
    expect(text.endsWith('\n')).toBe(false);
    expect(text).toContain('- **Sun Dec 13:** Low (FWI 4.8)');
    expect(text).toContain('- **Mon Dec 14:** Low (FWI 5.7)');
    expect(text).toContain('- **Tue Dec 15:** Moderate (FWI 12.0)');
    expect(warn).not.toHaveBeenCalled();
  });

  it('asks for the point-local dates, not the UTC dates', async () => {
    const { service, dates, calls } = fake([value(1), value(1), value(1)]);
    await run(service);
    expect(dates).toEqual(['2026-12-13', '2026-12-14', '2026-12-15']);
    expect(calls).toHaveLength(3);
  });

  it('keeps each result with its own date when answers settle in reverse order', async () => {
    const service: FireDangerSource = {
      getFireDanger: (_lat, _lon, date): Promise<EffisParsed> => {
        const fwi = date.endsWith('13') ? 1 : date.endsWith('14') ? 5.7 : 12;
        const delay = date.endsWith('13') ? 30 : date.endsWith('14') ? 15 : 0;
        return new Promise((resolve) => setTimeout(() => resolve(value(fwi)), delay));
      },
    };
    const text = await run(service);
    const i13 = text.indexOf('Dec 13');
    const i14 = text.indexOf('Dec 14');
    const i15 = text.indexOf('Dec 15');
    expect(i13).toBeGreaterThan(-1);
    expect(i13).toBeLessThan(i14);
    expect(i14).toBeLessThan(i15);
    expect(text).toContain('- **Sun Dec 13:** Low (FWI 1.0)');
    expect(text).toContain('- **Tue Dec 15:** Moderate (FWI 12.0)');
  });

  it('shows value, failed and absent days, each failed or absent one as not available', async () => {
    const { service } = fake([value(4.8), new Error('x'), absent]);
    const text = await run(service);
    expect(text).toContain('- **Sun Dec 13:** Low (FWI 4.8)');
    expect(text).toContain('- **Mon Dec 14:** not available');
    expect(text).toContain('- **Tue Dec 15:** not available');
  });

  it('shows a masked day as not available beside a value', async () => {
    const { service } = fake([value(4.8), masked, masked]);
    const text = await run(service);
    expect(text).toContain('- **Mon Dec 14:** not available');
    expect(warn).not.toHaveBeenCalled();
  });

  it('gives the masked form when every day is masked, with no warn', async () => {
    const { service } = fake([masked, masked, masked]);
    const text = await run(service);
    expect(text).toContain('EFFIS publishes no fire danger value for this grid cell for today or the next two days.');
    expect(warn).not.toHaveBeenCalled();
  });

  it('gives no section for masked with one unmarked failure, and one warn', async () => {
    const { service } = fake([masked, masked, new Error('boom')]);
    expect(await run(service)).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toMatchObject({ service: 'EFFIS', reason: 'section' });
  });

  it('gives no section and exactly one no_forecast warn when all three are absent', async () => {
    const { service } = fake([absent, absent, absent]);
    expect(await run(service)).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toEqual({ service: 'EFFIS', reason: 'no_forecast' });
  });

  it('gives no section and no section warn when every failure was already logged', async () => {
    const errors = [new Error('a'), new Error('b'), new Error('c')];
    errors.forEach((e) => markLogged(e));
    const { service } = fake(errors);
    expect(await run(service)).toBe('');
    expect(warn).not.toHaveBeenCalled();
  });

  it('gives no section and one warn when all failures are unmarked', async () => {
    const { service } = fake([new Error('a'), new Error('b'), new Error('c')]);
    expect(await run(service)).toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toMatchObject({ service: 'EFFIS', reason: 'section', errorClass: 'Error' });
  });

  it('does not reject when the service method throws synchronously', async () => {
    const service: FireDangerSource = {
      getFireDanger: (): Promise<EffisParsed> => {
        throw new TypeError('sync');
      },
    };
    await expect(run(service)).resolves.toBe('');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[1]).toMatchObject({ errorClass: 'TypeError' });
  });

  it.each([
    ['Sydney', -33.87, 151.21],
    ['Seattle', 47.6, -122.33],
    ['latitude 72.01', 72.01, 10],
  ])('makes no request and no log outside the box: %s', async (_name, lat, lon) => {
    const { service, calls } = fake([]);
    expect(await buildFireDangerSection(service, lat, lon, NOW)).toBe('');
    expect(calls).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('carries no coordinate, date or error text in any log argument', async () => {
    const { service } = fake([
      new Error('SENTINEL-37.39 2026-12-13'),
      new Error('SENTINEL-37.39 2026-12-13'),
      new Error('SENTINEL-37.39 2026-12-13'),
    ]);
    await run(service);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain('SENTINEL');
    expect(logged).not.toContain('37.39');
    expect(logged).not.toContain('5.98');
    expect(logged).not.toContain('2026-12');
  });
});
