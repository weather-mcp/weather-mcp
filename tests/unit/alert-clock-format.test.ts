/**
 * The times that the server formats itself in US alerts and in the life-threatening alert banner follow the 12-hour or
 * 24-hour setting (plan-alert-clock). Only the form of the clock changes: the 24-hour text is the 12-hour text with each
 * `h:mm AM/PM` rewritten, and nothing else. What NWS wrote stays as published. `get_alerts` has no clock parameter, so
 * the server's setting decides there; the other three tools take the one of the call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { criticalAlertBannerFromError, resolveCriticalAlertBanner } from '../../src/handlers/criticalAlertBanner.js';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetForecast } from '../../src/handlers/forecastHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import { formatCriticalAlertBanner } from '../../src/utils/criticalAlert.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

type Form = '12h' | '24h';
const PLACE = { latitude: 41.88, longitude: -87.63 };
const ZONE = 'America/Chicago';
/** NWS's own words: they must stay, in both forms, also where they look like a line of the server. */
const PROSE = 'Tornado Warning in effect until 9:15 PM CST by NWS Chicago';

const TORNADO = {
  id: 'urn:oid:1', event: 'Tornado Warning', severity: 'Extreme', urgency: 'Immediate', certainty: 'Observed', status: 'Actual',
  messageType: 'Alert', response: 'Shelter', senderName: 'NWS Chicago IL', areaDesc: 'Cook, IL', headline: PROSE,
  description: 'At 8:42 PM CST, a tornado was seen.\n**Ends:** 9:45 PM', instruction: 'TAKE COVER NOW. Stay until 9:15 PM.',
  effective: '2026-12-30T20:42:00-06:00', onset: '2026-12-30T20:45:00-06:00',
  expires: '2026-12-30T21:15:00-06:00', ends: '2026-12-31T00:05:00-06:00'
};

const twelve = /\b(\d{1,2}):(\d{2})[ \u202F\u00A0]([AP])M\b/g;
const toDay = (text: string): string => text.replace(twelve, (_, h: string, m: string, half: string) =>
  `${String((Number(h) % 12) + (half === 'P' ? 12 : 0)).padStart(2, '0')}:${m}`);
