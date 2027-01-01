/**
 * NVE's landslide client (src/services/landslideWarnings.ts): what is asked, what one document says, what is held, the
 * 8 seconds, and one fixed error for every failure of the feed. `axios.create` is mocked, so no test reaches the
 * network. The system clock is faked before the service is built, so the clock of the cache moves with it (G133).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { mockGet, mockCreate } = vi.hoisted(() => {
  const get = vi.fn();
  return { mockGet: get, mockCreate: vi.fn<(config: Record<string, unknown>) => { get: typeof get }>(() => ({ get })) };
});
vi.mock('axios', () => ({ default: { create: mockCreate } }));

import {
  LANDSLIDE_DOCUMENT_MAX_RESPONSE_BYTES,
  LANDSLIDE_FEED_MAX_RESPONSE_BYTES,
  LandslideWarningsError,
  LandslideWarningsService,
  readLandslideDocument,
  type LandslideDocument
} from '../../src/services/landslideWarnings.js';
import type { LandslideList, LandslideWarning } from '../../src/types/landslide.js';
import { CacheConfig } from '../../src/config/cache.js';
import { logger } from '../../src/utils/logger.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { BODO, DOKKA, ID, landslideXml, landslideXmlAll, type LandslideFile } from '../helpers/landslideFixture.js';
import { placeOf } from '../../src/utils/metAlertsMatch.js';

const AFTERNOON = Date.parse('2025-10-24T16:00:00+02:00');
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const BASE = 'https://api01.nve.no/hydrology/forecast/landslide/v1.0.10/api';
const FEED = `${BASE}/Cap/Feed/2025-10-23/2025-10-26`;
const YELLOW = `${BASE}/Cap/Id/${ID.yellow}`;
const ORANGE = `${BASE}/Cap/Id/${ID.orange}`;
const YELLOW_TITLE = 'Varsel om jord- og flomskredfare, gult nivå for deler av Østlandet 24.10.2025';

const failure = (reason: string): string =>
  `NVE's landslide warnings could not be read (${reason}), so a warning may be in force. This is not an all-clear. ` +
  'Look here: https://www.varsom.no/en/flood-and-landslide-warning-service/';

const rejection = (fields: object): (() => never) => () => {
  throw Object.assign(new Error('secret 60.835 Dokka'), fields);
};
const delayed = (ms: number, body: () => unknown) => (): Promise<unknown> =>
  new Promise((resolve, reject) => {
    setTimeout(() => {
      try {
        resolve(body());
      } catch (error) {
        reject(error as Error);
      }
    }, ms);
  });

/** What each address answers; a function may throw or wait. */
let answers: Record<string, () => unknown>;
const asked = (): string[] => mockGet.mock.calls.map(([url]) => url as string);
const wait = (ms: number): void => {
  vi.setSystemTime(Date.now() + ms);
};
const identifiers = (list: LandslideList): string[] => list.warnings.map(({ identifier }) => identifier);

