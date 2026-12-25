/**
 * A second `info` block in the chosen language of a CAP message is counted while it is in force, and
 * never shown (plan-alert-safety-leftovers-2, D4). Before, the first block alone decided: when it had
 * ended, the second warning vanished under an all-clear.
 *
 * One table of blocks runs through the real national CAP service (Philippines), the MeteoAlarm JSON feed
 * (Germany) and the Dutch documents. Fake system time moves the services and their caches together (G306).
 */

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import {
  capLifecycleSignature,
  countOtherBlocks,
  filterCapLifecycle,
  judgeCapLifecycle,
  MAX_JUDGED_OTHER_BLOCKS,
  otherInfoBlocks,
  type CapCopyFields
} from '../../src/utils/capActiveFilter.js';
import { flattenCapAlert, parseCapDocument } from '../../src/utils/capParse.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import { DOCUMENT_FOLDER, exchange, INDEX_PATH, shortList } from '../helpers/meteoAlarmShortList.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const NOW = new Date('2026-12-24T10:20:00Z');
const SENDER = 'met@example.org';
const SENT = '2026-12-24T08:00:00+00:00';
const ENDED = '2026-12-24T09:00:00+00:00';
const SOON = '2026-12-24T10:23:00+00:00';
const LATER = '2026-12-25T00:00:00+00:00';

interface Block {
  /** `null`: no language element. */
  language?: string | null;
  event?: string;
  /** `null`: no element. */
  expires?: string | null;
  responseType?: string;
  level?: string;
  area?: string;
  /** Only the language, and the level when there is one. */
  empty?: boolean;
}

interface Message {
  id: string;
  msgType?: string;
  status?: string;
  names?: string;
  /** The reference is the identifier alone. */
  bare?: boolean;
  sent?: string;
  blocks: Block[];
}

const eventOf = (block: Block): string => block.event ?? 'Storm';
const referenceOf = (message: Message): string =>
  message.bare ? `${message.names}` : `${SENDER},${message.names},${SENT}`;

function blockXml(block: Block): string {
  const language = block.language === null ? '' : `<language>${block.language ?? 'en'}</language>`;
  const level =
    block.level === undefined ? '' : `<parameter><valueName>awareness_level</valueName><value>${block.level}</value></parameter>`;
  if (block.empty) {
    return `<info>${language}${level}</info>`;
  }
  return (
    `<info>${language}<event>${eventOf(block)}</event>` +
    `${block.responseType === undefined ? '' : `<responseType>${block.responseType}</responseType>`}` +
    `<severity>Severe</severity>${block.expires === null ? '' : `<expires>${block.expires ?? LATER}</expires>`}` +
    `<headline>${eventOf(block)}</headline>${level}` +
    `<area><areaDesc>${block.area ?? 'Zone'}</areaDesc></area></info>`
  );
}

function messageXml(message: Message): string {
  return (
    `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${message.id}</identifier><sender>${SENDER}</sender>` +
    `<sent>${message.sent ?? SENT}</sent><status>${message.status ?? 'Actual'}</status><msgType>${message.msgType ?? 'Alert'}</msgType>` +
    `${message.names === undefined ? '' : `<references>${referenceOf(message)}</references>`}` +
    `${message.blocks.map(blockXml).join('')}</alert>`
  );
}

function blockJson(block: Block): Record<string, unknown> {
  const language = block.language === null ? {} : { language: block.language ?? 'en' };
  const level = block.level === undefined ? {} : { parameter: [{ valueName: 'awareness_level', value: block.level }] };
  if (block.empty) {
    return { ...language, ...level };
  }
  return {
    ...language,
    event: eventOf(block),
    ...(block.responseType === undefined ? {} : { responseType: [block.responseType] }),
    severity: 'Severe',
    ...(block.expires === null ? {} : { expires: block.expires ?? LATER }),
    headline: eventOf(block),
    ...level,
    area: [{ areaDesc: block.area ?? 'Zone' }]
  };
}

