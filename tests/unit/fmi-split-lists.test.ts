/**
 * FMI answers with CDATA inside one of the two numeric lists. The XML parser trims the pieces of a value before it
 * joins them, so `3 <![CDATA[8.0]]>` reads `38.0` (G345). In the middle of a list the join takes the space behind the
 * piece too, and the lengths of the two lists already differ. At the end of a list, or round a whole one, they agree.
 * The recorded answers have no CDATA; every changed body here is made.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { FmiDailyService } from '../../src/services/fmiDaily.js';
import { FmiObservationsService } from '../../src/services/fmiObservations.js';
import { parseFmiCoverage, type FmiCoverageSpec } from '../../src/utils/fmiCoverage.js';
import { FMI_DAILY_LIST_UNUSABLE_MESSAGE, FMI_DAILY_UNUSABLE_MESSAGE } from '../../src/utils/fmiDaily.js';
import { FMI_UNUSABLE_MESSAGE, parseFmiReadings } from '../../src/utils/fmiObservations.js';
import { logger } from '../../src/utils/logger.js';
import { DAILY_FIELDS, fmiAnswerOf, helsinkiJune1995, nationalDay } from '../helpers/fmiDailyFixture.js';

const current = (): string => readFileSync(new URL('../fixtures/fmi-observations/enontekio.xml', import.meta.url), 'utf8');

const SPEC: FmiCoverageSpec<(typeof DAILY_FIELDS)[number]> = {
  fields: DAILY_FIELDS, maxRows: 10, maxBytes: 100_000, message: 'fixed text', isTimeText: (text) => /^\d+$/.test(text)
};
const A = '60.17325 24.94703';
/** One row whose last value, the height, is `height`, with `time` as its time. */
const answer = (height: string, time = '86400'): string =>
  fmiAnswerOf({ points: [{ id: '1', at: A }], rows: [{ at: A, time, values: ['3.5', '1.0', '0.5', height] }] });

/** Breaks the last number of a list behind its first digit, with a space and the rest in CDATA. */
function split(body: string, list: 'positions' | 'doubleOrNilReasonTupleList'): string {
  const changed = body.replace(new RegExp(`(\\d)([\\d.]+)(\\s*</[a-z]+:${list}>)`), '$1 <![CDATA[$2]]>$3');
  expect(changed).not.toBe(body);
  return changed;
}

describe('CDATA in a numeric list of an FMI answer', () => {
  it('reads the same answer without it', () => {
    expect(parseFmiCoverage(answer('9.0'), SPEC).rows[0].values).toEqual({ tmax: 3.5, tmin: 1, rrday: 0.5, elevation: 9 });
  });

  it.each([
    ['CDATA behind a space: 3 and 8.0 would read 38.0', '3 <![CDATA[8.0]]>'],
    ['CDATA with a space at its end', '<![CDATA[3 ]]>8.0'],
    ['CDATA round one whole number', '<![CDATA[3.0]]>'],
    ['CDATA behind a comment', '3 <!-- c --><![CDATA[8.0]]>']
  ])('refuses the values with %s', (_name, height) => {
    expect(() => parseFmiCoverage(answer(height), SPEC)).toThrow('fixed text');
  });

  it('refuses the positions with it: 864 and 00 would read 86400', () => {
    expect(() => parseFmiCoverage(answer('9.0', '864 <![CDATA[00]]>'), SPEC)).toThrow('fixed text');
  });

  it.each(['positions', 'doubleOrNilReasonTupleList'])('refuses a whole list in CDATA: %s', (list) => {
    const whole = answer('9.0').replace(new RegExp(`(:${list}>)([^<]+)(</)`), '$1<![CDATA[$2]]>$3');
    expect(whole).toContain('CDATA');
    expect(() => parseFmiCoverage(whole, SPEC)).toThrow('fixed text');
  });

  it('sees it in a list whose tag has another prefix or an attribute', () => {
    const body = answer('3 <![CDATA[8.0]]>');
    for (const tag of ['doubleOrNilReasonTupleList', 'x:doubleOrNilReasonTupleList']) {
      const other = body.replace('<gml:doubleOrNilReasonTupleList>', `<${tag} a="1>0">`).replace('</gml:doubleOrNilReasonTupleList>', `</${tag}>`);
      expect(() => parseFmiCoverage(other, SPEC)).toThrow('fixed text');
    }
  });

  it('reads a list with a comment in it as before: the parser joins nothing there', () => {
    expect(parseFmiCoverage(answer('9.0<!-- c -->'), SPEC).rows[0].values.elevation).toBe(9);
    expect(() => parseFmiCoverage(answer('3 <!-- c -->8.0'), SPEC)).toThrow('fixed text');
  });

  it('lets CDATA through in the name of a station, where nothing is joined by order', () => {
    const body = answer('9.0').replace('Station 1', '<![CDATA[Station 1]]>');
    expect(body).toContain('CDATA');
    expect(parseFmiCoverage(body, SPEC).rows[0]).toMatchObject({ name: 'Station 1', values: { tmax: 3.5 } });
  });
});

describe('the three readers', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-27T02:06:00Z') });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    mockGet.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('the recorded current answer is read', () => {
    expect(parseFmiReadings(current()).length).toBeGreaterThan(0);
  });

  const JUNE = ['100968', '100971', '100976', '101004'];
  describe.each(['positions', 'doubleOrNilReasonTupleList'] as const)('CDATA in %s', (list) => {
    it.each<[string, () => string, () => () => Promise<unknown>, string]>([
      ['the current readings', current, () => {
        const service = new FmiObservationsService();
        return () => service.getReadingsNear(69.0467, 20.7912);
      }, FMI_UNUSABLE_MESSAGE],
      ['the daily values', helsinkiJune1995, () => {
        const service = new FmiDailyService();
        return () => service.getDays(JUNE, '1995-06-01', '1995-06-10');
      }, FMI_DAILY_UNUSABLE_MESSAGE],
      ['the daily station list', nationalDay, () => {
        const service = new FmiDailyService();
        return () => service.getStations('2026-12-26');
      }, FMI_DAILY_LIST_UNUSABLE_MESSAGE]
    ])('%s: a failure, and never kept', async (_name, body, make, message) => {
      const ask = make();
      mockGet.mockResolvedValueOnce({ status: 200, data: split(body(), list) });
      await expect(ask()).rejects.toThrow(message);
      mockGet.mockResolvedValue({ status: 200, data: body() });
      await expect(ask()).resolves.toBeDefined();
      expect(mockGet).toHaveBeenCalledTimes(2);
    });
  });
});