const enabled = CacheConfig.enabled;
const setCaching = (on: boolean): void => {
  (CacheConfig as { enabled: boolean }).enabled = on;
};
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.useFakeTimers({ now: AFTERNOON });
  answers = {
    [FEED]: () => landslideXml('feed-october'),
    [YELLOW]: () => landslideXml('584699'),
    [ORANGE]: () => landslideXml('584701')
  };
  mockCreate.mockClear();
  mockGet.mockReset();
  mockGet.mockImplementation(async (url: string) => {
    const answer = answers[url];
    if (!answer) throw new Error(`not expected: ${url}`);
    return { status: 200, data: await answer() };
  });
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  setCaching(enabled);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the requests', () => {
  it('are the feed by its dates, then each warning by its number, and nothing else', async () => {
    const list = await new LandslideWarningsService().getWarnings();
    expect(mockGet.mock.calls).toEqual([[FEED], [YELLOW], [ORANGE]]);
    expect(list).toMatchObject({ unread: [], notCounted: [], trimmed: false });
    expect(identifiers(list)).toEqual([ID.yellow, ID.orange]);
  });

  it('never go to the address that an item names', async () => {
    answers[FEED] = () => landslideXml('feed-october', [`<link>${YELLOW}</link>`, '<link>https://example.org/x</link>']);
    await new LandslideWarningsService().getWarnings();
    expect(asked()).toEqual([FEED, YELLOW, ORANGE]);
  });

  it('are for the feed alone when it is quiet', async () => {
    answers[FEED] = () => landslideXml('feed-quiet');
    expect(await new LandslideWarningsService().getWarnings()).toEqual({ warnings: [], unread: [], notCounted: [], trimmed: false });
    expect(asked()).toEqual([FEED]);
  });

  it('are bounded, follow no redirect, come as text, and name no person', () => {
    new LandslideWarningsService({ timeout: 1234 });
    const configs = mockCreate.mock.calls.map(([config]) => config);
    expect(configs.map(({ maxContentLength }) => maxContentLength)).toEqual([512 * 1024, 1024 * 1024]);
    expect([LANDSLIDE_FEED_MAX_RESPONSE_BYTES, LANDSLIDE_DOCUMENT_MAX_RESPONSE_BYTES]).toEqual([512 * 1024, 1024 * 1024]);
    for (const config of configs) {
      expect(config).toMatchObject({ timeout: 1234, maxRedirects: 0, responseType: 'text' });
      expect(Object.keys(config.headers as object)).toEqual(['Accept']);
    }
  });

  it('are at most four at a time', async () => {
    const more = Array.from({ length: 10 }, (_, n) => `2.49.0.1.578.1.251024151227.${n + 1}`);
    answers[FEED] = () => landslideXml('feed-quiet', ['</channel>', `${more.map(id => `<item><guid>${id}</guid></item>`).join('')}</channel>`]);
    let open = 0;
    let most = 0;
    for (const id of more) {
      answers[`${BASE}/Cap/Id/${id}`] = async () => {
        most = Math.max(most, ++open);
        await delayed(SECOND, () => undefined)();
        open--;
        return landslideXml('584701', [ID.orange, id]);
      };
    }
    const pending = new LandslideWarningsService().getWarnings();
    await vi.advanceTimersByTimeAsync(3 * SECOND);
    expect(identifiers(await pending)).toEqual(more);
    expect(most).toBe(4);
  });

  it('are one for each address when two calls come at once', async () => {
    const service = new LandslideWarningsService();
    const [one, other] = await Promise.all([service.getWarnings(), service.getWarnings()]);
    expect(one).toEqual(other);
    expect(asked()).toEqual([FEED, YELLOW, ORANGE]);
  });

  it('go to the test server when one is named', async () => {
    mockGet.mockResolvedValue({ status: 200, data: landslideXml('feed-quiet') });
    await new LandslideWarningsService({ origin: 'http://127.0.0.1:1' }).getFeed({ from: 'a', to: 'b' });
    expect(asked()).toEqual(['http://127.0.0.1:1/hydrology/forecast/landslide/v1.0.10/api/Cap/Feed/a/b']);
  });
});

