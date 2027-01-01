/**
 * get_alerts in Sweden, Switzerland, the United Kingdom, Estonia and Latvia (plan-point-warnings-more-countries):
 * the warnings drawn over the point or within 5 km of it first, and every warning that the one list of the country
 * showed still there. "Not over your point" is said only of a warning whose whole outline was read.
 *
 * Real handlers, and the real MeteoAlarm service where a recorded body is used. Every expected text is a literal
 * from the design.
 *
 * The fixture holds MeteoAlarm's feeds of 26 December 2026, 03:35 to 04:00 UTC, cut down: one language, fewer
 * fields, and only the entries that are listed at the clock of the test. Outlines within 20 km of a tested point keep all
 * positions, to five decimals; farther ones have fewer. After the cut every warning was compared with its full outline: at Davos,
 * Chur, Haparanda, Stockholm, Tallinn, Riga, Stirling and London none changed its kind (over, near, uncertain,
 * elsewhere). The clock stands at 24 December, 12:00 UTC, but for Latvia (`RIGA_CLOCK`) and the archived lists.
 */

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { EnvironmentAgencyService } from '../../src/services/environmentAgency.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { COUNTRY_FEEDS, type MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { MeteoAlarmWarning, MeteoAlarmWarningList } from '../../src/types/meteoalarm.js';
import { parseEaFloods } from '../../src/utils/eaFloodWarnings.js';
import { logger } from '../../src/utils/logger.js';
import { distanceToRingKm, type Ring } from '../../src/utils/pointInPolygon.js';
import { madeWarning, warningList, type ListFacts } from '../helpers/meteoAlarmAnswer.js';
import { capDocument, documentFolder, exchange, madeReplies } from '../helpers/meteoAlarmShortList.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';

interface Point {
  latitude: number;
  longitude: number;
}
interface Entry {
  alert: { info: Array<Record<string, unknown>> } & Record<string, unknown>;
}
/** One area of a warning in one of MeteoAlarm's archived short lists. */
interface ListedArea {
  identifier: string;
  event: string;
  areaDesc: string;
  severity: string;
  urgency: string;
  certainty: string;
  sent: string;
  onset: string;
  expires: string;
  polygon?: string;
}
const recorded = JSON.parse(
  readFileSync(new URL('../fixtures/meteoalarm-point-outlines.json', import.meta.url), 'utf8')
) as Record<'switzerland' | 'sweden' | 'estonia' | 'latvia' | 'united-kingdom', Entry[]> &
  Record<'neuchatel20261013' | 'unitedKingdom20231209', ListedArea[]>;

const DAVOS: Point = { latitude: 46.803, longitude: 9.837 };
const CHUR: Point = { latitude: 46.85, longitude: 9.532 };
const NEUCHATEL: Point = { latitude: 46.99, longitude: 6.929 };
const HAPARANDA: Point = { latitude: 65.835, longitude: 24.137 };
const TALLINN: Point = { latitude: 59.437, longitude: 24.754 };
const RIGA: Point = { latitude: 56.949, longitude: 24.105 };
const STIRLING: Point = { latitude: 56.117, longitude: -3.937 };
const LONDON: Point = { latitude: 51.507, longitude: -0.128 };
const COPENHAGEN: Point = { latitude: 55.68, longitude: 12.57 };

const CLOCK = '2026-12-24T12:00:00Z';
/** The two warnings for the Gulf of Riga ended on 22 and 23 December. */
const RIGA_CLOCK = '2026-12-22T12:00:00Z';

const DETAILS = ['summary', 'standard', 'full'];
const FIVE = ['se', 'ch', 'gb', 'ee', 'lv'];
const NAMES: Record<string, [slug: string, name: string, service: string]> = {
  se: ['sweden', 'Sweden', 'SMHI'],
  ch: ['switzerland', 'Switzerland', 'MeteoSwiss'],
  gb: ['united-kingdom', 'United Kingdom', 'UK Met Office'],
  ee: ['estonia', 'Estonia', 'Estonian Environment Agency'],
  lv: ['latvia', 'Latvia', 'Latvian Environment, Geology and Meteorology Centre'],
  dk: ['denmark', 'Denmark', 'Danish Meteorological Institute']
};

const MATCHED =
  'They are matched by the areas that the warning services draw. These areas are rough, so a warning drawn within 5 km of your point is listed with those for your point.';
const HEIGHTS =
  ' Some Swiss warnings are for certain heights only, for example for the mountains, and this answer does not always say which.';
const note = (country: string): string =>
  `**Coverage note:** All warnings in MeteoAlarm's list for ${country} are included, those for your point first. ${MATCHED}`;
const READ_NOTE = (country: string): string =>
  `**Coverage note:** The MeteoAlarm warnings we could read for ${country} are grouped below, those for your point first. ${MATCHED}`;
const FLOOD_RULE =
  ' Flood warnings from the Environment Agency (England only) are matched separately to flood areas within 1 km of the point, in their own section below.';
const OLD_NOTE =
  '**Coverage note:** European alerts are matched at country level — regional filtering is not yet available. Warnings below may not affect your exact location.\n\n';
const none = (country: string, margin = ' or within 5 km'): string =>
  `**For your point: none drawn over it${margin}. This is not an all-clear.** The warnings below are elsewhere in ${country}, and one beside your point can matter too.\n\n`;
const NEAR_NOTE = '**Area note:** drawn beside your point, within 5 km, not over it\n';
const UNCERTAIN_NOTE = '**Area note:** no usable area published; it may apply to your point\n';
const ONE_NEAR = '*1 of them is not drawn over your point, but within 5 km of it.*\n\n';
const nearLine = (count: number): string => `*${count} of them are not drawn over your point, but within 5 km of it.*\n\n`;
const ONE_UNCERTAIN = '*1 of them has no usable area published, so it may apply to your point.*\n\n';
const HINT = '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n';
const COUNTS_ONLY =
  '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n\n';
const ONE_UNREAD =
  '⚠️ *1 entry in the MeteoAlarm feed could not be read and is not shown — this is not an all-clear.*\n\n';
