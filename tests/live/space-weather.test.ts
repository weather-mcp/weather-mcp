import { describe, it, expect } from 'vitest';
import { SwpcService } from '../../src/services/swpc.js';
import { OVATION_MAX_CELLS, OVATION_NO_VALUE } from '../../src/utils/spaceWeather.js';
import { parseSwpcAlerts } from '../../src/utils/swpcAlerts.js';

/**
 * Live NOAA SWPC files (never in `npm test`). Read with `--reporter=verbose --silent=false`
 * (G175) and require the POSITIVE CONTROL lines. Skips only on the service's own fixed
 * transport strings; rethrows everything else (G9).
 */
const TRANSPORT = new Set([
  'SWPC aurora grid request timed out',
  'SWPC Kp index request timed out',
  'SWPC space weather scales request timed out',
  'SWPC watches and warnings request timed out',
  'Unable to connect to SWPC',
  'SWPC rate limit reached',
  'SWPC aurora grid unavailable (server error)',
  'SWPC Kp index unavailable (server error)',
  'SWPC space weather scales unavailable (server error)',
  'SWPC watches and warnings unavailable (server error)'
]);

function isTransport(err: unknown): boolean {
  return err instanceof Error && TRANSPORT.has(err.message);
}

describe('Live NOAA SWPC', () => {
  const swpc = new SwpcService();

  it('parses the aurora grid: 65,160 cells and a positive maximum', async () => {
    let grid;
    try {
      grid = await swpc.getAuroraGrid();
    } catch (err) {
      if (!isTransport(err)) throw err;
      console.warn(`Live SWPC aurora grid: transport failure, skipped (${(err as Error).message})`);
      return;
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

  it('parses the Kp file: at least one predicted row', async () => {
    let rows;
    try {
      rows = await swpc.getKpRows();
    } catch (err) {
      if (!isTransport(err)) throw err;
      console.warn(`Live SWPC Kp: transport failure, skipped (${(err as Error).message})`);
      return;
    }
    const predicted = rows.filter((r) => r.kind === 'predicted');
    expect(predicted.length).toBeGreaterThan(0);
    const withScale = predicted.filter((r) => r.noaaScale !== undefined).length;
    console.log(`Live SWPC Kp POSITIVE CONTROL: ${rows.length} rows, ${predicted.length} predicted, ${withScale} predicted rows carry a noaa_scale`);
  });

  it('parses the scales file: an observed entry and at least two forecast dates', async () => {
    let scales;
    try {
      scales = await swpc.getScales();
    } catch (err) {
      if (!isTransport(err)) throw err;
      console.warn(`Live SWPC scales: transport failure, skipped (${(err as Error).message})`);
      return;
    }
    expect(scales.observed).toBeDefined();
    expect(scales.forecastByDate.size).toBeGreaterThanOrEqual(2);
    console.log(`Live SWPC scales POSITIVE CONTROL: observed ${scales.observed?.dateStamp} ${scales.observed?.timeStamp}, forecast dates ${[...scales.forecastByDate.keys()].join(', ')}`);
  });

  it('parses the alerts log: every message classified or named', async () => {
    let log;
    try {
      log = await swpc.getAlerts();
    } catch (err) {
      if (!isTransport(err)) throw err;
      console.warn(`Live SWPC alerts: transport failure, skipped (${(err as Error).message})`);
      return;
    }
    // Positive control (G47): at least one usable message, issued within the 30-day log window.
    expect(log.messages.length).toBeGreaterThan(0);
    expect(Number.isFinite(log.newestIssueMs)).toBe(true);
    expect(Date.now() - log.newestIssueMs).toBeLessThan(30 * 24 * 60 * 60 * 1000);
    // Completeness (G9): the same raw body, parsed here, must account for every row.
    let bytes = 'n/a';
    try {
      const res = await fetch('https://services.swpc.noaa.gov/products/alerts.json');
      const buf = await res.arrayBuffer();
      bytes = `${buf.byteLength} B`;
      const raw: unknown = JSON.parse(new TextDecoder().decode(buf));
      expect(Array.isArray(raw)).toBe(true);
      const rows = (raw as unknown[]).length;
      const same = parseSwpcAlerts(raw);
      expect(same.messages.length + same.ignored + same.unreadable.length).toBe(rows);
      expect(same.messages.length).toBeGreaterThan(0);
    } catch (err) {
      if (!isTransport(err)) throw err;
      console.warn(`Live SWPC alerts: raw body unavailable for the count check (${(err as Error).message})`);
    }
    console.log(
      `Live SWPC alerts POSITIVE CONTROL: ${bytes}, ${log.messages.length} messages, ${log.ignored} ignored, ${log.unreadable.length} unreadable, newest ${new Date(log.newestIssueMs).toISOString()}`
    );
  });
});
