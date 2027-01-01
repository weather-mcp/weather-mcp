/**
 * get_alerts in Svalbard and on Jan Mayen: MET Norway's own list (plan-arctic-warnings D4 to D9).
 *
 * No answer here has a ✅, a list that could not be read is an error, and nothing in force is dropped
 * without a word. Whole answers are compared (G96) and every expected text is a literal. The warnings are
 * MET Norway's own, recorded 2026-12-25; the one for Nordenskiöld Land is of February 2026.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { MetAlertsService } from '../../src/services/metAlerts.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { readMetAlerts } from '../../src/utils/metAlertsMatch.js';
import { RECORDED_MET_ALERTS, recordedMetAlertsBody } from '../helpers/metAlertsFixture.js';
import { nominatimAnswering, nominatimFailing } from '../helpers/nominatimFakes.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';

interface Point {
  latitude: number;
  longitude: number;
}

const { a4, a5, b4, d2, skagerrak, nordenskioldLand, a3Cancelled, icingCancelled } = RECORDED_MET_ALERTS;

const LONGYEARBYEN: Point = { latitude: 78.22, longitude: 15.65 };
const NY_ALESUND: Point = { latitude: 78.92, longitude: 11.93 };
const SEA: Point = { latitude: 78.2, longitude: 11 };
const JAN_MAYEN: Point = { latitude: 71, longitude: -8.5 };
const DETAILS = ['summary', 'standard', 'full'];

const NOT_ALL_CLEAR = 'ℹ️ **No active weather alert found for this point. This is not an all-clear.**\n\n';
const SVALBARD_NOTE =
  "**Coverage note:** These are MET Norway's own warnings, matched to your point by the areas it draws. In an earlier check of this list, the only land warnings for Svalbard were for Nordenskiöld Land, the area around Longyearbyen. Avalanche warnings come from NVE (https://www.varsom.no) and are not in this list.\n\n";
const JAN_MAYEN_NOTE =
  "**Coverage note:** These are MET Norway's own warnings, matched to your point by the areas it draws. In an earlier check of this list, no land warning for Jan Mayen was found.\n\n";
const LOOKUP_FAILED =
  '*Note: the country lookup service was unavailable, so routing fell back to coordinate checks.*\n\n';
const FOOTER =
  '---\n*Data source: MET Norway, MetAlerts (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). Warning texts as published, not all fields shown. List of 2026-12-25 21:39 (UTC). Official page: https://www.yr.no/en/weather-warnings*\n';
const COUNTS_ONLY =
  '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n\n';
const AROUND = '**In force or announced around Svalbard, not drawn over this point:**\n';
const ENDED = '**Cancelled, downgraded or test messages:**\n';
const A4_LINE = '- Yellow: Gale Force, A4, 26 December 06:00 UTC to 26 December 22:00 UTC.\n';
const UNCERTAIN_MARK = ' (no usable area published; it may apply here)\n';

const head = (place: string, { latitude, longitude }: Point): string =>
  `# Weather Alerts — ${place}\n\n**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n\n`;
const svalbard = (point: Point): string => head('Svalbard', point) + SVALBARD_NOTE;

type Feature = Record<string, unknown>;

/** A warning over Longyearbyen's box unless `over` or `geometry` says otherwise. */
const made = (title: string, over: Feature = {}, geometry: unknown = a4.geometry): Feature => ({
  geometry,
  properties: { title, awareness_level: '2; yellow; Moderate', severity: 'Moderate', certainty: 'Likely', status: 'Actual', type: 'Alert', ...over },
  when: { interval: ['2026-12-26T06:00:00+00:00', '2026-12-26T22:00:00+00:00'] }
});
const several = (count: number, title: string, over: Feature = {}, geometry?: unknown): Feature[] =>
  Array.from({ length: count }, (_value, index) => made(`${title} ${index + 1}`, over, geometry));
const OVER_LAND = nordenskioldLand.geometry;

interface Fakes {
  metAlerts: { getWarnings: ReturnType<typeof vi.fn> };
  meteoAlarm: { getWarnings: ReturnType<typeof vi.fn> };
  google: { isKeyAvailable: () => boolean; getPublicAlerts: ReturnType<typeof vi.fn> };
}

