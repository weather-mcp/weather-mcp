/**
 * The order of a MeteoAlarm list: the awareness colour first, then the CAP severity, then the expiry
 * (plan-alert-list-order D1). The colour is the level that all countries share; the severity is what each
 * country makes of it. A list is cut at 10 or 25 entries, so the order decides what is shown.
 *
 * Through `get_alerts` with the real `MeteoAlarmService` and a stubbed adapter. Expected texts are literals.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'meteoalarm-colour-order-test';
});

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { compareByColourThenSeverity } from '../../src/utils/alertOrder.js';
import { exchange, SAVED_AT } from '../helpers/meteoAlarmShortList.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const POINTS = {
  dk: { slug: 'denmark', latitude: 55.68, longitude: 12.57 },
  il: { slug: 'israel', latitude: 32.08, longitude: 34.78 }
};

interface Entry {
  event: string;
  severity: string;
  /** Left out of the body when absent (G95). */
  colour?: string;
  sent?: string;
  expires: string;
  areas?: string[];
}

/** Hours after midnight UTC on 25 December, when every made warning is still in force. */
const until = (hour: number, minute = 0): string =>
  `2026-12-25T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+00:00`;

function made(count: number, severity: string, colour: string | undefined, hour: number, label = colour ?? 'none'): Entry[] {
  return Array.from({ length: count }, (_, i) => ({
    event: `${label} ${i + 1}`,
    severity,
    ...(colour === undefined ? {} : { colour }),
    expires: until(hour, i)
  }));
}

/** Each entry is a message of its own, or the copy rule would join them. */
function body(entries: Entry[]): string {
  return JSON.stringify({
    warnings: entries.map(({ event, severity, colour, sent, expires, areas }, i) => ({
      uuid: `uuid-${i}`,
      alert: {
        identifier: `M-${i}`,
        sender: 'https://met.example/',
        sent: sent ?? '2026-12-24T08:00:00+00:00',
        status: 'Actual',
        msgType: 'Alert',
        scope: 'Public',
        info: [
          {
            language: 'en-GB',
            event,
            severity,
            urgency: 'Expected',
            certainty: 'Likely',
            expires,
            area: (areas ?? ['Zone']).map(areaDesc => ({ areaDesc })),
            ...(colour === undefined ? {} : { parameter: [{ valueName: 'awareness_level', value: `2; ${colour}; x` }] })
          }
        ]
      }
    }))
  });
}

async function render(entries: Entry[], detail = 'standard', country: keyof typeof POINTS = 'dk'): Promise<string> {
  const { slug, ...point } = POINTS[country];
  const result = await handleGetAlerts(
    { ...point, detail },
    {} as unknown as NOAAService,
    { get: () => undefined } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    exchange({ [`/api/v1/warnings/feeds-${slug}`]: body(entries) }).service,
    undefined,
    nominatimAnswering(country)
  );
  expect(result).not.toHaveProperty('isError');
  const text = result.content[0].text;
  expect(text).not.toContain('✅');
  return text;
}

/** `event — Colour (Severity)` of each entry shown, in order. */
const headings = (text: string): string[] =>
  [...text.matchAll(/^\S+ \*\*(.*)\*\*(?: — (.*))?\n\n---$/gmu)].map(([, event, level]) => (level ? `${event} — ${level}` : event));
const colours = (text: string): string[] => headings(text).map(line => line.split(' ')[0]);
const times = (count: number, word: string): string[] => Array.from({ length: count }, () => word);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(SAVED_AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a long list keeps the highest colour', () => {
  it('one severity, the yellow ones end first: the orange ones are shown first', async () => {
    const text = await render([...made(12, 'Minor', 'yellow', 1), ...made(3, 'Minor', 'orange', 9)]);
    expect(text).toContain('⚠️ **15 active warnings for Denmark**');
    expect(headings(text).slice(0, 4)).toEqual([
      'orange 1 — Orange (Minor)',
      'orange 2 — Orange (Minor)',
      'orange 3 — Orange (Minor)',
      'yellow 1 — Yellow (Minor)'
    ]);
    expect(headings(text)).toHaveLength(10);
    expect(text).toContain('*…and 5 more warnings, mostly Minor. Use detail="full" to see more.*');
  });

  it('a yellow one with a higher severity stands behind the orange ones', async () => {
    const text = await render([...made(12, 'Moderate', 'yellow', 1), ...made(3, 'Minor', 'orange', 9)]);
    expect(text).toContain('⚠️ **15 active warnings for Denmark**');
    expect(colours(text)).toEqual([...times(3, 'orange'), ...times(7, 'yellow')]);
  });

  it('a higher severity that is left out is named', async () => {
    const text = await render([...made(1, 'Extreme', 'yellow', 1), ...made(11, 'Moderate', 'orange', 9)]);
    expect(colours(text)).toEqual(times(10, 'orange'));
    expect(text).toContain('*…and 2 more warnings (1 orange), mostly Moderate, including 1 Extreme. Use detail="full" to see more.*');
  });

  it('26 at full, and the only orange one ends last: it is shown', async () => {
    const text = await render([...made(25, 'Minor', 'yellow', 1), ...made(1, 'Minor', 'orange', 9)], 'full');
    expect(colours(text)).toEqual(['orange', ...times(24, 'yellow')]);
    expect(text).toContain('*…and 1 more warning, mostly Minor.*');
  });
});

