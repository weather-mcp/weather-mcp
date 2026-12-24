/**
 * get_alerts (NOAA arm): a message that NWS marks as not real is shown, and shown as a test
 * (plan-nws-test-messages D4 to D7).
 *
 * NWS lists messages with the status Test beside the real alerts. One of them, on 2026-12-17, was a
 * Tsunami Warning for the whole West Coast. Such a message is never left out: it keeps its entry,
 * takes an ℹ️ heading that says it is a test, sorts last, and is counted apart. A list with only
 * marked messages is not an all-clear. An absent or unreadable status changes nothing.
 *
 * Fixtures: nws-alerts-test-status.json (the tsunami test and the Montgomery County monitoring
 * message) and nws-alerts-message-type.json (real alerts and cancellations).
 */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';

type Props = Record<string, unknown>;

function records(name: string): Props[] {
  const body = JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8')) as {
    features: Array<{ properties: Props }>;
  };
  return body.features.map((f) => f.properties);
}

const [TSUNAMI_TEST, KEEPALIVE] = records('nws-alerts-test-status') as [Props, Props];
/** Severe cancellation, Moderate alert, Minor update, Minor cancellation. */
const [WATCH_CANCEL, GALE, SCA_UPDATE, TORNADO_CANCEL] = records('nws-alerts-message-type') as [Props, Props, Props, Props];

const DETAILS = ['summary', 'standard', 'full'] as const;
const NOTE = '*NWS sent this message with the status Test. It is not a real alert.*';
const TSUNAMI_HEADING = 'ℹ️ **TEST, not a real alert: Tsunami Warning**';
const KEEPALIVE_HEADING = 'ℹ️ **TEST, not a real alert: Test Message**';
const ONLY_ONE =
  'ℹ️ **Every message that NWS sent for this location is marked Test (1 message).** *It is listed below. This is not an all-clear.*';
/** What only a real alert, a real cancellation or an empty answer may print (G62: constructs, not words). */
const NEVER_FOR_TESTS = [
  '✅ **',
  '⚠️ **',
  'active alert',
  'currently clear',
  'clear of',
  '**No active',
  '**No weather',
  'It is no longer in effect',
  'cancelled',
  '✖️',
  '🔴 **',
  '🟠 **',
  '🟡 **',
  '🔵 **',
  '⚪ **',
];

/** A copy of a record; a key given as `undefined` is removed, so the field is truly absent. */
function withProps(record: Props, changes: Props): Props {
  const out: Props = { ...record, ...changes };
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) delete out[key];
  }
  return out;
}

const area = (record: Props, areaDesc: string): Props => withProps(record, { areaDesc });

function noaaStub(properties: Props[]): NOAAService {
  return {
    getStations: vi.fn(async () => ({ features: [{ properties: { timeZone: 'America/Los_Angeles' } }] })),
    getAlerts: vi.fn(async () => ({
      updated: '2026-12-17T17:31:00+00:00',
      features: properties.map((p) => ({ properties: p })),
    })),
  } as unknown as NOAAService;
}

async function run(properties: Props[], opts: Props = {}): ReturnType<typeof handleGetAlerts> {
  return handleGetAlerts(
    { latitude: 37.7749, longitude: -122.4194, ...opts },
    noaaStub(properties),
    {} as unknown as LocationStore,
    {} as unknown as GeocodingService
  );
}

const render = async (properties: Props[], opts: Props = {}): Promise<string> =>
  (await run(properties, opts)).content[0].text;

const HEADING = /^(?:🔴|🟠|🟡|🔵|⚪|✖️|ℹ️) \*\*(?!Every message).*$/gmu;
const headings = (text: string): string[] => text.match(HEADING) ?? [];
const areas = (text: string): string[] => [...text.matchAll(/^\*\*Area:\*\* (.*)$/gm)].map((m) => m[1]);
const statusLine = (text: string): string => /^\*\*Status:\*\* .*$/m.exec(text)?.[0] ?? '';
/** The count line, or the line in its place: the first text after the header block. */
const countLine = (text: string): string => /\n\n((?:⚠️|✅|ℹ️) \*\*.*)\n\n/u.exec(text)?.[1] ?? '';

/** One entry, from its heading to the next heading or the footer (G96). */
function blockOf(text: string, heading: string): string {
  const starts = [...text.matchAll(HEADING)];
  const at = starts.findIndex((m) => m[0] === heading);
  expect(at).toBeGreaterThanOrEqual(0);
  const end = starts[at + 1]?.index ?? text.lastIndexOf('---\n*Data source');
  return text.slice(starts[at].index, end);
}