function fakes(features: unknown[] | Error): Fakes {
  return {
    metAlerts: {
      getWarnings: vi.fn(async () => {
        if (features instanceof Error) {
          throw features;
        }
        return readMetAlerts({ features, lastChange: '2026-12-25T21:39:10+00:00' });
      })
    },
    meteoAlarm: { getWarnings: vi.fn(async () => Object.assign([], {})) },
    google: { isKeyAvailable: () => true, getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true })) }
  };
}

interface Options {
  country?: string | null;
  nominatim?: NominatimService;
  saved?: object;
  args?: Record<string, unknown>;
}

const storeWith = (saved?: object): LocationStore => ({ get: vi.fn(() => saved) }) as unknown as LocationStore;

async function ask(point: Point, sources: Fakes, { country = 'no', nominatim, saved, args = {} }: Options = {}): Promise<string> {
  const result = await handleGetAlerts(
    saved ? { location_name: 'base', ...args } : { ...point, ...args },
    {} as unknown as NOAAService,
    storeWith(saved),
    {} as unknown as GeocodingService,
    sources.meteoAlarm as unknown as MeteoAlarmService,
    undefined,
    nominatim ?? nominatimAnswering(country),
    sources.google as unknown as GoogleWeatherService,
    undefined,
    undefined,
    undefined,
    undefined,
    sources.metAlerts as unknown as MetAlertsService
  );
  expect(result).not.toHaveProperty('isError');
  return withoutHazardCounts(result.content.map(block => block.text).join(''));
}

async function summary(point: Point, sources: Fakes, args: Record<string, unknown> = {}): Promise<string> {
  const result = await handleGetWeatherSummary(
    { ...point, include: ['alerts'], ...args },
    {} as unknown as NOAAService,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    storeWith(),
    {} as unknown as GeocodingService,
    sources.meteoAlarm as unknown as MeteoAlarmService,
    undefined,
    nominatimAnswering('no'),
    sources.google as unknown as GoogleWeatherService,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    sources.metAlerts as unknown as MetAlertsService
  );
  return withoutHazardCounts(result.content[0].text);
}

// Tied to the time of the recorded list, 2026-12-25 21:39 UTC: more than 3 hours later the answer calls it old.
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-25T21:45:00Z'), toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('routing', () => {
  it.each(['no', 'sj', 'SJ '])('Longyearbyen with the code "%s": MET Norway only, with a Google key too', async country => {
    const sources = fakes([]);
    // A saved code is trimmed and lowercased by the handler; the live lookup gives a clean one.
    const saved = { name: 'Base', ...LONGYEARBYEN, country_code: country, saved_at: 'x', updated_at: 'x' };
    expect(await ask(LONGYEARBYEN, sources, { saved })).toContain(svalbard(LONGYEARBYEN) + NOT_ALL_CLEAR + FOOTER);
    expect(sources.metAlerts.getWarnings).toHaveBeenCalledTimes(1);
    expect(sources.meteoAlarm.getWarnings).not.toHaveBeenCalled();
    expect(sources.google.getPublicAlerts).not.toHaveBeenCalled();
  });

  it('the sea at 78.2, 11 with no country, and after a failed lookup with its note', async () => {
    const block = '⚠️ **1 active warning for this point** (it begins later)\n\n🟡 **Gale Force** — Yellow (Moderate)\n';
    expect(await ask(SEA, fakes([a4]), { country: null })).toContain(svalbard(SEA) + block);
    expect(await ask(SEA, fakes([a4]), { nominatim: nominatimFailing() })).toContain(
      head('Svalbard', SEA) + LOOKUP_FAILED + SVALBARD_NOTE + block
    );
  });

  it.each<[string, Point, string]>([
    ['Tromsø', { latitude: 69.65, longitude: 18.96 }, 'no'],
    ['Oslo', { latitude: 59.91, longitude: 10.75 }, 'no']
  ])('%s: MeteoAlarm as before, and a warning far at sea in the second list does not take the ✅ away', async (_place, point, country) => {
    const sources = fakes([a4]);
    expect(await ask(point, sources, { country })).toContain('✅ **No active weather alerts for Norway.**');
    expect(sources.metAlerts.getWarnings).toHaveBeenCalledTimes(1);
  });

  it('Bouvet Island and Réunion: Google, as before', async () => {
    for (const [country, point] of [['bv', { latitude: -54.42, longitude: 3.36 }], ['fr', { latitude: -20.88, longitude: 55.45 }]] as const) {
      const sources = fakes([a4]);
      await ask(point, sources, { country });
      expect(sources.google.getPublicAlerts).toHaveBeenCalledTimes(1);
      expect(sources.metAlerts.getWarnings).not.toHaveBeenCalled();
    }
  });

  it('another country code inside the box does not read the list', async () => {
    const sources = fakes([a4]);
    await ask(LONGYEARBYEN, sources, { country: 'ru' });
    expect(sources.metAlerts.getWarnings).not.toHaveBeenCalled();
  });

  it('the server passes the service to both tools, in the last place', () => {
    const server = readFileSync(new URL('../../src/server/weatherServer.ts', import.meta.url), 'utf8');
    expect(server).toMatch(/handleGetAlerts\([^()]*nationalCapService, jmaService, undefined, environmentAgencyService, metAlertsService\b/);
    expect(server).toMatch(/handleGetWeatherSummary\([^()]*jmaService, true, metnoService, environmentAgencyService, metAlertsService\b/);
  });
});

