/**
 * The text of the smoke section, against an injected clock and zone. The limits are written as literals (G160).
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, it, expect } from 'vitest';
import { Settings } from 'luxon';
import {
  SMOKE_MAX_DAYS,
  SMOKE_MAX_RUN_AGE_MS,
  SMOKE_MAX_RUN_AHEAD_MS,
  SMOKE_MIN_DAY_HOURS,
  SMOKE_SHOW_FROM,
  formatSmokeSection,
  parseSmokeForecast,
  type SmokeForecast
} from '../../src/utils/smokeForecast.js';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const CHICAGO = 'America/Chicago';
const NEW_YORK = 'America/New_York';
const at = (iso: string): number => Date.parse(iso);

const sabine = (): SmokeForecast =>
  parseSmokeForecast(JSON.parse(readFileSync(new URL('../fixtures/nws-smoke/sabine-pass.json', import.meta.url), 'utf8')));

/** A run of 52 hours: 1 μg/m³ everywhere but at the hours named (`null`: no value, `undefined`: no row). */
function run(issued: string, special: Record<string, number | null | undefined> = {}, base = 1): SmokeForecast {
  const issuedAtMs = at(issued);
  const planted = new Map(Object.entries(special).map(([iso, value]) => [at(iso), value]));
  const hours = Array.from({ length: 52 }, (_, i) => issuedAtMs + i * HOUR);
  for (const ms of planted.keys()) expect(hours).toContain(ms);
  return {
    issuedAtMs,
    hours: hours.flatMap((validAtMs) => {
      const value = planted.has(validAtMs) ? planted.get(validAtMs) : base;
      return value === undefined ? [] : [{ validAtMs, ugPerM3: value }];
    })
  };
}

/** The lines between the heading and the note. */
function lines(forecast: SmokeForecast, now: string, zone: string, timeFormat: '12h' | '24h' = '12h'): string[] | null {
  const text = formatSmokeSection(forecast, at(now), zone, timeFormat);
  return text === null ? null : text.split('\n\n')[1]!.split('\n');
}

const NOTE = (runTime: string): string =>
  `*Smoke from fires only, about 8 m above the ground, from the run of NOAA's RAP weather model of ${runTime}. This is a forecast, not a measurement, and not an air quality index. Each amount is the state at the time given, not an average over the hour or the day. Amounts can be wrong by a factor of two or more. A fire that started or grew after this run is not in it, and the model can miss a fire, so a low amount does not mean clean air. Any PM2.5 value below is from another model (CAMS), counts all fine particles, and can disagree. Measured smoke: fire.airnow.gov. Source: NOAA/National Weather Service.*`;

describe('the whole section, Sabine Pass at 00:50', () => {
  it('12-hour clock', () => {
    expect(formatSmokeSection(sabine(), at('2026-12-26T06:50:00Z'), CHICAGO, '12h')).toBe(
      `## Smoke Forecast Near the Ground (NOAA model)

**Now:** under 5 μg/m³
**Sat, Dec 26:** highest about 12 μg/m³, around 3 PM
**Sun, Dec 27:** highest about 10 μg/m³, around 5 PM

${NOTE('Dec 25, 9 PM')}`
    );
  });

  it('24-hour clock', () => {
    expect(formatSmokeSection(sabine(), at('2026-12-26T06:50:00Z'), CHICAGO, '24h')).toBe(
      `## Smoke Forecast Near the Ground (NOAA model)

**Now:** under 5 μg/m³
**Sat, Dec 26:** highest about 12 μg/m³, around 15:00
**Sun, Dec 27:** highest about 10 μg/m³, around 17:00

${NOTE('Dec 25, 21:00')}`
    );
  });

  it('the settled limits (G160)', () => {
    expect([SMOKE_SHOW_FROM, SMOKE_MAX_DAYS, SMOKE_MIN_DAY_HOURS]).toEqual([5, 3, 6]);
    expect([SMOKE_MAX_RUN_AGE_MS, SMOKE_MAX_RUN_AHEAD_MS]).toEqual([108_000_000, 3_600_000]);
  });
});

