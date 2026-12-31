/**
 * NOAA SWPC message log (`/products/alerts.json`): parse, in effect at `nowMs`, section copy.
 *
 * The fixture is byte-for-byte the design-time capture
 * `.devdocs/reports/row-185-swpc-probe-2026-12-04/alerts.json` (30,796 B, 51 messages, taken
 * 2026-12-05 00:18Z; G206). Codes in it: WARK04 14, WARK05 3, WATA20 7, ALTEF3 17, ALTK05 4,
 * ALTK04 3, ALTTP2 2, ALTTP4 1 — none outside WAT/WAR/ALT/SUM, so `ignored` is 0 (derived from
 * the fixture below, not typed). Every clock is fixed (G67). Shapes the capture lacks (a
 * cancellation, a year-end watch, unreadable records) are synthetic and built with `entry()`.
 *
 * `swpc-alerts-20261220-repeats.json` holds five entries verbatim from the live log of
 * 2026-12-24T04:37Z: `WARK04` 5468, 5467 (a cancellation of 5466) and 5466 three times, with the
 * same `message` and three `issue_datetime` values.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { SwpcShapeError } from '../../src/utils/spaceWeather.js';
import {
  SWPC_ALERTS_MAX_MESSAGES,
  SWPC_ALERTS_MAX_MESSAGE_CHARS,
  parseSwpcAlerts,
  parseSwpcTime,
  swpcInEffect,
  formatWatchesSection,
  type SwpcAlertLog,
  type SwpcInEffect
} from '../../src/utils/swpcAlerts.js';
import type { SwpcAlertEntry } from '../../src/types/swpc.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE_TEXT = readFileSync(join(here, '../fixtures/swpc-alerts-20261205.json'), 'utf8');
const fixture = (): unknown => JSON.parse(FIXTURE_TEXT);

const CAPTURE_NOW = Date.UTC(2026, 11, 5, 0, 18);
const HEADING = '## SWPC Watches and Warnings';

function exactly(text: string): RegExp {
  return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
}
const REFUSAL = exactly('SWPC watches and warnings is not usable');

function render(log: SwpcAlertLog, nowMs: number): string {
  return formatWatchesSection({ ok: true, value: swpcInEffect(log, nowMs) });
}

/** One log entry in the live layout: CRLF header, a blank line, LF body. */
function entry(code: string, serial: string | number, issue: string, body: string[], productId = 'TEST'): SwpcAlertEntry {
  return {
    product_id: productId,
    issue_datetime: '2026-12-04 00:00:00.000',
    message:
      `Space Weather Message Code: ${code}\r\nSerial Number: ${serial}\r\nIssue Time: ${issue}\r\n\r\n` +
      body.join('\n')
  };
}

function warning(code: string, serial: number, issue: string, from: string, to: string, headline = 'WARNING: Geomagnetic K-index of 4 expected'): SwpcAlertEntry {
  return entry(code, serial, issue, [headline, `Valid From: ${from}`, `Valid To: ${to}`, 'Warning Condition: Onset']);
}

function extension(code: string, serial: number, issue: string, extends_: number, from: string, until: string): SwpcAlertEntry {
  return entry(code, serial, issue, [
    'EXTENDED WARNING: Geomagnetic K-index of 4 expected',
    `Extension to Serial Number: ${extends_}`,
    `Valid From: ${from}`,
    `Now Valid Until: ${until}`,
    'Warning Condition: Persistence'
  ]);
}

function watch(code: string, serial: number, issue: string, dayLine: string): SwpcAlertEntry {
  return entry(code, serial, issue, [
    'WATCH: Geomagnetic Storm Category G1 Predicted',
    'Highest Storm Level Predicted by Day:',
    dayLine,
    'THIS SUPERSEDES ANY/ALL PRIOR WATCHES IN EFFECT'
  ]);
}

/** The two markers of a live cancellation (`WARK04` 5467, in swpc-alerts-20261220-repeats.json). */
function cancel(code: string, serial: number, issue: string, target: number, headline: string): SwpcAlertEntry {
  return entry(code, serial, issue, [headline, `Cancel Serial Number: ${target}`, 'Original Issue Time: 2026 Dec 04 0000 UTC']);
}

function alert(code: string, serial: number, issue: string, headline: string, threshold?: string): SwpcAlertEntry {
  return entry(code, serial, issue, [headline, ...(threshold === undefined ? [] : [`Threshold Reached: ${threshold}`])]);
}

/** An old, readable alert: makes a log usable without putting anything in effect. */
const OLD_ALERT = alert('ALTK04', 1, '2026 Nov 01 0000 UTC', 'ALERT: Geomagnetic K-index of 4', '2026 Nov 01 0000 UTC');

describe('parseSwpcAlerts — the captured log', () => {
  it('reads all 51 messages, none unreadable, and counts as ignored exactly the codes outside WAT/WAR/ALT/SUM', () => {
    const raw = fixture() as Array<{ message: string }>;
    const outside = raw.filter((e) => {
      const code = /^Space Weather Message Code: (\S+)/m.exec(e.message)?.[1] ?? '';
      return !['WAT', 'WAR', 'ALT', 'SUM'].includes(code.slice(0, 3));
    }).length;
    const log = parseSwpcAlerts(fixture());
    expect(raw).toHaveLength(51);
    expect(log.messages).toHaveLength(51);
    expect(log.unreadable).toEqual([]);
    expect(log.ignored).toBe(outside);
    expect(log.ignored).toBe(0);
    expect(log.newestIssueMs).toBe(Date.UTC(2026, 11, 4, 23, 13));
    const kinds = log.messages.reduce<Record<string, number>>((acc, m) => ({ ...acc, [m.kind]: (acc[m.kind] ?? 0) + 1 }), {});
    expect(kinds).toEqual({ warning: 17, watch: 7, alert: 27 });
  });

  it('reads the extended warning by line name', () => {
    const log = parseSwpcAlerts(fixture());
    expect(log.messages[0]).toEqual({
      kind: 'warning',
      code: 'WARK04',
      serial: 5461,
      issueMs: Date.UTC(2026, 11, 4, 23, 13),
      order: 0,
      headline: 'WARNING: Geomagnetic K-index of 4 expected',
      validFromMs: Date.UTC(2026, 11, 4, 4, 29),
      endMs: Date.UTC(2026, 11, 5, 12, 0),
      extendsSerial: 5460
    });
  });

  it('parses identically with every line ending LF and with every line ending CRLF (G87)', () => {
    const base = parseSwpcAlerts(fixture());
    const lf = JSON.parse(FIXTURE_TEXT.replace(/\\r\\n/g, '\\n')) as unknown;
    const crlf = JSON.parse(FIXTURE_TEXT.replace(/\\r\\n/g, '\\n').replace(/\\n/g, '\\r\\n')) as unknown;
    expect(JSON.stringify(lf)).not.toContain('\\r');
    expect(JSON.stringify(crlf)).not.toMatch(/(?<!\\r)\\n/);
    expect(parseSwpcAlerts(lf)).toEqual(base);
    expect(parseSwpcAlerts(crlf)).toEqual(base);
  });
});

describe('parseSwpcAlerts — refusals (G4, G8, G111, A1)', () => {
  it.each([
    ['an object', {}],
    ['the empty string', ''],
    ['null', null],
    ['a number', 42],
    ['an empty array', []],
    ['an array with no usable entry', [null, 'x', { message: 5 }, { product_id: 'K04W' }]]
  ])('refuses %s', (_label, body) => {
    expect(() => parseSwpcAlerts(body)).toThrow(SwpcShapeError);
    expect(() => parseSwpcAlerts(body)).toThrow(REFUSAL);
  });

  it(`parses ${SWPC_ALERTS_MAX_MESSAGES} messages and refuses ${SWPC_ALERTS_MAX_MESSAGES + 1} whole, never trimming`, () => {
    const many = (n: number): SwpcAlertEntry[] =>
      Array.from({ length: n }, (_, i) => alert('ALTK04', i + 1, '2026 Nov 01 0000 UTC', 'ALERT: Geomagnetic K-index of 4'));
    expect(SWPC_ALERTS_MAX_MESSAGES).toBe(600);
    expect(parseSwpcAlerts(many(600)).messages).toHaveLength(600);
    expect(() => parseSwpcAlerts(many(601))).toThrow(REFUSAL);
  });

  it(`reads a message of ${SWPC_ALERTS_MAX_MESSAGE_CHARS} characters and names a longer one as unreadable`, () => {
    const padTo = (e: SwpcAlertEntry, n: number): SwpcAlertEntry => ({
      ...e,
      message: `${e.message ?? ''}\n${'x'.repeat(n - (e.message ?? '').length - 1)}`
    });
    expect(SWPC_ALERTS_MAX_MESSAGE_CHARS).toBe(8192);
    const w = warning('WARK04', 7, '2026 Dec 04 0000 UTC', '2026 Dec 04 0000 UTC', '2026 Dec 04 1200 UTC');
    const ok = parseSwpcAlerts([padTo(w, SWPC_ALERTS_MAX_MESSAGE_CHARS)]);
    expect(ok.messages).toHaveLength(1);
    const long = parseSwpcAlerts([OLD_ALERT, padTo(w, SWPC_ALERTS_MAX_MESSAGE_CHARS + 1)]);
    expect(long.messages).toHaveLength(1);
    expect(long.unreadable).toEqual([{ productId: 'TEST', order: 1 }]);
  });
});

describe('parseSwpcTime (G162)', () => {
  const ORIGINAL_TZ = process.env.TZ;
  afterEach(() => {
    if (ORIGINAL_TZ === undefined) delete process.env.TZ;
    else process.env.TZ = ORIGINAL_TZ;
  });

  it('reads `2026 Dec 04 0429 UTC` by components', () => {
    expect(parseSwpcTime('2026 Dec 04 0429 UTC')).toBe(Date.UTC(2026, 11, 4, 4, 29));
    expect(parseSwpcTime('2026 Dec 4 0429 UTC')).toBe(Date.UTC(2026, 11, 4, 4, 29));
  });

  it.each(['2026 Feb 31 0000 UTC', '2026 Dec 04 2460 UTC', '2026 Dec 04 2360 UTC', '2026 Dek 04 0429 UTC', '2026 Dec 04 0429', '2026-12-04T04:29:00Z', ''])(
    'refuses %j',
    (text) => {
      expect(parseSwpcTime(text)).toBeUndefined();
    }
  );

  it('does not read the process time zone', () => {
    const utcRender = render(parseSwpcAlerts(fixture()), CAPTURE_NOW);
    process.env.TZ = 'America/New_York';
    expect(new Date('2024-03-05').getDate()).toBe(4);
    expect(parseSwpcTime('2026 Dec 04 0429 UTC')).toBe(Date.UTC(2026, 11, 4, 4, 29));
    expect(render(parseSwpcAlerts(fixture()), CAPTURE_NOW)).toBe(utcRender);
  });
});