describe('one document', () => {
  const ALL: LandslideFile[] = ['584691', '584699', '584701', '584776', '585006'];
  const idOf = (file: LandslideFile): string => /<identifier>([^<]*)/.exec(landslideXml(file))?.[1] ?? '';
  const read = (file: LandslideFile, xml: unknown = landslideXml(file)): LandslideDocument | 'unread' =>
    readLandslideDocument(xml, { identifier: idOf(file), title: 'the title' });
  const warning = (...args: Parameters<typeof read>): LandslideWarning => {
    const result = read(...args);
    if (typeof result === 'string') throw new Error(`the document is ${result}`);
    return result;
  };
  const change = (file: LandslideFile, ...changes: ReadonlyArray<readonly [string, string]>): ReturnType<typeof read> =>
    read(file, landslideXml(file, ...changes));

  it('gives the English texts, the level and the outline', () => {
    const { rings, ...texts } = warning('584701');
    expect(rings).toHaveLength(1);
    expect(texts).toEqual({
      identifier: ID.orange,
      title: 'the title',
      colour: 'orange',
      severity: 'Severe',
      urgency: 'Future',
      certainty: 'Likely',
      event: 'Landslide',
      typeName: 'Debris avalanches and debris flows',
      headline:
        'Debris avalanches and debris flows warning orange level for Sør-Aurdal, Etnedal, Nordre Land og Søndre land kommuner 2025-10-24',
      area: 'Sør-Aurdal, Etnedal, Nordre Land og Søndre land kommuner',
      areaNorwegian: undefined,
      sent: '2025-10-24T15:12:27+02:00',
      onset: '2025-10-24T07:00:00+02:00',
      expires: '2025-10-25T06:59:00+02:00',
      allExpires: ['2025-10-25T06:59:00+02:00', '2025-10-25T06:59:00+02:00'],
      description: expect.stringMatching(/^Groundwater and soil moisture are high\./) as unknown,
      descriptionNorwegian: expect.stringMatching(/^Grunnvannstanden/) as unknown,
      consequences:
        'Landslides are expected, some with considerable consequences. Large slides may reach settlements, roads and railways.',
      instruction: expect.stringMatching(/^Keep yourself updated/) as unknown,
      norwegianOnly: false,
      outlineComplete: true
    });
  });

  it('reads all recorded ones whole, with every ring', () => {
    expect(ALL.map(file => [file, warning(file).colour, warning(file).rings?.length, warning(file).outlineComplete])).toEqual([
      ['584691', 'yellow', 2, true],
      ['584699', 'yellow', 4, true],
      ['584701', 'orange', 1, true],
      ['584776', 'yellow', 1, true],
      ['585006', 'yellow', 1, true]
    ]);
    expect(placeOf(warning('584776'), BODO.latitude, BODO.longitude)).toBe('over');
  });

  it('completes no entity with the semicolon between two areas', () => {
    const both = landslideXmlAll('584701', '<area>', '<area><areaDesc>&amp;#9989</areaDesc></area><area>');
    expect(warning('584701', both).area).toMatch(/^& #9989; Sør-Aurdal/);
  });

  it('has the Norwegian area only when it is another one', () => {
    expect(warning('584776')).toMatchObject({ area: 'Norhtern parts of Nordland og Troms', areaNorwegian: 'deler av Nordland' });
    expect(warning('584701').areaNorwegian).toBeUndefined();
    // "Deler av østlandet" and "deler av Østlandet" are one name.
    expect(warning('584699')).toMatchObject({ area: 'Deler av østlandet', areaNorwegian: undefined });
    const named = (text: string): string | undefined =>
      warning('584776', landslideXml('584776', ['<areaDesc>deler av Nordland<', `<areaDesc>${text}<`])).areaNorwegian;
    expect(named('norhtern  PARTS of Nordlandog Troms')).toBeUndefined();
    expect(named('deler av Nordland og Trøndelag')).toBe('deler av Nordland og Trøndelag');
  });

  it('has the Norwegian description when the English one is blank', () => {
    const { description, descriptionNorwegian, norwegianOnly } = warning('584691');
    expect(description?.trim()).toBe('');
    expect(descriptionNorwegian).toMatch(/^Med gjeldende prognose/);
    expect(norwegianOnly).toBe(false);
  });

  const FIRST = '<value>3; Orange; Severe</value>';
  it.each<[string, string | undefined, string | undefined, string | undefined]>([
    ['the Norwegian block is higher', '4; Red; Extreme', '3; Orange; Severe', 'red'],
    ['the English block is higher', '2; Yellow; Moderate', '3; Orange; Severe', 'orange'],
    ['one is green', '1; Green; Minor', '2; Yellow; Moderate', 'yellow'],
    ['one is green and one cannot be read', '1; Green; Minor', 'x', undefined],
    ['neither can be read', '3; Purple; Severe', '', undefined]
  ])('takes the higher level: %s', (_, norwegian, english, colour) => {
    const [head, middle, tail] = landslideXml('584701').split(FIRST);
    const xml = `${head}<value>${norwegian}</value>${middle}<value>${english}</value>${tail}`;
    expect(warning('584701', xml)).toMatchObject({ colour, severity: 'Severe', area: 'Sør-Aurdal, Etnedal, Nordre Land og Søndre land kommuner' });
  });

  const RING = '<polygon>10,10 10,11 11,11 10,10</polygon>';
  it.each<[string, (xml: string) => string]>([
    ['the Norwegian block draws more', xml => xml.replace('<polygon>', `${RING}<polygon>`)],
    ['a polygon cannot be read', xml => xml.replace(/<polygon>[^<]*<\/polygon>(?=.*<\/alert>)/, '<polygon>x</polygon>')],
    ['an area has none', xml => xml.replace(/<area>(?!.*<area>)/, '<area><areaDesc>x</areaDesc></area><area>')],
    ['an area has a circle', xml => xml.replace(/<area>(?!.*<area>)/, '<area><circle>60,10 5</circle>')],
    ['a polygon has an attribute', xml => xml.replace(/<polygon>(?!.*<polygon>)/, '<polygon x="1">')]
  ])('has an outline that is not whole when %s', (_, edit) => {
    const changed = warning('584701', edit(landslideXml('584701')));
    expect(changed.outlineComplete).toBe(false);
  });

  it('keeps 256 rings, and is then not whole', () => {
    const xml = landslideXmlAll('584701', '<polygon>', `${RING.repeat(256)}<polygon>`);
    const { rings, outlineComplete } = warning('584701', xml);
    expect([rings?.length, outlineComplete]).toEqual([256, false]);
  });

  const ENGLISH = /<info><language>en-GB[\s\S]*?<\/info>/;
  it.each<[string, string]>([
    ['is missing', ''],
    ['has no content', '<info><language>en-GB</language></info>']
  ])('shows the Norwegian block when the English one %s', (_, english) => {
    const changed = warning('584701', landslideXml('584701').replace(ENGLISH, english));
    expect(changed).toMatchObject({ norwegianOnly: true, event: 'Jordskred', colour: 'orange', outlineComplete: true });
    expect([changed.areaNorwegian, changed.descriptionNorwegian]).toEqual([undefined, undefined]);
  });

  it('shows an English block that has only a level', () => {
    const only =
      '<info><language>en-GB</language><parameter><valueName>awareness_level</valueName><value>4; Red; Extreme</value></parameter></info>';
    expect(warning('584701', landslideXml('584701').replace(ENGLISH, only))).toMatchObject({
      norwegianOnly: false, colour: 'red', outlineComplete: false, areaNorwegian: 'Sør-Aurdal, Etnedal, Nordre Land og Søndre land kommuner'
    });
  });

  it.each<[string, () => unknown]>([
    ['an empty body', () => ''],
    ['no text', () => ({})],
    ['the text of NVE for an unknown number', () => 'Error: Object reference not set to an instance of an object.'],
    ['a page', () => '<!DOCTYPE html><html></html>'],
    ['the feed', () => landslideXml('feed-october')],
    ['another warning', () => landslideXml('584699')],
    ['no identifier', () => landslideXml('584701', [`<identifier>${ID.orange}</identifier>`, ''])],
    ['no language block', () => landslideXml('584701').replace(/<info>[\s\S]*<\/info>/, '')],
    ['blocks with no content', () => landslideXml('584701').replace(/<info>[\s\S]*<\/info>/, '<info><language>no</language></info>')],
    ['a status that cannot be read', () => landslideXml('584701', ['<status>Actual<', '<status>actual<'])],
    ['an empty status', () => landslideXml('584701', ['<status>Actual<', '<status><'])]
  ])('is unread: %s', (_, body) => {
    expect(read('584701', body())).toBe('unread');
  });

  it('is a warning when it is an update or has no status', () => {
    expect(change('584701', ['<msgType>Alert', '<msgType>Update'])).toMatchObject({ colour: 'orange' });
    expect(change('584701', ['<status>Actual</status>', ''])).toMatchObject({ colour: 'orange' });
  });

  it('is not counted when it is a test, a cancellation, or green in every language', () => {
    for (const word of ['Test', 'Exercise', 'System', 'Draft']) {
      expect(change('584701', ['<status>Actual', `<status>${word}`])).toBe('notCounted');
    }
    expect(change('584701', ['<msgType>Alert', '<msgType>Cancel'])).toBe('notCounted');
    expect(read('584701', landslideXmlAll('584701', '3; Orange; Severe', '1; Green; Minor'))).toBe('notCounted');
  });

  const LEVEL = '<parameter><valueName>awareness_level</valueName><value>3; Orange; Severe</value></parameter>';
  const levels = (...values: string[]): string => values.map(value => LEVEL.replace('3; Orange; Severe', value)).join('');
  const GREEN = '1; Green; Minor';
  it.each<[string, string[], string | undefined]>([
    ['green before orange', [GREEN, '3; Orange; Severe'], 'orange'],
    ['orange before green', ['3; Orange; Severe', GREEN], 'orange'],
    ['yellow before red', ['2; Yellow; Moderate', '4; Red; Extreme'], 'red'],
    ['green before one that cannot be read', [GREEN, 'x'], undefined],
    ['one that cannot be read before green', ['', GREEN], undefined]
  ])('reads every level of a block: %s', (_, values, colour) => {
    // In both blocks, so the other language cannot supply the level.
    expect(warning('584701', landslideXmlAll('584701', LEVEL, levels(...values)))).toMatchObject({ colour, severity: 'Severe' });
  });
  it('is not counted when a block has two levels and both are green', () => {
    expect(read('584701', landslideXmlAll('584701', LEVEL, levels(GREEN, GREEN)))).toBe('notCounted');
  });

  const DAMAGED = ['<info>x</info>', '<info/>', '<info> </info>', '<info><!-- x --></info>'];
  const NORWEGIAN = /<info><language>no<[\s\S]*?<\/info>/;
  it.each(DAMAGED)('%s in the place of a language: an unknown end, level and area', damaged => {
    const END = '2025-10-25T06:59:00+02:00';
    const xml = landslideXml('584701');
    const english = warning('584701', xml.replace(NORWEGIAN, damaged));
    expect(english).toMatchObject({ colour: 'orange', norwegianOnly: false, allExpires: [END, undefined], outlineComplete: false });
    const norwegian = warning('584701', xml.replace(ENGLISH, damaged));
    expect(norwegian).toMatchObject({ colour: 'orange', norwegianOnly: true, allExpires: [END, undefined], outlineComplete: false });
    // The readable block is green, and the damaged one may not have been.
    const green = landslideXmlAll('584701', '3; Orange; Severe', GREEN);
    expect(warning('584701', green.replace(NORWEGIAN, damaged)).colour).toBeUndefined();
    expect(read('584701', xml.replace(NORWEGIAN, damaged).replace(ENGLISH, damaged))).toBe('unread');
    expect(read('584701', xml.replace(NORWEGIAN, damaged).replace('<status>Actual', '<status>Test'))).toBe('notCounted');
  });

  const END = '2025-10-25T06:59:00+02:00';
  const endInNorwegian = (text: string): LandslideWarning['otherExpires'] =>
    warning('584701', landslideXml('584701', [`<expires>${END}</expires>`, text])).otherExpires;
  it('has the end of the other language only when it is another moment', () => {
    expect(ALL.map(file => warning(file).otherExpires)).toEqual(ALL.map(() => undefined));
    expect(endInNorwegian('<expires>2025-10-25T04:59:00Z</expires>')).toBeUndefined();
    for (const at of ['2025-10-25T12:00:00+02:00', '2025-10-24T12:00:00+02:00']) {
      expect(endInNorwegian(`<expires>${at}</expires>`)).toEqual({ at });
    }
    for (const text of ['', '<expires/>', '<expires>2025-10-25T06:59:00</expires>', '<expires>x</expires>']) {
      expect(endInNorwegian(text)).toEqual({});
    }
    const third = '<info><language>nn</language><expires>2025-10-25T09:00:00+02:00</expires></info><info>';
    const LATEST = '2025-10-25T12:00:00+02:00';
    expect(warning('584701', landslideXml('584701', [END, LATEST], ['<info>', third])).otherExpires).toEqual({ at: LATEST });
    expect(warning('584701', landslideXml('584701', ['<info>', '<info/><info>'])).otherExpires).toEqual({});
  });

  it('has no Norwegian description when that block is missing, which the live test asks for', () => {
    const { descriptionNorwegian, outlineComplete } = warning('584701', landslideXml('584701').replace(NORWEGIAN, ''));
    expect([descriptionNorwegian, outlineComplete]).toEqual([undefined, true]);
  });

  it('keeps the end of every language block', () => {
    expect(change('584701', ['<expires>2025-10-25T06:59:00+02:00', '<expires>2025-10-25T12:00:00+02:00'])).toMatchObject({
      expires: '2025-10-25T06:59:00+02:00', allExpires: ['2025-10-25T12:00:00+02:00', '2025-10-25T06:59:00+02:00']
    });
  });
});

describe('what is held', () => {
  it('the feed for 5 minutes, a document for 24 hours', async () => {
    const service = new LandslideWarningsService();
    await service.getWarnings();
    wait(4.9 * MINUTE);
    await service.getWarnings();
    expect(asked()).toHaveLength(3);
    wait(0.2 * MINUTE);
    await service.getWarnings();
    expect(asked()).toEqual([FEED, YELLOW, ORANGE, FEED]);
    wait(24 * HOUR);
    answers[`${BASE}/Cap/Feed/2025-10-24/2025-10-27`] = answers[FEED];
    await service.getWarnings();
    expect(asked().slice(4)).toEqual([`${BASE}/Cap/Feed/2025-10-24/2025-10-27`, YELLOW, ORANGE]);
  });

  it('a feed of yesterday is not used after midnight in Norway', async () => {
    vi.setSystemTime(Date.parse('2025-10-24T23:58:00+02:00'));
    const service = new LandslideWarningsService();
    await service.getWarnings();
    wait(2 * MINUTE);
    answers[`${BASE}/Cap/Feed/2025-10-24/2025-10-27`] = () => landslideXml('feed-quiet');
    expect(identifiers(await service.getWarnings())).toEqual([]);
    expect(asked()).toHaveLength(4);
  });

  it('nothing with caching off, also not once it is on again', async () => {
    setCaching(false);
    const service = new LandslideWarningsService();
    await service.getWarnings();
    await service.getWarnings();
    expect(asked()).toHaveLength(6);
    setCaching(true);
    await service.getWarnings();
    expect(asked()).toHaveLength(9);
    setCaching(false);
    await service.getWarnings();
    expect(asked()).toHaveLength(12);
  });

  it('no feed with an item that cannot be asked for, whose title is kept', async () => {
    answers[FEED] = () => landslideXml('feed-october', [`>${ID.yellow}</guid>`, '>x</guid>']);
    const service = new LandslideWarningsService();
    const list = await service.getWarnings();
    expect(list.unread).toEqual([{ title: YELLOW_TITLE }]);
    expect(identifiers(list)).toEqual([ID.orange]);
    await service.getWarnings();
    expect(asked()).toEqual([FEED, ORANGE, FEED]);
  });

  it('a message that is no warning, by its number and title', async () => {
    answers[YELLOW] = () => landslideXml('584699', ['<status>Actual', '<status>Test']);
    const service = new LandslideWarningsService();
    for (let call = 0; call < 2; call++) {
      const list = await service.getWarnings();
      expect(list.notCounted).toEqual([{ identifier: ID.yellow, title: YELLOW_TITLE }]);
      expect([identifiers(list), list.unread]).toEqual([[ID.orange], []]);
    }
    expect(asked()).toHaveLength(3);
  });
});

describe('a document that could not be read', () => {
  it.each<[string, () => unknown]>([
    ['500', rejection({ response: { status: 500 } })],
    ['a foreign warning', () => landslideXml('584701')],
    ['a timeout', rejection({ code: 'ECONNABORTED' })],
    ['an empty body', () => '']
  ])('%s: named by its title, the other one whole, and asked again', async (_, answer) => {
    answers[YELLOW] = answer;
    const service = new LandslideWarningsService();
    const list = await service.getWarnings();
    expect(list).toMatchObject({ unread: [{ identifier: ID.yellow, title: YELLOW_TITLE }], notCounted: [], trimmed: false });
    expect(identifiers(list)).toEqual([ID.orange]);
    answers[YELLOW] = () => landslideXml('584699');
    expect(identifiers(await service.getWarnings())).toEqual([ID.yellow, ID.orange]);
    expect(asked()).toEqual([FEED, YELLOW, ORANGE, YELLOW]);
  });

  it('41 items: the last one is unread by its title, without a request', async () => {
    const more = Array.from({ length: 39 }, (_, n) => `2.49.0.1.578.1.251024151227.${n + 1}`);
    answers[FEED] = () => landslideXml('feed-october', [
      '</channel>', `${more.map(id => `<item><guid>${id}</guid><title>title of ${id}</title></item>`).join('')}</channel>`
    ]);
    for (const id of more) {
      answers[`${BASE}/Cap/Id/${id}`] = () => landslideXml('584701', [ID.orange, id]);
    }
    const list = await new LandslideWarningsService().getWarnings();
    expect(list.warnings).toHaveLength(40);
    expect(list).toMatchObject({ trimmed: true, unread: [{ identifier: more[38], title: `title of ${more[38]}` }] });
    expect(asked()).toHaveLength(41);
  });
});

describe('the 8 seconds', () => {
  const NUMBERS = [1, 2, 3, 4, 5, 6].map(n => `2.49.0.1.578.1.251024151227.${n}`);
  const [A, B, C, D, E, F] = NUMBERS;
  const url = (id: string): string => `${BASE}/Cap/Id/${id}`;
  const good = (id: string): (() => string) => () => landslideXml('584701', [ID.orange, id]);

  beforeEach(() => {
    answers[FEED] = delayed(3 * SECOND, () =>
      landslideXml('feed-quiet', ['</channel>', `${NUMBERS.map(id => `<item><guid>${id}</guid></item>`).join('')}</channel>`]));
    answers[url(A)] = delayed(SECOND, good(A));
    answers[url(B)] = delayed(SECOND, good(B));
    answers[url(C)] = delayed(SECOND, rejection({ response: { status: 500 } }));
    answers[url(D)] = delayed(SECOND, () => landslideXml('584701'));
    answers[url(E)] = delayed(9 * SECOND, good(E));
    answers[url(F)] = delayed(SECOND, good(F));
  });

  it('count from the start of the feed, and lose nothing but the late one', async () => {
    const service = new LandslideWarningsService();
    const settled = vi.fn();
    const pending = service.getWarnings();
    void pending.then(settled);
    await vi.advanceTimersByTimeAsync(7.9 * SECOND);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0.2 * SECOND);
    expect(settled).toHaveBeenCalled();
    const list = await pending;
    expect(identifiers(list)).toEqual([A, B, F]);
    expect(list.unread.map(({ identifier }) => identifier)).toEqual([C, D, E]);

    // The late one arrives and is held, so the next call asks for the other two alone.
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    mockGet.mockClear();
    answers[url(C)] = good(C);
    answers[url(D)] = good(D);
    const again = await service.getWarnings();
    expect(identifiers(again)).toEqual(NUMBERS);
    expect(asked()).toEqual([url(C), url(D)]);
  });

  it('start no document after their end, and still use what is held', async () => {
    const service = new LandslideWarningsService();
    await service.getDocument({ identifier: ID.orange }).catch(() => undefined);
    answers[url(B)] = good(B);
    await service.getDocument({ identifier: B });
    mockGet.mockClear();
    answers[FEED] = delayed(8.5 * SECOND, () =>
      landslideXml('feed-quiet', ['</channel>', `<item><guid>${A}</guid></item><item><guid>${B}</guid></item></channel>`]));
    const pending = service.getWarnings();
    await vi.advanceTimersByTimeAsync(9 * SECOND);
    const list = await pending;
    expect(identifiers(list)).toEqual([B]);
    expect(list.unread).toEqual([{ identifier: A }]);
    expect(asked()).toEqual([FEED]);
  });

  it('end by the clock when the timer has not fired yet', async () => {
    const service = new LandslideWarningsService();
    answers[FEED] = () => landslideXml('feed-october');
    // The parse of the first document takes until after the end; no timer runs in that time (G293).
    let shift = 0;
    const real = performance.now.bind(performance);
    vi.spyOn(performance, 'now').mockImplementation(() => real() + shift);
    answers[YELLOW] = () => {
      shift = 9 * SECOND;
      return landslideXml('584699');
    };
    const pending = service.getWarnings();
    await vi.advanceTimersByTimeAsync(0);
    const list = await pending;
    expect(identifiers(list)).toEqual([]);
    expect(list.unread).toHaveLength(2);
  });
});