interface View {
  events: string[];
  count: number;
}

const PH_BASE = 'https://publicalert.pagasa.dost.gov.ph/output/';

function national(messages: Message[]): { service: NationalCapService; get: ReturnType<typeof vi.fn> } {
  const bodies = new Map<string, string>([
    [
      NATIONAL_CAP_FEEDS.ph.indexUrl,
      `<feed xmlns="http://www.w3.org/2005/Atom"><id>f</id><title>PAGASA</title><updated>${SENT}</updated>` +
        [...messages.keys()]
          .map(i => `<entry><id>e${i}</id><updated>${SENT}</updated><link type="application/cap+xml" href="${PH_BASE}${i}.xml"/></entry>`)
          .join('') +
        '</feed>'
    ]
  ]);
  messages.forEach((message, i) => bodies.set(`${PH_BASE}${i}.xml`, messageXml(message)));
  const service = new NationalCapService();
  const get = vi.fn(async (url: string) => ({ status: 200, data: bodies.get(url) }));
  (service as unknown as { client: { get: unknown } }).client.get = get;
  return { service, get };
}

function german(messages: Message[]): { service: MeteoAlarmService; get: ReturnType<typeof vi.fn> } {
  const service = new MeteoAlarmService();
  const get = vi.fn(async () => ({
    status: 200,
    data: {
      warnings: messages.map((message, i) => ({
        uuid: `u${i}`,
        alert: {
          identifier: message.id,
          sender: SENDER,
          sent: message.sent ?? SENT,
          status: message.status ?? 'Actual',
          msgType: message.msgType ?? 'Alert',
          ...(message.names === undefined ? {} : { references: referenceOf(message) }),
          info: message.blocks.map(blockJson)
        }
      }))
    }
  }));
  (service as unknown as { client: { get: unknown } }).client.get = get;
  return { service, get };
}

async function nationalView(messages: Message[]): Promise<View> {
  const result = await national(messages).service.getWarnings('ph');
  return { events: result.warnings.map(w => w.event ?? ''), count: result.unavailableCount };
}

async function germanView(messages: Message[]): Promise<View> {
  const result = await german(messages).service.getWarnings('de');
  return { events: result.map(w => w.event ?? ''), count: result.unreadableCount ?? 0 };
}

async function dutchView(messages: Message[]): Promise<View> {
  const replies: Record<string, string> = {
    [INDEX_PATH]: shortList(messages.map((m, i) => ({ name: `d${i}`, identifier: m.id })))
  };
  messages.forEach((message, i) => {
    replies[`${DOCUMENT_FOLDER}d${i}`] = messageXml(message);
  });
  const result = await exchange(replies).service.getWarnings('nl');
  return { events: result.map(w => w.event ?? ''), count: result.unreadableCount ?? 0 };
}

let warn: MockInstance<typeof logger.warn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const RAIN: Block = { event: 'Rain' };
const FLOOD: Block = { event: 'Flood' };
const one = (...blocks: Block[]): Message[] => [{ id: 'A', blocks }];

/** One message that names an earlier one and was sent at `SOON`, when its last block ends. */
const endedAtIssue = (first: Block, last: Block): Message[] => [
  { id: 'A', msgType: 'Update', names: 'X', sent: SOON, blocks: [first, { ...last, expires: SOON }] }
];