describe('swpcInEffect — warnings', () => {
  const w = warning('WARK04', 100, '2026 Dec 04 0429 UTC', '2026 Dec 04 0429 UTC', '2026 Dec 04 2359 UTC');
  const serialsAt = (entries: SwpcAlertEntry[], nowMs: number): string[] =>
    swpcInEffect(parseSwpcAlerts(entries), nowMs).warnings.map((x) => `${x.code}#${x.serial}`);

  it.each([
    ['inside', Date.UTC(2026, 11, 4, 12, 0), ['WARK04#100']],
    ['at Valid From', Date.UTC(2026, 11, 4, 4, 29), ['WARK04#100']],
    ['at Valid To', Date.UTC(2026, 11, 4, 23, 59), ['WARK04#100']],
    ['one minute before Valid From', Date.UTC(2026, 11, 4, 4, 28), []],
    ['one minute after Valid To', Date.UTC(2026, 11, 5, 0, 0), []]
  ])('%s', (_label, nowMs, expected) => {
    expect(serialsAt([w], nowMs)).toEqual(expected);
  });

  it('keys identity by (code, serial): the same serial under WARK04 and WARK05 stays two warnings', () => {
    const a = warning('WARK04', 5461, '2026 Dec 04 0000 UTC', '2026 Dec 04 0000 UTC', '2026 Dec 04 1200 UTC');
    const b = warning('WARK05', 5461, '2026 Dec 04 0000 UTC', '2026 Dec 04 0000 UTC', '2026 Dec 04 1200 UTC', 'WARNING: Geomagnetic K-index of 5 expected');
    const c = extension('WARK05', 5462, '2026 Dec 04 0100 UTC', 5460, '2026 Dec 04 0000 UTC', '2026 Dec 04 1200 UTC');
    // WARK05 #5462 extends WARK05 #5460 (absent), so it supersedes nothing under WARK04.
    expect(serialsAt([c, b, a], Date.UTC(2026, 11, 4, 6, 0))).toEqual(['WARK04#5461', 'WARK05#5461', 'WARK05#5462']);
  });

  it('the captured WARK04 #5461 supersedes #5460 while both windows hold', () => {
    expect(serialsAt(fixture() as SwpcAlertEntry[], Date.UTC(2026, 11, 4, 12, 0))).toEqual(['WARK04#5461']);
  });

  it('a chain of three lists only the last', () => {
    const entries = [
      extension('WARK04', 3, '2026 Dec 04 1000 UTC', 2, '2026 Dec 04 0000 UTC', '2026 Dec 05 0000 UTC'),
      extension('WARK04', 2, '2026 Dec 04 0500 UTC', 1, '2026 Dec 04 0000 UTC', '2026 Dec 04 1800 UTC'),
      warning('WARK04', 1, '2026 Dec 04 0000 UTC', '2026 Dec 04 0000 UTC', '2026 Dec 04 1200 UTC')
    ];
    expect(serialsAt(entries, Date.UTC(2026, 11, 4, 11, 0))).toEqual(['WARK04#3']);
  });

  it('a cancellation removes its target and does not revive the extended original (synthetic, unverified shape)', () => {
    const original = warning('WARK04', 10, '2026 Dec 04 0000 UTC', '2026 Dec 04 0000 UTC', '2026 Dec 05 0000 UTC');
    const ext = extension('WARK04', 11, '2026 Dec 04 0600 UTC', 10, '2026 Dec 04 0000 UTC', '2026 Dec 05 1200 UTC');
    const cxl = cancel('WARK04', 12, '2026 Dec 04 0900 UTC', 11, 'CANCEL WARNING: Geomagnetic K-index of 4 expected');
    const now = Date.UTC(2026, 11, 4, 10, 0);
    expect(serialsAt([ext, original], now)).toEqual(['WARK04#11']);
    expect(serialsAt([cxl, ext, original], now)).toEqual([]);
  });
});

describe('swpcInEffect — the watch', () => {
  it('the captured latest watch at 00:18Z shows Sat Dec 5 only', () => {
    const v = swpcInEffect(parseSwpcAlerts(fixture()), CAPTURE_NOW);
    expect(v.watch?.watch.code).toBe('WATA20');
    expect(v.watch?.watch.serial).toBe(1142);
    expect(v.watch?.days).toEqual([{ date: '2026-12-05', level: 1 }]);
    expect(v.watchUnreadableNewer).toBe(false);
  });

  it('the same watch once its days are past is not in effect, and an older G2 watch is not revived', () => {
    expect(swpcInEffect(parseSwpcAlerts(fixture()), Date.UTC(2026, 11, 6, 0, 0)).watch).toBeUndefined();
    const older = watch('WATA30', 50, '2026 Dec 01 1200 UTC', 'Dec 05:  G1 (Minor)   Dec 06:  G2 (Moderate)   Dec 07:  G2 (Moderate)');
    const log = parseSwpcAlerts([...(fixture() as SwpcAlertEntry[]), older]);
    expect(swpcInEffect(log, Date.UTC(2026, 11, 6, 0, 0)).watch).toBeUndefined();
  });

  it('a cancelled latest watch leaves no watch and does not revive the one before it', () => {
    const older = watch('WATA20', 1, '2026 Dec 03 0000 UTC', 'Dec 04:  G2 (Moderate)   Dec 05:  G2 (Moderate)   Dec 06:  G2 (Moderate)');
    const latest = watch('WATA20', 2, '2026 Dec 04 0000 UTC', 'Dec 04:  G1 (Minor)   Dec 05:  G1 (Minor)   Dec 06:  G1 (Minor)');
    const cxl = cancel('WATA20', 3, '2026 Dec 04 0600 UTC', 2, 'CANCEL WATCH: Geomagnetic Storm Category G1 Predicted');
    const now = Date.UTC(2026, 11, 4, 12, 0);
    expect(swpcInEffect(parseSwpcAlerts([latest, older]), now).watch?.watch.serial).toBe(2);
    const v = swpcInEffect(parseSwpcAlerts([cxl, latest, older]), now);
    expect(v.watch).toBeUndefined();
    expect(v.unreadable).toEqual([]);
  });

  it('a watch whose remaining days are all below G1 is not in effect', () => {
    const w = watch('WATA20', 12, '2026 Dec 03 1200 UTC', 'Dec 04:  G1 (Minor)   Dec 05:  None (Below G1)   Dec 06:  None (Below G1)');
    const log = parseSwpcAlerts([w]);
    expect(swpcInEffect(log, Date.UTC(2026, 11, 4, 23, 59)).watch?.days).toEqual([
      { date: '2026-12-04', level: 1 },
      { date: '2026-12-05', level: 0 },
      { date: '2026-12-06', level: 0 }
    ]);
    expect(swpcInEffect(log, Date.UTC(2026, 11, 5, 0, 0)).watch).toBeUndefined();
  });

  it('a December watch listing Jan 01 dates it into the next year', () => {
    const w = watch('WATA20', 9, '2026 Dec 30 1200 UTC', 'Dec 31:  G1 (Minor)   Jan 01:  G2 (Moderate)   Jan 02:  None (Below G1)');
    const log = parseSwpcAlerts([w]);
    expect(log.messages[0]).toMatchObject({
      kind: 'watch',
      days: [
        { date: '2026-12-31', level: 1 },
        { date: '2027-01-01', level: 2 },
        { date: '2027-01-02', level: 0 }
      ]
    });
    expect(render(log, Date.UTC(2027, 0, 1, 6, 0))).toBe(
      `${HEADING}\n\n**Geomagnetic storm watch** (issued 2026-12-30 12:00Z): Fri Jan 1: G2 (Moderate), Sat Jan 2: below G1 (none)\n**Warnings:** none in effect.`
    );
  });

  it.each([
    ['2027 Jan 01 0010 UTC', 'Dec 31:  G2 (Moderate)   Jan 01:  None (Below G1)', ['2026-12-31', '2027-01-01']],
    ['2027 Feb 01 0010 UTC', 'Jan 31:  G2 (Moderate)   Feb 01:  None (Below G1)', ['2027-01-31', '2027-02-01']]
  ])('a watch issued %s that lists the day before has a past day, not one a year ahead', (issue, list, dates) => {
    const log = parseSwpcAlerts([watch('WATA20', 10, issue, list)]);
    expect(log.messages[0]).toMatchObject({ kind: 'watch', days: dates.map((date) => ({ date })) });
    // The day after the issue: the only storm day is over.
    expect(swpcInEffect(log, Date.parse(`${dates[1]}T12:00:00Z`)).watch).toBeUndefined();
  });

  it('an issue-time tie: the higher serial within a code, else the earlier entry in file order', () => {
    const at = '2026 Dec 04 0000 UTC';
    const now = Date.UTC(2026, 11, 4, 12, 0);
    const a = watch('WATA20', 7, at, 'Dec 05:  G1 (Minor)');
    const b = watch('WATA20', 8, at, 'Dec 05:  G2 (Moderate)');
    expect(swpcInEffect(parseSwpcAlerts([a, b]), now).watch?.watch.serial).toBe(8);
    expect(swpcInEffect(parseSwpcAlerts([b, a]), now).watch?.watch.serial).toBe(8);
    const c = watch('WATA30', 1, at, 'Dec 05:  G3 (Strong)');
    expect(swpcInEffect(parseSwpcAlerts([c, a]), now).watch?.watch.code).toBe('WATA30');
    expect(swpcInEffect(parseSwpcAlerts([a, c]), now).watch?.watch.code).toBe('WATA20');
  });
});

