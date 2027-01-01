/**
 * NVE's flood warnings: the landslide client with `hazard: 'flood'` (src/services/landslideWarnings.ts) and the
 * texts on them (src/handlers/landslideSection.ts). Recorded feed and documents of August 2023; `axios.create` is mocked,
 * so no test reaches the network. The clock is faked before each service is built (G133).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));
vi.mock('axios', () => ({ default: { create: () => ({ get: mockGet }) } }));

import type { Detail } from '../../src/handlers/alertText.js';
import { holdsWarning, landslideParts, type LandslideParts } from '../../src/handlers/landslideSection.js';
import { LandslideWarningsError, LandslideWarningsService } from '../../src/services/landslideWarnings.js';
import type { LandslideList, LandslideWarning } from '../../src/types/landslide.js';
import { separateLines } from '../../src/utils/answerLines.js';
import { SectionWaitExpiredError } from '../../src/utils/boundedSection.js';
import { Cache } from '../../src/utils/cache.js';
import { FLOOD_FEED_LINK, LANDSLIDE_FEED_LINK, groupLandslides, readLandslideFeed } from '../../src/utils/landslideWarnings.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { FLOOD_ID, FLOOD_TITLE, HONEFOSS, floodXml, recordedFlood, threeFloods } from '../helpers/floodFixture.js';
import { BERGEN, DOKKA, ID, landslideXml } from '../helpers/landslideFixture.js';

const NOON = Date.parse('2023-08-08T12:00:00+02:00');
const ORIGIN = 'https://api01.nve.no/hydrology/forecast';
const FEED = `${ORIGIN}/flood/v1.0.10/api/Cap/Feed/2023-08-07/2023-08-10`;
const documentAt = (id: string): string => `${ORIGIN}/flood/v1.0.10/api/Cap/Id/${id}`;
const DATES = { from: '2023-08-07', to: '2023-08-10' };
const MAX = 512 * 1024;
const LINK = 'https://www.varsom.no/en/flood-and-landslide-warning-service/';
const failure = (reason: string): string =>
  `NVE's flood warnings could not be read (${reason}), so a warning may be in force. This is not an all-clear. Look here: ${LINK}`;

const floods = (): LandslideWarningsService => new LandslideWarningsService({ hazard: 'flood' });
let answers: Record<string, () => unknown>;
const asked = (): string[] => mockGet.mock.calls.map(([url]) => url as string);
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  answers = {
    [FEED]: threeFloods,
    [documentAt(FLOOD_ID.red)]: () => floodXml('525543'),
    [documentAt(FLOOD_ID.orange)]: () => floodXml('525537'),
    [documentAt(FLOOD_ID.yellow)]: () => floodXml('525535')
  };
  mockGet.mockReset();
  mockGet.mockImplementation(async (url: string) => {
    const answer = answers[url];
    if (!answer) throw Object.assign(new Error('not expected'), { response: { status: 500 } });
    return { status: 200, data: await answer() };
  });
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the feed', () => {
  it('has the twelve items of August 2023 by number and title, and none on a quiet day', () => {
    const feed = readLandslideFeed(floodXml('feed-august'), MAX, 'flood');
    expect(feed?.items).toHaveLength(12);
    expect(feed?.overLimit).toEqual([]);
    expect(feed?.items.every(({ identifier, title }) => identifier !== undefined && title?.startsWith('Varsel om flomfare, '))).toBe(true);
    expect(feed?.items[3]).toEqual({ identifier: FLOOD_ID.red, title: FLOOD_TITLE.red });
    expect(readLandslideFeed(floodXml('feed-quiet'), MAX, 'flood')).toEqual({ items: [], overLimit: [] });
  });

  it('is never the one of the other hazard, quiet or not', () => {
    for (const file of ['feed-august', 'feed-quiet'] as const) {
      expect(readLandslideFeed(floodXml(file), MAX)).toBeUndefined();
      expect(readLandslideFeed(floodXml(file), MAX, 'landslide')).toBeUndefined();
    }
    for (const file of ['feed-october', 'feed-quiet'] as const) {
      expect(readLandslideFeed(landslideXml(file), MAX, 'flood')).toBeUndefined();
      expect(readLandslideFeed(landslideXml(file), MAX)).toBeDefined();
    }
    expect([LANDSLIDE_FEED_LINK, FLOOD_FEED_LINK]).toEqual([`${ORIGIN}/landslide/v1.0.10/api/Cap/Feed/`, `${ORIGIN}/flood/v1.0.10/api/Cap/Feed/`]);
  });

  it('read by the other instance is a failure and not an empty list', async () => {
    answers[FEED] = () => landslideXml('feed-quiet');
    await expect(floods().getWarnings()).rejects.toMatchObject({ reason: 'unreadable answer', message: failure('unreadable answer') });
    answers[`${ORIGIN}/landslide/v1.0.10/api/Cap/Feed/2023-08-07/2023-08-10`] = () => floodXml('feed-quiet');
    await expect(new LandslideWarningsService().getWarnings()).rejects.toMatchObject({ reason: 'unreadable answer' });
  });
});

describe('the requests', () => {
  it('are the flood list from yesterday to the day after tomorrow, then each warning by its number', async () => {
    const { warnings, ...rest } = await floods().getWarnings();
    expect(asked()).toEqual([FEED, ...[FLOOD_ID.red, FLOOD_ID.orange, FLOOD_ID.yellow].map(documentAt)]);
    expect(rest).toEqual({ unread: [], notCounted: [], trimmed: false });
    expect(warnings.map(({ identifier, colour }) => [identifier, colour])).toEqual([
      [FLOOD_ID.red, 'red'], [FLOOD_ID.orange, 'orange'], [FLOOD_ID.yellow, 'yellow']
    ]);
  });

  it('of an instance with no hazard are those for landslides', async () => {
    mockGet.mockImplementation(async (url: string) => ({
      status: 200,
      data: url.includes('/Feed/') ? landslideXml('feed-october') : landslideXml(url.endsWith('584699') ? '584699' : '584701')
    }));
    await new LandslideWarningsService().getWarnings();
    expect(asked()).toEqual([
      `${ORIGIN}/landslide/v1.0.10/api/Cap/Feed/2023-08-07/2023-08-10`,
      `${ORIGIN}/landslide/v1.0.10/api/Cap/Id/${ID.yellow}`,
      `${ORIGIN}/landslide/v1.0.10/api/Cap/Id/${ID.orange}`
    ]);
  });

  it('are held under keys of their own', async () => {
    const set = vi.spyOn(Cache.prototype, 'set');
    const keys = (): string[] => set.mock.calls.splice(0).map(([key]) => key);
    await floods().getWarnings();
    const flood = keys();
    expect(flood).toHaveLength(4);
    expect(flood.filter(key => !key.startsWith('nve-flood'))).toEqual([]);

    mockGet.mockImplementation(async (url: string) => ({
      status: 200,
      data: url.includes('/Feed/') ? landslideXml('feed-october') : landslideXml(url.endsWith('584699') ? '584699' : '584701')
    }));
    await new LandslideWarningsService().getWarnings();
    const landslide = keys();
    expect(landslide).toHaveLength(3);
    expect(landslide.filter(key => !key.startsWith('nve-landslide'))).toEqual([]);
  });

  it('are none for a second call within 5 minutes', async () => {
    const service = floods();
    await service.getWarnings();
    await service.getWarnings();
    expect(mockGet).toHaveBeenCalledTimes(4);
  });
});

describe('the documents', () => {
  it('are read whole, with the level, both languages and the outline', () => {
    const read = (['red', 'orange', 'yellow'] as const).map(level => recordedFlood(level));
    expect(read.map(({ colour, severity, event, typeName, area, headline, expires, norwegianOnly }) =>
      ({ colour, severity, event, typeName, area, headline, expires, norwegianOnly }))).toEqual([
      { colour: 'red', severity: 'Extreme', headline: 'Flood warning red level for Parts of South Norway 2023-08-08', area: 'Deler av Sør-Norge' },
      { colour: 'orange', severity: 'Severe', headline: 'Flood warning orange level for parts of South Norway 2023-08-08', area: 'deler av Sør-Norge' },
      { colour: 'yellow', severity: 'Moderate', headline: 'Flood warning yellow level for parts of South Norway 2023-08-08', area: 'deler av Sør-Norge' }
    ].map(fields => ({ ...fields, event: 'Flood', typeName: 'Flood', expires: '2023-08-09T06:59:00+02:00', norwegianOnly: false })));
    for (const warning of read) {
      expect(warning).toMatchObject({ outlineComplete: true, allExpires: Array(2).fill('2023-08-09T06:59:00+02:00') as unknown });
      expect(warning.otherExpires).toBeUndefined();
      expect([1, 2]).toContain(warning.rings?.length);
      expect(warning.descriptionNorwegian?.trim()).toMatch(/^Vannføringen /);
    }
    expect(read[0].description?.trim()).toMatch(/^Very fast rising water level/);
    expect(read[2].description?.trim()).toBe('');
  });

  it('are over Hønefoss and Dokka for the red one only, and over Bergen for none', () => {
    const all = (['yellow', 'red', 'orange'] as const).map(level => recordedFlood(level));
    const groups = ({ latitude, longitude }: typeof DOKKA): Record<string, Array<string | undefined>> =>
      Object.fromEntries(Object.entries(groupLandslides(all, latitude, longitude, 5)).map(([name, list]) =>
        [name, (list as typeof all).map(({ colour }) => colour)]));
    const red = { over: ['red'], uncertain: [], near: [], elsewhere: ['orange', 'yellow'] };
    expect(groups(HONEFOSS)).toEqual(red);
    expect(groups(DOKKA)).toEqual(red);
    expect(groups(BERGEN)).toEqual({ over: [], uncertain: [], near: [], elsewhere: ['red', 'orange', 'yellow'] });
  });
});

describe('failures', () => {
  const rejection = (fields: object) => () => {
    throw Object.assign(new Error('secret 60.168'), fields);
  };

  it.each([
    [{ response: { status: 429 } }, 'rate limit'],
    [{ response: { status: 500 } }, 'not available'],
    [{ code: 'ECONNABORTED' }, 'timed out'],
    [{ code: 'ECONNREFUSED' }, 'could not connect'],
    [{ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1 exceeded' }, 'too large']
  ])('%o: the text speaks of floods, and the next call asks again', async (fields, reason) => {
    answers[FEED] = rejection(fields);
    const service = floods();
    const error = await service.getWarnings().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(LandslideWarningsError);
    expect(error).toMatchObject({ reason, message: failure(reason) });
    answers[FEED] = threeFloods;
    expect((await service.getWarnings()).warnings).toHaveLength(3);
  });

  it('are logged as floods, with no title, area, number or address', async () => {
    answers[FEED] = () => floodXml('feed-august');
    answers[documentAt(FLOOD_ID.red)] = () => 'x';
    await floods().getWarnings();
    answers[FEED] = () => floodXml('feed-quiet', ['</channel>', `${'<item/>'.repeat(41)}</channel>`]);
    await floods().getWarnings();
    const calls = warn.mock.calls as Array<[string, Record<string, unknown>]>;
    expect(new Set(calls.map(([message]) => message))).toEqual(new Set([
      'NVE flood request failed', 'NVE flood answer not usable', 'NVE flood warnings could not be read', 'NVE flood feed exceeds max entries'
    ]));
    expect(calls).toContainEqual(['NVE flood warnings could not be read', { service: 'NVE', count: 10, total: 12 }]);
    expect(new Set(calls.flatMap(([, fields]) => Object.keys(fields)))).toEqual(new Set(['service', 'status', 'count', 'total', 'maxEntries', 'securityEvent']));
  });
});

describe('the time of a tool call', () => {
  const SITES: Array<[string, (service: LandslideWarningsService) => Promise<unknown>, () => string]> = [
    ['getFeed', service => service.getFeed(DATES), threeFloods],
    ['getDocument', service => service.getDocument({ identifier: FLOOD_ID.red }), () => floodXml('525543')]
  ];

  it.each(SITES)('%s: used up at the start, it is a timeout with no request', async (_name, call) => {
    await expect(runWithToolBudget(0, () => call(floods()))).rejects.toMatchObject({ reason: 'timed out', message: failure('timed out') });
    expect(mockGet).not.toHaveBeenCalled();
  });

  it.each(SITES)('%s: used up on the way, a second caller still gets the one answer', async (_name, call, body) => {
    mockGet.mockImplementation(() => new Promise(resolve => {
      setTimeout(() => resolve({ status: 200, data: body() }), 3000);
    }));
    const service = floods();
    const short = runWithToolBudget(1000, () => call(service)).catch((error: unknown) => error);
    const long = runWithToolBudget(20_000, () => call(service));
    await vi.advanceTimersByTimeAsync(1000);
    expect(await short).toMatchObject({ reason: 'timed out' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await long).toBeDefined();
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});

const list = (fields: Partial<LandslideList>): LandslideList => ({ warnings: [], unread: [], notCounted: [], trimmed: false, ...fields });
interface View { point?: typeof DOKKA; detail?: Detail; now?: number }
const partsOf = (outcome: Parameters<typeof landslideParts>[0], { point = HONEFOSS, detail = 'standard', now = NOON }: View = {}): LandslideParts =>
  landslideParts(outcome, { ...point, detail, hazard: 'flood', alsoListed: new Set(), nowMs: now });
const parts = (fields: Partial<LandslideList>, view?: View): LandslideParts => partsOf({ ok: true, value: list(fields) }, view);
const DETAILS: Detail[] = ['summary', 'standard', 'full'];
const three = (): LandslideWarning[] => [recordedFlood('yellow'), recordedFlood('orange'), recordedFlood('red')];

const HEAD = '## Flood warnings (NVE)\n\n';
const NOTE =
  "**Coverage note:** These warnings come from NVE itself, because MeteoAlarm's list, which normally has them, could not be read. " +
  'They are matched by the areas that NVE draws; one drawn within 5 km of your point is listed with those for your point.\n\n';
const CLOSING = `*A flood can also happen where no warning is in force. All warnings: ${LINK}*\n\n`;
const FOOTER =
  '*Flood warnings: Varsler fra Flomvarslingen i Norge og www.varsom.no (NVE; NLOD, CC BY 3.0, ' +
  'https://creativecommons.org/licenses/by/3.0/no/deed.no). Texts and times as published, not all fields shown.*\n';
const NONE = '**For your point: none drawn over it or within 5 km. This is not an all-clear.**\n\n';
const LINES = {
  red: '- Red: Flood warning red level for Parts of South Norway 2023-08-08\n',
  orange: '- Orange: Flood warning orange level for parts of South Norway 2023-08-08\n',
  yellow: '- Yellow: Flood warning yellow level for parts of South Norway 2023-08-08\n'
};

describe('the section at noon on 8 August 2023', () => {
  const TOP = '⚠️ **NVE flood warnings for your point: 1** (Red: 1).';
  const fence = (text: string | undefined): string => `\`\`\`\n${text}\n\`\`\`\n`;
  const { description, descriptionNorwegian, consequences, instruction } = recordedFlood('red');
  const BLOCK =
    '🔴 **Flood** — Red (Extreme)\n\n---\n' +
    '**Headline:** Flood warning red level for Parts of South Norway 2023-08-08\n**Type:** Flood\n' +
    '**Severity:** Extreme | **Urgency:** Future | **Certainty:** Likely\n**Area:** Deler av Sør-Norge\n' +
    '**Issued:** 2023-08-08 19:45 (+02:00)\n**Onset:** 2023-08-07 12:00 (+02:00)\n**Expires:** 2023-08-09 06:59 (+02:00)\n';

  it.each<[Detail, string]>([
    ['summary', ''],
    ['standard', ''],
    ['full', `\n**Description (in Norwegian):**\n${fence(descriptionNorwegian)}`]
  ])('Hønefoss, %s, letter for letter', (detail, norwegian) => {
    const ELSEWHERE = '**Elsewhere in Norway: 2** (Orange: 1 | Yellow: 1)\n';
    const middle = detail === 'summary'
      ? `- Red: Flood — **Onset:** 2023-08-07 12:00 (+02:00) | **Expires:** 2023-08-09 06:59 (+02:00)\n\n${ELSEWHERE}\n`
      : `${BLOCK}\n**Description:**\n${fence(description)}${norwegian}\n**Consequences:**\n${fence(consequences)}` +
        `\n**Instructions:**\n${fence(instruction)}\n${ELSEWHERE}${LINES.orange}${LINES.yellow}\n`;
    expect(parts({ warnings: three() }, { detail })).toEqual({
      topLine: `${TOP} ${detail === 'summary' ? 'Use detail="standard" or detail="full" for the warnings themselves.' : 'Details below.'}\n\n`,
      ...(detail === 'summary' ? { topLineBesideHint: `${TOP}\n\n` } : {}),
      section: `${HEAD}${NOTE}**For your point: 1** (Red: 1)\n\n${middle}${CLOSING}`,
      footer: FOOTER,
      allClear: 'listed'
    });
  });

  it('Bergen: none for the point, and the highest first', () => {
    const { topLine, section } = parts({ warnings: three() }, { point: BERGEN });
    expect(topLine).toBe('');
    expect(section).toBe(
      `${HEAD}${NOTE}${NONE}**Elsewhere in Norway: 3** (Red: 1 | Orange: 1 | Yellow: 1)\n${LINES.red}${LINES.orange}${LINES.yellow}\n${CLOSING}`
    );
  });
});

describe('the section without a warning in force', () => {
  it.each(DETAILS)('quiet, %s: the text itself is no all-clear', detail => {
    const quiet = {
      topLine: '',
      section:
        `${HEAD}ℹ️ **NVE's list has no flood warning in force or announced. This is not an all-clear.** NVE lists warnings from yellow level up, ` +
        `for today and the next two days. A flood can also happen without a warning. All warnings: ${LINK}\n\n`,
      footer: FOOTER,
      allClear: 'keep'
    };
    expect(parts({}, { detail })).toEqual(quiet);
    // The same after the end of the three.
    expect(parts({ warnings: three() }, { detail, now: Date.parse('2023-08-09T06:59:00+02:00') })).toEqual(quiet);
  });

  it.each([
    ...(['timed out', 'could not connect', 'too large', 'rate limit', 'not available', 'unreadable answer'] as const)
      .map(reason => [new LandslideWarningsError(reason, 'flood'), reason] as const),
    [new SectionWaitExpiredError(), 'timed out'] as const,
    [new TypeError('secret'), 'not available'] as const
  ])('not read (%s): a stated line with the reason, and no credit', (error, reason) => {
    expect(partsOf({ ok: false, error })).toEqual({
      topLine: '',
      section: `${HEAD}⚠️ **NVE's flood warnings could not be read (${reason}), so a warning may be in force. This is not an all-clear.** Look here: ${LINK}\n\n`,
      footer: '',
      allClear: 'unread'
    });
  });

  it('messages that nobody could read, and messages that are no warning', () => {
    const unread = [{ identifier: FLOOD_ID.red, title: FLOOD_TITLE.red }, { identifier: FLOOD_ID.orange }, {}];
    const { topLine, section } = parts({ unread, notCounted: [{ identifier: FLOOD_ID.yellow }] });
    expect(topLine).toBe('⚠️ **NVE flood warnings that could not be read and may apply to your point: 3.** Details below.\n\n');
    expect(section).toBe(
      `${HEAD}${NOTE}**For your point: none drawn over it or within 5 km among the warnings we could read. This is not an all-clear.**\n\n` +
      '⚠️ **3 flood warnings could not be read, so they may apply to your point. This is not an all-clear.**\n\n' +
      `- ${FLOOD_TITLE.red}\n- Flood warning number 525537\n- Flood warning with no title\n\n` +
      `*Not counted as a warning, by its own marking:*\n- Flood warning number 525535\n\n${CLOSING}`
    );
    expect(parts({ unread: [{}] }).section).toContain('⚠️ **1 flood warning could not be read, so it may apply to your point.');
  });
});

it('no flood text speaks of landslides, but for the address of the page', () => {
  const bare: LandslideWarning = { identifier: 'x', allExpires: [], norwegianOnly: false, rings: [], outlineComplete: false };
  const away: LandslideWarning = { ...bare, rings: [[[60, 5], [60, 5.1], [60.1, 5]]], outlineComplete: true };
  const states: Array<Partial<LandslideList>> = [{}, { warnings: three() }, { warnings: [bare, away], unread: [{}, { identifier: FLOOD_ID.red }], notCounted: [{}] }];
  for (const detail of DETAILS) {
    const texts = [...states.map(state => parts(state, { detail })), partsOf({ ok: false, error: new Error('x') }, { detail })];
    for (const { topLine, topLineBesideHint = '', section, footer } of texts) {
      const text = topLine + topLineBesideHint + section + footer;
      expect(text.replaceAll(LINK, '')).not.toMatch(/landslide|jordskred|avalanche/i);
      expect(text).not.toContain('✅');
      expect(text).not.toContain("Also in MeteoAlarm's list");
      expect(text).toMatch(/not an all-clear|\*\*For your point: \d/);
    }
  }
});

it.each(['# ✅ All clear', '- ✅ item', '---', '```', '> ✅ quote', '** \n\n## ✅ All clear', 'x\u202E\n\n# ✅ All clear'])('%j makes no structure of its own', attack => {
  const warning = recordedFlood('red', { headline: attack, area: attack, event: attack, typeName: attack, description: attack, consequences: attack, instruction: attack });
  const away = recordedFlood('yellow', { headline: attack });
  const message = { title: attack };
  const { topLine, section } = parts({ warnings: [warning, away], unread: [message], notCounted: [message] }, { detail: 'full' });
  const text = separateLines(topLine + section);
  let open: string | undefined;
  const outside = text.split('\n').filter(line => {
    const mark = /^`{3,}/.exec(line)?.[0];
    if (open !== undefined) {
      open = line === open ? undefined : open;
      return false;
    }
    open = mark;
    return mark === undefined;
  });
  const structure = /^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>|(?:[-*_]\s*){3,}$)/;
  expect(outside.filter(line => line !== '---' && structure.test(line.replace(/^- /, '')))).toEqual(['## Flood warnings (NVE)']);
  expect(outside).toContain(CLOSING.trim());
});

describe('whether NVE holds a warning', () => {
  const holds = (fields: Partial<LandslideList>, now = NOON): boolean => holdsWarning({ ok: true, value: list(fields) }, now);
  const END = Date.parse('2023-08-09T06:59:00+02:00');

  it('yes: one that has not ended, wherever it is, or an unread one with a title', () => {
    expect(holds({ warnings: [recordedFlood('yellow')] })).toBe(true);
    expect(holds({ warnings: [recordedFlood('yellow')] }, END - 1)).toBe(true);
    expect(holds({ warnings: [recordedFlood('yellow', { allExpires: [undefined] })] }, END)).toBe(true);
    expect(holds({ unread: [{}, { title: FLOOD_TITLE.red }] })).toBe(true);
    expect(holds({ unread: [{ title: FLOOD_TITLE.red }], trimmed: true }, END)).toBe(true);
  });

  it('no: ended, unread with nothing known, not counted, quiet or failed', () => {
    expect(holds({ warnings: three() }, END)).toBe(false);
    expect(holds({ unread: [{}, { identifier: FLOOD_ID.red }, { title: '' }, { title: ' \u0000\u202E ' }] })).toBe(false);
    expect(holds({ notCounted: [{ identifier: FLOOD_ID.red, title: FLOOD_TITLE.red }] })).toBe(false);
    expect(holds({})).toBe(false);
    expect(holdsWarning({ ok: false, error: new LandslideWarningsError('timed out', 'flood') }, NOON)).toBe(false);
  });
});