describe('a failure of the feed', () => {
  const FAILURES: Array<[string, () => unknown, string]> = [
    ['500', rejection({ response: { status: 500 } }), 'not available'],
    ['404', rejection({ response: { status: 404 } }), 'not available'],
    ['302', rejection({ response: { status: 302 } }), 'not available'],
    ['429', rejection({ response: { status: 429 } }), 'rate limit'],
    ['a timeout', rejection({ code: 'ECONNABORTED' }), 'timed out'],
    ['an oversize', rejection({ code: 'ERR_BAD_RESPONSE', message: 'maxContentLength size of 1 exceeded' }), 'too large'],
    ['a refused connection', rejection({ code: 'ECONNREFUSED' }), 'could not connect'],
    ['another error', rejection({}), 'not available'],
    ['an empty body', () => '', 'unreadable answer'],
    ['null', () => null, 'unreadable answer'],
    ['a list', () => [], 'unreadable answer'],
    ['a page', () => '<!DOCTYPE html><html></html>', 'unreadable answer'],
    ['the feed of the flood service', () => landslideXmlAll('feed-quiet', '/landslide/', '/flood/'), 'unreadable answer']
  ];

  it.each(FAILURES)('%s: fixed text, and asked again at the next call', async (_, answer, reason) => {
    answers[FEED] = answer;
    const service = new LandslideWarningsService();
    const error = await service.getWarnings().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(LandslideWarningsError);
    expect(error).toMatchObject({ reason, message: failure(reason) });
    answers[FEED] = () => landslideXml('feed-october');
    expect((await service.getWarnings()).warnings).toHaveLength(2);
    expect(asked()).toEqual([FEED, FEED, YELLOW, ORANGE]);
  });

  it('a spent budget is a timeout, with no request', async () => {
    const service = new LandslideWarningsService();
    await expect(runWithToolBudget(0, () => service.getWarnings())).rejects.toMatchObject({ reason: 'timed out' });
    expect(mockGet).not.toHaveBeenCalled();
  });
});

