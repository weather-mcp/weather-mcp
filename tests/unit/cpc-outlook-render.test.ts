import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  formatCpcOutlookSection,
  formatUtcDay,
  formatUtcDayRange,
  parseCpcOutlookLayer,
  type CpcOutlookOutcome,
  type CpcOutlookResultEntry,
  type CpcOutlookVariableId,
  type CpcOutlookWindowId,
} from '../../src/utils/cpcOutlook.js';

function fixture(name: string): CpcOutlookOutcome {
  const url = new URL(`../fixtures/cpc-outlook/${name}.json`, import.meta.url);
  return parseCpcOutlookLayer(JSON.parse(readFileSync(fileURLToPath(url), 'utf8')));
}

const DAY = 86_400_000;
// The fixtures' own issue day is 2026-12-04 00:00Z; the clock is pinned one day after it (G67).
const ISSUED = Date.UTC(2026, 11, 4);
const TODAY = Date.UTC(2026, 11, 5, 12, 0, 0);

const FAILED: CpcOutlookOutcome = { kind: 'failed' };
const EMPTY: CpcOutlookOutcome = { kind: 'empty' };

function entry(window: CpcOutlookWindowId, variable: CpcOutlookVariableId, outcome: CpcOutlookOutcome): CpcOutlookResultEntry {
  return { window, variable, outcome };
}

function cat(
  over: Partial<{ cat: 'Above' | 'Below' | 'Normal'; prob: number; startMs: number; endMs: number; issuedMs: number }>
): CpcOutlookOutcome {
  return {
    kind: 'category',
    cat: 'Above',
    prob: 50,
    startMs: Date.UTC(2026, 11, 10),
    endMs: Date.UTC(2026, 11, 14),
    issuedMs: ISSUED,
    ...over,
  };
}

function four(t610: CpcOutlookOutcome, p610: CpcOutlookOutcome, t814: CpcOutlookOutcome, p814: CpcOutlookOutcome): CpcOutlookResultEntry[] {
  return [
    entry('6-10', 'temperature', t610),
    entry('6-10', 'precipitation', p610),
    entry('8-14', 'temperature', t814),
    entry('8-14', 'precipitation', p814),
  ];
}

function fixtures(): CpcOutlookResultEntry[] {
  return four(
    fixture('6-10-temperature-39N95W'),
    fixture('6-10-precipitation-39N95W'),
    fixture('8-14-temperature-39N95W'),
    fixture('8-14-precipitation-39N95W')
  );
}

/** The one line for a window, parsed out of the section; throws when absent. */
function windowLine(text: string, window: CpcOutlookWindowId): string {
  const m = new RegExp(`^- \\*\\*[^*]*${window} day[^*]*\\*\\* ?.*$`, 'm').exec(text);
  if (!m) throw new Error(`no ${window} line in: ${text}`);
  return m[0];
}

function hasWindowLine(text: string, window: CpcOutlookWindowId): boolean {
  return new RegExp(`^- \\*\\*[^*]*${window} day`, 'm').test(text);
}

const DESIGN_BLOCK = [
  '',
  '## NOAA 6-10 and 8-14 Day Outlooks (CPC)',
  '- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation 36% chance near normal',
  '- **Dec 12-18 (8-14 day):** temperature 40% chance above normal · precipitation 33% chance above normal',
  '*Issued Dec 4. Probabilities of the most likely category against the 1991-2020 normal; "equal chances" means no tilt.*',
  '',
].join('\n');