const ROWS: Array<[name: string, messages: Message[], view: View]> = [
  ['first ended, second in force', one({ ...RAIN, expires: ENDED }, FLOOD), { events: [], count: 1 }],
  ['first ended, second with no expiry', one({ ...RAIN, expires: ENDED }, { ...FLOOD, expires: null }), { events: [], count: 1 }],
  ['both in force', one(RAIN, FLOOD), { events: ['Rain'], count: 1 }],
  ['second ended', one(RAIN, { ...FLOOD, expires: ENDED }), { events: ['Rain'], count: 0 }],
  // The message names no earlier one, so its AllClear ends nothing and counts as not loaded (G371).
  ['second an AllClear', one({ ...RAIN, expires: ENDED }, { ...FLOOD, responseType: 'AllClear' }), { events: [], count: 1 }],
  ['equal blocks', one(RAIN, RAIN), { events: ['Rain'], count: 0 }],
  ['two languages', one(RAIN, { ...FLOOD, language: 'fr' }), { events: ['Rain'], count: 0 }],
  ['en and en-GB', one(RAIN, { ...FLOOD, language: 'en-GB' }), { events: ['Rain'], count: 0 }],
  ['one language in two forms', one(RAIN, { ...FLOOD, language: 'EN ' }), { events: ['Rain'], count: 1 }],
  ['no language on both', one({ ...RAIN, language: null }, { ...FLOOD, language: null }), { events: ['Rain'], count: 1 }],
  ['another area only', one(RAIN, { ...RAIN, area: 'Coast' }), { events: ['Rain'], count: 1 }],
  ['a second block with no content', one(RAIN, { empty: true }), { events: ['Rain'], count: 0 }],
  ['an unreadable expiry in the second', one({ ...RAIN, expires: ENDED }, { ...FLOOD, expires: '2026-02-30T00:00:00Z' }), { events: [], count: 1 }],
  ['three blocks', one(RAIN, FLOOD, { event: 'Wind' }), { events: ['Rain'], count: 2 }],
  ['a Test', [{ id: 'A', status: 'Test', blocks: [RAIN, FLOOD] }], { events: [], count: 0 }],
  ['a Cancel', [{ id: 'A', msgType: 'Cancel', names: 'X', blocks: [RAIN, FLOOD] }], { events: [], count: 0 }],
  ['an unreadable status: the message and its block', [{ id: 'A', status: 'actual', blocks: [RAIN, FLOOD] }], { events: [], count: 2 }],
  [
    'ended by a Cancel',
    [...one({ ...RAIN, expires: ENDED }, FLOOD), { id: 'C', msgType: 'Cancel', names: 'A', blocks: [RAIN] }],
    { events: [], count: 0 }
  ],
  [
    'ended by an Update',
    [...one(RAIN, FLOOD), { id: 'U', msgType: 'Update', names: 'A', blocks: [{ event: 'Newer' }] }],
    { events: ['Newer'], count: 0 }
  ]
];

/** MeteoAlarm reads `AllClear` as an end only on a message that names an earlier one and ends when it was sent (G371). */
const METEOALARM_ROWS = ROWS.map((row): (typeof ROWS)[number] =>
  row[0] === 'second an AllClear'
    ? [row[0], endedAtIssue({ ...RAIN, expires: ENDED }, { ...FLOOD, responseType: 'AllClear' }), { events: [], count: 0 }]
    : row
);

const EMPTY: Block = { empty: true };
const PLUIE: Block = { event: 'Pluie', language: 'fr' };
const at = (hour: string): string => `2026-12-24T${hour}:00:00+00:00`;

/** One identifier, C, on an empty message and on a wind warning, and a message that names C and nothing more. */
const shared = (first: Partial<Message>, last: Partial<Message>): Message[] => [
  { id: 'C', sent: at('07'), blocks: [EMPTY], ...first },
  { id: 'C', sent: at('08'), blocks: [{ event: 'Wind' }] },
  { id: 'X', sent: at('09'), names: 'C', bare: true, blocks: [{ event: 'Newer' }], ...last }
];