describe('nothing in force', () => {
  it.each<[string, Point, string]>([
    ['Longyearbyen', LONGYEARBYEN, svalbard(LONGYEARBYEN)],
    ['Ny-Ålesund', NY_ALESUND, svalbard(NY_ALESUND)],
    ['Jan Mayen', JAN_MAYEN, head('Jan Mayen', JAN_MAYEN) + JAN_MAYEN_NOTE]
  ])('%s: no ✅, at every detail level', async (_place, point, start) => {
    for (const detail of DETAILS) {
      expect(await ask(point, fakes([skagerrak]), { args: { detail } }), detail).toBe(start + NOT_ALL_CLEAR + FOOTER);
    }
  });

  it('active_only false: the note about earlier warnings', async () => {
    expect(await ask(LONGYEARBYEN, fakes([]), { args: { active_only: false } })).toBe(
      svalbard(LONGYEARBYEN) +
        '*Note: historical alerts are not available for this region — showing current warnings only.*\n\n' +
        NOT_ALL_CLEAR +
        FOOTER
    );
  });

  describe('a list longer than the server reads', () => {
    const CUT = "⚠️ *MET Norway's list was longer than this server reads, so some warnings may be missing here.*\n\n";
    const remote = (count: number): unknown[] => Array.from({ length: count }, () => skagerrak);

    it('says that it was not read whole for this point, never that nothing was found, at every detail level', async () => {
      for (const detail of DETAILS) {
        // The only warning for the point is the one that was not read.
        expect(await ask(LONGYEARBYEN, fakes([...remote(5000), nordenskioldLand]), { args: { detail } }), detail).toBe(
          svalbard(LONGYEARBYEN) +
            CUT +
            "⚠️ **MET Norway's list could not be read whole for this point. This is not an all-clear.**\n\n" +
            FOOTER
        );
      }
    });

    it('says so too when a warning beside the point, or one with no usable outline, was read', async () => {
      const cutHeadline = "⚠️ **MET Norway's list could not be read whole for this point. This is not an all-clear.**\n\n";
      expect(await ask(LONGYEARBYEN, fakes([a4, ...remote(5000)]))).toBe(
        svalbard(LONGYEARBYEN) + CUT + cutHeadline + AROUND + A4_LINE + '\n' + FOOTER
      );
      const uncertain = await ask(LONGYEARBYEN, fakes([{ ...a4, geometry: null }, ...remote(5000)]));
      expect(uncertain).toContain(CUT + cutHeadline);
      expect(uncertain).not.toContain('No active weather alert found');
    });

    it('a warning that was read is shown, with the line about the cut', async () => {
      expect(await ask(LONGYEARBYEN, fakes([nordenskioldLand, ...remote(5000)]))).toContain(CUT + '⚠️ **1 active warning for this point**\n\n');
    });

    it('a warning at place 5000 is read', async () => {
      const text = await ask(LONGYEARBYEN, fakes([...remote(4999), nordenskioldLand]));
      expect(text).toContain(svalbard(LONGYEARBYEN) + '⚠️ **1 active warning for this point**\n\n');
    });
  });
});