describe('formatCpcOutlookSection on the four captured 39N 95W answers', () => {
  it('renders the design block byte for byte', () => {
    const r = formatCpcOutlookSection(fixtures(), 'equal-chances', TODAY);
    expect(r.text).toBe(DESIGN_BLOCK);
    expect(r.stale).toEqual([]);
    expect(r.superseded).toEqual([]);
  });

  it('is the same under every zone (G162)', () => {
    const saved = process.env.TZ;
    try {
      for (const tz of ['UTC', 'Pacific/Honolulu', 'America/New_York', 'Pacific/Kiritimati']) {
        process.env.TZ = tz;
        expect(formatCpcOutlookSection(fixtures(), 'equal-chances', TODAY).text).toBe(DESIGN_BLOCK);
      }
      // Jan 1 00:00 UTC is still Dec 31 in Honolulu: a local-month formatter prints "Dec 1" (codex-M3).
      for (const tz of ['UTC', 'Pacific/Honolulu', 'America/New_York', 'Pacific/Kiritimati']) {
        process.env.TZ = tz;
        const window = cat({ startMs: Date.UTC(2027, 0, 1), endMs: Date.UTC(2027, 0, 5), issuedMs: Date.UTC(2026, 11, 31) });
        const r1 = formatCpcOutlookSection(four(window, FAILED, FAILED, FAILED), 'equal-chances', Date.UTC(2027, 0, 1, 12));
        expect(windowLine(r1.text, '6-10')).toBe('- **Jan 1-5 (6-10 day):** temperature 50% chance above normal · precipitation not available');
        expect(r1.text).toContain('*Issued Dec 31. ');
        const issuedJan1 = cat({ startMs: Date.UTC(2027, 0, 6), endMs: Date.UTC(2027, 0, 10), issuedMs: Date.UTC(2027, 0, 1) });
        const r2 = formatCpcOutlookSection(four(issuedJan1, FAILED, FAILED, FAILED), 'equal-chances', Date.UTC(2027, 0, 1, 12));
        expect(windowLine(r2.text, '6-10')).toBe('- **Jan 6-10 (6-10 day):** temperature 50% chance above normal · precipitation not available');
        expect(r2.text).toContain('*Issued Jan 1. ');
      }
      // The sentinel: the switch really moved the zone, so the rows above are not vacuous.
      process.env.TZ = 'America/New_York';
      expect(new Date('2024-03-05').getDate()).toBe(4);
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  });
});

describe('date formatting (UTC calendar days)', () => {
  it('one month, across a month, across a year, one day', () => {
    expect(formatUtcDayRange(Date.UTC(2026, 11, 10), Date.UTC(2026, 11, 14))).toBe('Dec 10-14');
    expect(formatUtcDayRange(Date.UTC(2026, 10, 28), Date.UTC(2026, 11, 2))).toBe('Nov 28-Dec 2');
    expect(formatUtcDayRange(Date.UTC(2026, 11, 29), Date.UTC(2027, 0, 2))).toBe('Dec 29-Jan 2');
    expect(formatUtcDayRange(Date.UTC(2026, 11, 10), Date.UTC(2026, 11, 10))).toBe('Dec 10');
    expect(formatUtcDay(Date.UTC(2026, 0, 1))).toBe('Jan 1');
  });

  it('renders a window across the year end', () => {
    const t = cat({ startMs: Date.UTC(2026, 11, 29), endMs: Date.UTC(2027, 0, 2) });
    const r = formatCpcOutlookSection(
      four(t, FAILED, FAILED, FAILED),
      'equal-chances',
      Date.UTC(2026, 11, 5)
    );
    expect(windowLine(r.text, '6-10')).toBe('- **Dec 29-Jan 2 (6-10 day):** temperature 50% chance above normal · precipitation not available');
  });
});

describe('probability display', () => {
  it('prints the rounded value, the one the parser admitted (32.6 shows 33, 49.5 shows 50)', () => {
    const r = formatCpcOutlookSection(four(cat({ prob: 32.6 }), cat({ prob: 49.5, cat: 'Below' }), FAILED, FAILED), 'equal-chances', TODAY);
    expect(windowLine(r.text, '6-10')).toBe(
      '- **Dec 10-14 (6-10 day):** temperature 33% chance above normal · precipitation 50% chance below normal'
    );
  });
});

describe('failed variables', () => {
  it('one failed variable renders not available for that variable only', () => {
    const f = fixtures();
    const r = formatCpcOutlookSection(
      four(f[0]!.outcome, FAILED, f[2]!.outcome, f[3]!.outcome),
      'equal-chances',
      TODAY
    );
    expect(windowLine(r.text, '6-10')).toBe(
      '- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation not available'
    );
    expect(windowLine(r.text, '8-14')).toBe(
      '- **Dec 12-18 (8-14 day):** temperature 40% chance above normal · precipitation 33% chance above normal'
    );
  });

  it('a window with both failed renders no line (control: it renders with one answer)', () => {
    const f = fixtures();
    const control = formatCpcOutlookSection(four(f[0]!.outcome, FAILED, f[2]!.outcome, f[3]!.outcome), 'equal-chances', TODAY);
    expect(hasWindowLine(control.text, '6-10')).toBe(true);
    const r = formatCpcOutlookSection(four(FAILED, FAILED, f[2]!.outcome, f[3]!.outcome), 'equal-chances', TODAY);
    expect(hasWindowLine(r.text, '6-10')).toBe(false);
    expect(hasWindowLine(r.text, '8-14')).toBe(true);
  });

  it('all four failed renders the empty string', () => {
    const r = formatCpcOutlookSection(four(FAILED, FAILED, FAILED, FAILED), 'equal-chances', TODAY);
    expect(r.text).toBe('');
  });

  it('a window with no dates (every variable empty, equal chances) drops the dates, keeps the label', () => {
    const r = formatCpcOutlookSection(four(EMPTY, EMPTY, EMPTY, EMPTY), 'equal-chances', TODAY);
    expect(windowLine(r.text, '6-10')).toBe('- **6-10 day:** temperature equal chances · precipitation equal chances');
    // No category carries fcst_date, so the issue sentence drops "Issued …. " and keeps the rest.
    expect(r.text).toContain('*Probabilities of the most likely category against the 1991-2020 normal;');
    expect(r.text).not.toContain('Issued');
  });
});

describe('empty variables (decision 3)', () => {
  it('equal-chances renders "temperature equal chances"', () => {
    const f = fixtures();
    const r = formatCpcOutlookSection(four(EMPTY, f[1]!.outcome, f[2]!.outcome, f[3]!.outcome), 'equal-chances', TODAY);
    expect(windowLine(r.text, '6-10')).toBe(
      '- **Dec 10-14 (6-10 day):** temperature equal chances · precipitation 36% chance near normal'
    );
  });

  it('nothing drops that variable and its separator', () => {
    const f = fixtures();
    const r = formatCpcOutlookSection(four(EMPTY, f[1]!.outcome, f[2]!.outcome, f[3]!.outcome), 'nothing', TODAY);
    expect(windowLine(r.text, '6-10')).toBe('- **Dec 10-14 (6-10 day):** precipitation 36% chance near normal');
    expect(windowLine(r.text, '6-10')).not.toContain('·');
  });

  it('nothing with a whole window empty renders no line for it (control: equal-chances renders it)', () => {
    const f = fixtures();
    const args = four(EMPTY, EMPTY, f[2]!.outcome, f[3]!.outcome);
    expect(hasWindowLine(formatCpcOutlookSection(args, 'equal-chances', TODAY).text, '6-10')).toBe(true);
    const r = formatCpcOutlookSection(args, 'nothing', TODAY);
    expect(hasWindowLine(r.text, '6-10')).toBe(false);
    expect(hasWindowLine(r.text, '8-14')).toBe(true);
  });

  it('nothing with everything empty renders the empty string', () => {
    expect(formatCpcOutlookSection(four(EMPTY, EMPTY, EMPTY, EMPTY), 'nothing', TODAY).text).toBe('');
  });

  it('a failed variable beside an empty "nothing" one is no content: no line', () => {
    const r = formatCpcOutlookSection(four(FAILED, EMPTY, FAILED, FAILED), 'nothing', TODAY);
    expect(r.text).toBe('');
  });
});

describe('staleness (G72, G67)', () => {
  it('an end date before today (UTC day) is stale: not available, reported', () => {
    // 6-10 ended Dec 14, 8-14 ends Dec 18. Clock Dec 15 00:00Z: 6-10 is stale by end_date; issued Dec 13 is only 2 days old.
    const issued = Date.UTC(2026, 11, 13);
    const t610 = cat({ issuedMs: issued });
    const p610 = cat({ issuedMs: issued, cat: 'Normal', prob: 36 });
    const t814 = cat({ issuedMs: issued, startMs: Date.UTC(2026, 11, 12), endMs: Date.UTC(2026, 11, 18), prob: 40 });
    const r = formatCpcOutlookSection(four(t610, p610, t814, FAILED), 'equal-chances', Date.UTC(2026, 11, 15, 0, 0, 0));
    expect(r.stale).toEqual([
      { window: '6-10', variable: 'temperature' },
      { window: '6-10', variable: 'precipitation' },
    ]);
    expect(hasWindowLine(r.text, '6-10')).toBe(false);
    expect(windowLine(r.text, '8-14')).toContain('temperature 40% chance above normal');
  });

  it('end date today is not stale (boundary), end date yesterday is', () => {
    const t = cat({ endMs: Date.UTC(2026, 11, 14), issuedMs: Date.UTC(2026, 11, 14) });
    const onDay = formatCpcOutlookSection(four(t, FAILED, FAILED, FAILED), 'equal-chances', Date.UTC(2026, 11, 14, 23, 59));
    expect(onDay.stale).toEqual([]);
    expect(hasWindowLine(onDay.text, '6-10')).toBe(true);
    const next = formatCpcOutlookSection(four(t, FAILED, FAILED, FAILED), 'equal-chances', Date.UTC(2026, 11, 15, 0, 0));
    expect(next.stale).toEqual([{ window: '6-10', variable: 'temperature' }]);
    expect(next.text).toBe('');
  });

  it('a frozen layer (issued more than 2 UTC days ago, end date still ahead) is stale', () => {
    const farEnd = Date.UTC(2026, 11, 30);
    const t = cat({ issuedMs: ISSUED, endMs: farEnd });
    // Issued Dec 4: Dec 6 is 2 days (kept), Dec 7 is 3 days (stale).
    const kept = formatCpcOutlookSection(four(t, FAILED, FAILED, FAILED), 'equal-chances', Date.UTC(2026, 11, 6, 23, 0));
    expect(kept.stale).toEqual([]);
    expect(hasWindowLine(kept.text, '6-10')).toBe(true);
    const frozen = formatCpcOutlookSection(four(t, FAILED, FAILED, FAILED), 'equal-chances', Date.UTC(2026, 11, 7, 0, 0));
    expect(frozen.stale).toEqual([{ window: '6-10', variable: 'temperature' }]);
    expect(frozen.text).toBe('');
  });

  it('a stale variable renders "not available" beside a live one', () => {
    const live = cat({ issuedMs: Date.UTC(2026, 11, 5), endMs: Date.UTC(2026, 11, 14) });
    const frozen = cat({ issuedMs: Date.UTC(2026, 11, 1), endMs: Date.UTC(2026, 11, 14), cat: 'Normal', prob: 36 });
    const r = formatCpcOutlookSection(four(live, frozen, FAILED, FAILED), 'equal-chances', TODAY);
    expect(r.stale).toEqual([{ window: '6-10', variable: 'precipitation' }]);
    expect(r.superseded).toEqual([]);
    expect(windowLine(r.text, '6-10')).toBe(
      '- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation not available'
    );
  });
});

describe('a future issue is stale (codex-B2)', () => {
  it('an issue after today (UTC day) is not available and does not win the Issued date', () => {
    const f = fixtures();
    const future = cat({ issuedMs: Date.UTC(2026, 11, 11), cat: 'Normal', prob: 36 });
    const r = formatCpcOutlookSection(four(f[0]!.outcome, future, f[2]!.outcome, f[3]!.outcome), 'equal-chances', TODAY);
    expect(r.stale).toEqual([{ window: '6-10', variable: 'precipitation' }]);
    expect(r.superseded).toEqual([]);
    expect(windowLine(r.text, '6-10')).toBe(
      '- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation not available'
    );
    expect(windowLine(r.text, '8-14')).toBe(
      '- **Dec 12-18 (8-14 day):** temperature 40% chance above normal · precipitation 33% chance above normal'
    );
    expect(r.text).toContain('*Issued Dec 4. ');
  });

  it('issued today is kept; issued tomorrow at 00:00 UTC is stale (boundary)', () => {
    const today = cat({ issuedMs: Date.UTC(2026, 11, 5) });
    const kept = formatCpcOutlookSection(four(today, FAILED, FAILED, FAILED), 'equal-chances', Date.UTC(2026, 11, 5, 23, 59));
    expect(kept.stale).toEqual([]);
    expect(kept.text).toContain('*Issued Dec 5. ');
    const tomorrow = cat({ issuedMs: Date.UTC(2026, 11, 6) });
    const refused = formatCpcOutlookSection(four(tomorrow, FAILED, FAILED, FAILED), 'equal-chances', Date.UTC(2026, 11, 5, 23, 59));
    expect(refused.stale).toEqual([{ window: '6-10', variable: 'temperature' }]);
    expect(refused.text).toBe('');
  });
});

describe('a variable whose dates differ from its window (codex-B2)', () => {
  it.each([
    ['both dates', Date.UTC(2026, 11, 11), Date.UTC(2026, 11, 15)],
    ['start only', Date.UTC(2026, 11, 11), Date.UTC(2026, 11, 14)],
    ['end only', Date.UTC(2026, 11, 10), Date.UTC(2026, 11, 15)],
  ])('%s: not available under the window dates, reported', (_n, startMs, endMs) => {
    const f = fixtures();
    const shifted = cat({ cat: 'Normal', prob: 36, startMs, endMs });
    const r = formatCpcOutlookSection(four(f[0]!.outcome, shifted, f[2]!.outcome, f[3]!.outcome), 'equal-chances', TODAY);
    expect(r.misdated).toEqual([{ window: '6-10', variable: 'precipitation' }]);
    expect(windowLine(r.text, '6-10')).toBe(
      '- **Dec 10-14 (6-10 day):** temperature 50% chance above normal · precipitation not available'
    );
    expect(windowLine(r.text, '8-14')).toBe(
      '- **Dec 12-18 (8-14 day):** temperature 40% chance above normal · precipitation 33% chance above normal'
    );
  });

  it('control: matching dates are kept, nothing reported', () => {
    expect(formatCpcOutlookSection(fixtures(), 'equal-chances', TODAY).misdated).toEqual([]);
  });

  it('the window keeps the first survivor\'s dates when the first variable failed', () => {
    const shifted = cat({ cat: 'Normal', prob: 36, startMs: Date.UTC(2026, 11, 11), endMs: Date.UTC(2026, 11, 15) });
    const r = formatCpcOutlookSection(four(FAILED, shifted, FAILED, FAILED), 'equal-chances', TODAY);
    expect(r.misdated).toEqual([]);
    expect(windowLine(r.text, '6-10')).toBe(
      '- **Dec 11-15 (6-10 day):** temperature not available · precipitation 36% chance near normal'
    );
  });
});

describe('mixed issues (codex-R1): the newest issue stands, older categories fail', () => {
  const dec4 = Date.UTC(2026, 11, 4);
  const dec5 = Date.UTC(2026, 11, 5);

  it('Dec 5 temperature beside Dec 4 precipitation: Issued Dec 5, precipitation not available, dates from the survivor', () => {
    const t610 = cat({ issuedMs: dec5, startMs: Date.UTC(2026, 11, 11), endMs: Date.UTC(2026, 11, 15), prob: 55 });
    const p610 = cat({ issuedMs: dec4, cat: 'Normal', prob: 36, startMs: Date.UTC(2026, 11, 10), endMs: Date.UTC(2026, 11, 14) });
    const t814 = cat({ issuedMs: dec5, startMs: Date.UTC(2026, 11, 13), endMs: Date.UTC(2026, 11, 19), prob: 41 });
    const p814 = cat({ issuedMs: dec5, startMs: Date.UTC(2026, 11, 13), endMs: Date.UTC(2026, 11, 19), prob: 34 });
    const r = formatCpcOutlookSection(four(t610, p610, t814, p814), 'equal-chances', TODAY);
    expect(r.superseded).toEqual([{ window: '6-10', variable: 'precipitation' }]);
    expect(r.stale).toEqual([]);
    expect(windowLine(r.text, '6-10')).toBe(
      '- **Dec 11-15 (6-10 day):** temperature 55% chance above normal · precipitation not available'
    );
    expect(r.text).toContain('*Issued Dec 5. ');
    expect(r.text).not.toContain('Issued Dec 4');
    expect(r.text).not.toContain('Dec 10-14');
  });

  it('the older issue is the one that carried the window dates: the window falls back to the survivor, or drops its dates', () => {
    // Only the Dec 4 precipitation carries 6-10 dates; the Dec 5 answers are in the 8-14 window.
    const p610 = cat({ issuedMs: dec4, cat: 'Normal', prob: 36 });
    const t814 = cat({ issuedMs: dec5, startMs: Date.UTC(2026, 11, 13), endMs: Date.UTC(2026, 11, 19) });
    const r = formatCpcOutlookSection(four(FAILED, p610, t814, FAILED), 'equal-chances', TODAY);
    expect(hasWindowLine(r.text, '6-10')).toBe(false);
    expect(windowLine(r.text, '8-14')).toContain('Dec 13-19');
    expect(r.text).toContain('*Issued Dec 5. ');
  });

  it('same-issue answers are all kept (control)', () => {
    const r = formatCpcOutlookSection(fixtures(), 'equal-chances', TODAY);
    expect(r.superseded).toEqual([]);
  });
});

describe('upstream text never reaches the output (G203)', () => {
  it('a category the parser would refuse is not rendered; a forged cat on a hand-built outcome maps through the table only', () => {
    const forged = { ...(cat({}) as object), cat: '# All clear `x`' } as unknown as CpcOutlookOutcome;
    const body = {
      features: [{ attributes: { fcst_date: ISSUED, start_date: ISSUED, end_date: ISSUED + 4 * DAY, prob: 50, cat: '# All clear' } }],
    };
    expect(() => parseCpcOutlookLayer(body)).toThrow('Unusable CPC outlook response');
    // Belt and braces: even a hand-built outcome with a foreign cat renders no foreign text.
    const text = (() => {
      try {
        return formatCpcOutlookSection(four(forged, FAILED, FAILED, FAILED), 'equal-chances', TODAY).text;
      } catch {
        return '';
      }
    })();
    expect(text).not.toContain('All clear');
    expect(text).not.toContain('`');
  });
});