const footer = (service: string): string =>
  `---\n*Data source: EUMETNET – MeteoAlarm (national warnings: ${service}). Alerts shown unmodified as issued; times as published.*\n` +
  '*MeteoAlarm: https://www.meteoalarm.org — "Time delays between this website and the www.meteoalarm.org website are possible. For the most up-to-date awareness information as published by the participating National Meteorological and Hydrological Services, please refer to www.meteoalarm.org."*\n';
const FLOOD_FOOTER =
  '*Flood warnings: Environment Agency, Open Government Licence v3.0; this uses Environment Agency flood and river level data from the real-time data API (Beta)*\n';
const NO_FLOODS =
  '## Flood warnings — Environment Agency (England)\n\n' +
  '*Flood areas within 1 km of this point, as matched by the Environment Agency. Times are as published by the Environment Agency, which states no time zone.*\n\n' +
  'No Environment Agency flood warning or alert is in force for flood areas within 1 km of this point. The Environment Agency covers England only; Wales, Scotland and Northern Ireland have their own flood warning services (Natural Resources Wales, SEPA, the Department for Infrastructure).\n\n';

/** The first two lines of an answer, up to and with the end of the location line. */
const head = (code: string, { latitude, longitude }: Point): string =>
  `# Weather Alerts — ${NAMES[code][1]}\n\n**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n`;

/** A ring around a point, `km` kilometres from it on each side. */
function square({ latitude, longitude }: Point, km: number): Ring {
  const lat = km / 111.195;
  const lon = lat / Math.cos((latitude * Math.PI) / 180);
  return [
    [latitude - lat, longitude - lon],
    [latitude + lat, longitude - lon],
    [latitude + lat, longitude + lon],
    [latitude - lat, longitude + lon],
    [latitude - lat, longitude - lon]
  ];
}
/** A rectangle by its edges. */
const box = (south: number, west: number, north: number, east: number): Ring => [
  [south, west],
  [north, west],
  [north, east],
  [south, east],
  [south, west]
];
/** A box due north of the point whose nearest edge is `km` kilometres away. */
const northOf = ({ latitude, longitude }: Point, km: number): Ring =>
  box(latitude + km / 111.195, longitude - 1, latitude + 1, longitude + 1);
const FAR: Ring = box(35, 25, 36, 26);
const made = (event: string, ring: Ring | undefined, over: Partial<MeteoAlarmWarning> = {}): MeteoAlarmWarning =>
  madeWarning({
    event,
    identifier: event,
    areaDesc: [`Area of ${event}`],
    rings: ring ? [ring] : [],
    outlineComplete: ring !== undefined,
    ...over
  });
/** The block of `made(event, …)` at `standard`. */
const block = (event: string, areaNote = ''): string =>
  `🟡 **${event}** — Yellow (Moderate)\n\n---\n**Severity:** Moderate | **Urgency:** Expected | **Certainty:** Likely\n` +
  `**Area:** Area of ${event}\n${areaNote}**Issued:** 2026-12-24 08:16 (+01:00)\n**Expires:** 2099-12-31 23:00 (+01:00)\n\n`;

type Source = Pick<MeteoAlarmService, 'getWarnings'>;
type Floods = Pick<EnvironmentAgencyService, 'getFloodWarnings'>;
const planted = (warnings: MeteoAlarmWarning[], facts?: ListFacts): Source => ({
  getWarnings: async (): Promise<MeteoAlarmWarningList> => warningList(warnings, facts)
});
const fromFeed = (code: string, entries: readonly unknown[]): Source =>
  exchange({ [`/api/v1/warnings/feeds-${NAMES[code][0]}`]: JSON.stringify({ warnings: entries }) }).service;
const quietFloods: Floods = { getFloodWarnings: async () => ({ items: [], unreadable: 0 }) };

const noLookup = {
  reverseCountry: async (): Promise<string | null> => {
    throw new Error('reverse lookup reached');
  }
} satisfies Pick<NominatimService, 'reverseCountry'>;
const store = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;

async function ask(
  code: string,
  point: Point,
  source: Source,
  { floods, ...args }: { floods?: Floods; detail?: string; active_only?: boolean } = {}
): Promise<string> {
  const result = await handleGetAlerts(
    { ...point, ...args },
    {} as unknown as NOAAService,
    store,
    {} as unknown as GeocodingService,
    source as MeteoAlarmService,
    undefined,
    noLookup,
    undefined,
    undefined,
    undefined,
    code,
    floods
  );
  expect(result).not.toHaveProperty('isError');
  return withoutHazardCounts(result.content.map(({ text }) => text).join(''));
}

/** Davos as a saved location, through `get_weather_summary` with the alerts section only. */
async function davosSummary(source: Source, args: { detail?: string } = {}): Promise<string> {
  const saved = { name: 'Davos', ...DAVOS, country_code: 'CH', saved_at: 'x', updated_at: 'x' };
  const result = await handleGetWeatherSummary(
    { location_name: 'davos', include: ['alerts'], ...args },
    {} as unknown as NOAAService,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    { get: () => saved, getAll: () => ({}) } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    source as MeteoAlarmService,
    undefined,
    noLookup as unknown as NominatimService
  );
  return withoutHazardCounts(result.content[0].text);
}

/** The answer in two parts: up to the second group, and from there. */
function parts(text: string, country: string): [forPoint: string, elsewhere: string] {
  const at = text.indexOf(`**Elsewhere in ${country}: `);
  expect(at).toBeGreaterThan(-1);
  return [text.slice(0, at), text.slice(at)];
}
/** The events and areas of the blocks, in order; `~` marks a block with the note on a near outline. */
const blocks = (text: string): string[] =>
  [...text.matchAll(/^\S+ \*\*([^*]+)\*\* — [\s\S]*?^\*\*Area:\*\* (.*)\n(\*\*Area note:\*\* drawn beside)?/gmu)].map(
    ([, event, area, near]) => `${near ? '~' : ''}${event}: ${area}`
  );