const EMPTY_ROWS: Array<[name: string, messages: Message[], view: View]> = [
  ['a bare Cancel fits two messages, one an empty Test', shared({ status: 'Test' }, { msgType: 'Cancel' }), { events: ['Wind'], count: 0 }],
  ['a bare Update fits two messages, one an empty Test', shared({ status: 'Test' }, { msgType: 'Update' }), { events: ['Wind', 'Newer'], count: 0 }],
  ['a bare Cancel fits two messages, one empty', shared({}, { msgType: 'Cancel' }), { events: ['Wind'], count: 1 }],
  ['an empty message alone', one(EMPTY), { events: [], count: 1 }],
  ['an empty message with an unreadable status', [{ id: 'A', status: 'actual', blocks: [EMPTY] }], { events: [], count: 1 }],
  ['an empty Exercise', [{ id: 'A', status: 'Exercise', blocks: [EMPTY] }], { events: [], count: 0 }],
  ['an empty message that a Cancel ends', [...one(EMPTY), { id: 'X', msgType: 'Cancel', names: 'A', blocks: [RAIN] }], { events: [], count: 0 }],
  ['an empty block before a full one in another language', one(EMPTY, PLUIE), { events: ['Pluie'], count: 0 }],
  ['a full block in another language before an empty one', one(PLUIE, EMPTY), { events: ['Pluie'], count: 0 }],
  ['an empty block before a full one in the same language', one(EMPTY, RAIN), { events: ['Rain'], count: 0 }],
  ['an empty block, then two full ones', one(EMPTY, RAIN, FLOOD), { events: ['Rain'], count: 1 }],
  ['the preferred language first among the full ones', one(EMPTY, PLUIE, { ...RAIN, language: 'en-GB' }), { events: ['Rain'], count: 0 }],
  ['an empty block and a full one that has ended', one(EMPTY, { ...PLUIE, expires: ENDED }), { events: [], count: 1 }],
  ['a Test with an empty and a full block', [{ id: 'A', status: 'Test', blocks: [EMPTY, { ...PLUIE, expires: ENDED }] }], { events: [], count: 0 }],
  ['an unreadable status, an empty and a full block', [{ id: 'A', status: 'actual', blocks: [EMPTY, PLUIE] }], { events: [], count: 1 }],
  [
    'an empty and an ended block, ended by a Cancel',
    [...one(EMPTY, { ...PLUIE, expires: ENDED }), { id: 'X', msgType: 'Cancel', names: 'A', blocks: [RAIN] }],
    { events: [], count: 0 }
  ],
  [
    'an Update with an empty and a full block ends the old warning',
    [...one(RAIN), { id: 'U', msgType: 'Update', names: 'A', blocks: [EMPTY, PLUIE] }],
    { events: ['Pluie'], count: 0 }
  ]
];

describe('a message whose chosen block has no content', () => {
  it.each(EMPTY_ROWS)('national CAP: %s', async (_name, messages, view) => {
    expect(await nationalView(messages)).toEqual(view);
  });

  it.each(EMPTY_ROWS)('MeteoAlarm, JSON: %s', async (_name, messages, view) => {
    expect(await germanView(messages)).toEqual(view);
  });

  it.each(EMPTY_ROWS)('MeteoAlarm, documents: %s', async (_name, messages, view) => {
    expect(await dutchView(messages)).toEqual(view);
  });

  it('an empty block and an AllClear give no all-clear', async () => {
    const messages = one(EMPTY, { ...PLUIE, responseType: 'AllClear' });
    expect((await nationalView(messages)).count).toBe(1);
    const ended = endedAtIssue(EMPTY, { ...PLUIE, responseType: 'AllClear' });
    expect((await germanView(ended)).count).toBe(1);
    expect((await dutchView(ended)).count).toBe(1);
  });

  it('national CAP: the drawn area of the block that is shown never excludes a point', () => {
    const drawn = (first: string, polygonSource: 'inline' | 'none' = 'inline') =>
      flattenCapAlert(
        parseCapDocument(
          `<alert><identifier>A</identifier>${first}<info><language>fr</language><event>Pluie</event>` +
            '<area><areaDesc>Z</areaDesc><polygon>0,0 0,1 1,1 0,0</polygon></area></info></alert>'
        ),
        { preferLanguage: 'en', polygonSource },
        'ph'
      );
    expect(drawn('<info><language>en</language></info>')).toMatchObject({ event: 'Pluie', polygonUnavailable: true });
    expect(drawn('<info><language>en</language></info>')?.polygons).toHaveLength(1);
    expect(drawn('')).not.toHaveProperty('polygonUnavailable');
    // A feed that reads no geometry has none to miss; the passed-over block is recorded all the same.
    const undrawn = drawn('<info><language>en</language></info>', 'none');
    expect(undrawn).not.toHaveProperty('polygonUnavailable');
    expect(undrawn?.otherBlocks).toEqual([{ onlyIfNotShown: true }]);
  });

  it('national CAP: a reference that fits a copy with the empty block and one without it ends neither', async () => {
    const cancel: Message = { id: 'X', msgType: 'Cancel', names: 'A', blocks: [RAIN] };
    const messages = [...one(EMPTY, PLUIE), ...one(PLUIE), cancel];
    expect(await nationalView(messages)).toEqual({ events: ['Pluie', 'Pluie'], count: 0 });
  });
});

