/**
 * A CSV file of CHMI's daily values that was cut inside a row, in an answer whose length is consistent, so that the
 * transport sees nothing wrong. CHMI ends every row, the last one too, with a line end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const mockGet = vi.fn();
  return { mockGet, mockCreate: vi.fn((config: unknown) => ({ config, get: (...args: unknown[]): unknown => mockGet(...args) })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import { ChmiDailyService } from '../../src/services/chmiDaily.js';
import { CHMI_DAILY_CSV_UNUSABLE_MESSAGE, chmiCsvParser } from '../../src/utils/chmiDaily.js';
import { logger } from '../../src/utils/logger.js';
import { LIBUS, libusCsv } from '../helpers/chmiDailyFixture.js';

const ELEMENTS = ['TMA', 'TMI', 'SRA'] as const;

describe('a cut CSV file of CHMI', () => {
  it.each(ELEMENTS)('%s: the recorded file ends with a line end and is read', (element) => {
    expect(libusCsv(element).endsWith(',\n')).toBe(true);
    expect(chmiCsvParser(LIBUS, element)(libusCsv(element)).lastDay).toBeDefined();
    expect(chmiCsvParser(LIBUS, element)(libusCsv(element).replaceAll('\n', '\r\n')).lastDay).toBeDefined();
  });

  it.each(ELEMENTS)('%s: refused at every cut inside one of the last two rows', (element) => {
    const body = libusCsv(element);
    const lastRows = body.lastIndexOf('\n', body.lastIndexOf('\n', body.length - 2) - 1) + 1;
    const cuts = Array.from({ length: body.length - 1 - lastRows }, (_, i) => body.slice(0, lastRows + 1 + i));
    const inside = cuts.filter((cut) => !cut.endsWith('\n'));
    expect(inside.length).toBeGreaterThan(90);
    for (const cut of inside) expect(() => chmiCsvParser(LIBUS, element)(cut)).toThrow(CHMI_DAILY_CSV_UNUSABLE_MESSAGE);
  });

  describe('in the service', () => {
    beforeEach(() => {
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      mockGet.mockReset();
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('is a failure and is never kept: the next call asks again', async () => {
      const service = new ChmiDailyService();
      mockGet.mockResolvedValueOnce({ status: 200, data: libusCsv('TMA').slice(0, -10) });
      await expect(service.getHistory(LIBUS, 'TMA')).rejects.toThrow(CHMI_DAILY_CSV_UNUSABLE_MESSAGE);
      mockGet.mockResolvedValue({ status: 200, data: libusCsv('TMA') });
      expect((await service.getHistory(LIBUS, 'TMA')).lastDay).toBeDefined();
      await service.getHistory(LIBUS, 'TMA');
      expect(mockGet).toHaveBeenCalledTimes(2);
    });
  });
});