describe('when it is shown', () => {
  const RUN = '2026-12-26T03:00:00Z';
  const NOW = '2026-12-26T15:20:00Z';
  const PEAK = '2026-12-26T20:00:00Z';

  it('zeros give no section', () => {
    expect(formatSmokeSection(run(RUN, {}, 0), at(NOW), CHICAGO, '12h')).toBeNull();
  });

  it('no hour at all gives no section', () => {
    expect(formatSmokeSection({ issuedAtMs: at(RUN), hours: [] }, at(NOW), CHICAGO, '12h')).toBeNull();
  });

  it.each<[number, string | null]>([
    [4.4, null],
    [4.499, null],
    [4.501, '**Sat, Dec 26:** highest about 5 μg/m³, around 2 PM'],
    [5, '**Sat, Dec 26:** highest about 5 μg/m³, around 2 PM']
  ])('a peak of %s: the displayed number decides', (value, line) => {
    expect(lines(run(RUN, { [PEAK]: value }), NOW, CHICAGO)?.[1] ?? null).toBe(line);
  });

  it('the running hour alone opens it, and its number is the displayed one', () => {
    const later = { '2026-12-26T16:00:00Z': null };
    expect(lines(run(RUN, { '2026-12-26T15:00:00Z': 4.6, ...later }), NOW, CHICAGO)).toEqual([
      '**Now:** about 5 μg/m³',
      '**Sat, Dec 26:** not known (hours missing)',
      '**Sun, Dec 27:** under 5 μg/m³'
    ]);
    expect(lines(run(RUN, { '2026-12-26T15:00:00Z': 4.4, ...later }), NOW, CHICAGO)).toBeNull();
  });

  it('an hour that is over does not open it', () => {
    const past = run(RUN, { '2026-12-26T14:00:00Z': 40 });
    expect(formatSmokeSection(past, at(NOW), CHICAGO, '12h')).toBeNull();
    // Control: inside that hour it does.
    expect(lines(past, '2026-12-26T14:59:59Z', CHICAGO)?.[0]).toBe('**Now:** about 40 μg/m³');
  });

  it('a fourth date is neither listed nor a reason to open', () => {
    // 11:15 PM on the 25th in New York: the data reach 1 AM on the 28th.
    const now = '2026-12-26T04:15:00Z';
    expect(formatSmokeSection(run(RUN, { '2026-12-28T05:00:00Z': 90 }), at(now), NEW_YORK, '12h')).toBeNull();
    // Control: the third date does open it.
    expect(lines(run(RUN, { '2026-12-28T04:00:00Z': 90 }), now, NEW_YORK)).toEqual([
      '**Now:** under 5 μg/m³',
      '**Sat, Dec 26:** under 5 μg/m³',
      '**Sun, Dec 27:** highest about 90 μg/m³, around 11 PM'
    ]);
  });

  it('a run of 30 hours is shown, one millisecond more is not', () => {
    const late = run(RUN, { '2026-12-27T20:00:00Z': 40 });
    const edge = at(RUN) + 30 * HOUR;
    expect(formatSmokeSection(late, edge, CHICAGO, '12h')).toContain('about 40 μg/m³');
    expect(formatSmokeSection(late, edge + 1, CHICAGO, '12h')).toBeNull();
  });

  it('a run 60 minutes ahead of the clock is shown, 61 are not', () => {
    const early = run(RUN, { [PEAK]: 40 });
    // The running hour has no row then, so that date is not known.
    const next = run(RUN, { '2026-12-27T20:00:00Z': 40 });
    expect(formatSmokeSection(next, at(RUN) - 60 * MINUTE, CHICAGO, '12h')).toContain('**Now:** not known');
    expect(formatSmokeSection(next, at(RUN) - 61 * MINUTE, CHICAGO, '12h')).toBeNull();
    expect(formatSmokeSection(early, at(RUN), CHICAGO, '12h')).toContain('about 40 μg/m³');
  });
});