describe('a second block in the chosen language', () => {
  it.each(ROWS)('national CAP: %s', async (_name, messages, view) => {
    expect(await nationalView(messages)).toEqual(view);
  });

  it.each(METEOALARM_ROWS)('MeteoAlarm, JSON: %s', async (_name, messages, view) => {
    expect(await germanView(messages)).toEqual(view);
  });

  it.each(METEOALARM_ROWS)('MeteoAlarm, documents: %s', async (_name, messages, view) => {
    expect(await dutchView(messages)).toEqual(view);
  });

  it('MeteoAlarm: a green second block is not counted, and a yellow one behind a green one is', async () => {
    const green = { event: 'None', level: '1; green; Minor' };
    const yellow = { event: 'Wind', level: '2; yellow; Moderate' };
    expect((await germanView(one(yellow, green))).count).toBe(0);
    expect((await dutchView(one(yellow, green))).count).toBe(0);
    expect((await germanView(one(green, yellow))).count).toBe(1);
    const orangeOnly = { empty: true, level: '3; orange; Severe' };
    expect(await germanView(one({ ...yellow, expires: ENDED }, orangeOnly))).toEqual({ events: [], count: 1 });
    expect(await dutchView(one({ ...yellow, expires: ENDED }, orangeOnly))).toEqual({ events: [], count: 1 });
  });

  it('MeteoAlarm: a first block with only a colour is content, so it stays the shown entry', async () => {
    const messages = one({ empty: true, level: '2; yellow; Moderate' }, PLUIE);
    const list = await german(messages).service.getWarnings('de');
    expect(list.map(w => [w.colour, w.event])).toEqual([['yellow', undefined]]);
    expect(list).not.toHaveProperty('unreadableCount');
  });

  it('MeteoAlarm: a damaged parameter list in the second block does not fail the country', async () => {
    const { service, get } = german([]);
    const block = blockJson(FLOOD);
    get.mockResolvedValue({
      status: 200,
      data: {
        warnings: [
          { alert: { identifier: 'A', sender: SENDER, sent: SENT, info: [blockJson(RAIN), { ...block, parameter: {} }] } },
          { alert: { identifier: 'B', sender: SENDER, sent: SENT, info: [blockJson(RAIN), { ...block, parameter: [null] }] } }
        ]
      }
    } as never);
    const result = await service.getWarnings('de');
    expect(result.map(w => w.identifier)).toEqual(['A', 'B']);
    expect(result.unreadableCount).toBe(2);
  });

  it('gives one warn with a count and no upstream text', async () => {
    await nationalView(one(RAIN, FLOOD));
    await germanView(one(RAIN, FLOOD));
    expect(warn.mock.calls).toEqual([
      [
        'National CAP alerts with a second text in one language not shown',
        { country: 'ph', count: 1, reason: 'second-info-block', securityEvent: true }
      ],
      [
        'MeteoAlarm alerts with a second text in one language not shown',
        { country: 'de', count: 1, reason: 'second-info-block', securityEvent: true }
      ]
    ]);
  });
});