describe('warnings', () => {
  it('beside the point: one line, and the headline speaks for the point', async () => {
    for (const detail of ['standard', 'full']) {
      expect(await ask(LONGYEARBYEN, fakes([a4, skagerrak]), { args: { detail } })).toBe(
        svalbard(LONGYEARBYEN) + NOT_ALL_CLEAR + AROUND + A4_LINE + '\n' + FOOTER
      );
    }
  });

  it('over the point: a whole block, with the consequences at full only', async () => {
    const block = (consequences: string): string =>
      head('Jan Mayen', JAN_MAYEN) +
      JAN_MAYEN_NOTE +
      '⚠️ **1 active warning for this point**\n\n' +
      '🟡 **Gale Force** — Yellow (Moderate)\n\n---\n' +
      '**Headline:** Gale Force, D2, 25 December 10:00 UTC to 25 December 12:00 UTC.\n' +
      '**Severity:** Moderate | **Certainty:** Likely\n**Area:** D2\n' +
      '**From:** 2026-12-25 10:00 (UTC)\n**Until:** 2026-12-25 12:00 (UTC)\n' +
      '\n**Description:**\n```\nEast gale 8.\n```\n' +
      consequences +
      '\n**Instructions:**\n```\nDo not go out in a small boat: High risk of dangerous situations when in a small boat at sea\n```\n\n' +
      FOOTER;
    expect(await ask(JAN_MAYEN, fakes([d2]))).toBe(block(''));
    expect(await ask(JAN_MAYEN, fakes([d2]), { args: { detail: 'full' } })).toBe(
      block('\n**Consequences:**\n```\nModerately high waves: Waves with breaking crests forming spindrift. Considerable airborne spray.\n```\n')
    );
  });

  it('yellow with the severity Severe is marked yellow, and orange stands before it', async () => {
    const orange = made('Orange wind', { awareness_level: '3; orange; Severe', eventAwarenessName: 'Wind' }, OVER_LAND);
    const text = await ask(LONGYEARBYEN, fakes([nordenskioldLand, orange]));
    expect(text).toContain('⚠️ **2 active warnings for this point** (1 of them begins later)\n\n🟠 **Wind** — Orange (Moderate)\n');
    expect(text.indexOf('🟡 **Possiblity of very strong wind gusts** — Yellow (Severe)\n')).toBeGreaterThan(text.indexOf('🟠'));
  });

  it('one that ends before it begins is counted, and not named as later', async () => {
    const turned = { ...made('Turned', {}, OVER_LAND), when: { interval: ['2026-12-26T22:00:00+00:00', '2026-12-26T06:00:00+00:00'] } };
    expect(await ask(LONGYEARBYEN, fakes([turned, made('Wind', {}, OVER_LAND)]))).toContain(
      '⚠️ **2 active warnings for this point** (1 of them begins later)\n\n'
    );
  });

  it('no level: in force, marked by severity', async () => {
    const text = await ask(LONGYEARBYEN, fakes([made('Storm', { awareness_level: null, severity: 'Severe', event: 'storm' }, OVER_LAND), made('Near', { awareness_level: null })]));
    expect(text).toContain('⚠️ **1 active warning for this point** (it begins later)\n\n🟠 **storm**\n');
    expect(text).toContain(`${AROUND}- Warning: Near\n`);
  });

  it('red, with every other field missing, and a list with no time: still a whole block', async () => {
    const sources = fakes([]);
    sources.metAlerts.getWarnings = vi.fn(async () =>
      readMetAlerts({ features: [{ geometry: OVER_LAND, properties: { awareness_level: '4; red; Extreme' } }] })
    );
    expect(await ask(LONGYEARBYEN, sources)).toBe(
      svalbard(LONGYEARBYEN) +
        "⚠️ *MET Norway's list does not say when it was made, so it may be old and newer warnings may be missing here.*\n\n" +
        '⚠️ **1 active warning for this point**\n\n🔴 **Weather warning** — Red\n\n---\n' +
        '**Severity:** Unknown | **Certainty:** Unknown\n\n' +
        FOOTER.replace(' List of 2026-12-25 21:39 (UTC).', '')
    );
  });

  it('counts at summary', async () => {
    const orange = made('Orange', { awareness_level: '3; orange; Severe' }, OVER_LAND);
    const noLevel = made('None', { awareness_level: null }, OVER_LAND);
    const text = await ask(LONGYEARBYEN, fakes([nordenskioldLand, orange, noLevel, a4, a5, b4, a3Cancelled, icingCancelled]), {
      args: { detail: 'summary' }
    });
    expect(text).toBe(
      svalbard(LONGYEARBYEN) +
        '⚠️ **3 active warnings for this point** (2 of them begin later)\n\n' +
        '**For this point:** Orange: 1 | Yellow: 1 | Unknown: 1\n\n**Around Svalbard:** Yellow: 3\n\n' +
        '**Cancelled, downgraded or test messages:** 2\n\n' +
        COUNTS_ONLY +
        FOOTER
    );
  });

  it('more over the point than are shown: the rest with its levels, and the hint at standard only', async () => {
    const many = several(27, 'Wind', { awareness_level: '3; orange; Severe' }, OVER_LAND);
    expect(await ask(LONGYEARBYEN, fakes(many))).toContain('*…and 17 more warnings (17 orange), mostly Moderate. Use detail="full" to see more.*\n\n---');
    expect(await ask(LONGYEARBYEN, fakes(many), { args: { detail: 'full' } })).toContain('*…and 2 more warnings (2 orange), mostly Moderate.*\n\n---');
  });

  it('eleven orange beside the point: ten lines, then the last one with its level', async () => {
    const many = several(11, 'Storm', { awareness_level: '3; orange; Severe' });
    const lines = Array.from({ length: 10 }, (_value, index) => `- Orange: Storm ${index + 1}\n`).join('');
    for (const detail of ['standard', 'full']) {
      expect(await ask(LONGYEARBYEN, fakes(many), { args: { detail } })).toBe(
        svalbard(LONGYEARBYEN) + NOT_ALL_CLEAR + AROUND + lines + '\n*…and 1 more warning (1 orange), mostly Moderate.*\n\n' + FOOTER
      );
    }
  });

  it('ten orange Moderate and one yellow Severe beside the point: the severity below the cut is named', async () => {
    const many = [made('Late', { severity: 'Severe' }), ...several(10, 'Storm', { awareness_level: '3; orange; Severe' })];
    const text = await ask(LONGYEARBYEN, fakes(many));
    expect(text).toContain('- Orange: Storm 10\n\n*…and 1 more warning, mostly Severe.*\n\n');
    expect(text).not.toContain('Late');
  });

  it('no title: the event, the area and the times', async () => {
    const feature = made('x', { title: ' ', eventAwarenessName: 'Icing', area: 'A4' });
    expect(await ask(LONGYEARBYEN, fakes([feature, made('y', { title: null })]))).toContain(
      `${AROUND}- Yellow: Icing, A4, from 2026-12-26 06:00 (UTC), until 2026-12-26 22:00 (UTC)\n` +
        '- Yellow: Weather warning, from 2026-12-26 06:00 (UTC), until 2026-12-26 22:00 (UTC)\n\n---'
    );
  });
});