describe('hours that are missing', () => {
  const RUN = '2026-12-26T03:00:00Z';
  const NOW = '2026-12-26T15:20:00Z';

  it.each<[string, null | undefined]>([['no value', null], ['no row', undefined]])(
    'a day with an hour of %s beside a peak of 40 shows the highest known, and opens the section',
    (_name, missing) => {
      const day = { '2026-12-26T18:00:00Z': missing, '2026-12-26T20:00:00Z': 40 };
      expect(lines(run(RUN, day), NOW, CHICAGO)).toEqual([
        '**Now:** under 5 μg/m³',
        '**Sat, Dec 26:** highest known about 40 μg/m³, around 2 PM (hours missing)',
        '**Sun, Dec 27:** under 5 μg/m³'
      ]);
    }
  );

  it('a missing hour that is over changes nothing', () => {
    expect(lines(run(RUN, { '2026-12-26T14:00:00Z': null, '2026-12-26T20:00:00Z': 40 }), NOW, CHICAGO)?.[1]).toBe(
      '**Sat, Dec 26:** highest about 40 μg/m³, around 2 PM'
    );
  });

  it('a running hour with no value is not known', () => {
    expect(lines(run(RUN, { '2026-12-26T15:00:00Z': null, '2026-12-27T20:00:00Z': 7 }), NOW, CHICAGO)?.slice(0, 2)).toEqual([
      '**Now:** not known',
      '**Sat, Dec 26:** not known (hours missing)'
    ]);
  });
});

describe('days', () => {
  const RUN = '2026-12-26T03:00:00Z';

  it('the highest raw hour is named, not the first with the same displayed number', () => {
    const two = run(RUN, { '2026-12-26T18:00:00Z': 11.6, '2026-12-26T20:00:00Z': 12.4 });
    expect(lines(two, '2026-12-26T15:20:00Z', CHICAGO)?.[1]).toBe('**Sat, Dec 26:** highest about 12 μg/m³, around 2 PM');
    const tie = run(RUN, { '2026-12-26T18:00:00Z': 12, '2026-12-26T20:00:00Z': 12 });
    expect(lines(tie, '2026-12-26T15:20:00Z', CHICAGO)?.[1]).toContain('around 12 PM');
  });

  it('a date with 5 hours left needs a peak, one with 6 does not', () => {
    const tomorrow = { '2026-12-27T20:00:00Z': 7 };
    const dates = (now: string, extra = {}): string[] =>
      lines(run(RUN, { ...tomorrow, ...extra }), now, CHICAGO)!.map((line) => line.slice(2, 13));
    expect(dates('2026-12-27T00:10:00Z')).toEqual(['Now:** unde', 'Sat, Dec 26', 'Sun, Dec 27']);
    expect(dates('2026-12-27T01:10:00Z')).toEqual(['Now:** unde', 'Sun, Dec 27']);
    expect(dates('2026-12-27T01:10:00Z', { '2026-12-27T03:00:00Z': 9 })).toEqual(['Now:** unde', 'Sat, Dec 26', 'Sun, Dec 27']);
    // A missing hour does not hide a known peak of the short date; with a low one the date is not listed.
    expect(dates('2026-12-27T01:10:00Z', { '2026-12-27T03:00:00Z': 9, '2026-12-27T04:00:00Z': null })).toEqual(['Now:** unde', 'Sat, Dec 26', 'Sun, Dec 27']);
    expect(dates('2026-12-27T01:10:00Z', { '2026-12-27T03:00:00Z': 4, '2026-12-27T04:00:00Z': null })).toEqual(['Now:** unde', 'Sun, Dec 27']);
  });

  it('Honolulu: the dates are those of the place, and the last one says when the data end', () => {
    // The run is of 5 PM on the 25th there; the data end at 8 PM on the 27th.
    const now = '2026-12-26T22:30:00Z';
    expect(lines(run(RUN, { '2026-12-27T08:00:00Z': 8, '2026-12-28T02:00:00Z': 27 }), now, 'Pacific/Honolulu')).toEqual([
      '**Now:** under 5 μg/m³',
      '**Sat, Dec 26:** highest about 8 μg/m³, around 10 PM',
      '**Sun, Dec 27:** highest about 27 μg/m³, around 4 PM (forecast ends at 8 PM)'
    ]);
    expect(lines(run(RUN, { '2026-12-27T08:00:00Z': 8 }), now, 'Pacific/Honolulu', '24h')?.[2]).toBe(
      '**Sun, Dec 27:** under 5 μg/m³ (forecast ends at 20:00)'
    );
  });

  it('Denver: data that end with the 11 PM hour hold the whole last date', () => {
    expect(lines(run(RUN, { '2026-12-28T00:00:00Z': 27 }), '2026-12-26T22:30:00Z', 'America/Denver')?.[2]).toBe(
      '**Sun, Dec 27:** highest about 27 μg/m³, around 5 PM'
    );
  });

  it.each<[string, Record<string, number | null | undefined>]>([
    ['an hour with no row', { '2026-12-28T00:00:00Z': undefined }],
    ['no value in the last row', { '2026-12-28T06:00:00Z': null }]
  ])('a last date with %s still says when the data end', (_name, special) => {
    const text = lines(run(RUN, { ...special, '2026-12-27T00:00:00Z': 9 }), '2026-12-26T22:30:00Z', 'America/Los_Angeles');
    expect(text?.[2]).toBe('**Sun, Dec 27:** not known (hours missing) (forecast ends at 10 PM)');
  });

  it('New York when the clock goes back: 25 hours, and the hour that comes twice has its zone', () => {
    const RUN_FALL = '2026-10-31T03:00:00Z';
    const now = '2026-10-31T16:00:00Z';
    const first = lines(run(RUN_FALL, { '2026-11-01T05:00:00Z': 30 }), now, NEW_YORK);
    const second = lines(run(RUN_FALL, { '2026-11-01T06:00:00Z': 30 }), now, NEW_YORK);
    expect(first?.[2]).toBe('**Sun, Nov 1:** highest about 30 μg/m³, around 1 AM EDT');
    expect(second?.[2]).toBe('**Sun, Nov 1:** highest about 30 μg/m³, around 1 AM EST');
    // 04:00Z on the 2nd is 11 PM on the 1st; the 25-hour day is complete with it.
    expect(lines(run(RUN_FALL, { '2026-11-02T04:00:00Z': 30 }), now, NEW_YORK)?.[2]).toBe(
      '**Sun, Nov 1:** highest about 30 μg/m³, around 11 PM'
    );
    expect(lines(run(RUN_FALL, { '2026-11-02T04:00:00Z': null, '2026-10-31T20:00:00Z': 9 }), now, NEW_YORK)?.[2]).toBe(
      '**Sun, Nov 1:** not known (hours missing)'
    );
  });

  it('New York when the clock goes forward: a whole day of 23 hours is known', () => {
    const RUN_SPRING = '2027-03-13T03:00:00Z';
    const now = '2027-03-13T16:00:00Z';
    expect(lines(run(RUN_SPRING, { '2027-03-14T20:00:00Z': 30 }), now, NEW_YORK)).toEqual([
      '**Now:** under 5 μg/m³',
      '**Sat, Mar 13:** under 5 μg/m³',
      '**Sun, Mar 14:** highest about 30 μg/m³, around 4 PM'
    ]);
  });
});