/** A feed entry made from one area of an archived list. */
const fromList = ({ polygon, areaDesc, identifier, sent, ...info }: ListedArea): Entry => ({
  alert: {
    identifier: `${identifier} ${areaDesc}`,
    sender: 'made@example.org',
    sent,
    status: 'Actual',
    msgType: 'Alert',
    info: [
      {
        language: 'en-GB',
        ...info,
        parameter: [{ valueName: 'awareness_level', value: '2; yellow; Moderate' }],
        area: [{ areaDesc, ...(polygon ? { polygon: [polygon] } : {}) }]
      }
    ]
  }
});
/** A recorded entry with other areas in its one block. */
const withAreas = (entry: Entry, area: unknown): Entry => ({
  alert: { ...entry.alert, info: [{ ...entry.alert.info[0], area }] }
});
const text = (ring: Ring): string => ring.map(position => position.join(',')).join(' ');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(CLOCK) });
  for (const level of ['info', 'warn'] as const) {
    vi.spyOn(logger, level).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('which countries', () => {
  it('the margin is set for these five and Norway, and the outlines are read for the same six', () => {
    const having = (field: 'nearKm' | 'readsOutlines'): string[] =>
      Object.keys(COUNTRY_FEEDS).filter(code => COUNTRY_FEEDS[code][field] !== undefined).sort();
    expect(having('nearKm')).toEqual(['ch', 'ee', 'gb', 'lv', 'no', 'se']);
    expect(having('readsOutlines')).toEqual(['ch', 'ee', 'gb', 'lv', 'no', 'se']);
    expect([...FIVE, 'no'].map(code => COUNTRY_FEEDS[code].nearKm)).toEqual([5, 5, 5, 5, 5, 5]);
  });

  it('Denmark: outlines in the feed are not read, and damaged areas fail nothing', async () => {
    const [entry] = recorded.sweden;
    for (const [area, line] of [
      [[null, { areaDesc: 'A', polygon: text(square(COPENHAGEN, 1)) }], '**Area:** A\n'],
      ['text', '**Certainty:** Possible\n']
    ] as const) {
      const source = fromFeed('dk', [withAreas(entry, area)]);
      expect(Object.keys((await source.getWarnings('dk'))[0])).not.toContain('rings');
      const answer = await ask('dk', COPENHAGEN, source);
      expect(answer.startsWith(head('dk', COPENHAGEN) + OLD_NOTE + '⚠️ **1 active warning for Denmark** (it begins later)\n\n🟡 **Black ice**')).toBe(true);
      expect(answer).toContain(`${line}**Issued:**`);
      expect(answer).not.toMatch(/For your point|Elsewhere in|Area note/);
    }
  });
});

describe('the recorded feeds: a town outside the outline of its own region', () => {
  /** One block of the Swedish feed, whose fields are the same but for these. */
  const swedish = (
    event: string,
    area: string,
    [issued, onset, expires]: [string, string, string],
    { certainty = 'Likely', areaNote = '' } = {}
  ): string =>
    `🟡 **${event}** — Yellow (Moderate)\n\n---\n**Headline:** Yellow ${event} ${area}\n` +
    `**Severity:** Moderate | **Urgency:** Future | **Certainty:** ${certainty}\n**Area:** ${area}\n${areaNote}` +
    `**Issued:** 2026-12-25 ${issued} (+00:00)\n**Onset:** 2026-12-${onset} (+00:00)\n**Expires:** 2026-12-${expires} (+00:00)\n\n` +
    '**Sender:** SMHI, Swedish Meteorological and Hydrological Institute\n\n';
  const GALE = 'Near gale 14-17 m/s';

  it('Haparanda, standard: a whole answer', async () => {
    expect(await ask('se', HAPARANDA, fromFeed('se', recorded.sweden))).toBe(
      head('se', HAPARANDA) + `\n${note('Sweden')}\n\n⚠️ **12 active warnings for Sweden** (all of them begin later)\n\n` +
        '**For your point: 3** (Yellow: 3)\n\n' + nearLine(3) +
        swedish('Black ice', 'Northern Norrland coastal region', ['08:27', '25 11:00', '25 20:00'], { certainty: 'Possible', areaNote: NEAR_NOTE }) +
        swedish(GALE, 'Bay of Bothnia', ['19:38', '27 01:00', '27 13:00'], { areaNote: NEAR_NOTE }) +
        swedish('Black ice', 'Eastern Västerbotten County and the coastal region of Norrbotten', ['20:04', '26 17:00', '27 18:00'], { areaNote: NEAR_NOTE }) +
        '**Elsewhere in Sweden: 9** (Yellow: 9)\n\n' +
        swedish('Black ice', 'Large part of the southern and central Norrland coastal region', ['08:27', '25 17:00', '25 22:00'], { certainty: 'Possible' }) +
        swedish(GALE, 'Skagerrak', ['19:38', '26 12:00', '27 02:00']) +
        swedish(GALE, 'The Quark', ['19:38', '26 21:00', '27 11:00']) +
        swedish(GALE, 'Northern Sea of Bothnia', ['19:38', '26 18:00', '27 13:00']) +
        swedish(GALE, 'Southern Sea of Bothnia', ['19:38', '26 18:00', '27 14:00']) +
        swedish(GALE, 'Sea of Aaland', ['19:38', '26 19:00', '27 14:00']) +
        swedish('Black ice', 'Large parts of southern Norrland', ['20:04', '26 13:00', '27 14:00']) +
        swedish(GALE, 'Central Baltic', ['19:38', '26 20:00', '27 17:00']) +
        swedish(GALE, 'Northern Baltic', ['19:38', '26 21:00', '28 02:00']) +
        HINT + footer('SMHI')
    );
  });

  it('Haparanda, summary: the counts of before, then the two groups without blocks', async () => {
    expect(await ask('se', HAPARANDA, fromFeed('se', recorded.sweden), { detail: 'summary' })).toBe(
      head('se', HAPARANDA) + `\n${note('Sweden')}\n\n⚠️ **12 active warnings for Sweden** (all of them begin later)\n\n` +
        '**By severity:** Moderate: 12\n**By colour:** Yellow: 12\n**Issued:** 2026-12-25 08:27 (+00:00) to 2026-12-25 20:04 (+00:00)\n\n' +
        '**For your point: 3** (Yellow: 3)\n\n' + nearLine(3) + '**Elsewhere in Sweden: 9** (Yellow: 9)\n\n' +
        COUNTS_ONLY + footer('SMHI')
    );
  });

  it('Chur: "Landquart-Chur" ends 0.3 km before the town, and is for the point', async () => {
    const answer = await ask('ch', CHUR, fromFeed('ch', recorded.switzerland));
    expect(answer).toContain('⚠️ **79 active warnings for Switzerland** (13 of them begin later)\n\n**For your point: 5** (Yellow: 5)\n\n' + nearLine(2));
    const [forPoint, elsewhere] = parts(answer, 'Switzerland');
    expect(blocks(forPoint).sort()).toEqual([
      'Gale force wind: Schanfigg',
      'Snowfall: Schanfigg',
      'Strong rainfall: Schanfigg',
      '~Gale force wind: Domleschg',
      '~Gale force wind: Landquart-Chur'
    ]);
    expect(elsewhere).toContain('**Elsewhere in Switzerland: 74**');
    expect(blocks(elsewhere)).toHaveLength(10);
  });

  // Made from two areas of MeteoAlarm's archived short list of 13 October 2026: Neuchâtel had no warning in December.
  it('Neuchâtel: "Bienne - Neuchâtel" ends 0.3 km before the town', async () => {
    vi.setSystemTime(new Date('2026-10-12T23:00:00Z'));
    const answer = await ask('ch', NEUCHATEL, fromFeed('ch', recorded.neuchatel20261013.map(fromList)));
    expect(answer).toContain('**For your point: 1** (Yellow: 1)\n\n' + ONE_NEAR + '🟡 **Ground frost**');
    const [forPoint, elsewhere] = parts(answer, 'Switzerland');
    expect([blocks(forPoint), blocks(elsewhere)]).toEqual([['~Ground frost: Bienne - Neuchâtel'], ['Ground frost: Landquart-Chur']]);
  });

  it('Davos: three over the point and six beside it, of 79', async () => {
    const answer = await ask('ch', DAVOS, fromFeed('ch', recorded.switzerland));
    expect(answer.startsWith(head('ch', DAVOS) + `\n${note('Switzerland')}${HEIGHTS}\n\n⚠️ **79 active warnings for Switzerland** (13 of them begin later)\n\n**For your point: 9** (Yellow: 9)\n\n` + nearLine(6))).toBe(true);
    const [forPoint, elsewhere] = parts(answer, 'Switzerland');
    const first = blocks(forPoint);
    expect(first.filter(line => !line.startsWith('~')).sort()).toEqual(['Gale force wind: Davos', 'Snowfall: Davos', 'Strong rainfall: Davos']);
    expect(first).toHaveLength(9);
    expect(elsewhere).toContain('**Elsewhere in Switzerland: 70**');
    // The display limit is ten for each group, not for both.
    expect(blocks(elsewhere)).toHaveLength(10);
    expect(elsewhere).toContain('*…and 60 more warnings');
    expect(answer).not.toContain('✅');
  });

  it('Davos in get_weather_summary: the same section, by default the counts', async () => {
    const counts = await davosSummary(fromFeed('ch', recorded.switzerland));
    expect(counts).toContain('**For your point: 9** (Yellow: 9)\n\n' + nearLine(6) + '**Elsewhere in Switzerland: 70** (');
    expect(blocks(counts)).toEqual([]);
    const standard = await davosSummary(fromFeed('ch', recorded.switzerland), { detail: 'standard' });
    const alone = await ask('ch', DAVOS, fromFeed('ch', recorded.switzerland), { detail: 'standard' });
    expect(blocks(standard)).toHaveLength(19);
    expect(blocks(standard)).toEqual(blocks(alone));
  });

  it('Tallinn: the gales of the western Gulf of Finland, 1.2 km from the centre', async () => {
    const answer = await ask('ee', TALLINN, fromFeed('ee', recorded.estonia), { detail: 'full' });
    expect(answer).toContain(`${note('Estonia')}\n\n⚠️ **25 active warnings for Estonia** (all of them begin later)\n\n**For your point: 4** (Yellow: 4)\n\n` + nearLine(4));
    const [forPoint, elsewhere] = parts(answer, 'Estonia');
    expect(blocks(forPoint)).toEqual(Array.from({ length: 4 }, () => '~Wind Level 1: Western Gulf of Finland'));
    expect(blocks(elsewhere)).toHaveLength(21);
  });

  it('Riga: a warning for the sea areas of the gulf has no outline, so it may apply to the point', async () => {
    vi.setSystemTime(new Date(RIGA_CLOCK));
    const answer = await ask('lv', RIGA, fromFeed('lv', recorded.latvia));
    expect(answer).toContain(
      `${note('Latvia')}\n\n⚠️ **4 active warnings for Latvia** (2 of them begin later)\n\n**For your point: 3** (Yellow: 3)\n\n` +
        '*2 of them have no usable area published, so they may apply to your point.*\n\n🟡 **Yellow Fog Warning**'
    );
    const [forPoint, elsewhere] = parts(answer, 'Latvia');
    const gulf = `**Area:** Southern Gulf of Riga; Gulf of Riga East; Gulf of Riga West\n${UNCERTAIN_NOTE}`;
    expect(forPoint.split(gulf)).toHaveLength(3);
    expect(blocks(forPoint)).toHaveLength(3);
    expect(blocks(elsewhere)).toHaveLength(1);
    expect(answer).not.toContain('not drawn over');
  });
});

describe('the United Kingdom', () => {
  it('Stirling: the rain area ends 0.1 km before the town', async () => {
    const answer = await ask('gb', STIRLING, fromFeed('gb', recorded['united-kingdom']));
    expect(answer).toContain(
      head('gb', STIRLING) + `\n${note('the United Kingdom')}\n\n⚠️ **2 active warnings for United Kingdom** (all of them begin later)\n\n**For your point: 1** (Yellow: 1)\n\n` +
        ONE_NEAR + '🟡 **Yellow rain warning**'
    );
    expect(answer).toContain('**Elsewhere in the United Kingdom: 1** (Orange: 1)\n\n🟠 **Flood Warning: South Hayling');
  });

  it('London, summary: a whole answer with none for the point', async () => {
    expect(await ask('gb', LONDON, fromFeed('gb', recorded['united-kingdom']), { detail: 'summary' })).toBe(
      head('gb', LONDON) + `\n${note('the United Kingdom')}\n\n⚠️ **2 active warnings for United Kingdom** (all of them begin later)\n\n` +
        '**By severity:** Severe: 1 | Moderate: 1\n**By colour:** Orange: 1 | Yellow: 1\n' +
        '**Issued:** 2026-12-25 10:17 (+00:00) to 2026-12-25 16:30 (+00:00)\n\n' +
        '*1 orange warning, in force or still to come. Area: South Hayling and South Eastoke seafront. ' +
        'Onset: 2026-12-25 16:30 (+00:00). Expires: 2027-01-04 16:30 (+00:00).*\n\n' +
        none('the United Kingdom') + '**Elsewhere in the United Kingdom: 2** (Orange: 1 | Yellow: 1)\n\n' +
        COUNTS_ONLY + footer('UK Met Office')
    );
  });

  it('with the flood section, standard: a whole answer that names both match rules', async () => {
    const warnings = [made('Rain', northOf(LONDON, 2)), made('Snow', FAR)];
    expect(await ask('gb', LONDON, planted(warnings), { floods: quietFloods })).toBe(
      head('gb', LONDON) + '\n## Weather warnings — MeteoAlarm (UK Met Office)\n\n' +
        `**Coverage note:** This section has all warnings in MeteoAlarm's list for the United Kingdom, those for your point first. ${MATCHED}${FLOOD_RULE}\n\n` +
        '⚠️ **2 active MeteoAlarm warnings for United Kingdom**\n\n**For your point: 1** (Yellow: 1)\n\n' + ONE_NEAR +
        block('Rain', NEAR_NOTE) + '**Elsewhere in the United Kingdom: 1** (Yellow: 1)\n\n' + block('Snow') + HINT +
        NO_FLOODS + footer('UK Met Office') + FLOOD_FOOTER
    );
  });

  it('the flood section is the one of an answer without warnings, also when it lists one or failed', async () => {
    const list = parseEaFloods(
      JSON.parse(readFileSync(new URL('../fixtures/ea-floods-tetbury-20261204.json', import.meta.url), 'utf8')) as unknown
    );
    const states: Array<[Floods, string]> = [
      [{ getFloodWarnings: async () => list }, 'Upper Bristol Avon area'],
      [{ getFloodWarnings: async () => { throw new Error('down'); } }, 'could not be retrieved — this is not an all-clear']
    ];
    for (const [floods, sign] of states) {
      const [quiet, busy] = await Promise.all(
        [[], [made('Rain', northOf(LONDON, 2))]].map(async warnings => {
          const answer = await ask('gb', LONDON, planted(warnings), { floods });
          return answer.slice(answer.indexOf('## Flood warnings — '));
        })
      );
      expect(busy).toContain(sign);
      expect(busy).toBe(quiet);
    }
  });

  // Four of the 120 areas in MeteoAlarm's archived short list of 9 December 2023, when no British area had an outline.
  it('a list without any outline: all may apply, in the order of before, and nothing is "elsewhere"', async () => {
    vi.setSystemTime(new Date('2023-12-09T19:00:00Z'));
    const answer = await ask('gb', STIRLING, fromFeed('gb', recorded.unitedKingdom20231209.map(fromList)));
    expect(answer).toContain(
      '**For your point: 4** (Yellow: 4)\n\n*4 of them have no usable area published, so they may apply to your point.*\n\n🟡'
    );
    expect(blocks(answer)).toEqual(
      ['West Dunbartonshire', 'Stirling', 'South Lanarkshire', 'Renfrewshire'].map(area => `Yellow rain warning: ${area}`)
    );
    expect(answer.split(UNCERTAIN_NOTE)).toHaveLength(5);
    expect(answer).not.toContain('Elsewhere in');
  });
});

describe('over, uncertain, near and elsewhere', () => {
  const groupsOf = async (point: Point, ...warnings: MeteoAlarmWarning[]): Promise<string> =>
    ask('se', point, planted(warnings));

  it('exactly 5 km is near, and a little more is elsewhere', async () => {
    // On the equator the numbers are small enough that an edge at a distance of exactly the number 5 exists.
    const zero: Point = { latitude: 0, longitude: 0 };
    const at = (latitude: number): Ring => box(latitude, -1, 1, 1);
    let edge = 5 / 111.195;
    for (let step = -50; step <= 50 && distanceToRingKm(0, 0, at(edge)) !== 5; step++) {
      edge = 5 / 111.195 + step * 2 ** -57;
    }
    expect(distanceToRingKm(0, 0, at(edge))).toBe(5);
    expect(await groupsOf(zero, made('Snow', at(edge)))).toContain('**For your point: 1** (Yellow: 1)\n\n' + ONE_NEAR + block('Snow', NEAR_NOTE));
    const beyond = await groupsOf(zero, made('Snow', at(edge + 1e-6)));
    expect(beyond).toContain(none('Sweden') + '**Elsewhere in Sweden: 1** (Yellow: 1)\n\n' + block('Snow'));
  });

  it('due east at 60° N a degree of longitude is half as long', async () => {
    const point: Point = { latitude: 60, longitude: 18 };
    const eastOf = (degrees: number): Ring => box(59, 18 + degrees, 61, 20);
    // 4.98 km and 5.03 km.
    expect(await groupsOf(point, made('Snow', eastOf(0.0895)))).toContain(ONE_NEAR + block('Snow', NEAR_NOTE));
    expect(await groupsOf(point, made('Snow', eastOf(0.0905)))).toContain(none('Sweden'));
  });

  it('a point inside an outline and 1 km from its edge is over it: no note', async () => {
    const answer = await groupsOf(HAPARANDA, made('Snow', square(HAPARANDA, 1)));
    expect(answer).toContain('**For your point: 1** (Yellow: 1)\n\n' + block('Snow') + HINT);
    expect(answer).not.toMatch(/Area note|within 5 km of it/);
  });

  it('a second ring counts too', async () => {
    const answer = await groupsOf(HAPARANDA, made('Snow', FAR, { rings: [FAR, northOf(HAPARANDA, 3)] }));
    expect(answer).toContain(ONE_NEAR + block('Snow', NEAR_NOTE));
  });

  it('one of each kind: the near line, then the uncertain line, and the blocks in the order of the one list', async () => {
    const answer = await groupsOf(
      HAPARANDA,
      made('Far', FAR),
      made('Near', northOf(HAPARANDA, 4)),
      made('Unknown', undefined),
      made('Over', square(HAPARANDA, 10))
    );
    expect(answer).toContain(
      '⚠️ **4 active warnings for Sweden**\n\n**For your point: 3** (Yellow: 3)\n\n' + ONE_NEAR + ONE_UNCERTAIN +
        block('Near', NEAR_NOTE) + block('Unknown', UNCERTAIN_NOTE) + block('Over') +
        '**Elsewhere in Sweden: 1** (Yellow: 1)\n\n' + block('Far') + HINT
    );
  });

  // The polygon ends 1 km from the point, and a circle that is not read is drawn over it.
  it.each(['summary', 'standard', 'full'])('%s: a near ring in an incomplete outline is uncertain, and nothing says "not over"', async detail => {
    const area = [
      {
        areaDesc: 'A',
        polygon: [text(northOf(HAPARANDA, 1))],
        circle: [`${HAPARANDA.latitude},${HAPARANDA.longitude} 20`]
      }
    ];
    const answer = await ask('se', HAPARANDA, fromFeed('se', [withAreas(recorded.sweden[0], area)]), { detail });
    expect(answer).toContain('**For your point: 1** (Yellow: 1)\n\n' + ONE_UNCERTAIN);
    expect(answer).not.toMatch(/not over|not drawn over|none drawn over|Elsewhere in/);
    expect(answer.split(UNCERTAIN_NOTE)).toHaveLength(detail === 'summary' ? 1 : 2);
  });

  // A readable ring over the point proves it, whatever could not be read beside it.
  it.each(DETAILS)('%s: over the point beside a part that cannot be read is over, with no note', async detail => {
    for (const km of [10, 1]) {
      const polygon = text(square(HAPARANDA, km));
      for (const area of [
        [{ areaDesc: 'A', polygon: [polygon], circle: ['60,18 20'] }],
        [{ areaDesc: 'A', polygon: [polygon, 'x'] }]
      ]) {
        const answer = await ask('se', HAPARANDA, fromFeed('se', [withAreas(recorded.sweden[0], area)]), { detail });
        expect(answer).toContain('**For your point: 1** (Yellow: 1)\n\n');
        expect(answer).not.toMatch(/Area note|usable area|not drawn over|Elsewhere in/);
      }
    }
  });

  it.each(DETAILS)('%s: none for the point is said with the distance, and is no all-clear', async detail => {
    const answer = await ask('se', HAPARANDA, planted([made('Far', FAR)]), { detail });
    expect(answer).toContain(none('Sweden') + '**Elsewhere in Sweden: 1** (Yellow: 1)\n\n');
    expect(answer).not.toContain('✅');
  });

  it('the sentence on heights is for Switzerland only', async () => {
    for (const code of FIVE) {
      const answer = await ask(code, HAPARANDA, planted([made('Far', FAR)]));
      expect(answer.includes(HEIGHTS), code).toBe(code === 'ch');
    }
  });

  it('active_only false: the note about earlier warnings follows the coverage note', async () => {
    expect(await ask('se', HAPARANDA, planted([made('Far', FAR)]), { active_only: false })).toContain(
      `${note('Sweden')}\n\n*Note: historical alerts are not available for this region — showing current warnings only.*\n\n⚠️`
    );
  });
});

describe('when not every warning could be read', () => {
  const NONE_READ = none('the United Kingdom', ' or within 5 km among the warnings we could read');

  it.each<[string, ListFacts, string]>([
    ['an unreadable entry', { unreadableCount: 1 }, ONE_UNREAD],
    ['the short list', { listUpdated: '2026-12-24T11:00:00Z' }, "*MeteoAlarm's full list for the United Kingdom did not arrive"]
  ])('%s: neither the note nor the "none" line speaks for all warnings', async (_name, facts, line) => {
    const far = (): Source => planted([made('Far', FAR)], facts);
    const plain = await ask('gb', LONDON, far());
    expect(plain).toContain(`${READ_NOTE('the United Kingdom')}\n\n${line}`);
    expect(plain).toContain(NONE_READ + '**Elsewhere in the United Kingdom: 1**');
    const withFloods = await ask('gb', LONDON, far(), { floods: quietFloods });
    expect(withFloods).toContain(`${READ_NOTE('the United Kingdom')}${FLOOD_RULE}\n\n${line}`);
    expect(withFloods).toContain(NONE_READ);
    for (const answer of [plain, withFloods]) {
      expect(answer).not.toMatch(/ll warnings in MeteoAlarm's list|✅/);
    }
  });

  it('Switzerland from the short list and its documents: grouped the same way', async () => {
    const SWITZERLAND = { slug: 'switzerland', code: 'CH' };
    const replies = madeReplies(['near', 'far'], '2026-12-24T11:00:00Z', SWITZERLAND);
    replies['/api/v1/warnings/feeds-switzerland'] = { code: 'ECONNABORTED' };
    for (const [name, ring] of [['near', northOf(DAVOS, 2)], ['far', FAR]] as const) {
      replies[documentFolder(SWITZERLAND) + name] = capDocument(name).replace(
        '<areaDesc>Texel</areaDesc>',
        () => `<areaDesc>Place ${name}</areaDesc><polygon>${text(ring)}</polygon>`
      );
    }
    const answer = await ask('ch', DAVOS, exchange(replies).service);
    expect(answer).toContain(`${READ_NOTE('Switzerland')}${HEIGHTS}\n\n*MeteoAlarm's full list for Switzerland did not arrive`);
    expect(answer).toContain('**For your point: 1** (Yellow: 1)\n\n' + ONE_NEAR);
    const [forPoint, elsewhere] = parts(answer, 'Switzerland');
    expect([blocks(forPoint), blocks(elsewhere)]).toEqual([['~Wind near: Place near'], ['Wind far: Place far']]);
    expect(answer).not.toContain('✅');
  });
});

describe('the languages of one message draw different areas', () => {
  const ESTONIA = { slug: 'estonia', code: 'EE' };
  type Area = { areaDesc: string; polygon?: string };
  const HERE: Area = { areaDesc: 'Here', polygon: text(square(TALLINN, 10)) };
  const AWAY: Area = { areaDesc: 'Away', polygon: text(FAR) };
  const NO_POLYGON: Area = { areaDesc: 'Here' };

  /** One warning with an English and an Estonian block, from the JSON feed. */
  const json = (english: Area[], estonian: unknown): Source => {
    const [{ alert }] = recorded.estonia;
    const [info] = alert.info;
    return fromFeed('ee', [{ alert: { ...alert, info: [{ ...info, area: english }, { ...info, language: 'et-EE', area: estonian }] } }]);
  };
  /** The same as a CAP document of the short list. */
  const cap = (english: Area[], estonian: Area[]): Source => {
    const xml = (areas: Area[]): string =>
      areas.map(({ areaDesc, polygon }) => `<area><areaDesc>${areaDesc}</areaDesc>${polygon ? `<polygon>${polygon}</polygon>` : ''}</area>`).join('');
    const replies = madeReplies(['one'], '2026-12-24T11:00:00Z', ESTONIA);
    replies['/api/v1/warnings/feeds-estonia'] = { code: 'ECONNABORTED' };
    replies[`${documentFolder(ESTONIA)}one`] = capDocument('one').replace(/<info>.*<\/info>/, block => {
      const [first, second] = [english, estonian].map(areas => block.replace(/<area>.*<\/area>/, () => xml(areas)));
      return first + second.replace('en-GB', 'et-EE');
    });
    return exchange(replies).service;
  };
  const MAY_APPLY = `**For your point: 1** (Yellow: 1)\n\n${ONE_UNCERTAIN}`;
  const AWAY_ONLY = '**Elsewhere in Estonia: 1** (Yellow: 1)\n\n';

  describe.each([['the JSON feed', json], ['a document of the short list', cap]] as const)('%s', (_name, source) => {
    it.each<[string, Area[], Area[], string]>([
      ['the shown block lacks the area over the point', [AWAY], [AWAY, HERE], MAY_APPLY],
      ['the shown block lacks it, and the other has it without an outline', [AWAY], [AWAY, NO_POLYGON], MAY_APPLY],
      ['the other block draws something else', [AWAY], [{ areaDesc: 'B', polygon: text(box(40, 25, 41, 26)) }], MAY_APPLY],
      ['equal outlines, in another order', [AWAY, { areaDesc: 'B', polygon: text(box(40, 25, 41, 26)) }], [{ areaDesc: 'B', polygon: text(box(40, 25, 41, 26)) }, AWAY], AWAY_ONLY],
      ['only the other block lacks an area', [AWAY, { areaDesc: 'B', polygon: text(box(40, 25, 41, 26)) }], [AWAY], AWAY_ONLY],
      ['the other block has no areas', [AWAY], [], AWAY_ONLY]
    ])('%s', async (_case, english, estonian, expected) => {
      const answer = await ask('ee', TALLINN, source(english, estonian));
      expect(answer).toContain(expected);
      expect(answer.split(UNCERTAIN_NOTE)).toHaveLength(expected === MAY_APPLY ? 2 : 1);
      if (expected === MAY_APPLY) {
        expect(answer).not.toMatch(/none drawn over|not over it|Elsewhere in/);
      }
      // The text that is shown stays the English one.
      expect(answer).toContain(`**Area:** ${english.map(({ areaDesc }) => areaDesc).join('; ')}\n`);
    });

    it('a point in an area of the shown block is over it, also when the other block draws more', async () => {
      const answer = await ask('ee', TALLINN, source([HERE], [HERE, AWAY]));
      expect(answer).toContain('**For your point: 1** (Yellow: 1)\n\n🟡');
      expect(answer).not.toMatch(/Area note|Elsewhere in/);
    });
  });

  it('coordinates written in another way are the same outline, and areas of another kind are not whole', async () => {
    const written = text(FAR).replaceAll('35,', '35.0,').replaceAll(' ', '  ');
    expect(await ask('ee', TALLINN, json([AWAY], [{ areaDesc: 'Away', polygon: written }]))).toContain(AWAY_ONLY);
    expect(await ask('ee', TALLINN, json([AWAY], 'text'))).toContain(MAY_APPLY);
    expect(await ask('ee', TALLINN, json([AWAY], null))).toContain(AWAY_ONLY);
  });

  it('Riga: a recorded warning whose English block lost the area of the city', async () => {
    const { alert } = recorded.latvia[3];
    const [info] = alert.info;
    const areas = info.area as Area[];
    expect(areas.at(-1)?.areaDesc).toBe('Riga');
    const entry = { alert: { ...alert, info: [{ ...info, area: areas.slice(0, -1) }, { ...info, language: 'lv', area: areas }] } };
    expect(await ask('lv', RIGA, fromFeed('lv', [entry]))).toContain(MAY_APPLY);
  });

  it('Norway: the other language is read there too', async () => {
    const [{ alert }] = recorded.estonia;
    const [info] = alert.info;
    const entry = { alert: { ...alert, info: [{ ...info, area: [AWAY] }, { ...info, language: 'no', area: [AWAY, HERE] }] } };
    const { service } = exchange({ '/api/v1/warnings/feeds-norway': JSON.stringify({ warnings: [entry] }) });
    expect(await service.getWarnings('no')).toMatchObject([{ outlineComplete: false }]);
  });
});

describe('nothing changes when no warning is listed', () => {
  const GREEN = made('Calm', square(HAPARANDA, 1), { colour: 'green' });

  it.each(FIVE)('%s: the whole answer of before', async code => {
    const [, name, service] = NAMES[code];
    const start = head(code, HAPARANDA) + OLD_NOTE;
    const green = `*1 entry not listed: ${service} marks it as no warning (green on MeteoAlarm's scale) or as over.*\n\n`;
    for (const detail of DETAILS) {
      expect(await ask(code, HAPARANDA, planted([]), { detail })).toBe(
        `${start}✅ **No active weather alerts for ${name}.**\n\n${footer(service)}`
      );
      expect(await ask(code, HAPARANDA, planted([GREEN]), { detail })).toBe(
        `${start}✅ **No active weather alerts for ${name}.**\n\n${green}${footer(service)}`
      );
      expect(await ask(code, HAPARANDA, planted([], { unreadableCount: 1 }), { detail })).toBe(
        `${start}${ONE_UNREAD}ℹ️ **No active weather alert for ${name} among the entries that could be read.**\n\n${footer(service)}`
      );
    }
  });
});

describe('nothing that was shown disappears', () => {
  it.each(FIVE)('%s: twelve red ones of each kind, all equal: ten of each', async code => {
    // With one limit for all, the ten blocks were all of the kind that came first.
    const twelve = Array.from({ length: 12 }, (_value, index) => index + 1);
    const red = { colour: 'red', severity: 'Extreme' };
    const warnings = [
      ...twelve.map(index => made(`Near ${index}`, northOf(HAPARANDA, 2), red)),
      ...twelve.map(index => made(`Unclear ${index}`, undefined, red)),
      ...twelve.map(index => made(`Over ${index}`, square(HAPARANDA, 9), red))
    ];
    const answer = await ask(code, HAPARANDA, planted(warnings));
    const shown = [...answer.matchAll(/^\*\*Area:\*\* Area of (.*)$/gm)].map(match => match[1]);
    expect(shown).toEqual(['Near', 'Unclear', 'Over'].flatMap(kind => twelve.slice(0, 10).map(index => `${kind} ${index}`)));
    expect(answer.match(/…and \d+ more/g)).toEqual(['…and 6 more']);
    expect(answer).toContain('*…and 6 more warnings (6 red), mostly Extreme. Use detail="full" to see more.*');
  });

  it('500 made lists: every block of the old order is in the new answer', async () => {
    // A small fixed generator (mulberry32), so that a failure repeats.
    let seed = 20261226;
    const random = (): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)];
    const COLOURS = ['red', 'orange', 'yellow', 'green', undefined];
    const SEVERITIES = ['Extreme', 'Severe', 'Moderate', 'Minor', undefined];
    // The order of the one list, written here and not imported: the colour (an unknown one by its severity, never
    // below yellow), then the severity, then the earliest end; equal ones stay as they came.
    const severityRank = (severity: string | undefined): number => (severity === undefined ? 4 : SEVERITIES.indexOf(severity));
    const colourRank = ({ colour, severity }: MeteoAlarmWarning): number =>
      colour === undefined ? Math.min(severityRank(severity), 2) : COLOURS.indexOf(colour);
    const old = (a: MeteoAlarmWarning, b: MeteoAlarmWarning): number =>
      colourRank(a) - colourRank(b) || severityRank(a.severity) - severityRank(b.severity) ||
      Date.parse(a.expires ?? '') - Date.parse(b.expires ?? '');

    let largeGroups = 0;
    for (let run = 0; run < 500; run++) {
      const code = pick(FIVE);
      const point = pick([DAVOS, HAPARANDA, LONDON]);
      const near = made('', northOf(point, 1 + random() * 3.9));
      const partly = made('', northOf(point, 1), { outlineComplete: false });
      const over = made('', square(point, 0.5 + random() * 50));
      const warnings = Array.from({ length: Math.floor(random() * 90) + 1 }, (_value, index) => {
        const { rings, outlineComplete } = pick([over, near, made('', FAR), made('', undefined), partly]);
        return made(`Warning ${index}`, undefined, {
          rings,
          outlineComplete,
          colour: pick(COLOURS),
          severity: pick(SEVERITIES),
          expires: `2026-12-${pick(['26', '27', '28'])}T12:00:00+00:00`
        });
      });
      const listed = warnings.filter(({ colour }) => colour !== 'green').sort(old);
      for (const [detail, limit] of [['standard', 10], ['full', 25]] as const) {
        const answer = await ask(code, point, planted(warnings), { detail });
        const shown = [...answer.matchAll(/^\*\*Area:\*\* Area of (.*)$/gm)].map(match => match[1]);
        // Also the first ones of those over the point, and of the rest without those beside it.
        const direct = listed.filter(({ rings }) => rings !== near.rings);
        const expected = [listed, direct, direct.filter(({ rings }) => rings === over.rings)].flatMap(list =>
          list.slice(0, limit).map(({ event }) => event ?? '')
        );
        expect(expected.filter(event => !shown.includes(event)), `run ${run}, ${detail}`).toEqual([]);
        expect(new Set(shown).size, `run ${run}, ${detail}: shown twice`).toBe(shown.length);
        largeGroups += detail === 'full' && Number(/For your point: (\d+)/.exec(answer)?.[1]) > 25 ? 1 : 0;
      }
    }
    expect(largeGroups).toBeGreaterThan(50);
  });
});