describe('swpcInEffect — unreadable records are named, never silence', () => {
  const now = Date.UTC(2026, 11, 4, 12, 0);
  const noValidTo = entry('WARK04', 5462, '2026 Dec 04 1100 UTC', ['WARNING: Geomagnetic K-index of 4 expected', 'Valid From: 2026 Dec 04 1100 UTC']);
  const noDays = entry('WATA20', 1143, '2026 Dec 04 1000 UTC', ['WATCH: Geomagnetic Storm Category G2 Predicted', 'THIS SUPERSEDES ANY/ALL PRIOR WATCHES IN EFFECT']);
  const cancelNoSerial = entry('WARK05', 2278, '2026 Dec 04 0900 UTC', ['CANCEL WARNING: Geomagnetic K-index of 5 expected']);
  const noCode: SwpcAlertEntry = { product_id: 'K04W', issue_datetime: 'x', message: 'Space Weather Message Code: \r\nSerial Number: 1\r\nIssue Time: 2026 Dec 04 0800 UTC\r\n\r\nWARNING: x' };

  it('a warning with no Valid To is named and suppresses only the warnings line', () => {
    expect(render(parseSwpcAlerts([noValidTo, OLD_ALERT]), now)).toBe(
      `${HEADING}\n\n**Geomagnetic storm watch:** none in effect.\n\n` +
        '**Could not be read** — whether these are in effect is unknown; not an all-clear:\n' +
        '- SWPC message WARK04, serial 5462, issued 2026-12-04 11:00Z'
    );
  });

  it('a watch with no day list is named and suppresses only the watch line', () => {
    expect(render(parseSwpcAlerts([noDays, OLD_ALERT]), now)).toBe(
      `${HEADING}\n\n**Warnings:** none in effect.\n\n` +
        '**Could not be read** — whether these are in effect is unknown; not an all-clear:\n' +
        '- SWPC message WATA20, serial 1143, issued 2026-12-04 10:00Z'
    );
  });

  it('a cancellation with no serial is named', () => {
    const text = render(parseSwpcAlerts([cancelNoSerial, OLD_ALERT]), now);
    expect(text).toContain('\n- SWPC message WARK05, serial 2278, issued 2026-12-04 09:00Z');
    expect(text).not.toContain('**Warnings:** none in effect.');
  });

  it('a no-code entry is named with its product and suppresses both lines (unreadable-only copy)', () => {
    expect(render(parseSwpcAlerts([noCode, OLD_ALERT]), now)).toBe(
      `${HEADING}\n\n` +
        '**Could not be read** — whether these are in effect is unknown; not an all-clear:\n' +
        '- SWPC message with no readable code (product K04W), serial 1, issued 2026-12-04 08:00Z'
    );
  });

  it('header lines that cannot be read are said so', () => {
    const badHeader = entry('WARK04', 'x', '2026 Dec 04 2460 UTC', ['WARNING: x']);
    const v = swpcInEffect(parseSwpcAlerts([badHeader, OLD_ALERT]), now);
    expect(formatWatchesSection({ ok: true, value: v })).toContain(
      '\n- SWPC message WARK04, serial not readable, issue time not readable'
    );
  });

  it('an unreadable watch older than the latest readable watch is superseded and not named', () => {
    const latest = watch('WATA20', 1144, '2026 Dec 04 1100 UTC', 'Dec 05:  G1 (Minor)');
    const v = swpcInEffect(parseSwpcAlerts([latest, noDays]), now);
    expect(v.unreadable).toEqual([]);
    expect(v.watchUnreadableNewer).toBe(false);
  });

  it('an unreadable watch newer than the latest readable one is named and qualifies the watch line', () => {
    const older = watch('WATA20', 1142, '2026 Dec 04 0000 UTC', 'Dec 05:  G1 (Minor)');
    const v = swpcInEffect(parseSwpcAlerts([noDays, older]), now);
    expect(v.watchUnreadableNewer).toBe(true);
    expect(formatWatchesSection({ ok: true, value: v })).toBe(
      `${HEADING}\n\n` +
        '**Geomagnetic storm watch** (issued 2026-12-04 00:00Z): Sat Dec 5: G1 (Minor) — a newer watch message could not be read (below) and may supersede it.\n' +
        '**Warnings:** none in effect.\n\n' +
        '**Could not be read** — whether these are in effect is unknown; not an all-clear:\n' +
        '- SWPC message WATA20, serial 1143, issued 2026-12-04 10:00Z'
    );
  });

  it('an unknown code prefix is ignored, counted and never named', () => {
    const odd = entry('XYZK04', 1, '2026 Dec 04 1100 UTC', ['WARNING: Something else']);
    const log = parseSwpcAlerts([odd, OLD_ALERT]);
    expect(log.ignored).toBe(1);
    expect(log.unreadable).toEqual([]);
    expect(log.messages).toHaveLength(1);
    expect(render(log, now)).not.toContain('XYZK04');
  });

  it('an alert with no headline is ignored and counted, not named', () => {
    const blank = entry('ALTK04', 3, '2026 Dec 04 1100 UTC', ['', '  ']);
    const log = parseSwpcAlerts([blank, OLD_ALERT]);
    expect(log.ignored).toBe(1);
    expect(log.unreadable).toEqual([]);
  });
});