const TIME_LINE = /^\*\*(Updated|Effective|Expires|Onset|Ends):\*\*/;
/** Each line, and whether it stands inside a code fence, which holds NWS's own text. */
function linesOf(text: string): Array<{ line: string; fenced: boolean }> {
  let fence: string | undefined;
  return text.split('\n').map(line => {
    const mark = /^`{3,}$/.exec(line)?.[0];
    const fenced = fence !== undefined || mark !== undefined;
    if (mark !== undefined && (fence === undefined || fence === mark)) fence = fence === undefined ? mark : undefined;
    return { line, fenced };
  });
}
/** The server's own time lines. The space before AM and PM depends on the ICU version, so it is made plain. */
const timeLines = (text: string): string[] => linesOf(text).filter(({ line, fenced }) => !fenced && TIME_LINE.test(line))
  .map(({ line }) => line.replace(/[\u202F\u00A0]/g, ' '));
/** The 12-hour answer in the other form: the server's own time lines and the banner's second line, nothing else. */
const asDay = (text: string): string => linesOf(text)
  .map(({ line, fenced }) => (!fenced && (TIME_LINE.test(line) || /^Issued by .*, in effect until /.test(line)) ? toDay(line) : line)).join('\n');

const noaa = (features: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}): NOAAService => ({
  getStations: async () => ({ features: [{ properties: { timeZone: ZONE } }] }),
  getAlerts: async () => ({ features: features.map(properties => ({ properties })), updated: '2026-12-31T02:43:00+00:00' }),
  ...extra
}) as unknown as NOAAService;

type AlertsHandler = typeof handleGetAlerts;
async function alerts(client: NOAAService, form: Form | undefined, detail = 'full', handle: AlertsHandler = handleGetAlerts, country: string | undefined = 'us'): Promise<string> {
  const none = undefined;
  const result = await handle(
    { ...PLACE, detail }, client, {} as never, {} as never, none, none, none, none, none, none, country || none, none, none, none, none, none, none, none, none, form
  );
  return result.content[0].text;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T20:50:00-06:00') });
  for (const level of ['info', 'warn', 'error', 'debug'] as const) vi.spyOn(logger, level).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('get_alerts, the times of an NWS alert', () => {
  it('has every one of its five times in the form that is set, and changes nothing else', async () => {
    const half = await alerts(noaa([TORNADO]), '12h');
    expect(timeLines(half)).toEqual([
      '**Updated:** Dec 30, 2026, 8:43 PM CST',
      '**Effective:** Dec 30, 2026, 8:42 PM CST',
      '**Expires:** Dec 30, 2026, 9:15 PM CST (the end of this message, not of the hazard: see Ends)',
      '**Onset:** Dec 30, 2026, 8:45 PM CST',
      '**Ends:** Dec 31, 2026, 12:05 AM CST'
    ]);
    const day = await alerts(noaa([TORNADO]), '24h');
    expect(timeLines(day)).toEqual([
      '**Updated:** Dec 30, 2026, 20:43 CST',
      '**Effective:** Dec 30, 2026, 20:42 CST',
      '**Expires:** Dec 30, 2026, 21:15 CST (the end of this message, not of the hazard: see Ends)',
      '**Onset:** Dec 30, 2026, 20:45 CST',
      '**Ends:** Dec 31, 2026, 00:05 CST'
    ]);
    expect(day).toBe(asDay(half));
    for (const words of [PROSE, TORNADO.description, TORNADO.instruction]) {
      expect(half).toContain(words);
      expect(day).toContain(words);
    }
  });

  it.each([
    ['imperial', {}, '8:42 PM CST'],
    ['24h', { WEATHER_TIME_FORMAT: '24h' }, '20:42 CST'],
    ['metric', { WEATHER_UNITS: 'metric' }, '20:42 CST'],
    ['metric with 12h', { WEATHER_UNITS: 'metric', WEATHER_TIME_FORMAT: '12h' }, '8:42 PM CST']
  ])('takes the setting of the server when none is passed: %s', async (_name, env: Record<string, string>, time) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    vi.resetModules();
    const { handleGetAlerts: handle } = await import('../../src/handlers/alertsHandler.js');
    const text = (await alerts(noaa([TORNADO]), undefined, 'standard', handle)).replace(/[\u202F\u00A0]/g, ' ');
    expect(text).toContain(`**Effective:** Dec 30, 2026, ${time}\n`);
  });

  it('has the same form when no country code is known', async () => {
    const list = noaa([TORNADO]);
    expect(await alerts(list, '24h', 'full', handleGetAlerts, '')).toBe(await alerts(list, '24h'));
  });

  it.each([
    ['ends after the message', {}, true],
    ['ends a minute after the message, in another offset', { expires: '2026-12-30T21:15:00-06:00', ends: '2026-12-31T03:16:00Z' }, true],
    ['an update that ends after the message', { messageType: 'Update' }, true],
    ['ends at the same moment, in another offset', { ends: '2026-12-31T03:15:00Z' }, false],
    ['ends before the message', { ends: '2026-12-30T21:00:00-06:00' }, false],
    ['no end', { ends: null }, false],
    ['an unreadable end', { ends: 'later' }, false],
    ['no expiry', { expires: null }, false],
    ['a cancellation', { messageType: 'Cancel' }, false],
    ['a test message', { status: 'Test' }, false]
  ])('says that `Expires` is the end of the message, not of the hazard: %s', async (_name, change, noted) => {
    const note = ' (the end of this message, not of the hazard: see Ends)';
    const text = await alerts(noaa([{ ...TORNADO, ...change }]), '24h');
    const names = timeLines(text).map(line => TIME_LINE.exec(line)?.[1]);
    expect(names.slice(0, 4)).toEqual(['Updated', 'Effective', 'Expires', 'Onset']);
    expect(timeLines(text)[2].endsWith(note)).toBe(noted);
    expect(text.split(note)).toHaveLength(noted ? 2 : 1);
    if (noted) expect(names[4]).toBe('Ends');
  });

  it('does not read a clock from the arguments, because the tool declares none', async () => {
    const result = await handleGetAlerts({ ...PLACE, time_format: '24h' }, noaa([TORNADO]), {} as never, {} as never);
    expect(result.content[0].text).toMatch(/\*\*Effective:\*\* Dec 30, 2026, 8:42\sPM CST/);
  });

  it.each([
    [null, 'not given'], [undefined, 'not given'], ['', 'not given'], ['later', 'could not be read'], [5, 'could not be read'], [{}, 'could not be read']
  ])('prints the same words for %j in both forms', async (value, words) => {
    const damaged = { ...TORNADO, effective: value };
    const day = await alerts(noaa([damaged]), '24h');
    expect(day).toContain(`**Effective:** ${words}\n`);
    expect(day).toBe(asDay(await alerts(noaa([damaged]), '12h')));
  });

  it('keeps the order, the count, a cancellation, a test and the empty answer', async () => {
    const list = [
      { ...TORNADO, id: '2', event: 'Wind Advisory', severity: 'Minor', expires: '2026-12-31T12:00:00-06:00' },
      { ...TORNADO, id: '3', event: 'Flood Warning', severity: 'Severe', messageType: 'Cancel' },
      { ...TORNADO, id: '4', event: 'Tsunami Warning', status: 'Test' },
      TORNADO
    ];
    const day = await alerts(noaa(list), '24h');
    expect(day).toBe(asDay(await alerts(noaa(list), '12h')));
    expect([...day.matchAll(/\*\*[^*\n]*?(Tornado|Wind|Flood|Tsunami) [A-Z][a-z]+\*\*/g)].map(match => match[1])).toEqual(['Tornado', 'Wind', 'Flood', 'Tsunami']);
    const empty = await alerts(noaa([]), '24h');
    expect(empty).toBe(asDay(await alerts(noaa([]), '12h')));
    expect(empty).toContain('✅');
  });
});

describe('the end in the life-threatening alert banner', () => {
  const second = (form?: Form, times: Record<string, unknown> = {}, zone: string | undefined = ZONE): string =>
    formatCriticalAlertBanner({ ...TORNADO, ...times } as never, 1, zone, form).split('\n')[1];
  const ending = (when: string): string => `Issued by NWS Chicago IL, in effect until ${when}. Recommended action: Shelter.`;
  const only = (expires: string): Record<string, unknown> => ({ expires, ends: null });

  it.each([
    ['just after midnight', {}, ZONE, 'December 31, 2026 at 12:05 AM CST', 'December 31, 2026 at 00:05 CST'],
    ['midnight', only('2026-12-31T06:00:00Z'), ZONE, 'December 31, 2026 at 12:00 AM CST', 'December 31, 2026 at 00:00 CST'],
    ['noon', only('2026-12-31T18:00:00Z'), ZONE, 'December 31, 2026 at 12:00 PM CST', 'December 31, 2026 at 12:00 CST'],
    ['before the clocks go forward', only('2027-03-14T07:59:00Z'), ZONE, 'March 14, 2027 at 1:59 AM CST', 'March 14, 2027 at 01:59 CST'],
    ['after they went forward', only('2027-03-14T08:00:00Z'), ZONE, 'March 14, 2027 at 3:00 AM CDT', 'March 14, 2027 at 03:00 CDT'],
    ['the first 1:30', only('2026-11-01T06:30:00Z'), ZONE, 'November 1, 2026 at 1:30 AM CDT', 'November 1, 2026 at 01:30 CDT'],
    ['the second 1:30', only('2026-11-01T07:30:00Z'), ZONE, 'November 1, 2026 at 1:30 AM CST', 'November 1, 2026 at 01:30 CST'],
    ['Guam', only('2026-12-31T06:00:00Z'), 'Pacific/Guam', 'December 31, 2026 at 4:00 PM GMT+10', 'December 31, 2026 at 16:00 GMT+10'],
    ['an unknown zone', only('2026-12-31T21:00:00Z'), 'Not/AZone', 'December 31, 2026 at 9:00 PM UTC', 'December 31, 2026 at 21:00 UTC']
  ])('%s', (_name, times, zone, half, day) => {
    expect(second('12h', times, zone)).toBe(ending(half));
    expect(second(undefined, times, zone)).toBe(ending(half));
    expect(second('24h', times, zone)).toBe(ending(day));
  });

  it('has no end when none can be read', () => {
    expect(second('24h', { expires: 'later', ends: null })).toBe('Issued by NWS Chicago IL. Recommended action: Shelter.');
  });

  it('takes the setting of the server when a caller names none', async () => {
    vi.stubEnv('WEATHER_TIME_FORMAT', '24h');
    vi.resetModules();
    const { resolveCriticalAlertBanner: resolve } = await import('../../src/handlers/criticalAlertBanner.js');
    expect(await resolve(noaa([TORNADO]), { ...PLACE, source: 'coordinates' }, ZONE)).toContain('at 00:05 CST');
    expect(await resolveCriticalAlertBanner(noaa([TORNADO]), { ...PLACE, source: 'coordinates' }, ZONE)).toContain('at 12:05 AM CST');
  });
});

describe('the banner takes the clock of the call', () => {
  const down = async (): Promise<never> => { throw new Error('down'); };
  /** The weather request fails in both tools, so the banner is read from the error that carries it. */
  const failing = noaa([TORNADO], { getPointData: down, getCurrentConditions: down, getStations: down });
  const carried = (run: Promise<unknown>): Promise<string> => run.then(() => 'no error', criticalAlertBannerFromError);
  const TOOLS: Record<string, (clock: Record<string, unknown>) => Promise<string>> = {
    get_forecast: clock => carried(handleGetForecast(
      { ...PLACE, source: 'noaa', ...clock }, failing, {} as never, {} as never, {} as never, undefined, undefined, true
    )),
    get_current_conditions: clock => carried(handleGetCurrentConditions(
      { ...PLACE, source: 'noaa', ...clock }, failing, {} as never, {} as never, {} as never, {} as never, undefined, undefined, true
    ))
  };

  it.each(Object.keys(TOOLS))('%s', async tool => {
    const banner = (clock: Record<string, unknown>): Promise<string> => TOOLS[tool](clock);
    expect(await banner({})).toContain('until December 31, 2026 at 12:05 AM CST.');
    expect(await banner({ time_format: '24h' })).toContain('until December 31, 2026 at 00:05 CST.');
    expect(await banner({ units: 'metric' })).toContain('until December 31, 2026 at 00:05 CST.');
    expect(await banner({ units: 'metric', time_format: '12h' })).toContain('until December 31, 2026 at 12:05 AM CST.');
  });

  /** `first` is what the banner's own read gives, and `section` what the alerts section gets. */
  async function summary(clock: Record<string, unknown>, first: Array<Record<string, unknown>>, section: Array<Record<string, unknown>>): Promise<string> {
    const client = noaa([], {
      getAlerts: async (...args: unknown[]) =>
        ({ features: (args[3] === 0 ? first : section).map(properties => ({ properties })), updated: '2026-12-31T02:43:00+00:00' })
    });
    const result = await handleGetWeatherSummary(
      { ...PLACE, include: ['alerts'], detail: 'full', ...clock }, client, {} as never, {} as never, {} as never, {} as never,
      undefined, undefined, nominatimAnswering('us'), undefined, undefined, undefined, true
    );
    return result.content[0].text;
  }

  it.each([['the first look', [TORNADO]], ['the second look', []]])('get_weather_summary, banner of %s, and its alerts section', async (_name, first) => {
    const half = await summary({}, first, [TORNADO]);
    const day = await summary({ time_format: '24h' }, first, [TORNADO]);
    expect(day.startsWith('🚨')).toBe(true);
    expect(day).toContain('until December 31, 2026 at 00:05 CST.');
    expect(day).toContain('**Effective:** Dec 30, 2026, 20:42 CST');
    expect(day).toBe(asDay(half));
    expect(await summary({ units: 'metric' }, first, [TORNADO])).toBe(day);
  });

  /** The first country lookup fails, so the alerts are asked again, and one of two NWS answers is chosen. A list `null` is a failed request. */
  async function twoTries(clock: Record<string, unknown>, lists: Array<Array<Record<string, unknown>> | null>): Promise<string> {
    let tries = 0;
    let lookups = 0;
    const client = noaa([], {
      getAlerts: async () => {
        const list = lists[tries++];
        return list === null ? down() : { features: list.map(properties => ({ properties })), updated: '2026-12-31T02:43:00+00:00' };
      }
    });
    const reverseCountry = async (): Promise<string> => (lookups++ === 0 ? down() : 'us');
    const result = await handleGetWeatherSummary(
      { ...PLACE, include: ['current', 'alerts'], detail: 'full', ...clock }, client, {} as never, {} as never, {} as never, {} as never,
      undefined, undefined, { reverseCountry } as never
    );
    expect(tries).toBe(2);
    return result.content[0].text;
  }

  const FLOOD = { ...TORNADO, id: 'urn:oid:2', event: 'Flash Flood Warning' };
  const ONE = ['⚠️ **1 active alert found**', '🔴 **Tornado Warning**'];
  const BOTH = ['⚠️ **2 active alerts found**', '🔴 **Tornado Warning**', '🔴 **Flash Flood Warning**'];
  it.each([
    ['has a warning more', [[TORNADO], [TORNADO, FLOOD]], BOTH],
    ['has a warning less', [[TORNADO, FLOOD], [TORNADO]], ONE],
    ['fails, so the first one is shown', [[TORNADO, FLOOD], null], BOTH]
  ])('get_weather_summary chooses the same of two tries when the second %s', async (_name, lists, shown) => {
    const half = await twoTries({}, lists);
    const day = await twoTries({ time_format: '24h' }, lists);
    for (const text of [half, day]) {
      expect(linesOf(text).filter(({ line, fenced }) => !fenced && /^(⚠️|🔴|🟠|🟡|🔵|⚪|ℹ️|✖️|✅) \*\*/u.test(line)).map(({ line }) => line)).toEqual(shown);
    }
    expect(timeLines(half)).toContain('**Effective:** Dec 30, 2026, 8:42 PM CST');
    expect(timeLines(day)).toContain('**Effective:** Dec 30, 2026, 20:42 CST');
    expect(day).toBe(asDay(half));
  });
});
