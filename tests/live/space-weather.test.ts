import { describe, it, expect } from 'vitest';
import axios from 'axios';
import {
  isDirectAxiosTransportFailure,
  isSwpcTransportFailure
} from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';
import { SwpcService } from '../../src/services/swpc.js';
import { OVATION_MAX_CELLS, OVATION_NO_VALUE } from '../../src/utils/spaceWeather.js';
import { SWPC_ALERTS_MAX_MESSAGE_CHARS, parseSwpcAlerts } from '../../src/utils/swpcAlerts.js';

/**
 * Live NOAA SWPC files (never in `npm test`). Read with `--reporter=verbose --silent=false`
 * (G175) and require the POSITIVE CONTROL lines. Reports skipped (note = the reason) only on `isSwpcTransportFailure` (the
 * service) or `isDirectAxiosTransportFailure` (the raw-body probe), both in
 * `tests/helpers/liveServiceTransport.ts`; rethrows everything else (G9).
 */

describe('Live NOAA SWPC', () => {
  const swpc = new SwpcService();

  it('parses the aurora grid: 65,160 cells and a positive maximum', async (ctx) => {
    let grid;
    try {
      grid = await swpc.getAuroraGrid();
    } catch (err) {
      if (!isSwpcTransportFailure(err)) throw err;
      skipUnverified(ctx, `SWPC aurora grid: transport failure (${(err as Error).message})`);
    }
    let present = 0;
    let max = 0;
    for (const value of grid.cells) {
      if (value !== OVATION_NO_VALUE) {
        present += 1;
        if (value > max) max = value;
      }
    }
    expect(present).toBe(OVATION_MAX_CELLS);
    // Positive control (G47): an all-zero grid is a dead feed, not a quiet sun.
    expect(max).toBeGreaterThan(0);
    console.log(`Live SWPC aurora POSITIVE CONTROL: ${present} cells, max ${max}%, forecast ${new Date(grid.forecastTimeMs).toISOString()}`);
  });

  it('parses the Kp file: at least one predicted row', async (ctx) => {
    let rows;
    try {
      rows = await swpc.getKpRows();
    } catch (err) {
      if (!isSwpcTransportFailure(err)) throw err;
      skipUnverified(ctx, `SWPC Kp: transport failure (${(err as Error).message})`);
    }
    const predicted = rows.filter((r) => r.kind === 'predicted');
    expect(predicted.length).toBeGreaterThan(0);
    const withScale = predicted.filter((r) => r.noaaScale !== undefined).length;
    console.log(`Live SWPC Kp POSITIVE CONTROL: ${rows.length} rows, ${predicted.length} predicted, ${withScale} predicted rows carry a noaa_scale`);
  });

  it('parses the scales file: an observed entry and at least two forecast dates', async (ctx) => {
    let scales;
    try {
      scales = await swpc.getScales();
    } catch (err) {
      if (!isSwpcTransportFailure(err)) throw err;
      skipUnverified(ctx, `SWPC scales: transport failure (${(err as Error).message})`);
    }
    expect(scales.observed).toBeDefined();
    expect(scales.forecastByDate.size).toBeGreaterThanOrEqual(2);
    console.log(`Live SWPC scales POSITIVE CONTROL: observed ${scales.observed?.dateStamp} ${scales.observed?.timeStamp}, forecast dates ${[...scales.forecastByDate.keys()].join(', ')}`);
  });

  it('parses the alerts log: every message classified or named', async (ctx) => {
    // The two legs are independent (D3): the raw body is checked against its own row count and never
    // reads the service's answer. Each asserts when it answered; the test skips at the end naming the
    // legs it could not verify.
    const unverified: string[] = [];
    let log;
    try {
      log = await swpc.getAlerts();
    } catch (err) {
      if (!isSwpcTransportFailure(err)) throw err;
      unverified.push(`SWPC alerts (service): transport failure (${(err as Error).message})`);
    }
    if (log !== undefined) {
      // Positive control (G47): at least one usable message, issued within the 30-day log window.
      expect(log.messages.length).toBeGreaterThan(0);
      expect(Number.isFinite(log.newestIssueMs)).toBe(true);
      expect(Date.now() - log.newestIssueMs).toBeLessThan(30 * 24 * 60 * 60 * 1000);
    }
    // Completeness (G9): the same raw body, parsed here, must account for every row.
    // The log can hold one message several times, and a repeat is read once, so the repeats are
    // counted here from the raw body: the same text under the same product. A text over the length
    // limit is never read, so never a repeat.
    let bytes = 'n/a';
    let repeats: number | undefined;
    let raw: unknown;
    try {
      const res = await axios.get<ArrayBuffer>('https://services.swpc.noaa.gov/products/alerts.json', {
        responseType: 'arraybuffer',
        timeout: 30_000,
        maxRedirects: 0
      });
      bytes = `${res.data.byteLength} B`;
      raw = JSON.parse(new TextDecoder().decode(res.data));
    } catch (err) {
      if (!isDirectAxiosTransportFailure(err)) throw err;
      const e = err as { response?: { status?: number }; code?: string };
      unverified.push(`SWPC alerts (raw body count check): transport failure (${e.response?.status ?? e.code ?? 'no code'})`);
    }
    if (raw !== undefined) {
      expect(Array.isArray(raw)).toBe(true);
      const rows = (raw as unknown[]).length;
      const texts = (raw as unknown[])
        .map((e) => (typeof e === 'object' && e !== null ? (e as Record<string, unknown>) : {}))
        .filter((e) => typeof e['message'] === 'string' && e['message'].length <= SWPC_ALERTS_MAX_MESSAGE_CHARS)
        .map((e) => JSON.stringify([e['product_id'], e['message']]));
      repeats = texts.length - new Set(texts).size;
      const same = parseSwpcAlerts(raw);
      expect(same.messages.length + same.ignored + same.unreadable.length).toBe(rows - repeats);
      expect(same.messages.length).toBeGreaterThan(0);
    }
    if (log !== undefined) {
      console.log(
        `Live SWPC alerts POSITIVE CONTROL: ${bytes}, ${log.messages.length} messages, ${log.ignored} ignored, ${log.unreadable.length} unreadable, ${repeats ?? 'n/a'} repeats, newest ${new Date(log.newestIssueMs).toISOString()}`
      );
    }
    if (unverified.length > 0) skipUnverified(ctx, unverified.join('; '));
  });
});