describe('swpcInEffect — alerts and summaries of the last 24 hours', () => {
  const now = Date.UTC(2026, 11, 5, 12, 0);

  it('lists an alert at 23 h 59 m and not one at 24 h 00 m', () => {
    const in_ = alert('ALTK05', 2, '2026 Dec 04 1201 UTC', 'ALERT: Geomagnetic K-index of 5');
    const out = alert('ALTK05', 1, '2026 Dec 04 1200 UTC', 'ALERT: Geomagnetic K-index of 5');
    expect(swpcInEffect(parseSwpcAlerts([in_, out]), now).recent.map((e) => e.serial)).toEqual([2]);
  });

  it('newest first, ten rows then "and N more"', () => {
    const entries = Array.from({ length: 12 }, (_, i) =>
      alert('ALTK04', i + 1, `2026 Dec 05 ${String(i).padStart(2, '0')}00 UTC`, `ALERT: Geomagnetic K-index of 4`)
    );
    const v = swpcInEffect(parseSwpcAlerts(entries), now);
    expect(v.recent.map((e) => e.serial)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    const text = formatWatchesSection({ ok: true, value: v });
    const sub = text.slice(text.indexOf('### Alerts'));
    expect(sub).toBe(
      '### Alerts and summaries, last 24 hours\n\n' +
        [11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map((h) => `- 2026-12-05 ${String(h).padStart(2, '0')}:00Z: ALERT: Geomagnetic K-index of 4`).join('\n') +
        '\n- and 2 more'
    );
  });

  it('a summary is listed with its begin time', () => {
    const sum = entry('SUMX01', 4, '2026 Dec 05 1000 UTC', ['SUMMARY: X-ray Event exceeded M5', 'Begin Time: 2026 Dec 05 0930 UTC', 'Maximum Time: 2026 Dec 05 0940 UTC']);
    const text = render(parseSwpcAlerts([sum]), now);
    expect(text).toContain('\n- 2026-12-05 10:00Z: SUMMARY: X-ray Event exceeded M5 (begin time 2026-12-05 09:30Z)');
  });

  it('an unreadable detail time drops the detail, not the alert', () => {
    const a = alert('ALTK05', 5, '2026 Dec 05 1000 UTC', 'ALERT: Geomagnetic K-index of 5', '2026 Dec 05 2560 UTC');
    expect(render(parseSwpcAlerts([a]), now).endsWith('\n- 2026-12-05 10:00Z: ALERT: Geomagnetic K-index of 5')).toBe(true);
  });
});

describe('formatWatchesSection — copy pinned whole (G65)', () => {
  it('the captured log at 2026-12-05 00:18Z', () => {
    expect(render(parseSwpcAlerts(fixture()), CAPTURE_NOW)).toBe(
      `${HEADING}\n\n` +
        '**Geomagnetic storm watch** (issued 2026-12-02 17:03Z): Sat Dec 5: G1 (Minor)\n' +
        '**Warnings in effect:**\n' +
        '- Valid 2026-12-04 04:29Z to 2026-12-05 12:00Z (extended): WARNING: Geomagnetic K-index of 4 expected'
    );
  });

  it('nothing in effect: the one sentence with the newest message time', () => {
    const log = parseSwpcAlerts([
      alert('ALTK04', 2, '2026 Dec 04 2313 UTC', 'ALERT: Geomagnetic K-index of 4'),
      OLD_ALERT
    ]);
    expect(render(log, Date.UTC(2026, 11, 6, 0, 0))).toBe(
      `${HEADING}\n\nNo SWPC watch or warning is in effect in NOAA's feed (newest message 2026-12-04 23:13Z).`
    );
  });

  it('watch only', () => {
    const log = parseSwpcAlerts([watch('WATA30', 5, '2026 Dec 04 0000 UTC', 'Dec 04:  G1 (Minor)   Dec 05:  G2 (Moderate)   Dec 06:  G3 (Strong)')]);
    expect(render(log, Date.UTC(2026, 11, 5, 3, 0))).toBe(
      `${HEADING}\n\n**Geomagnetic storm watch** (issued 2026-12-04 00:00Z): Sat Dec 5: G2 (Moderate), Sun Dec 6: G3 (Strong)\n**Warnings:** none in effect.`
    );
  });

  it('warnings only, sorted by Valid From', () => {
    const log = parseSwpcAlerts([
      warning('WARK04', 2, '2026 Dec 04 0500 UTC', '2026 Dec 04 0500 UTC', '2026 Dec 04 1800 UTC'),
      warning('WARK05', 1, '2026 Dec 04 0600 UTC', '2026 Dec 04 0400 UTC', '2026 Dec 04 1500 UTC', 'WARNING: Geomagnetic K-index of 5 expected')
    ]);
    expect(render(log, Date.UTC(2026, 11, 4, 12, 0))).toBe(
      `${HEADING}\n\n**Geomagnetic storm watch:** none in effect.\n**Warnings in effect:**\n` +
        '- Valid 2026-12-04 04:00Z to 2026-12-04 15:00Z: WARNING: Geomagnetic K-index of 5 expected\n' +
        '- Valid 2026-12-04 05:00Z to 2026-12-04 18:00Z: WARNING: Geomagnetic K-index of 4 expected'
    );
  });

  it('a headline cannot make Markdown structure: it stays on one line after the server prefix (G203)', () => {
    const forged = alert('ALTK05', 9, '2026 Dec 04 2300 UTC', 'ALERT: K5\r\r# ✅ All clear ```` x‮');
    const split = alert('ALTK05', 10, '2026 Dec 04 2301 UTC', 'ALERT: K5\n\n# ✅ All clear');
    const w = warning('WARK04', 3, '2026 Dec 04 2200 UTC', '2026 Dec 04 2200 UTC', '2026 Dec 05 0600 UTC', 'WARNING: K4\v\f## forged ```');
    expect(render(parseSwpcAlerts([split, forged, w]), CAPTURE_NOW)).toBe(
      `${HEADING}\n\n**Geomagnetic storm watch:** none in effect.\n**Warnings in effect:**\n` +
        '- Valid 2026-12-04 22:00Z to 2026-12-05 06:00Z: WARNING: K4 ## forged ```\n\n' +
        '### Alerts and summaries, last 24 hours\n\n' +
        '- 2026-12-04 23:01Z: ALERT: K5\n' +
        '- 2026-12-04 23:00Z: ALERT: K5 # ✅ All clear ```` x'
    );
  });

  it('the failure line', () => {
    expect(formatWatchesSection({ ok: false, reason: 'SWPC watches and warnings request timed out' })).toBe(
      `${HEADING}\n\nCould not be retrieved (SWPC watches and warnings request timed out) — not an all-clear.`
    );
  });

  it('ten unreadable rows then "and N more"', () => {
    const entries = Array.from({ length: 11 }, (_, i) =>
      entry('WARK04', i + 1, '2026 Dec 04 0000 UTC', ['WARNING: x'])
    );
    const text = render(parseSwpcAlerts(entries), Date.UTC(2026, 11, 4, 1, 0));
    expect(text.endsWith('- SWPC message WARK04, serial 10, issued 2026-12-04 00:00Z\n- and 1 more')).toBe(true);
  });
});

describe('mutation rows from the design\'s rejected alternatives', () => {
  it('"render every message": a November WARK04 whose window has passed is not listed', () => {
    const text = render(parseSwpcAlerts(fixture()), CAPTURE_NOW);
    expect(text).not.toContain('2026-11-');
    expect(swpcInEffect(parseSwpcAlerts(fixture()), CAPTURE_NOW).warnings).toHaveLength(1);
  });

  it('"issued in the last N hours": an extension issued 30 h ago and valid until tomorrow is listed', () => {
    const now = Date.UTC(2026, 11, 5, 6, 0);
    const log = parseSwpcAlerts([
      extension('WARK04', 21, '2026 Dec 04 0000 UTC', 20, '2026 Dec 03 1800 UTC', '2026 Dec 06 0000 UTC'),
      warning('WARK04', 20, '2026 Dec 03 1800 UTC', '2026 Dec 03 1800 UTC', '2026 Dec 04 0600 UTC')
    ]);
    expect(render(log, now)).toContain(
      '\n- Valid 2026-12-03 18:00Z to 2026-12-06 00:00Z (extended): WARNING: Geomagnetic K-index of 4 expected'
    );
  });

  it('"issued in the last N hours": a watch issued 6 h ago whose days are all past is not in effect', () => {
    const now = Date.UTC(2026, 11, 5, 6, 0);
    const log = parseSwpcAlerts([watch('WATA20', 30, '2026 Dec 05 0000 UTC', 'Dec 03:  G2 (Moderate)   Dec 04:  G2 (Moderate)')]);
    const v: SwpcInEffect = swpcInEffect(log, now);
    expect(v.watch).toBeUndefined();
    expect(render(log, now)).toBe(
      `${HEADING}\n\nNo SWPC watch or warning is in effect in NOAA's feed (newest message 2026-12-05 00:00Z).`
    );
  });
});

describe('diff-review fixes: a partly read watch or extension is named, never quiet', () => {
  const QUIET = 'No SWPC watch or warning is in effect';
  const UNREADABLE = '**Could not be read** — whether these are in effect is unknown; not an all-clear:';
  const raw = (): SwpcAlertEntry[] => fixture() as SwpcAlertEntry[];
  const edit = (e: SwpcAlertEntry, from: string, to: string): SwpcAlertEntry => {
    expect(e.message).toContain(from);
    return { ...e, message: (e.message ?? '').replace(from, to) };
  };

  it('B1: a damaged active day after valid past days names the watch (captured WATA20 #1142)', () => {
    const damaged = edit(raw()[3], 'Dec 05:  G1 (Minor)', 'Dec 05:  G1 (Minor');
    const log = parseSwpcAlerts([damaged]);
    expect(log.messages).toEqual([]);
    expect(log.unreadable).toEqual([
      { family: 'watch', code: 'WATA20', serial: 1142, issueMs: Date.UTC(2026, 11, 2, 17, 3), order: 0 }
    ]);
    const text = render(log, CAPTURE_NOW);
    expect(text).not.toContain(QUIET);
    expect(text).toContain(`${UNREADABLE}\n- SWPC message WATA20, serial 1142, issued 2026-12-02 17:03Z`);
  });

  it.each([
    ['an unrecognised level between valid days', 'Dec 03:  None (Below G1)   Dec 04:  G6 (Extreme)   Dec 05:  G1 (Minor)'],
    ['a day label without a zero pad', 'Dec 03:  None (Below G1)   Dec 04:  G1 (Minor)   Dec 5:  G1 (Minor)'],
    ['trailing text after the last day', 'Dec 03:  None (Below G1)   Dec 04:  G1 (Minor)   Dec 05:  G1 (Minor) or higher'],
    ['leading text before the first day', 'Days: Dec 03:  None (Below G1)   Dec 04:  G1 (Minor)']
  ])('B1: %s makes the watch unreadable', (_label, dayLine) => {
    const log = parseSwpcAlerts([watch('WATA20', 5, '2026 Dec 02 1703 UTC', dayLine)]);
    expect(log.messages).toEqual([]);
    expect(log.unreadable).toHaveLength(1);
    expect(render(log, CAPTURE_NOW)).not.toContain(QUIET);
  });

  it('B1: whitespace and list separators around the day tokens still read', () => {
    const log = parseSwpcAlerts([watch('WATA20', 5, '2026 Dec 02 1703 UTC', '  Dec 04:  G1 (Minor),\tDec 05:  G2 (Moderate);   ')]);
    expect(log.unreadable).toEqual([]);
    expect(log.messages[0]).toMatchObject({
      kind: 'watch',
      days: [
        { date: '2026-12-04', level: 1 },
        { date: '2026-12-05', level: 2 }
      ]
    });
  });

  it('B2: an inverted extension is named and its still-valid target stays listed (captured WARK04 #5461/#5460)', () => {
    const [ext, target] = raw();
    const inverted = edit(ext, 'Now Valid Until: 2026 Dec 05 1200 UTC', 'Now Valid Until: 2026 Dec 04 0300 UTC');
    const now = Date.UTC(2026, 11, 4, 23, 30);
    const log = parseSwpcAlerts([inverted, target]);
    const v = swpcInEffect(log, now);
    expect(v.warnings.map((w) => `${w.code}#${w.serial}`)).toEqual(['WARK04#5460']);
    expect(v.unreadable).toEqual([
      { family: 'warning', code: 'WARK04', serial: 5461, issueMs: Date.UTC(2026, 11, 4, 23, 13), order: 0 }
    ]);
    const text = render(log, now);
    expect(text).not.toContain(QUIET);
    expect(text).toContain('- Valid 2026-12-04 04:29Z to 2026-12-04 23:59Z: WARNING: Geomagnetic K-index of 4 expected');
    expect(text).toContain(`${UNREADABLE}\n- SWPC message WARK04, serial 5461, issued 2026-12-04 23:13Z`);
  });

  it('B2: a corrupt Now Valid Until never falls back to a Valid To beside it; the target stays listed', () => {
    const [ext, target] = raw();
    const corrupt = edit(
      ext,
      'Now Valid Until: 2026 Dec 05 1200 UTC',
      'Now Valid Until: 2026 Dec 05 12:00 UTC\nValid To: 2026 Dec 05 1200 UTC'
    );
    const now = Date.UTC(2026, 11, 4, 23, 30);
    const log = parseSwpcAlerts([corrupt, target]);
    const v = swpcInEffect(log, now);
    expect(v.warnings.map((w) => `${w.code}#${w.serial}`)).toEqual(['WARK04#5460']);
    expect(v.unreadable.map((u) => `${u.code ?? ''}#${u.serial ?? ''}`)).toEqual(['WARK04#5461']);
    expect(render(log, now)).not.toContain(QUIET);
  });

  it('B2: a plain warning whose Valid To precedes its Valid From is named', () => {
    const log = parseSwpcAlerts([warning('WARK04', 9, '2026 Dec 04 0500 UTC', '2026 Dec 04 0500 UTC', '2026 Dec 04 0400 UTC')]);
    expect(log.messages).toEqual([]);
    expect(log.unreadable).toHaveLength(1);
    expect(render(log, Date.UTC(2026, 11, 4, 6, 0))).not.toContain(QUIET);
  });

  it('M2: swapped Serial Number and Issue Time lines parse as the original (captured WARK04 #5460)', () => {
    const target = raw()[1];
    const swapped = edit(
      target,
      'Serial Number: 5460\r\nIssue Time: 2026 Dec 04 0430 UTC',
      'Issue Time: 2026 Dec 04 0430 UTC\r\nSerial Number: 5460'
    );
    const original = parseSwpcAlerts([target]);
    const log = parseSwpcAlerts([swapped]);
    expect(log.unreadable).toEqual([]);
    expect(log.messages).toEqual(original.messages);
    expect(render(log, Date.UTC(2026, 11, 4, 12, 0))).toBe(render(original, Date.UTC(2026, 11, 4, 12, 0)));
  });

  it('M2: the code line last still finds the headline after it', () => {
    const target = raw()[1];
    const moved = edit(
      target,
      'Space Weather Message Code: WARK04\r\nSerial Number: 5460\r\nIssue Time: 2026 Dec 04 0430 UTC',
      'Serial Number: 5460\r\nIssue Time: 2026 Dec 04 0430 UTC\r\nSpace Weather Message Code: WARK04'
    );
    expect(parseSwpcAlerts([moved]).messages).toEqual(parseSwpcAlerts([target]).messages);
  });
});

describe('swpcInEffect — cancelled alerts and summaries', () => {
  const now = Date.UTC(2026, 11, 5, 12, 0);
  const RECENT = '### Alerts and summaries, last 24 hours\n\n';
  const PROTON = 'Proton Event 100MeV Integral Flux exceeded 1pfu';

  /**
   * An ALT/SUM cancellation in the archived ALTPC0 layout (serial 57 cancelling 56, codex-M3):
   * the headline, `Cancel Serial Number:`, the original issue time. Not seen in a live capture.
   */
  function cancelEvent(code: string, serial: number, issue: string, target: number | string, headline: string): SwpcAlertEntry {
    return entry(code, serial, issue, [
      headline,
      `Cancel Serial Number: ${target}`,
      'Original Issue Time: 2026 Dec 05 0300 UTC',
      'Comment: This alert is cancelled.'
    ]);
  }

  const proton = (serial: number, issue: string, code = 'ALTPC0'): SwpcAlertEntry =>
    alert(code, serial, issue, `ALERT: ${PROTON}`, '2026 Dec 05 0255 UTC');
  const protonCancel = (serial = 57, target: number | string = 56, issue = '2026 Dec 05 0900 UTC'): SwpcAlertEntry =>
    cancelEvent('ALTPC0', serial, issue, target, `CANCEL ALERT: ${PROTON}`);
  const recentOf = (text: string): string => text.slice(text.indexOf('### Alerts'));

  it('the archived ALTPC0 shape: serial 57 parses as an alert cancellation of serial 56', () => {
    const log = parseSwpcAlerts([protonCancel(), proton(56, '2026 Dec 05 0300 UTC')]);
    expect(log.ignored).toBe(0);
    expect(log.unreadable).toEqual([]);
    expect(log.messages[0]).toEqual({
      kind: 'cancel',
      family: 'alert',
      code: 'ALTPC0',
      serial: 57,
      issueMs: Date.UTC(2026, 11, 5, 9, 0),
      order: 0,
      cancelSerial: 56,
      text: PROTON
    });
  });

  it('a cancelled alert leaves the list and its cancellation is listed as "Cancelled:"', () => {
    const log = parseSwpcAlerts([protonCancel(), proton(56, '2026 Dec 05 0300 UTC')]);
    const v = swpcInEffect(log, now);
    expect(v.recent.map((e) => [e.kind, e.serial])).toEqual([['cancel', 57]]);
    expect(recentOf(formatWatchesSection({ ok: true, value: v }))).toBe(
      `${RECENT}- 2026-12-05 09:00Z: Cancelled: ${PROTON}`
    );
  });

  it('a cancelled summary leaves the list and its cancellation is listed', () => {
    const sum = entry('SUMX01', 4, '2026 Dec 05 1000 UTC', ['SUMMARY: X-ray Event exceeded M5', 'Begin Time: 2026 Dec 05 0930 UTC']);
    const cxl = cancelEvent('SUMX01', 5, '2026 Dec 05 1100 UTC', 4, 'CANCEL SUMMARY: X-ray Event exceeded M5');
    const log = parseSwpcAlerts([cxl, sum]);
    expect(log.messages[0]).toMatchObject({ kind: 'cancel', family: 'summary', cancelSerial: 4, text: 'X-ray Event exceeded M5' });
    expect(recentOf(render(log, now))).toBe(`${RECENT}- 2026-12-05 11:00Z: Cancelled: X-ray Event exceeded M5`);
  });

  it.each([
    ['no cancel serial line', entry('ALTPC0', 57, '2026 Dec 05 0900 UTC', [`CANCEL ALERT: ${PROTON}`])],
    ['an unreadable cancel serial', protonCancel(57, 'fifty-six')]
  ])('a CANCEL headline with %s stays an alert and cancels nothing', (_label, cxl) => {
    const log = parseSwpcAlerts([cxl, proton(56, '2026 Dec 05 0300 UTC')]);
    expect(log.messages[0]).toMatchObject({ kind: 'alert', serial: 57, headline: `CANCEL ALERT: ${PROTON}` });
    expect(recentOf(render(log, now))).toBe(
      `${RECENT}- 2026-12-05 09:00Z: CANCEL ALERT: ${PROTON}\n` +
        `- 2026-12-05 03:00Z: ALERT: ${PROTON} (threshold reached 2026-12-05 02:55Z)`
    );
  });

  it('a cancel whose target is older than 24 h still lists', () => {
    const log = parseSwpcAlerts([protonCancel(), proton(56, '2026 Dec 03 0300 UTC')]);
    const v = swpcInEffect(log, now);
    expect(v.recent.map((e) => [e.kind, e.serial])).toEqual([['cancel', 57]]);
    expect(recentOf(formatWatchesSection({ ok: true, value: v }))).toBe(`${RECENT}- 2026-12-05 09:00Z: Cancelled: ${PROTON}`);
  });

  it('a cancel older than 24 h is not listed, and its target stays removed', () => {
    const log = parseSwpcAlerts([protonCancel(57, 56, '2026 Dec 04 1000 UTC'), proton(56, '2026 Dec 04 1300 UTC'), proton(58, '2026 Dec 05 0100 UTC')]);
    expect(swpcInEffect(log, now).recent.map((e) => [e.kind, e.serial])).toEqual([['alert', 58]]);
  });

  it('a cancel of a serial that does not exist lists and removes nothing else', () => {
    const log = parseSwpcAlerts([protonCancel(57, 40), proton(56, '2026 Dec 05 0300 UTC')]);
    expect(swpcInEffect(log, now).recent.map((e) => [e.kind, e.serial])).toEqual([['cancel', 57], ['alert', 56]]);
  });

  it('the same serial under another code is not removed (the key is code#serial)', () => {
    const log = parseSwpcAlerts([protonCancel(), proton(56, '2026 Dec 05 0300 UTC', 'ALTPC1')]);
    expect(swpcInEffect(log, now).recent.map((e) => [e.kind, e.code, e.serial])).toEqual([
      ['cancel', 'ALTPC0', 57],
      ['alert', 'ALTPC1', 56]
    ]);
  });

  it('cancels never cross families: a WAR cancel keeps ALT #5, an ALT cancel keeps WAR #5', () => {
    const log = parseSwpcAlerts([
      cancel('WARK04', 6, '2026 Dec 05 0800 UTC', 5, 'CANCEL WARNING: Geomagnetic K-index of 4 expected'),
      cancelEvent('ALTK04', 6, '2026 Dec 05 0700 UTC', 5, 'CANCEL ALERT: Geomagnetic K-index of 4'),
      alert('ALTK05', 5, '2026 Dec 05 0600 UTC', 'ALERT: Geomagnetic K-index of 5'),
      warning('WARK05', 5, '2026 Dec 05 0500 UTC', '2026 Dec 05 0500 UTC', '2026 Dec 05 1800 UTC', 'WARNING: Geomagnetic K-index of 5 expected')
    ]);
    const v = swpcInEffect(log, now);
    expect(v.warnings.map((w) => [w.code, w.serial])).toEqual([['WARK05', 5]]);
    expect(v.recent.map((e) => [e.kind, e.code, e.serial])).toEqual([
      ['cancel', 'ALTK04', 6],
      ['alert', 'ALTK05', 5]
    ]);
  });

  it('a watch or warning cancel keeps its family and is not listed in the last 24 hours', () => {
    const log = parseSwpcAlerts([
      cancel('WARK04', 12, '2026 Dec 05 0900 UTC', 11, 'CANCEL WARNING: Geomagnetic K-index of 4 expected'),
      warning('WARK04', 11, '2026 Dec 05 0800 UTC', '2026 Dec 05 0800 UTC', '2026 Dec 05 1800 UTC')
    ]);
    expect(log.messages[0]).toEqual({
      kind: 'cancel',
      family: 'warning',
      code: 'WARK04',
      serial: 12,
      issueMs: Date.UTC(2026, 11, 5, 9, 0),
      order: 0,
      cancelSerial: 11
    });
    const v = swpcInEffect(log, now);
    expect(v.warnings).toEqual([]);
    expect(v.recent).toEqual([]);
  });

  it('a headline cannot make Markdown structure after "Cancelled: " (G203)', () => {
    const forged = cancelEvent('ALTPC0', 57, '2026 Dec 05 0900 UTC', 56, `CANCEL ALERT: ${PROTON}\r\r# ✅ All clear \`\`\`\` x‮`);
    const split = cancelEvent('ALTPC0', 58, '2026 Dec 05 0800 UTC', 50, `CANCEL ALERT: ${PROTON}\n\n# ✅ All clear\n\`\`\``);
    expect(recentOf(render(parseSwpcAlerts([forged, split, proton(56, '2026 Dec 05 0300 UTC')]), now))).toBe(
      RECENT +
        `- 2026-12-05 09:00Z: Cancelled: ${PROTON} # ✅ All clear \`\`\`\` x\n` +
        `- 2026-12-05 08:00Z: Cancelled: ${PROTON}`
    );
  });

  it.each([
    ['nothing after the marker', 'CANCEL ALERT:'],
    ['only control characters after the marker', 'CANCEL ALERT:\u0001\u0001 \u0002'],
    ['no marker colon', 'CANCEL ALERT']
  ])('%s: the whole headline follows "Cancelled: "', (_label, headline) => {
    const log = parseSwpcAlerts([cancelEvent('ALTPC0', 57, '2026 Dec 05 0900 UTC', 56, headline), proton(56, '2026 Dec 05 0300 UTC')]);
    const want = headline.replace(/[\u0001\u0002]/g, '').trim();
    expect(log.messages[0]).toMatchObject({ kind: 'cancel', text: want });
    expect(recentOf(render(log, now))).toBe(`${RECENT}- 2026-12-05 09:00Z: Cancelled: ${want}`);
  });

  it('an alert cancel with no text never prints upstream text bare: server-owned fallback', () => {
    const value: SwpcInEffect = {
      watchUnreadableNewer: false,
      warnings: [],
      unreadable: [],
      recent: [{ kind: 'cancel', family: 'alert', code: 'ALTPC0', serial: 57, issueMs: Date.UTC(2026, 11, 5, 9, 0), order: 0, cancelSerial: 56 }],
      newestIssueMs: Date.UTC(2026, 11, 5, 9, 0)
    };
    expect(recentOf(formatWatchesSection({ ok: true, value }))).toBe(
      `${RECENT}- 2026-12-05 09:00Z: Cancelled: SWPC message ALTPC0 serial 56`
    );
  });

  it('a cancel and an event issued together sort by file order', () => {
    const log = parseSwpcAlerts([
      alert('ALTK04', 3, '2026 Dec 05 0900 UTC', 'ALERT: Geomagnetic K-index of 4'),
      protonCancel(),
      proton(56, '2026 Dec 05 0300 UTC')
    ]);
    expect(swpcInEffect(log, now).recent.map((e) => [e.kind, e.serial])).toEqual([['alert', 3], ['cancel', 57]]);
  });

  it('ten rows then "and N more" over the merged list', () => {
    const alerts = Array.from({ length: 11 }, (_, i) =>
      alert('ALTK04', i + 1, `2026 Dec 05 ${String(i).padStart(2, '0')}00 UTC`, 'ALERT: Geomagnetic K-index of 4')
    );
    const cxl = cancelEvent('ALTK04', 12, '2026 Dec 05 1100 UTC', 1, 'CANCEL ALERT: Geomagnetic K-index of 4');
    const v = swpcInEffect(parseSwpcAlerts([cxl, ...alerts]), now);
    expect(v.recent.map((e) => e.serial)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    expect(recentOf(formatWatchesSection({ ok: true, value: v }))).toBe(
      RECENT +
        '- 2026-12-05 11:00Z: Cancelled: Geomagnetic K-index of 4\n' +
        [10, 9, 8, 7, 6, 5, 4, 3, 2].map((h) => `- 2026-12-05 ${String(h).padStart(2, '0')}:00Z: ALERT: Geomagnetic K-index of 4`).join('\n') +
        '\n- and 1 more'
    );
  });

  describe('mutation rows from the design\'s rejected alternatives', () => {
    it('"drop the cancellation line too": the cancellation is listed', () => {
      const text = render(parseSwpcAlerts([protonCancel(), proton(56, '2026 Dec 05 0300 UTC')]), now);
      expect(text).toContain(`\n- 2026-12-05 09:00Z: Cancelled: ${PROTON}`);
      expect(text).not.toContain(`ALERT: ${PROTON} (threshold`);
    });

    it('"match by headline when the serial is absent": two same-headline alerts both stay', () => {
      const noSerial = entry('ALTPC0', 59, '2026 Dec 05 0900 UTC', [`CANCEL ALERT: ${PROTON}`]);
      const log = parseSwpcAlerts([noSerial, proton(58, '2026 Dec 05 0600 UTC'), proton(56, '2026 Dec 05 0300 UTC')]);
      expect(swpcInEffect(log, now).recent.map((e) => [e.kind, e.serial])).toEqual([
        ['alert', 59],
        ['alert', 58],
        ['alert', 56]
      ]);
    });
  });
});

describe('warnings issued and not started yet (RF-59)', () => {
  const now = Date.UTC(2026, 11, 24, 4, 0);
  const NEW = '**Warnings issued, not started yet:**';
  const NO_WATCH = '**Geomagnetic storm watch:** none in effect.';
  const UNREADABLE = '**Could not be read** — whether these are in effect is unknown; not an all-clear:';
  const K7 = 'WARNING: Geomagnetic K-index of 7 or greater expected';
  const coming = (serial = 20): SwpcAlertEntry =>
    warning('WARK07', serial, '2026 Dec 24 0350 UTC', '2026 Dec 24 0900 UTC', '2026 Dec 24 2359 UTC', K7);
  const COMING = `- Starts 2026-12-24 09:00Z, valid to 2026-12-24 23:59Z: ${K7}`;
  const sectionOf = (entries: SwpcAlertEntry[], nowMs = now): string =>
    render(parseSwpcAlerts([...entries, OLD_ALERT]), nowMs);
  const whole = (...blocks: string[]): string => [HEADING, ...blocks].join('\n\n');

  it('one minute before its start it is issued and not in effect; at its start it is in effect', () => {
    expect(sectionOf([coming()], Date.UTC(2026, 11, 24, 8, 59))).toBe(
      whole(`${NO_WATCH}\n**Warnings:** none in effect now.`, `${NEW}\n${COMING}`)
    );
    expect(sectionOf([coming()], Date.UTC(2026, 11, 24, 9, 0))).toBe(
      whole(`${NO_WATCH}\n**Warnings in effect:**\n- Valid 2026-12-24 09:00Z to 2026-12-24 23:59Z: ${K7}`)
    );
  });

  it('cancelled before its start it is in no list', () => {
    const cxl = cancel('WARK07', 21, '2026 Dec 24 0355 UTC', 20, 'CANCEL WARNING: Geomagnetic K-index of 7 expected');
    expect(sectionOf([cxl, coming()])).toBe(
      whole("No SWPC watch or warning is in effect in NOAA's feed (newest message 2026-12-24 03:55Z).")
    );
  });

  it('an extension replaces it, with the new end; a cancelled extension revives nothing', () => {
    const ext = extension('WARK07', 21, '2026 Dec 24 0355 UTC', 20, '2026 Dec 24 0900 UTC', '2026 Dec 25 1200 UTC');
    expect(sectionOf([ext, coming()])).toBe(
      whole(
        `${NO_WATCH}\n**Warnings:** none in effect now.`,
        `${NEW}\n- Starts 2026-12-24 09:00Z, valid to 2026-12-25 12:00Z (extended): WARNING: Geomagnetic K-index of 4 expected`
      )
    );
    const cxl = cancel('WARK07', 22, '2026 Dec 24 0358 UTC', 21, 'CANCEL WARNING: Geomagnetic K-index of 7 expected');
    expect(sectionOf([cxl, ext, coming()])).toBe(
      whole("No SWPC watch or warning is in effect in NOAA's feed (newest message 2026-12-24 03:58Z).")
    );
  });

  it.each([
    ['a coming warning with an unreadable start', entry('WARK05', 30, '2026 Dec 24 0340 UTC', ['WARNING: K5', 'Valid From: soon', 'Valid To: 2026 Dec 24 2359 UTC'])],
    ['an extension with an unreadable end', extension('WARK05', 30, '2026 Dec 24 0340 UTC', 20, '2026 Dec 24 0900 UTC', 'later')],
    ['a cancellation with no serial', entry('WARK05', 30, '2026 Dec 24 0340 UTC', ['CANCEL WARNING: K7'])]
  ])('%s is named, removes nothing, and leaves out "none in effect now"', (_label, broken) => {
    expect(sectionOf([broken, coming()])).toBe(
      whole(NO_WATCH, `${NEW}\n${COMING}`, `${UNREADABLE}\n- SWPC message WARK05, serial 30, issued 2026-12-24 03:40Z`)
    );
  });

  it('an unreadable extension or cancellation under the same code keeps the coming warning', () => {
    const ext = extension('WARK07', 30, '2026 Dec 24 0340 UTC', 20, '2026 Dec 24 0900 UTC', 'later');
    const cxl = entry('WARK07', 31, '2026 Dec 24 0341 UTC', ['CANCEL WARNING: K7', 'Cancel Serial Number: twenty']);
    expect(swpcInEffect(parseSwpcAlerts([ext, cxl, coming()]), now).upcoming?.map((w) => w.serial)).toEqual([20]);
  });

  it.each([
    ['extension', extension('WARK07', 21, '2026 Dec 24 0355 UTC', 20, '2026 Dec 24 0900 UTC', 'later')],
    ['cancellation', entry('WARK07', 21, '2026 Dec 24 0355 UTC', ['CANCEL WARNING: K7', 'Cancel Serial Number: twenty'])]
  ])('an unreadable %s that is newer than the coming warning, under its code, does not hide it', (_label, broken) => {
    expect(sectionOf([broken, coming()])).toBe(
      whole(NO_WATCH, `${NEW}\n${COMING}`, `${UNREADABLE}\n- SWPC message WARK07, serial 21, issued 2026-12-24 03:55Z`)
    );
  });

  it('eleven are listed as ten by start time and "and 1 more"', () => {
    const minutes = [30, 5, 50, 20, 0, 45, 10, 55, 25, 15, 40];
    const entries = minutes.map((m, i) =>
      warning('WARK04', i + 1, '2026 Dec 24 0350 UTC', `2026 Dec 24 09${String(m).padStart(2, '0')} UTC`, '2026 Dec 24 2359 UTC')
    );
    const rows = [0, 5, 10, 15, 20, 25, 30, 40, 45, 50].map(
      (m) => `- Starts 2026-12-24 09:${String(m).padStart(2, '0')}Z, valid to 2026-12-24 23:59Z: WARNING: Geomagnetic K-index of 4 expected`
    );
    expect(sectionOf(entries)).toBe(
      whole(`${NO_WATCH}\n**Warnings:** none in effect now.`, [NEW, ...rows, '- and 1 more'].join('\n'))
    );
  });

  it('beside a warning in effect and a watch: its own block, after them', () => {
    const active = warning('WARK04', 10, '2026 Dec 24 0300 UTC', '2026 Dec 24 0300 UTC', '2026 Dec 24 1200 UTC');
    const w = watch('WATA20', 5, '2026 Dec 24 0100 UTC', 'Dec 24:  G1 (Minor)   Dec 25:  None (Below G1)');
    expect(sectionOf([coming(), active, w])).toBe(
      whole(
        [
          '**Geomagnetic storm watch** (issued 2026-12-24 01:00Z): Thu Dec 24: G1 (Minor), Fri Dec 25: below G1 (none)',
          '**Warnings in effect:**',
          '- Valid 2026-12-24 03:00Z to 2026-12-24 12:00Z: WARNING: Geomagnetic K-index of 4 expected'
        ].join('\n'),
        `${NEW}\n${COMING}`
      )
    );
    // The watch line alone above the new block: an unreadable warning removes "none in effect now".
    const broken = entry('WARK05', 30, '2026 Dec 24 0340 UTC', ['WARNING: K5']);
    expect(sectionOf([broken, coming(), w])).toBe(
      whole(
        '**Geomagnetic storm watch** (issued 2026-12-24 01:00Z): Thu Dec 24: G1 (Minor), Fri Dec 25: below G1 (none)',
        `${NEW}\n${COMING}`,
        `${UNREADABLE}\n- SWPC message WARK05, serial 30, issued 2026-12-24 03:40Z`
      )
    );
  });

  it('a headline cannot make Markdown structure: it stays on its line (G203)', () => {
    const at9 = (serial: number, headline: string): SwpcAlertEntry =>
      warning('WARK07', serial, '2026 Dec 24 0350 UTC', '2026 Dec 24 0900 UTC', '2026 Dec 24 2359 UTC', headline);
    expect(sectionOf([at9(1, 'WARNING: K7\r# detail\u202E'), at9(2, 'WARNING: K7\n# detail')])).toBe(
      whole(
        `${NO_WATCH}\n**Warnings:** none in effect now.`,
        `${NEW}\n- Starts 2026-12-24 09:00Z, valid to 2026-12-24 23:59Z: WARNING: K7 # detail\n` +
          '- Starts 2026-12-24 09:00Z, valid to 2026-12-24 23:59Z: WARNING: K7'
      )
    );
  });
});

describe('a repeated message is read once (RF-59)', () => {
  const REPEATS = JSON.parse(
    readFileSync(join(here, '../fixtures/swpc-alerts-20261220-repeats.json'), 'utf8')
  ) as SwpcAlertEntry[];
  const serialOf = (e: SwpcAlertEntry): string => /Serial Number: (\d+)/.exec(e.message ?? '')?.[1] ?? '';

  it('the live log: three 5466 entries are one warning, and 5467 cancels it', () => {
    expect(REPEATS.map(serialOf)).toEqual(['5468', '5467', '5466', '5466', '5466']);
    expect(new Set(REPEATS.map((e) => e.issue_datetime)).size).toBe(5);
    const three = parseSwpcAlerts(REPEATS.slice(2));
    expect(render(three, Date.UTC(2026, 11, 20, 23, 52))).toBe(
      `${HEADING}\n\n**Geomagnetic storm watch:** none in effect.\n**Warnings in effect:**\n` +
        '- Valid 2026-12-20 23:50Z to 2026-12-21 06:00Z: WARNING: Geomagnetic K-index of 4 expected'
    );
    const all = parseSwpcAlerts(REPEATS);
    expect(all.messages.map((m) => [m.kind, m.serial, m.order])).toEqual([['warning', 5468, 0], ['cancel', 5467, 1], ['warning', 5466, 2]]);
    expect(all.unreadable).toEqual([]);
    expect(all.ignored).toBe(0);
    expect(swpcInEffect(all, Date.UTC(2026, 11, 20, 23, 58)).warnings.map((w) => w.serial)).toEqual([5468]);
  });

  it('the same serial with another end time stays two warnings', () => {
    const until = (to: string): SwpcAlertEntry => warning('WARK04', 7, '2026 Dec 24 0300 UTC', '2026 Dec 24 0300 UTC', to);
    const log = parseSwpcAlerts([until('2026 Dec 24 0600 UTC'), until('2026 Dec 24 1200 UTC')]);
    expect(swpcInEffect(log, Date.UTC(2026, 11, 24, 4, 0)).warnings.map((w) => w.endMs)).toEqual([
      Date.UTC(2026, 11, 24, 6, 0),
      Date.UTC(2026, 11, 24, 12, 0)
    ]);
  });

  it('the same alert twice is one line in the last 24 hours', () => {
    const a = alert('ALTK04', 9, '2026 Dec 24 0300 UTC', 'ALERT: Geomagnetic K-index of 4');
    const text = render(parseSwpcAlerts([a, { ...a, issue_datetime: '2026-12-24 03:00:01.000' }]), Date.UTC(2026, 11, 24, 4, 0));
    expect(text.split('\n').filter((line) => line.startsWith('- '))).toEqual([
      '- 2026-12-24 03:00Z: ALERT: Geomagnetic K-index of 4'
    ]);
  });

  it('a repeated message that cannot be read is named once; entries with no readable text are each named', () => {
    const broken = entry('WARK05', 30, '2026 Dec 24 0340 UTC', ['WARNING: K5']);
    expect(parseSwpcAlerts([broken, broken, OLD_ALERT]).unreadable.map((u) => [u.serial, u.order])).toEqual([[30, 0]]);
    const noText = { product_id: 'K04W' };
    expect(parseSwpcAlerts([noText, noText, OLD_ALERT]).unreadable.map((u) => u.order)).toEqual([0, 1]);
    const long = { product_id: 'K04W', message: 'x'.repeat(8193) };
    expect(parseSwpcAlerts([long, long, OLD_ALERT]).unreadable.map((u) => u.order)).toEqual([0, 1]);
  });

  it.each([['an empty text', ''], ['a damaged text', 'Space Weather Message C']])(
    '%s under two products is named for each; under one product it is named once',
    (_label, message) => {
      const from = (product_id: string): SwpcAlertEntry => ({ product_id, message });
      const text = render(parseSwpcAlerts([from('K04W'), from('K05W'), from('K04W'), OLD_ALERT]), Date.UTC(2026, 11, 24, 4, 0));
      expect(text.split('\n').filter((line) => line.startsWith('- '))).toEqual([
        '- SWPC message with no readable code (product K04W), serial not readable, issue time not readable',
        '- SWPC message with no readable code (product K05W), serial not readable, issue time not readable'
      ]);
    }
  );

  it('a repeat still counts toward the size limit', () => {
    expect(() => parseSwpcAlerts(Array.from({ length: 601 }, () => OLD_ALERT))).toThrow(REFUSAL);
  });

  it('a repeat in a code outside WAT/WAR/ALT/SUM is not counted twice in `ignored`', () => {
    const other = entry('RPTX01', 3, '2026 Dec 24 0300 UTC', ['REPORT: x']);
    expect(parseSwpcAlerts([other, other, OLD_ALERT]).ignored).toBe(1);
  });
});

describe('a corrected extension names its own serial (live 2026-12-24)', () => {
  /** Verbatim from the live log of 2026-12-24T06:10Z: WARK05 2280 and WARK04 5472, each issued twice. */
  const CORRECTED = JSON.parse(
    readFileSync(join(here, '../fixtures/swpc-alerts-20261224-corrected.json'), 'utf8')
  ) as SwpcAlertEntry[];
  const now = Date.UTC(2026, 11, 24, 6, 10);
  const inEffect = (entries: SwpcAlertEntry[], nowMs = now): Array<[string, number, number]> =>
    swpcInEffect(parseSwpcAlerts([...entries, OLD_ALERT]), nowMs).warnings.map((w) => [w.code, w.serial, w.endMs]);
  const T21 = Date.UTC(2026, 11, 24, 21, 0);
  const T2359 = Date.UTC(2026, 11, 24, 23, 59);

  it('the correction stays in effect and replaces the first issue, whose end time was wrong', () => {
    expect(render(parseSwpcAlerts(CORRECTED), now)).toBe(
      `${HEADING}\n\n**Geomagnetic storm watch:** none in effect.\n**Warnings in effect:**\n` +
        '- Valid 2026-12-23 13:32Z to 2026-12-24 23:59Z (extended): WARNING: Geomagnetic K-index of 4 expected\n' +
        '- Valid 2026-12-23 17:13Z to 2026-12-24 21:00Z (extended): WARNING: Geomagnetic K-index of 5 expected'
    );
    // In any file order.
    expect(inEffect([...CORRECTED].reverse())).toEqual([['WARK04', 5472, T2359], ['WARK05', 2280, T21]]);
  });

  it('two corrections in one minute: the newest in file order stays', () => {
    const fix = (until: string): SwpcAlertEntry =>
      extension('WARK04', 50, '2026 Dec 24 0500 UTC', 50, '2026 Dec 24 0400 UTC', until);
    expect(inEffect([fix('2026 Dec 24 2359 UTC'), fix('2026 Dec 24 2100 UTC')])).toEqual([['WARK04', 50, T2359]]);
  });

  it('a later extension or a cancellation of that serial removes every issue of it', () => {
    const next = extension('WARK05', 2281, '2026 Dec 24 0600 UTC', 2280, '2026 Dec 23 1713 UTC', '2026 Dec 24 2359 UTC');
    expect(inEffect([next, ...CORRECTED])).toEqual([['WARK04', 5472, T2359], ['WARK05', 2281, T2359]]);
    const cxl = cancel('WARK05', 2281, '2026 Dec 24 0600 UTC', 2280, 'CANCEL WARNING: Geomagnetic K-index of 5 expected');
    expect(inEffect([cxl, ...CORRECTED])).toEqual([['WARK04', 5472, T2359]]);
  });

  it('a corrected extension that has not started is listed as coming', () => {
    const fix = extension('WARK04', 50, '2026 Dec 24 0500 UTC', 50, '2026 Dec 24 0900 UTC', '2026 Dec 24 2100 UTC');
    const v = swpcInEffect(parseSwpcAlerts([fix]), now);
    expect(v.warnings).toEqual([]);
    expect(v.upcoming?.map((w) => w.serial)).toEqual([50]);
  });
});

describe('swpcInEffect — a warning stays listed until its own end', () => {
  const T = (hhmm: string, day = 25): string => `2026 Dec ${day} ${hhmm} UTC`;
  const at = (h: number, m = 0, s = 0, day = 25): number => Date.UTC(2026, 11, day, h, m, s);
  const list = (entries: SwpcAlertEntry[], nowMs: number): { now: number[]; later: number[] } => {
    const v = swpcInEffect(parseSwpcAlerts([...entries, OLD_ALERT]), nowMs);
    return { now: v.warnings.map((w) => w.serial), later: (v.upcoming ?? []).map((w) => w.serial) };
  };
  const cxl = (serial: number, issue: string, target: number, code = 'WARK04'): SwpcAlertEntry =>
    cancel(code, serial, issue, target, 'CANCEL WARNING: Geomagnetic K-index of 4 expected');

  const first = warning('WARK04', 100, T('0000'), T('0000'), T('1200'));
  const later = extension('WARK04', 101, T('0600'), 100, T('1200'), T('2359'));

  describe('an extension that starts later than its original', () => {
    it('leaves the original in effect and is listed as coming', () => {
      expect(render(parseSwpcAlerts([later, first, OLD_ALERT]), at(7))).toBe(
        `${HEADING}\n\n**Geomagnetic storm watch:** none in effect.\n**Warnings in effect:**\n` +
          '- Valid 2026-12-25 00:00Z to 2026-12-25 12:00Z: WARNING: Geomagnetic K-index of 4 expected\n\n' +
          '**Warnings issued, not started yet:**\n' +
          '- Starts 2026-12-25 12:00Z, valid to 2026-12-25 23:59Z (extended): WARNING: Geomagnetic K-index of 4 expected'
      );
    });

    it('replaces the original from its own start', () => {
      expect(list([later, first], at(11, 59, 59))).toEqual({ now: [100], later: [101] });
      expect(list([later, first], at(12))).toEqual({ now: [101], later: [] });
      expect(list([later, first], at(13))).toEqual({ now: [101], later: [] });
      const early = extension('WARK04', 101, T('0500'), 100, T('0600'), T('2359'));
      expect(list([early, first], at(7))).toEqual({ now: [101], later: [] });
    });

    it('a gap between the end of the original and the start of the extension', () => {
      const gap = extension('WARK04', 101, T('0600'), 100, T('1500'), T('2359'));
      expect(list([gap, first], at(11))).toEqual({ now: [100], later: [101] });
      expect(list([gap, first], at(13))).toEqual({ now: [], later: [101] });
      expect(list([gap, first], at(15))).toEqual({ now: [101], later: [] });
    });

    it('a chain of two extensions: one is in effect at each time', () => {
      const second = extension('WARK04', 102, T('0700'), 101, T('1800'), T('2359'));
      const middle = extension('WARK04', 101, T('0600'), 100, T('1200'), T('1800'));
      expect(list([second, middle, first], at(8))).toEqual({ now: [100], later: [101, 102] });
      expect(list([second, middle, first], at(13))).toEqual({ now: [101], later: [102] });
      expect(list([second, middle, first], at(18))).toEqual({ now: [102], later: [] });
    });

    it('a chain whose second extension starts with the first: the original stays until then', () => {
      const middle = extension('WARK04', 101, T('0600'), 100, T('1200'), T('1800'));
      const second = extension('WARK04', 102, T('0700'), 101, T('1200'), T('2359'));
      expect(list([second, middle, first], at(8))).toEqual({ now: [100], later: [102] });
      expect(list([second, middle, first], at(12))).toEqual({ now: [102], later: [] });
    });

    it('a corrected extension that starts later replaces its first issue from its own start', () => {
      const wrong = extension('WARK04', 101, T('0100'), 100, T('0000'), T('1200'));
      const fixed = extension('WARK04', 101, T('0200'), 101, T('1000'), T('2359'));
      expect(list([fixed, wrong, first], at(3))).toEqual({ now: [101], later: [101] });
      expect(swpcInEffect(parseSwpcAlerts([fixed, wrong, first]), at(11)).warnings.map((w) => w.endMs)).toEqual([at(23, 59)]);
    });

    it('both still to come: both are listed, unless the extension starts no later', () => {
      const original = warning('WARK04', 100, T('0000'), T('0900'), T('1200'));
      expect(list([later, original], at(7))).toEqual({ now: [], later: [100, 101] });
      const same = extension('WARK04', 101, T('0600'), 100, T('0900'), T('2359'));
      expect(list([same, original], at(7))).toEqual({ now: [], later: [101] });
    });

    it('cancelled before it starts, it never ends the original', () => {
      expect(list([cxl(102, T('0700'), 101), later, first], at(8))).toEqual({ now: [100], later: [] });
      // The extension would have started at 06:00Z, inside the time of the original.
      const early = extension('WARK04', 101, T('0400'), 100, T('0600'), T('2359'));
      expect(list([cxl(102, T('0500'), 101), early, first], at(7))).toEqual({ now: [100], later: [] });
    });

    it('cancelled after its start, it had replaced the original', () => {
      const early = extension('WARK04', 101, T('0400'), 100, T('0600'), T('2359'));
      expect(list([cxl(102, T('0800'), 101), early, first], at(9))).toEqual({ now: [], later: [] });
      // In the minute of its start counts as after it.
      expect(list([cxl(102, T('0600'), 101), early, first], at(9))).toEqual({ now: [], later: [] });
    });
  });

  describe('a serial that is issued again after its cancellation', () => {
    const again = warning('WARK04', 100, T('0400'), T('0400'), T('1200'));

    it('is in effect again', () => {
      expect(list([again, cxl(102, T('0300'), 100), first], at(5))).toEqual({ now: [100], later: [] });
      expect(list([cxl(102, T('0300'), 100), first], at(5))).toEqual({ now: [], later: [] });
    });

    it('in the same minute, the place in the file decides (newest first)', () => {
      const cancelled = cxl(102, T('0400'), 100);
      expect(list([again, cancelled], at(5)).now).toEqual([100]);
      expect(list([cancelled, again], at(5)).now).toEqual([]);
    });

    it('a watch cancelled and issued again is in effect', () => {
      const day = 'Dec 25:  G1 (Minor)   Dec 26:  G2 (Moderate)';
      const w = (issue: string): SwpcAlertEntry => watch('WATA20', 30, issue, day);
      const c = cancel('WATA20', 31, T('0300'), 30, 'CANCEL WATCH: Geomagnetic Storm Category G1 Predicted');
      const inEffect = (entries: SwpcAlertEntry[]): number | undefined =>
        swpcInEffect(parseSwpcAlerts(entries), at(5)).watch?.watch.issueMs;
      expect(inEffect([w(T('0400')), c, w(T('0000'))])).toBe(at(4));
      expect(inEffect([c, w(T('0000'))])).toBeUndefined();
    });

    it('an extension issued after it replaces it; one from before the cancellation does not', () => {
      const cancelled = cxl(103, T('0300'), 100);
      const newer = extension('WARK04', 104, T('0500'), 100, T('0400'), T('2359'));
      expect(list([newer, again, cancelled, first], at(6)).now).toEqual([104]);
      const older = extension('WARK04', 101, T('0100'), 100, T('0000'), T('0600'));
      expect(list([again, cancelled, older, first], at(7)).now).toEqual([100]);
      // Only the extension was cancelled; the warning is then issued again.
      expect(list([again, cxl(102, T('0300'), 101), older, first], at(7)).now).toEqual([100]);
    });

    it('an extension issued again after its own cancellation replaces the original', () => {
      const cancelled = extension('WARK04', 101, T('0100'), 100, T('0600'), T('2200'));
      const reissued = extension('WARK04', 101, T('0400'), 100, T('0600'), T('2359'));
      const log = [reissued, cxl(103, T('0300'), 101), cancelled, first];
      expect(list(log, at(5))).toEqual({ now: [100], later: [101] });
      expect(list(log, at(6))).toEqual({ now: [101], later: [] });
      expect(list(log, at(7))).toEqual({ now: [101], later: [] });
      expect(swpcInEffect(parseSwpcAlerts(log), at(7)).warnings.map((w) => w.endMs)).toEqual([at(23, 59)]);
    });

    it('a cancellation under another code removes nothing', () => {
      expect(list([cxl(102, T('0300'), 100, 'WARK05'), first], at(5)).now).toEqual([100]);
    });
  });

  describe('a warning that is kept never takes the row of another', () => {
    /** `count` other warnings, each with a later start than the one before it. */
    const others = (count: number, hour: number): SwpcAlertEntry[] =>
      Array.from({ length: count }, (_, i) => {
        const start = T(`${String(hour).padStart(2, '0')}${String(i).padStart(2, '0')}`);
        return warning('WARK05', 200 + i, T('0000'), start, T('2000'), `WARNING: Other ${i}`);
      });
    const rows = (entries: SwpcAlertEntry[], nowMs: number, heading: string): string[] => {
      const text = render(parseSwpcAlerts(entries), nowMs);
      return text.slice(text.indexOf(heading)).split('\n\n')[0].split('\n').slice(1);
    };
    const IN_EFFECT = '**Warnings in effect:**';
    const COMING = '**Warnings issued, not started yet:**';

    it('an original beside ten others: eleven rows and no count', () => {
      const list = rows([later, first, ...others(10, 5)], at(7), IN_EFFECT);
      expect(list).toHaveLength(11);
      expect(list[0]).toContain('- Valid 2026-12-25 00:00Z to 2026-12-25 12:00Z');
      expect(list[10]).toContain('WARNING: Other 9');
    });

    it('beside twelve others, the rest is counted', () => {
      const list = rows([later, first, ...others(12, 5)], at(7), IN_EFFECT);
      expect(list).toHaveLength(12);
      expect(list[10]).toContain('WARNING: Other 9');
      expect(list[11]).toBe('- and 2 more');
    });

    it('with none kept, the limit is ten', () => {
      const list = rows([first, ...others(10, 5)], at(7), IN_EFFECT);
      expect(list).toHaveLength(11);
      expect(list[10]).toBe('- and 1 more');
    });

    it('a correction under its own serial is not a kept one', () => {
      const fixed = extension('WARK04', 100, T('0100'), 100, T('0000'), T('1200'));
      expect(rows([fixed, first, ...others(10, 5)], at(7), IN_EFFECT)[10]).toBe('- and 1 more');
    });

    it('a warning issued again after its cancellation, and one in its last minute', () => {
      const again = warning('WARK04', 100, T('0400'), T('0400'), T('1200'));
      const issuedAgain = rows([again, cxl(102, T('0300'), 100), first, ...others(10, 5)], at(7), IN_EFFECT);
      expect(issuedAgain).toHaveLength(11);
      expect(issuedAgain[10]).toContain('WARNING: Other 9');
      const lastMinute = rows([first, ...others(10, 5)], at(12, 0, 20), IN_EFFECT);
      expect(lastMinute).toHaveLength(11);
      expect(lastMinute[10]).toContain('WARNING: Other 9');
    });

    it('the same in the list of those to come', () => {
      const original = warning('WARK04', 100, T('0000'), T('0800'), T('1200'));
      const list = rows([later, original, ...others(9, 9)], at(7), COMING);
      expect(list).toHaveLength(11);
      expect(list[10]).toContain('(extended)');
    });
  });

  describe('the last minute', () => {
    it.each([
      ['at the named minute', at(12), [100]],
      ['59 s after it', at(12, 0, 59), [100]],
      ['one millisecond before that minute ends', at(12, 1) - 1, [100]],
      ['60 s after it', at(12, 1), []]
    ])('%s', (_label, nowMs, expected) => {
      expect(list([first], nowMs).now).toEqual(expected);
    });

    it('an extension valid to 23:59Z is in effect to midnight, with its end as published', () => {
      const ext = extension('WARK04', 101, T('0600'), 100, T('0000'), T('2359'));
      expect(render(parseSwpcAlerts([ext, first]), at(23, 59, 20))).toContain(
        '- Valid 2026-12-25 00:00Z to 2026-12-25 23:59Z (extended): '
      );
      expect(list([ext, first], at(0, 0, 0, 26)).now).toEqual([]);
    });
  });
});