describe('only messages marked as a test', () => {
  for (const detail of DETAILS) {
    for (const active_only of [true, false]) {
      it(`the tsunami test, ${detail}, active_only ${active_only}: marked, and no all-clear`, async () => {
        const result = await run([TSUNAMI_TEST], { detail, active_only });
        const text = result.content[0].text;

        expect(text).toContain(`\n\n${ONLY_ONE}\n\n${TSUNAMI_HEADING}\n\n${NOTE}\n\n---\n**Headline:** TEST Tsunami Warning issued `);
        expect(countLine(text)).toBe(ONLY_ONE);
        expect(headings(text)).toEqual([TSUNAMI_HEADING]);
        for (const words of NEVER_FOR_TESTS) {
          expect(text).not.toContain(words);
        }
        expect(statusLine(text)).toBe(
          active_only ? '**Status:** Active messages only' : '**Status:** Active and ended messages'
        );
        // The rest of the entry prints as it does for a real alert.
        expect(text).toContain('**Severity:** Extreme | **Urgency:** Immediate | **Certainty:** Likely\n');
        expect(text).toContain('**Area:** San Francisco; San Francisco Bay Shoreline; San Francisco Peninsula Coast\n');
        expect(text).toContain('**Expires:** ');
        expect(text).toContain('**Sender:** NWS National Tsunami Warning Center\n');
        expect(text.includes('**Description:**')).toBe(detail === 'full');
        expect('isError' in result).toBe(false);
      });
    }
  }

  it('below the heading, the entry equals that of the same record with the status Actual', async () => {
    const below = (block: string): string => block.slice(block.indexOf('\n---\n'));
    for (const detail of DETAILS) {
      const marked = blockOf(await render([TSUNAMI_TEST], { detail }), TSUNAMI_HEADING);
      const real = blockOf(
        await render([withProps(TSUNAMI_TEST, { status: 'Actual' })], { detail }),
        '🔴 **Tsunami Warning**'
      );
      expect(below(marked)).toBe(below(real));
      expect(below(marked).length).toBeGreaterThan(200);
    }
  });

  it('several messages and several statuses', async () => {
    const text = await render([
      withProps(KEEPALIVE, { status: 'Draft' }),
      withProps(KEEPALIVE, { status: 'System' }),
      withProps(KEEPALIVE, { status: 'Exercise' }),
    ]);
    expect(countLine(text)).toBe(
      'ℹ️ **Every message that NWS sent for this location is marked Exercise, System or Draft (3 messages).** *They are listed below. This is not an all-clear.*'
    );
    expect(headings(text)).toEqual([
      'ℹ️ **DRAFT, not a real alert: Test Message**',
      'ℹ️ **SYSTEM MESSAGE, not a real alert: Test Message**',
      'ℹ️ **EXERCISE, not a real alert: Test Message**',
    ]);
    for (const status of ['Draft', 'System', 'Exercise']) {
      expect(text).toContain(`*NWS sent this message with the status ${status}. It is not a real alert.*`);
    }
  });

  it('500 test messages do not become an all-clear', async () => {
    const text = await render(Array.from({ length: 500 }, () => KEEPALIVE), { active_only: false, detail: 'summary' });
    expect(countLine(text)).toBe(
      'ℹ️ **Every message that NWS sent for this location is marked Test (500 messages).** *They are listed below. This is not an all-clear.*'
    );
    expect(headings(text)).toHaveLength(500);
    expect(text).not.toContain('✅');
  });

  it('a truly empty answer keeps its ✅ and its status line', async () => {
    const text = await render([]);
    expect(countLine(text)).toBe('✅ **No active weather alerts for this location.**');
    expect(statusLine(text)).toBe('**Status:** Active alerts only');
  });
});