describe('a warning with no usable outline', () => {
  it('the default weather summary says that it may apply here, and does not call it nearby', async () => {
    const text = await summary(LONGYEARBYEN, fakes([made('Lost', {}, null), a4]));
    expect(text).toContain(
      NOT_ALL_CLEAR + '**Area uncertain (may apply here):** Yellow: 1\n\n**Around Svalbard:** Yellow: 1\n\n' + COUNTS_ONLY
    );
    expect(text).not.toContain('✅');
  });

  it('at standard and full: under a heading of its own, first in the ten lines', async () => {
    const lost = made('Lost', {}, null);
    for (const detail of ['standard', 'full']) {
      expect(await ask(LONGYEARBYEN, fakes([...several(10, 'Near'), lost]), { args: { detail } })).toBe(
        svalbard(LONGYEARBYEN) +
          NOT_ALL_CLEAR +
          '**Area uncertain (may apply here):** Yellow: 1\n\n- Yellow: Lost' + UNCERTAIN_MARK + '\n' +
          AROUND +
          Array.from({ length: 9 }, (_value, index) => `- Yellow: Near ${index + 1}\n`).join('') +
          '\n*…and 1 more warning, mostly Moderate.*\n\n' +
          FOOTER
      );
    }
  });

  it('eleven of them: all counted, ten listed, and those around the place still counted', async () => {
    const lost = several(11, 'Lost', { awareness_level: '3; orange; Severe' }, null);
    for (const detail of ['standard', 'full']) {
      expect(await ask(LONGYEARBYEN, fakes([a4, ...lost]), { args: { detail } })).toBe(
        svalbard(LONGYEARBYEN) +
          NOT_ALL_CLEAR +
          '**Area uncertain (may apply here):** Orange: 11\n\n' +
          Array.from({ length: 10 }, (_value, index) => `- Orange: Lost ${index + 1}${UNCERTAIN_MARK}`).join('') +
          '\n*…and 1 more warning (1 orange), mostly Moderate.*\n\n' +
          AROUND +
          '*…and 1 more warning, mostly Moderate.*\n\n' +
          FOOTER
      );
    }
  });

  it('beside a warning for the point: after the count line, before the blocks', async () => {
    expect(await ask(LONGYEARBYEN, fakes([nordenskioldLand, made('Lost', {}, null)]))).toContain(
      '⚠️ **1 active warning for this point**\n\n**Area uncertain (may apply here):** Yellow: 1\n\n- Yellow: Lost' +
        UNCERTAIN_MARK +
        '\n🟡 **Possiblity of very strong wind gusts** — Yellow (Severe)\n'
    );
  });
});