it('no log line holds a title, an area, a number or an address', async () => {
  const run = async (): Promise<void> => {
    await new LandslideWarningsService().getWarnings().catch(() => undefined);
  };
  answers[YELLOW] = rejection({ response: { status: 500 }, config: { url: YELLOW } });
  answers[ORANGE] = () => landslideXml('584699');
  await run();
  answers[FEED] = () => landslideXml('feed-quiet', ['</channel>', `${'<item/>'.repeat(41)}</channel>`]);
  await run();
  answers[FEED] = () => 'x';
  await run();
  answers[FEED] = rejection({ code: 'ECONNREFUSED', config: { url: FEED } });
  await run();
  expect(warn.mock.calls).toEqual([
    ['NVE landslide request failed', { service: 'NVE', status: 500 }],
    ['NVE landslide answer not usable', { service: 'NVE', status: 200 }],
    ['NVE landslide warnings could not be read', { service: 'NVE', count: 2, total: 2 }],
    ['NVE landslide feed exceeds max entries', { service: 'NVE', maxEntries: 40, securityEvent: true }],
    ['NVE landslide warnings could not be read', { service: 'NVE', count: 40, total: 40 }],
    ['NVE landslide answer not usable', { service: 'NVE', status: 200 }],
    ['NVE landslide request failed', { service: 'NVE', code: 'ECONNREFUSED' }]
  ]);
});

it('the points of the fixtures are where the notes say', async () => {
  const { warnings } = await new LandslideWarningsService().getWarnings();
  expect(warnings.map(one => placeOf(one, DOKKA.latitude, DOKKA.longitude))).toEqual(['elsewhere', 'over']);
});