describe('tests beside real alerts', () => {
  it('order and count: a severe test comes after a minor alert and a cancellation', async () => {
    const minor = withProps(SCA_UPDATE, { messageType: 'Alert' });
    const text = await render([TSUNAMI_TEST, WATCH_CANCEL, minor], { active_only: false });
    expect(headings(text)).toEqual([
      '🔵 **Small Craft Advisory**',
      '✖️ **High Wind Watch** — cancelled',
      TSUNAMI_HEADING,
    ]);
    expect(countLine(text)).toBe(
      '⚠️ **2 alerts found** (1 cancelled), and 1 message marked Test that is not a real alert'
    );
    expect(statusLine(text)).toBe('**Status:** Active and ended messages');
    expect(blockOf(text, '🔵 **Small Craft Advisory**')).not.toContain('not a real alert');
  });

  it('the active path: one real alert, one test', async () => {
    const text = await render([KEEPALIVE, GALE]);
    expect(countLine(text)).toBe('⚠️ **1 active alert found**, and 1 message marked Test that is not a real alert');
    expect(headings(text)).toEqual(['🟡 **Gale Warning**', KEEPALIVE_HEADING]);
    expect(statusLine(text)).toBe('**Status:** Active messages only');
  });

  it('plural on both sides, and two statuses', async () => {
    const text = await render([withProps(KEEPALIVE, { status: 'Exercise' }), GALE, KEEPALIVE, SCA_UPDATE]);
    expect(countLine(text)).toBe(
      '⚠️ **2 active alerts found**, and 2 messages marked Test or Exercise that are not real alerts'
    );
  });

  it('a real cancellation alone with two tests', async () => {
    const text = await render([KEEPALIVE, TSUNAMI_TEST, TORNADO_CANCEL], { active_only: false });
    expect(countLine(text)).toBe(
      '⚠️ **1 alert found** (1 cancelled), and 2 messages marked Test that are not real alerts'
    );
    expect(headings(text)).toEqual(['✖️ **Tornado Warning** — cancelled', TSUNAMI_HEADING, KEEPALIVE_HEADING]);
  });

  it('tests sort among themselves by severity, and equal ones keep the order of the feed', async () => {
    const test = (severity: string, areaDesc: string): Props => withProps(TSUNAMI_TEST, { severity, areaDesc });
    const text = await render([
      test('Minor', 'minor test'),
      test('Severe', 'first severe test'),
      area(GALE, 'real alert'),
      test('Severe', 'second severe test'),
    ]);
    expect(areas(text)).toEqual(['real alert', 'first severe test', 'second severe test', 'minor test']);
  });

  it('a test Cancel sorts by severity with the other tests, not after them', async () => {
    const text = await render(
      [KEEPALIVE, withProps(TSUNAMI_TEST, { messageType: 'Cancel' }), TORNADO_CANCEL],
      { active_only: false }
    );
    expect(headings(text)).toEqual([
      '✖️ **Tornado Warning** — cancelled',
      `${TSUNAMI_HEADING} (cancellation)`,
      KEEPALIVE_HEADING,
    ]);
  });

  it('no message ever leaves the answer', async () => {
    const lists: Props[][] = [
      [TSUNAMI_TEST],
      [TSUNAMI_TEST, KEEPALIVE],
      [GALE, KEEPALIVE],
      [WATCH_CANCEL, TSUNAMI_TEST, GALE, KEEPALIVE, SCA_UPDATE, TORNADO_CANCEL],
      ['Actual', 'Test', 'Exercise', 'System', 'Draft', 'x', undefined].map((status) => withProps(TSUNAMI_TEST, { status })),
      ['Alert', 'Update', 'Cancel', undefined].map((messageType) => withProps(TSUNAMI_TEST, { messageType })),
    ];
    for (const list of lists) {
      for (const detail of DETAILS) {
        for (const active_only of [true, false]) {
          const named = list.map((record, i) => area(record, `area ${i}`));
          const text = await render(named, { detail, active_only });
          expect(areas(text).sort()).toEqual(named.map((r) => r.areaDesc as string).sort());
          expect(headings(text)).toHaveLength(list.length);
          expect(text).not.toContain('✅');
        }
      }
    }
  });
});

describe('a message that is not marked prints as today', () => {
  it.each<[string, unknown]>([
    ['absent', undefined],
    ['null', null],
    ['empty', ''],
    ['test', 'test'],
    ['TEST', 'TEST'],
    ['damaged', 'Actu\uFFFDl'],
    ['a list', ['Test']],
    ['constructor', 'constructor'],
  ])('status %s: the whole answer equals that for Actual', async (_name, status) => {
    for (const messageType of ['Alert', 'Cancel']) {
      const list = (value: unknown): Props[] => [
        withProps(TSUNAMI_TEST, { status: value, messageType }),
        GALE,
      ];
      const text = await render(list(status), { active_only: false });
      expect(text).toBe(await render(list('Actual'), { active_only: false }));
      expect(text).toContain(messageType === 'Alert' ? '\n🔴 **Tsunami Warning**\n' : '\n✖️ **Tsunami Warning** — cancelled\n');
    }
  });

  it('Test with an operational VTEC code is a real alert', async () => {
    const parameters = { VTEC: ['/O.NEW.PAAQ.TS.W.0001.261217T1730Z-261217T1830Z/'] };
    const text = await render([withProps(TSUNAMI_TEST, { parameters })]);
    expect(text).toBe(await render([withProps(TSUNAMI_TEST, { parameters, status: 'Actual' })]));
    expect(countLine(text)).toBe('⚠️ **1 active alert found**');
  });
});