describe('the count and the clock', () => {
  const messages = one({ ...RAIN, expires: ENDED }, { ...FLOOD, expires: SOON });
  const minutes = (n: number): Date => new Date(NOW.getTime() + n * 60_000);

  it('national CAP: it goes when the block ends, from one cached list', async () => {
    const { service, get } = national(messages);
    const counts: number[] = [];
    for (const minute of [0, 2, 4]) {
      vi.setSystemTime(minutes(minute));
      counts.push((await service.getWarnings('ph')).unavailableCount);
    }
    expect(counts).toEqual([1, 1, 0]);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('MeteoAlarm: the same', async () => {
    const { service, get } = german(messages);
    const counts: Array<number | undefined> = [];
    for (const minute of [0, 2, 4]) {
      vi.setSystemTime(minutes(minute));
      counts.push((await service.getWarnings('de')).unreadableCount);
    }
    expect(counts).toEqual([1, 1, undefined]);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe('copies of one message', () => {
  it.each([
    ['national CAP', nationalView],
    ['MeteoAlarm', germanView]
  ])('%s: a copy with a second block does not merge into one without it', async (_name, view) => {
    const plain: Message = { id: 'A', blocks: [RAIN] };
    const both: Message = { id: 'A', blocks: [RAIN, FLOOD] };
    expect(await view([plain, both])).toEqual({ events: ['Rain', 'Rain'], count: 1 });
  });

  it.each([
    ['national CAP', nationalView],
    ['MeteoAlarm', germanView]
  ])('%s: two copies that both have it merge, and keep it', async (_name, view) => {
    const copy = (area: string): Message => ({ id: 'A', blocks: [{ ...RAIN, area }, FLOOD] });
    expect(await view([copy('North'), copy('South')])).toEqual({ events: ['Rain'], count: 1 });
  });

  it('a record without the field has the signature text of before', () => {
    const record: CapCopyFields = { identifier: 'A', msgType: 'Alert', expires: LATER, references: [], responseType: ['None'] };
    expect(capLifecycleSignature(record)).toBe(`["${LATER}","Alert",null,[],null,null,["None"]]`);
    expect(capLifecycleSignature({ ...record, otherBlocks: [{}] })).not.toBe(capLifecycleSignature(record));
  });
});

describe('the pure parts', () => {
  it('otherInfoBlocks leaves the chosen block and its copies out, and reads no text from a wrong type', () => {
    const chosen = { language: 'en', event: 'Rain' };
    const other = { language: ' EN', event: 'Flood' };
    expect(otherInfoBlocks([chosen, { ...chosen }, other, { language: 'fr', event: 'Pluie' }], chosen)).toEqual([other]);
    const numbered = { language: 5, event: 'Rain' };
    expect(otherInfoBlocks([numbered, { language: undefined, event: 'Flood' }], numbered)).toHaveLength(1);
  });

  it('a flattened record keeps only what the lifecycle needs, and has no field when there is one block', () => {
    const feed = { preferLanguage: 'en', polygonSource: 'none' } as const;
    const flat = (blocks: Block[]) => flattenCapAlert(parseCapDocument(messageXml({ id: 'A', blocks })), feed, 'ph');
    expect(flat([RAIN, FLOOD])?.otherBlocks).toEqual([{ expires: LATER, responseType: [] }]);
    expect(flat([RAIN])).not.toHaveProperty('otherBlocks');
  });

  it('judges 200 blocks at most, and counts every one past them', () => {
    expect(MAX_JUDGED_OTHER_BLOCKS).toBe(200);
    // Ended by the Cancel, so each judged block counts 0 and each block past the limit counts 1.
    const records = (blocks: number): CapCopyFields[] => [
      { identifier: 'A', msgType: 'Alert', references: [], otherBlocks: Array.from({ length: blocks }, () => ({ expires: LATER })) },
      { identifier: 'C', msgType: 'Cancel', references: ['A'] }
    ];
    const judge = vi.fn((list: CapCopyFields[]) => judgeCapLifecycle(list, NOW));
    const count = (blocks: number): number => countOtherBlocks(records(blocks), NOW, judge, () => false);
    expect(count(200)).toBe(0);
    expect(judge).toHaveBeenCalledTimes(200);
    expect(count(201)).toBe(1);
    expect(count(205)).toBe(5);
    expect(judge).toHaveBeenCalledTimes(600);
  });

  it('leaves ended blocks out before it judges, so they use none of the 200 and never count', () => {
    const otherBlocks = Array.from({ length: 205 }, () => ({ expires: ENDED }));
    const judge = vi.fn((list: CapCopyFields[]) => judgeCapLifecycle(list, NOW));
    const records: CapCopyFields[] = [
      { identifier: 'A', msgType: 'Alert', references: [], otherBlocks: [...otherBlocks, { expires: LATER }] }
    ];
    expect(countOtherBlocks(records, NOW, judge, () => false)).toBe(1);
    expect(judge).toHaveBeenCalledTimes(1);
  });

  it('changes no input record', () => {
    const records: CapCopyFields[] = [
      { identifier: 'A', msgType: 'Alert', expires: ENDED, references: [], otherBlocks: [{ expires: LATER }] }
    ];
    const before = structuredClone(records);
    expect(countOtherBlocks(records, NOW, list => judgeCapLifecycle(list, NOW), () => false)).toBe(1);
    expect(records).toEqual(before);
    expect(filterCapLifecycle(records, NOW)).toEqual([]);
  });
});

describe('the whole answer', () => {
  const messages = one({ ...RAIN, expires: ENDED }, FLOOD);

  async function answer(
    country: 'ph' | 'de',
    point: { latitude: number; longitude: number },
    meteoAlarm: MeteoAlarmService,
    nationalCap: NationalCapService
  ): Promise<string> {
    const out = await handleGetAlerts(
      point,
      {} as NOAAService,
      { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore,
      {} as GeocodingService,
      meteoAlarm,
      { getMarineZones: async () => [] } as unknown as GeoMetService,
      nominatimAnswering(country),
      { isKeyAvailable: () => false } as unknown as GoogleWeatherService,
      nationalCap
    );
    expect(out).not.toHaveProperty('isError');
    return out.content[0].text;
  }

  it('national CAP says that one alert could not be loaded, and gives no all-clear', async () => {
    const text = await answer('ph', { latitude: 14.5995, longitude: 120.9842 }, german([]).service, national(messages).service);
    expect(text).toContain('1 alert in the PAGASA-DOST feed could not be loaded and is not shown — this is not an all-clear');
    expect(text).not.toContain('✅');
  });

  it('a feed that reads no geometry says nothing about geometry when an empty block is passed over', async () => {
    const service = national(one(EMPTY, PLUIE)).service;
    expect(await service.getWarnings('ph')).toMatchObject({ unavailableCount: 0, polygonUnavailableCount: 0 });
    const text = await answer('ph', { latitude: 14.5995, longitude: 120.9842 }, german([]).service, service);
    expect(text).toContain('Pluie');
    expect(text).not.toContain('Area geometry');
  });

  it('MeteoAlarm says that one entry could not be read, and gives no all-clear', async () => {
    const text = await answer('de', { latitude: 52.52, longitude: 13.405 }, german(messages).service, national([]).service);
    expect(text).toContain('1 entry in the MeteoAlarm feed could not be read and is not shown — this is not an all-clear');
    expect(text).not.toContain('✅');
  });
});