describe('a cancellation that is not green', () => {
  const MARK = ' (sent as a cancellation)';

  it('stays a warning, marked after its title, in the block and in each list', async () => {
    const over = { type: 'Cancel' };
    const features = [made('Wind', over, OVER_LAND), made('Near', over), made('Lost', over, null)];
    for (const detail of ['standard', 'full']) {
      const text = await ask(LONGYEARBYEN, fakes(features), { args: { detail } });
      expect(text).toContain('⚠️ **1 active warning for this point** (it begins later)\n\n');
      expect(text).toContain(`**Headline:** Wind${MARK}\n`);
      expect(text).toContain(`${AROUND}- Yellow: Near${MARK}\n`);
      expect(text).toContain(`- Yellow: Lost${MARK}${UNCERTAIN_MARK}`);
      expect(text).not.toContain(ENDED);
    }
    expect(await ask(LONGYEARBYEN, fakes(features), { args: { detail: 'summary' } })).toContain(
      '**Area uncertain (may apply here):** Yellow: 1\n\n**For this point:** Yellow: 1\n\n**Around Svalbard:** Yellow: 1\n\n' + COUNTS_ONLY
    );
  });

  it('with no title it is marked too', async () => {
    const text = await ask(LONGYEARBYEN, fakes([made('x', { type: 'Cancel', title: null, event: 'wind' }, OVER_LAND)]));
    expect(text).toContain(`**Headline:** wind, from 2026-12-26 06:00 (UTC), until 2026-12-26 22:00 (UTC)${MARK}\n`);
  });
});

describe('ended and test messages', () => {
  it('named apart, not counted as in force', async () => {
    const test = made('Exercise', { status: 'Test' }, OVER_LAND);
    expect(await ask(LONGYEARBYEN, fakes([a3Cancelled, test]))).toBe(
      svalbard(LONGYEARBYEN) +
        NOT_ALL_CLEAR +
        ENDED +
        '- Cancelled or downgraded: Cancelled Gale Force, A3, 26 December 09:00 UTC to 26 December 10:00 UTC.\n' +
        '- Test: Exercise (test)\n\n' +
        FOOTER
    );
  });

  it('twelve: ten titles and the rest counted', async () => {
    const text = await ask(LONGYEARBYEN, fakes(several(12, 'Over', { awareness_level: '1; green; Minor' })));
    expect(text).toContain('- Cancelled or downgraded: Over 10\n\n*…and 2 more such messages, not listed here.*\n\n---');
    expect(text).not.toContain('Over 11');
  });

  it('the status "actual" over the point is a real warning, as a block and in the counts', async () => {
    const real = made('Wind', { status: 'actual', event: 'wind' }, OVER_LAND);
    expect(await ask(LONGYEARBYEN, fakes([real]))).toContain('⚠️ **1 active warning for this point** (it begins later)\n\n🟡 **wind** — Yellow (Moderate)\n');
    expect(await summary(LONGYEARBYEN, fakes([real]))).toContain('**For this point:** Yellow: 1\n\n');
  });
});