describe('an entry whose colour cannot be used takes the rank of its severity', () => {
  it.each([[undefined], ['white'], ['constructor']])('colour %s', async colour => {
    const text = await render([
      ...made(1, 'Moderate', 'yellow', 1),
      ...made(1, 'Severe', colour, 9, 'severe'),
      ...made(1, 'Minor', colour, 2, 'minor'),
      ...made(1, 'Minor', 'yellow', 3, 'last'),
      ...made(1, 'Extreme', colour, 9, 'extreme'),
      ...made(1, 'Severe', 'red', 9)
    ]);
    // The unreadable `Minor` one is level with yellow, never below it: its earlier expiry decides.
    expect(headings(text).map(line => line.split(' —')[0])).toEqual([
      'extreme 1',
      'red 1',
      'severe 1',
      'yellow 1',
      'minor 1',
      'last 1'
    ]);
  });
});

describe('within one colour', () => {
  it('red before orange at one severity, then the earlier expiry', async () => {
    const text = await render([
      { event: 'orange late', severity: 'Severe', colour: 'orange', expires: until(9) },
      { event: 'orange early', severity: 'Severe', colour: 'orange', expires: until(5) },
      { event: 'red late', severity: 'Severe', colour: 'red', expires: until(9) }
    ]);
    expect(headings(text)).toEqual([
      'red late — Red (Severe)',
      'orange early — Orange (Severe)',
      'orange late — Orange (Severe)'
    ]);
  });
});

describe('the counts at summary', () => {
  it('each line in its own order', async () => {
    const text = await render(
      [...made(1, 'Minor', 'orange', 1), ...made(1, 'Moderate', 'yellow', 2), ...made(1, 'Severe', 'yellow', 3)],
      'summary'
    );
    expect(text).toContain('**By severity:** Severe: 1 | Moderate: 1 | Minor: 1\n**By colour:** Orange: 1 | Yellow: 2\n');
  });

  it('of 26 warnings count every one, past both display limits', async () => {
    const text = await render([...made(25, 'Minor', 'orange', 1), ...made(1, 'Extreme', 'yellow', 9)], 'summary');
    expect(text).toContain('⚠️ **26 active warnings for Denmark**');
    expect(text).toContain('**By severity:** Extreme: 1 | Minor: 25\n**By colour:** Orange: 25 | Yellow: 1\n');
  });

  // Germany has one severity for each colour, and so has Spain with other words: both keys agree.
  it.each([
    [
      'Germany',
      [['Severe', 'red'], ['Moderate', 'orange'], ['Minor', 'yellow']],
      '**By severity:** Severe: 1 | Moderate: 1 | Minor: 1\n**By colour:** Red: 1 | Orange: 1 | Yellow: 1\n'
    ],
    [
      'Spain',
      [['Extreme', 'red'], ['Severe', 'orange'], ['Moderate', 'yellow']],
      '**By severity:** Extreme: 1 | Severe: 1 | Moderate: 1\n**By colour:** Red: 1 | Orange: 1 | Yellow: 1\n'
    ]
  ])('the pairing of %s: list and counts', async (_country, levels, counts) => {
    const entries = levels.flatMap(([severity, colour], i) => made(1, severity, colour, 9 - i));
    expect(colours(await render([...entries].reverse()))).toEqual(['red', 'orange', 'yellow']);
    expect(await render([...entries].reverse(), 'summary')).toContain(counts);
  });
});

describe("Israel's warnings of 13 January 2026", () => {
  // The areas, levels and times of the six messages in force at this instant, from an archived copy of
  // MeteoAlarm's list. `Minor` is yellow in two of them and orange in one.
  const storm = JSON.parse(
    readFileSync(new URL('../fixtures/meteoalarm-israel-storm.json', import.meta.url), 'utf-8')
  ) as Array<Entry & { areas: string[] }>;

  // The instant that the saved messages stand for: at the clock of the other rows all have ended (G67).
  beforeEach(() => {
    vi.setSystemTime(new Date('2026-01-13T03:35:57Z'));
  });

  it('as sent: the orange Minor one before the yellow ones, which end first', async () => {
    expect(headings(await render(storm, 'standard', 'il'))).toEqual([
      'WIND — Orange (Severe)',
      'RAIN-FLOOD — Orange (Severe)',
      'FLOOD — Orange (Severe)',
      'THUNDERSTORM — Orange (Minor)',
      'THUNDERSTORM — Yellow (Minor)',
      'FOG — Yellow (Minor)'
    ]);
  });

  it('made up: one message for each area, 78 in all. full shows 25 orange ones and no yellow one', async () => {
    const text = await render(storm.flatMap((one, i) => one.areas.map((area, j) => ({ ...one, event: `${one.event} ${i}.${j}`, areas: [area] }))), 'full', 'il');
    expect(text).toContain('⚠️ **78 active warnings for Israel**');
    expect(headings(text).filter(line => line.includes('Orange'))).toHaveLength(25);
    expect(headings(text)).toHaveLength(25);
  });
});

describe('compareByColourThenSeverity', () => {
  it('is antisymmetric and transitive for every mix of colour, severity and expiry', () => {
    const entries = ['red', 'orange', 'yellow', 'constructor', undefined].flatMap(colour =>
      ['Extreme', 'Severe', 'Moderate', 'Minor', 'constructor', undefined].flatMap(severity =>
        [until(1), until(2), 'soon', undefined].map(expires => ({ colour, severity, expires }))
      )
    );
    const signs = entries.map(a => entries.map(b => Math.sign(compareByColourThenSeverity(a, b))));
    const faults: string[] = [];
    signs.forEach((row, a) =>
      row.forEach((ab, b) => {
        if (Number.isNaN(ab) || ab + signs[b][a] !== 0) faults.push(`${a} ${b}`);
        if (ab > 0) return;
        // a ≤ b and b ≤ c: then a ≤ c, and a < c when either is strict.
        signs[b].forEach((bc, c) => {
          if (bc <= 0 && signs[a][c] !== (ab + bc < 0 ? -1 : 0)) faults.push(`${a} ${b} ${c}`);
        });
      })
    );
    expect(faults).toEqual([]);
  });
});