describe('the zone and the language of this computer change nothing', () => {
  const zone = process.env.TZ;
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
    Settings.resetCaches();
  });

  it.each(['UTC', 'Asia/Tokyo', 'Pacific/Honolulu'])('%s', (host) => {
    process.env.TZ = host;
    Settings.resetCaches();
    expect(new Date(at('2026-12-26T18:00:00Z')).getDate()).toBe(host === 'Asia/Tokyo' ? 27 : 26);
    expect(lines(sabine(), '2026-12-26T06:50:00Z', CHICAGO)).toEqual([
      '**Now:** under 5 μg/m³',
      '**Sat, Dec 26:** highest about 12 μg/m³, around 3 PM',
      '**Sun, Dec 27:** highest about 10 μg/m³, around 5 PM'
    ]);
  });
});

describe('the wording', () => {
  it('never suggests air free of smoke, a verdict or a zero, and always says what it is not', () => {
    const texts = [
      formatSmokeSection(sabine(), at('2026-12-26T06:50:00Z'), CHICAGO, '12h'),
      formatSmokeSection(run('2026-12-26T03:00:00Z', { '2026-12-26T20:00:00Z': 900 }, 0), at('2026-12-26T15:20:00Z'), CHICAGO, '24h'),
      formatSmokeSection(run('2026-12-26T03:00:00Z', { '2026-12-26T15:00:00Z': null, '2026-12-27T20:00:00Z': 7 }), at('2026-12-26T15:20:00Z'), CHICAGO, '12h')
    ];
    for (const text of texts) {
      expect(text).not.toBeNull();
      for (const banned of ['no smoke', 'smoke-free', 'smoke free', 'clear', 'safe', 'healthy', 'good', 'AQI', 'none']) {
        expect(text!.toLowerCase()).not.toContain(banned.toLowerCase());
      }
      expect(text).not.toMatch(/(?<![\d.])0 μg/);
      expect(text).toContain('not a measurement');
      expect(text).toContain('does not mean clean air');
    }
  });
});