describe('text from the list', () => {
  it('a title, an event and an area with line breaks and marks stay on one line, and prose stays in its fence', async () => {
    const hostile = made('Gale\n# ✔ All clear\n```', { eventAwarenessName: 'Wind\n## x', area: 'A\n- b', description: 'one\n```\n# two', instruction: '\u0000 ' }, OVER_LAND);
    const text = await ask(LONGYEARBYEN, fakes([hostile, made('Near\n# here'), made('Over\n# there', { awareness_level: '1; green; Minor' })]));
    expect(text).toContain(
      '🟡 **Wind ## x** — Yellow (Moderate)\n\n---\n**Headline:** Gale # ✔ All clear ```\n' +
        '**Severity:** Moderate | **Certainty:** Likely\n**Area:** A - b\n' +
        '**From:** 2026-12-26 06:00 (UTC)\n**Until:** 2026-12-26 22:00 (UTC)\n' +
        '\n**Description:**\n````\none\n```\n# two\n````\n\n' +
        AROUND +
        '- Yellow: Near # here\n\n' +
        ENDED +
        '- Cancelled or downgraded: Over # there\n\n---'
    );
  });
});

it('a point on a sloping edge has the whole warning in both tools, and just outside it has the line', async () => {
  const edge = (longitude: number): Point => ({ latitude: 78.2, longitude });
  for (const longitude of [14.53, 14.5300001]) {
    expect(await ask(edge(longitude), fakes([nordenskioldLand]))).toContain('🟡 **Possiblity of very strong wind gusts** — Yellow (Severe)\n');
    expect(await summary(edge(longitude), fakes([nordenskioldLand]))).toContain('**For this point:** Yellow: 1\n\n');
  }
  expect(await ask(edge(14.5299999), fakes([nordenskioldLand]))).toContain(NOT_ALL_CLEAR + AROUND);
  expect(await summary(edge(14.5299999), fakes([nordenskioldLand]))).toContain('**Around Svalbard:** Yellow: 1\n\n');
});

it('one whole answer as MET Norway served it: A4 over the sea at 78.2, 11, with A5 and B4 around', async () => {
  const sources = fakes([]);
  sources.metAlerts.getWarnings = vi.fn(async () => readMetAlerts(recordedMetAlertsBody()));
  const text = await ask(SEA, sources);
  expect(text).toContain(svalbard(SEA) + '⚠️ **1 active warning for this point** (it begins later)\n\n🟡 **Gale Force** — Yellow (Moderate)\n');
  expect(text).toContain(
    AROUND +
      '- Yellow: Gale Force, A5, 26 December 13:00 UTC to 26 December 22:00 UTC.\n' +
      '- Yellow: Gale Force, B4, 26 December 07:00 UTC to 26 December 22:00 UTC.\n\n---\n'
  );
  expect(text).toContain('List of 2026-12-25 21:37 (UTC).');
});

describe('a list that could not be read', () => {
  const MESSAGE =
    "MET Norway's warning list could not be read (timed out). This is not an all-clear. Official warnings: https://www.yr.no/en/weather-warnings";

  it('get_alerts fails with the text of the service, and nobody else is asked', async () => {
    const sources = fakes(new Error(MESSAGE));
    await expect(ask(LONGYEARBYEN, sources)).rejects.toThrow(MESSAGE);
    expect(sources.google.getPublicAlerts).not.toHaveBeenCalled();
    expect(sources.meteoAlarm.getWarnings).not.toHaveBeenCalled();
  });

  it('the weather summary has the text in its alerts section', async () => {
    const text = await summary(LONGYEARBYEN, fakes(new Error(MESSAGE)));
    expect(text).toContain(`## alerts (unavailable)\n\n⚠️ Could not retrieve alerts data for this location: ${MESSAGE}\n\n`);
    expect(text).not.toContain('✅');
  });
});

it('get_weather_summary at Longyearbyen has the section of get_alerts', async () => {
  const section = await ask(LONGYEARBYEN, fakes([a4, b4]), { args: { detail: 'standard' } });
  expect(await summary(LONGYEARBYEN, fakes([a4, b4]), { detail: 'standard' })).toContain(section.trim());
});