describe('the heading', () => {
  it('a test Cancel says so, and has no power and no note of a real cancellation', async () => {
    const text = await render([withProps(TSUNAMI_TEST, { messageType: 'Cancel' }), GALE], { active_only: false });
    expect(blockOf(text, `${TSUNAMI_HEADING} (cancellation)`)).toContain(`** (cancellation)\n\n${NOTE}\n\n---\n`);
    expect(text).not.toContain('✖️');
    expect(text).not.toContain('It is no longer in effect');
    expect(countLine(text)).toBe('⚠️ **1 alert found**, and 1 message marked Test that is not a real alert');
  });

  it('a test Update says so', async () => {
    const text = await render([withProps(TSUNAMI_TEST, { messageType: 'Update' })]);
    expect(headings(text)).toEqual([`${TSUNAMI_HEADING} (update)`]);
  });

  it.each([
    ['null', null],
    ['blank', '  '],
    ['absent', undefined],
  ])('with an event that is %s, it ends at "alert"', async (_name, event) => {
    const text = await render([withProps(TSUNAMI_TEST, { event })]);
    expect(headings(text)).toEqual(['ℹ️ **TEST, not a real alert**']);
  });

  it('an event with a line break and ** stays on one line', async () => {
    const text = await render([withProps(TSUNAMI_TEST, { event: 'Tsunami\n## **Warning**' })]);
    expect(headings(text)).toEqual(['ℹ️ **TEST, not a real alert: Tsunami ## **Warning****']);
    expect(text).not.toMatch(/^## /m);
  });
});

describe('the other ways to this list', () => {
  it('get_weather_summary: the same line, heading and status line, at the default detail', async () => {
    const summary = async (properties: Props[]): Promise<string> =>
      (
        await handleGetWeatherSummary(
          { latitude: 37.7749, longitude: -122.4194, include: ['alerts'] },
          noaaStub(properties),
          {} as unknown as OpenMeteoService,
          {} as unknown as NCEIService,
          { get: vi.fn(() => undefined) } as unknown as LocationStore,
          { search: vi.fn(async () => []) } as unknown as GeocodingService
        )
      ).content[0].text;

    const only = await summary([TSUNAMI_TEST]);
    expect(only).toContain(`**Status:** Active messages only\n`);
    expect(only).toContain(`\n\n${ONLY_ONE}\n\n${TSUNAMI_HEADING}\n\n${NOTE}\n\n---\n`);
    expect(only).not.toContain('✅');
    expect(await summary([KEEPALIVE, GALE])).toContain(
      '\n\n⚠️ **1 active alert found**, and 1 message marked Test that is not a real alert\n\n🟡 **Gale Warning**\n'
    );
  });

  it('a point with no known country and a Canadian marine zone: the line stays, and the section follows', async () => {
    const point = { latitude: 48.6, longitude: -123.0 };
    const zone = {
      type: 'Feature',
      id: 'syn',
      geometry: {
        type: 'Polygon',
        coordinates: [[[-123.05, 48.55], [-122.95, 48.55], [-122.95, 48.65], [-123.05, 48.65], [-123.05, 48.55]]],
      },
      properties: {
        area: { value: { en: 'Haro Strait' } },
        lastUpdated: '2026-12-17T10:00:00Z',
        warnings: { locations: [{ name: { en: 'Haro Strait - all' }, events: [{ name: { en: 'Gale warning' } }] }] },
      },
    };
    const result = await handleGetAlerts(
      point,
      noaaStub([TSUNAMI_TEST]),
      { get: vi.fn(() => undefined) } as unknown as LocationStore,
      {} as unknown as GeocodingService,
      undefined,
      { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => [zone]) } as unknown as GeoMetService,
      {
        reverseCountry: vi.fn(async () => {
          throw new Error('lookup down');
        }),
      } as unknown as NominatimService
    );
    const text = result.content.map((b) => b.text).join('');
    const section = text.indexOf('## Marine warnings — Environment Canada');
    expect(text.indexOf(`\n\n${ONLY_ONE}\n\n`)).toBeGreaterThan(0);
    expect(text.indexOf(TSUNAMI_HEADING)).toBeGreaterThan(0);
    expect(section).toBeGreaterThan(text.indexOf(TSUNAMI_HEADING));
    expect(text).not.toContain('returned no alerts');
    expect(text).not.toContain('✅');
  });
});