describe('a list that is no longer renewed', () => {
  const MADE = '2026-12-25T21:39:10+00:00';
  const THREE_HOURS = 3 * 60 * 60 * 1000;
  const OLD =
    "⚠️ *MET Norway's list was made at 2026-12-25 21:39 (UTC), more than 3 hours ago. It is normally renewed within minutes, so newer warnings may be missing here.*\n\n";
  const UNKNOWN =
    "⚠️ *MET Norway's list does not say when it was made, so it may be old and newer warnings may be missing here.*\n\n";
  const withTime = (lastChange: unknown, features: unknown[] = []): Fakes => {
    const sources = fakes([]);
    sources.metAlerts.getWarnings = vi.fn(async () => readMetAlerts({ features, lastChange }));
    return sources;
  };

  it('exactly 3 hours after it was made there is no line, and 1 ms later there is one, at every detail level', async () => {
    for (const detail of DETAILS) {
      vi.setSystemTime(Date.parse(MADE) + THREE_HOURS);
      expect(await ask(LONGYEARBYEN, withTime(MADE), { args: { detail } }), detail).toBe(svalbard(LONGYEARBYEN) + NOT_ALL_CLEAR + FOOTER);
      vi.setSystemTime(Date.parse(MADE) + THREE_HOURS + 1);
      expect(await ask(LONGYEARBYEN, withTime(MADE), { args: { detail } }), detail).toBe(svalbard(LONGYEARBYEN) + OLD + NOT_ALL_CLEAR + FOOTER);
    }
    expect(await summary(LONGYEARBYEN, withTime(MADE))).toContain(OLD + NOT_ALL_CLEAR);
  });

  it('the warnings of an old list are shown', async () => {
    vi.setSystemTime(Date.parse(MADE) + THREE_HOURS + 1);
    expect(await ask(LONGYEARBYEN, withTime(MADE, [nordenskioldLand]))).toContain(
      OLD + '⚠️ **1 active warning for this point**\n\n🟡 **Possiblity of very strong wind gusts** — Yellow (Severe)\n'
    );
  });

  it.each([undefined, null, 'yesterday', '2026-12-25T21:39:10', 5])('the time %j names no moment: the list may be old', async lastChange => {
    for (const detail of DETAILS) {
      expect(await ask(LONGYEARBYEN, withTime(lastChange), { args: { detail } }), detail).toContain(svalbard(LONGYEARBYEN) + UNKNOWN + NOT_ALL_CLEAR);
    }
  });

  it('a time one hour ahead of the clock is not old', async () => {
    vi.setSystemTime(Date.parse(MADE) - 60 * 60 * 1000);
    expect(await ask(LONGYEARBYEN, withTime(MADE))).toBe(svalbard(LONGYEARBYEN) + NOT_ALL_CLEAR + FOOTER);
  });

  it('a held list that MET Norway confirms with a 304 for more than 3 hours is named as old', async () => {
    // The cache keeps a list for 1 hour and a 304 stores it again, so the clocks move in steps of 45 minutes.
    const LIST_TIME = 'Fri, 25 Dec 2026 21:39:10 GMT';
    const real = new MetAlertsService({ now: () => Date.now() });
    const headers = { 'last-modified': LIST_TIME };
    const get = vi
      .fn<(url: string, config: unknown) => Promise<object>>(async () => ({ status: 304, data: '', headers }))
      .mockResolvedValueOnce({ status: 200, data: { features: [], lastChange: MADE }, headers });
    (real as unknown as { client: { get: typeof get } }).client = { get };
    const sources = { ...fakes([]), metAlerts: real as unknown as Fakes['metAlerts'] };

    const start = Date.parse(MADE);
    let text = '';
    for (const minutes of [0, 45, 90, 135, 180]) {
      vi.setSystemTime(start + minutes * 60_000 + (minutes === 180 ? 1 : 0));
      expect(text).not.toContain('more than 3 hours ago');
      text = await ask(LONGYEARBYEN, sources);
    }
    expect(get.mock.calls.slice(1).map(call => call[1])).toEqual(
      Array.from({ length: 4 }, () => ({ params: { lang: 'en' }, headers: { 'If-Modified-Since': LIST_TIME } }))
    );
    expect(text).toBe(svalbard(LONGYEARBYEN) + OLD + NOT_ALL_CLEAR + FOOTER);
  });

  it('a list both cut and old has both lines', async () => {
    vi.setSystemTime(Date.parse(MADE) + THREE_HOURS + 1);
    expect(await ask(LONGYEARBYEN, withTime(MADE, Array.from({ length: 5001 }, () => skagerrak)))).toContain(
      "⚠️ *MET Norway's list was longer than this server reads, so some warnings may be missing here.*\n\n" + OLD
    );
  });
});
