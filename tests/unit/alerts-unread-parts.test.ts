/**
 * The private note on an alerts answer that lacks a part (`unreadParts.ts`), which only `get_weather_summary`
 * reads. The note never shows in the answer: its keys and its text are the same with and without it.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CacheConfig } from '../../src/config/cache.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { MeteoAlarmRequestError } from '../../src/services/meteoalarm.js';
import { readDays } from '../../src/utils/avalancheForecast.js';
import { logger } from '../../src/utils/logger.js';
import {
  alertNoteOf, keepsEarlier, lacksSomething, missingOf, nextChoice, withAlertNote, withLostWarning, withoutAdditions, type AlertPart, type NotedAnswer
} from '../../src/utils/unreadParts.js';
import { DECEMBER, recordedNve } from '../helpers/avalancheFixture.js';
import { madeWarning, warningList } from '../helpers/meteoAlarmAnswer.js';
import { DOCUMENT_FOLDER, INDEX_PATH, SAVED_AT, documentFolder, exchange, madeReplies, shortList } from '../helpers/meteoAlarmShortList.js';

type Reads = Partial<Record<
  'meteoAlarm' | 'geoMet' | 'marine' | 'google' | 'national' | 'floods' | 'metAlerts' | 'avalanche' | 'landslides' | 'nveFloods',
  () => Promise<unknown>
>>;

const ok = (value: unknown) => async (): Promise<unknown> => value;
const down = async (): Promise<never> => {
  throw new Error('down');
};
const never = (): Promise<never> => new Promise(() => undefined);

const NVE_LIST = { warnings: [], unread: [], notCounted: [], trimmed: false };
const national = (more: Record<string, unknown> = {}): unknown => ({
  warnings: [], unavailableCount: 0, polygonUnavailableCount: 0, indexTrimmed: false, ...more
});
const outcomes = (more: Record<string, number>): unknown => ({ loaded: 1, unusable: 0, refused: 0, unreachable: 0, unsettled: 0, ...more });
const GOOGLE_ALERT = {
  regionCode: 'DO',
  alerts: [{ alertId: 'a', alertTitle: { text: 'Flood', languageCode: 'en' }, eventType: 'FLOOD', severity: 'SEVERE' }]
};

function ask(country: string | undefined, latitude: number, longitude: number, reads: Reads) {
  const service = (method: string, read: (() => Promise<unknown>) | undefined, more: object = {}): never =>
    (read ? { [method]: read, ...more } : undefined) as never;
  const store = { get: () => ({ name: 'Place', latitude, longitude, ...(country && { country_code: country }) }), getAll: () => ({}) };
  return handleGetAlerts(
    { location_name: 'place' }, { getAlerts: ok({ features: [] }) } as never, store as never, {} as never,
    service('getWarnings', reads.meteoAlarm),
    service('getAlerts', reads.geoMet ?? (reads.marine && ok([])), { getMarineZones: reads.marine }),
    undefined,
    service('getPublicAlerts', reads.google, { isKeyAvailable: () => true }),
    service('getWarnings', reads.national),
    undefined, undefined,
    service('getFloodWarnings', reads.floods),
    service('getWarnings', reads.metAlerts),
    service('getForecastAt', reads.avalanche),
    service('getWarnings', reads.landslides),
    service('getWarnings', reads.nveFloods)
  );
}

const BERGEN = ['no', 60.39, 5.32] as const;
const norway = (reads: Reads): Reads => ({
  meteoAlarm: ok(warningList([])),
  metAlerts: async () => ({ entries: [], trimmed: false, updated: new Date().toISOString() }),
  avalanche: ok({ state: 'outside' }),
  landslides: ok(NVE_LIST),
  nveFloods: ok(NVE_LIST),
  ...reads
});
const NORWAY_WARNING = {
  id: 'x', state: 'inForce', rings: [[[60, 5], [60, 6], [61, 6], [61, 5], [60, 5]]], outlineComplete: true, severity: 'Severe', colour: 'orange', event: 'Wind'
};

beforeEach(() => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('how many parts are noted', () => {
  it.each<{ name: string; at: readonly [string | undefined, number, number]; reads: Reads; count: number }>([
    { name: 'Norway, all read', at: BERGEN, reads: norway({}), count: 0 },
    { name: 'Norway, landslides failed', at: BERGEN, reads: norway({ landslides: down }), count: 1 },
    { name: 'Norway, one landslide message unread', at: BERGEN, reads: norway({ landslides: ok({ ...NVE_LIST, unread: [{ title: 't' }] }) }), count: 1 },
    { name: 'Norway, MET Norway and the avalanche danger failed', at: BERGEN, reads: norway({ metAlerts: down, avalanche: down }), count: 2 },
    {
      name: 'Norway, MeteoAlarm failed, MET Norway has a warning', at: BERGEN, count: 1,
      reads: norway({
        meteoAlarm: async () => { throw new MeteoAlarmRequestError('down', true); },
        metAlerts: async () => ({ entries: [NORWAY_WARNING], trimmed: false, updated: new Date().toISOString() })
      })
    },
    { name: 'Svalbard, avalanche danger failed', at: ['no', 78.22, 15.65], reads: norway({ avalanche: down }), count: 1 },
    { name: 'England, all read', at: ['gb', 51.5, -0.12], reads: { meteoAlarm: ok(warningList([])), floods: ok({ items: [], unreadable: 0 }) }, count: 0 },
    { name: 'England, flood warnings failed', at: ['gb', 51.5, -0.12], reads: { meteoAlarm: ok(warningList([])), floods: down }, count: 1 },
    { name: 'Qatar, all read', at: ['qa', 25.28, 51.53], reads: { national: ok(national()) }, count: 0 },
    { name: 'Qatar, one language failed', at: ['qa', 25.28, 51.53], reads: { national: ok(national({ unreadLanguages: ['Arabic'] })) }, count: 1 },
    {
      name: 'India, documents not reached', at: ['in', 28.6, 77.2], count: 3,
      reads: { national: ok(national({ unavailableCount: 3, documentOutcomes: outcomes({ unreachable: 2, unsettled: 1 }) })) }
    },
    {
      name: 'India, documents refused, and others kept back by the request limit', at: ['in', 28.6, 77.2], count: 3,
      reads: { national: ok(national({ unavailableCount: 5, limitedCount: 2, documentOutcomes: outcomes({ unusable: 2, refused: 1, unreachable: 2 }) })) }
    },
    {
      name: 'Indonesia, whose publisher limits the requests: refused documents are left', at: ['id', -6.2, 106.8], count: 1,
      reads: { national: ok(national({ unavailableCount: 4, documentOutcomes: outcomes({ unusable: 2, refused: 1, unreachable: 1 }) })) }
    },
    { name: 'Dominican Republic, its own list failed', at: ['do', 18.48, -69.93], reads: { national: down, google: ok(GOOGLE_ALERT) }, count: 1 },
    { name: 'Dominican Republic, Google failed', at: ['do', 18.48, -69.93], reads: { national: ok(national()), google: down }, count: 1 },
    { name: 'Canada, all read', at: ['ca', 44.65, -63.57], reads: { marine: ok([]) }, count: 0 },
    { name: 'Canada, marine warnings failed', at: ['ca', 44.65, -63.57], reads: { marine: down }, count: 1 },
    { name: 'the Beaufort Sea near Alaska, marine warnings failed', at: [undefined, 70.5, -135], reads: { marine: down }, count: 1 },
    { name: 'the Beaufort Sea, marine warnings failed', at: [undefined, 71.5, -135], reads: { marine: down }, count: 1 },
    { name: 'the Beaufort Sea with Google, marine warnings failed', at: [undefined, 71.5, -135], reads: { marine: down, google: ok({ alerts: [] }) }, count: 1 }
  ])('$name: $count', async ({ at, reads, count }) => {
    const answer = await ask(...at, reads);
    expect(missingOf({ note: alertNoteOf(answer), lookupFailed: false })).toBe(count);
    expect(alertNoteOf(answer)?.busyUntil).toBeUndefined();
    expect(Object.keys(answer)).toEqual(['content']);
    expect(JSON.stringify(answer)).not.toMatch(/busyUntil|"parts"|"whole"/);
  });
});

it('a part left at the end of its wait: noted with the end of its request', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  const startedAt = performance.now();
  const pending = ask(...BERGEN, norway({ landslides: never }));
  await vi.advanceTimersByTimeAsync(10_000);
  const note = alertNoteOf(await pending);
  expect(missingOf({ note, lookupFailed: false })).toBe(1);
  expect(note?.busyUntil).toBe(startedAt + CacheConfig.apiTimeoutMs);
});

it('two notes on one answer are joined, and the answer is the same object', () => {
  const answer = {};
  const part = (name: string): AlertPart => ({ name, missing: 0, whole: true, shown: [] });
  expect(withAlertNote(answer, { parts: [part('a')] })).toBe(answer);
  withAlertNote(answer, { parts: [part('b')] });
  expect(alertNoteOf(answer)?.parts.map(({ name }) => name)).toEqual(['a', 'b']);
});

describe('which warnings are noted, by source', () => {
  const partOf = (answer: object, name: string): AlertPart | undefined =>
    alertNoteOf(answer)?.parts.find(part => part.name === name);

  it('MeteoAlarm failed: the warning of MET Norway, and nothing of MeteoAlarm', async () => {
    const answer = await ask(...BERGEN, norway({
      meteoAlarm: async () => { throw new MeteoAlarmRequestError('down', true); },
      metAlerts: async () => ({ entries: [NORWAY_WARNING], trimmed: false, updated: new Date().toISOString() })
    }));
    expect(partOf(answer, 'metalerts')).toMatchObject({ shown: ['x'], whole: true });
    expect(partOf(answer, 'meteoalarm')).toMatchObject({ shown: [], whole: false, missing: 1 });
  });

  it('MeteoAlarm: the identifier, not whole with an unread entry, and a document not reached can be asked for', async () => {
    const list = (more: object): unknown => Object.assign(warningList([madeWarning({ identifier: 'w1' })]), more);
    const whole = await ask('ch', 47.37, 8.54, { meteoAlarm: ok(list({})) });
    const contents = [{ text: expect.stringContaining('w1') as string, areas: expect.any(Array) as string[], endsMs: expect.any(Number) as number, alsoShown: expect.any(Array) as unknown[] }];
    expect(partOf(whole, 'meteoalarm')).toEqual({ name: 'meteoalarm', shown: ['w1'], contents, whole: true, missing: 0 });
    const lacking = await ask('nl', 52.11, 5.18, {
      meteoAlarm: ok(list({
        unreadableCount: 4, listUpdated: new Date().toISOString(),
        documentOutcomes: { unusable: 1, refused: 0, unreachable: 2, unsettled: 1 },
        askAgain: { missing: 2, refused: 1 }
      }))
    });
    expect(partOf(lacking, 'meteoalarm')).toEqual({ name: 'meteoalarm', shown: ['w1'], contents, whole: false, missing: 2, refused: 1 });
  });

  it('a national feed: two warnings with one identifier have two contents, and the areas stand apart', async () => {
    const warning = (event: string) => ({
      identifier: 'w1', sender: 's', sent: '2026-12-27T10:00:00+05:30', status: 'Actual', msgType: 'Alert', references: [],
      event, areaDesc: ['North', 'South'], polygons: [], polygonUnavailable: true
    });
    const answer = await ask('in', 28.6, 77.2, { national: ok(national({ warnings: [warning('Rain'), warning('Wind')] })) });
    const { shown, contents = [] } = partOf(answer, 'in ') ?? {};
    expect(shown).toEqual(['w1', 'w1']);
    expect(contents.map(({ areas }) => areas)).toEqual([['North', 'South'], ['North', 'South']]);
    expect(new Set(contents.map(({ text }) => text)).size).toBe(2);
  });

  it('the end of a warning, only when it names a certain moment', async () => {
    const ends = ['2026-12-04T01:00:00+07:00', '2026-12-04 00:00', undefined];
    const moments = [Date.UTC(2026, 11, 3, 18), undefined, undefined];
    const cap = (expires?: string, nth = 0) => ({
      identifier: `w${nth}`, sender: 's', sent: '2026-12-01T10:00:00Z', status: 'Actual', msgType: 'Alert', references: [],
      event: 'Rain', areaDesc: ['North'], polygons: [], expires
    });
    const india = await ask('in', 28.6, 77.2, { national: ok(national({ warnings: ends.map(cap) })) });
    expect(partOf(india, 'in ')?.contents?.map(({ endsMs }) => endsMs)).toEqual(moments);
    const swiss = await ask('ch', 47.37, 8.54, {
      meteoAlarm: ok(warningList(ends.map((expires, nth) => madeWarning({ identifier: `w${nth}`, expires }))))
    });
    expect(partOf(swiss, 'meteoalarm')?.contents?.map(({ endsMs }) => endsMs)).toEqual(moments);
  });

  describe('Bahrain: a document that states another language than the feed it came with', () => {
    const cap = (identifier: string, event: string, sourceEdition: string, editionLanguage = sourceEdition, expires?: string) => ({
      identifier, sender: 's', sent: '2026-12-01T10:00:00Z', status: 'Actual', msgType: 'Alert', references: [],
      event, areaDesc: ['Bahrain'], polygons: [], sourceEdition, editionLanguage, expires
    });
    const bahrain = async (more: Record<string, unknown>): Promise<NotedAnswer> => ({
      note: alertNoteOf(await ask('bh', 26.07, 50.55, { national: ok(national(more)) })), lookupFailed: false
    });

    it.each(['English', 'fa'])('noted with its feed: %s', async stated => {
      const { note } = await bahrain({ warnings: [cap('w', 'Flood', 'Arabic', stated)], unreadLanguages: ['English'] });
      expect(note?.parts.map(({ name, shown }) => [name, shown])).toEqual([['bh English', []], ['bh Arabic', ['w']]]);
    });

    it('a warning in force goes with no other one, whatever identifier and language it has', async () => {
      const gaps = { unavailableCount: 1, documentOutcomes: outcomes({ unreachable: 1 }) };
      const wind = cap('w', 'Wind', 'English');
      const ended = cap('v', 'Rain', 'English', 'English', '2026-12-01T11:00:00Z');
      const later = await bahrain({ warnings: [wind], unreadLanguages: ['Arabic'], ...gaps });
      const shown = (earlier: NotedAnswer, last = later): NotedAnswer =>
        nextChoice({ asBefore: earlier, shown: earlier, isFinal: false }, last, Date.UTC(2026, 11, 2)).shown;
      expect(shown(await bahrain({ warnings: [wind, ended], ...gaps }))).toBe(later);
      for (const stated of ['Arabic', 'English', 'fa']) {
        expect(shown(await bahrain({ warnings: [wind, ended, cap('w', 'Flood', 'Arabic', stated)], ...gaps })), stated).not.toBe(later);
      }
      // The same warning, but the later try could not read where it is drawn
      const drawn = { ...wind, polygons: [[[26, 50], [27, 50], [27, 51], [26, 50]]] };
      const unread = await bahrain({ warnings: [{ ...wind, polygonUnavailable: true }], unreadLanguages: ['Arabic'], ...gaps });
      expect(shown(await bahrain({ warnings: [drawn, ended], ...gaps }), unread)).not.toBe(unread);
      // Or its sender, its link or its corrected time is gone
      for (const more of [{ senderName: 'Office' }, { web: 'https://example.org/w' }, { issued: '2026-12-01T10:30:00Z' }]) {
        expect(shown(await bahrain({ warnings: [{ ...wind, ...more }, ended], ...gaps })), JSON.stringify(more)).not.toBe(later);
      }
      // Or one of its areas has another sender now
      const areas = (senderName: string, ...areaDesc: string[]) => ({ ...wind, senderName, areaDesc });
      const split = await bahrain({ warnings: [areas('A', 'North'), areas('B', 'South')], unreadLanguages: ['Arabic'], ...gaps });
      expect(shown(await bahrain({ warnings: [areas('A', 'North', 'South'), ended], ...gaps }), split)).not.toBe(split);
    });
  });

  describe('Norway: a level, and what is printed of the lists without contents', () => {
    const level = ok({
      state: 'region', region: { id: 3003, name: 'Region', type: 'A' }, days: readDays(recordedNve().nordenskioldLand, 3003, DECEMBER)
    });
    const metList = (...entries: object[]) => async (): Promise<unknown> => ({ entries, trimmed: false, updated: new Date().toISOString() });
    /** A warning of MET Norway drawn from `south` to 61° N. The point is at 60.39° N. */
    const met = (id: string | undefined, south = 60): Record<string, unknown> => ({
      ...NORWAY_WARNING, id, title: `Title ${id}`, instruction: `Do ${id}`,
      rings: [[[south, 5], [south, 6], [61, 6], [61, 5], [south, 5]]]
    });
    const nveWarning = (number: number, allExpires: Array<string | undefined> = [undefined]): Record<string, unknown> => ({
      identifier: `2.49.0.1.578.1.261202102018.${number}`, colour: 'orange', headline: `Slide ${number}`, allExpires,
      norwegianOnly: false, rings: [], outlineComplete: false
    });
    const wind = madeWarning({ identifier: 'A', event: 'Wind A' });
    const unreadable = { unreadableCount: 1 };
    const meteoAlarmDown = async (): Promise<never> => { throw new MeteoAlarmRequestError('down', true); };

    it('the avalanche danger alone is a level, read and failed', async () => {
      for (const avalanche of [level, down]) {
        const { parts } = alertNoteOf(await ask(...BERGEN, norway({ avalanche })))!;
        expect(parts.filter(part => part.isLevel).map(({ name }) => name)).toEqual(['avalanche']);
      }
    });

    it('the avalanche danger: what each day says, also one with no rating, and nothing of a day that was not read', async () => {
      // 26 to 28 December: rated, rated, no rating
      const printedOf = async (rows: unknown[]): Promise<AlertPart['printed']> => partOf(await ask(...BERGEN, norway({
        avalanche: ok({ state: 'region', region: { id: 3003, name: 'Region', type: 'A' }, days: readDays(rows, 3003, DECEMBER) })
      })), 'avalanche')?.printed;
      const rows = recordedNve().nordenskioldLand;
      const printed = await printedOf(rows);
      expect(printed?.map(({ id }) => id)).toEqual(DECEMBER);
      expect(printed?.map(({ words }) => (JSON.parse(words!) as { state: string }).state)).toEqual(['rated', 'rated', 'none']);
      expect((await printedOf(rows.slice(1)))?.map(({ id }) => id)).toEqual(DECEMBER.slice(1));
      expect(partOf(await ask(...BERGEN, norway({ avalanche: down })), 'avalanche')?.printed).toBeUndefined();
    });

    it("MET Norway's list: the words of each warning that is printed, and beside MeteoAlarm's list not of one that it has too", async () => {
      const entries = [met('x'), met(undefined), met('y'), { ...met('z'), state: 'ended' }];
      const both = warningList([madeWarning({ identifier: 'x', event: 'Other words' })]);
      const beside = partOf(await ask(...BERGEN, norway({ meteoAlarm: ok(both), metAlerts: metList(...entries) })), 'metalerts');
      const alone = partOf(await ask(...BERGEN, norway({ meteoAlarm: meteoAlarmDown, metAlerts: metList(...entries) })), 'metalerts');
      const idless = JSON.stringify(entries[1]);
      expect(beside?.shown).toEqual(['x', idless, 'y']);
      expect(beside?.printed?.map(({ id }) => id)).toEqual([idless, 'y']);
      expect(alone?.printed?.map(({ id }) => id)).toEqual(['x', idless, 'y']);
      expect(alone?.printed?.[0].words).toContain('Do x');
    });

    it.each(['landslide', 'flood'])('NVE, %s: the words and the certain end of a warning, and the title of a message that was not read', async hazard => {
      const ends = ['2099-01-01T00:00:00Z', '2099-01-02T00:00:00Z'];
      const list = ok({
        ...NVE_LIST,
        warnings: [nveWarning(1, ends), nveWarning(2, [ends[0], undefined]), nveWarning(3, []), nveWarning(4, ['2020-01-01T00:00:00Z'])],
        unread: [{ identifier: '5', title: ' Title  5 ' }, { identifier: '6', title: ' ' }, { title: 'No number' }]
      });
      const reads = norway(hazard === 'flood' ? { meteoAlarm: meteoAlarmDown, nveFloods: list } : { landslides: list });
      const part = partOf(await ask(...BERGEN, reads), `nve-${hazard}`);
      const ids = [1, 2, 3].map(number => nveWarning(number).identifier);
      expect(part?.shown).toEqual(ids);
      expect(part?.printed).toEqual([
        { id: ids[0], words: expect.stringContaining('Slide 1') as string, endsMs: Date.UTC(2099, 0, 2) },
        { id: ids[1], words: expect.stringContaining('Slide 2') as string },
        { id: ids[2], words: expect.stringContaining('Slide 3') as string },
        { id: '5', title: 'Title 5' },
        { id: '6' },
        { id: JSON.stringify({ title: 'No number' }), title: 'No number' }
      ]);
    });

    describe('what is away from the point, what is over, and the first day of the level', () => {
      /** A square, 1 degree high, whose south edge is at `south`. The point is at 60.39° N, 5.32° E. */
      const drawn = (south: number) =>
        ({ rings: [[[south, 5], [south, 6], [south + 1, 6], [south + 1, 5], [south, 5]]] as Array<Array<[number, number]>>, outlineComplete: true });
      const PLACES = { over: drawn(60), near: drawn(60.42), far: drawn(63), unknown: { rings: [], outlineComplete: false }, partly: { ...drawn(63), outlineComplete: false } };
      const names = Object.keys(PLACES) as Array<keyof typeof PLACES>;
      const awayIn = (part: AlertPart | undefined): string[] =>
        (part?.printed ?? part?.contents ?? []).flatMap(({ isAway }, index) => (isAway ? part?.shown[index] ?? [] : []));

      it('MeteoAlarm and MET Norway, beside each other', async () => {
        const answer = await ask(...BERGEN, norway({
          meteoAlarm: ok(warningList(names.map(name => ({ ...madeWarning({ identifier: `ma ${name}` }), ...PLACES[name] })))),
          metAlerts: metList(...names.map(name => ({ ...met(`met ${name}`), ...PLACES[name] })))
        }));
        expect(awayIn(partOf(answer, 'meteoalarm'))).toEqual(['ma far']);
        expect(awayIn(partOf(answer, 'metalerts'))).toEqual(['met far']);
      });

      it("MET Norway without MeteoAlarm's list: that answer places also the one beside the point elsewhere", async () => {
        const answer = await ask(...BERGEN, norway({ meteoAlarm: meteoAlarmDown, metAlerts: metList(...names.map(name => ({ ...met(name), ...PLACES[name] }))) }));
        expect(awayIn(partOf(answer, 'metalerts'))).toEqual(['near', 'far']);
      });

      it('NVE, in both lists', async () => {
        const list = ok({ ...NVE_LIST, warnings: names.map((name, nth) => ({ ...nveWarning(nth), ...PLACES[name] })) });
        const answer = await ask(...BERGEN, norway({ meteoAlarm: meteoAlarmDown, landslides: list, nveFloods: list }));
        expect(awayIn(partOf(answer, 'nve-landslide'))).toEqual([nveWarning(2).identifier]);
        expect(awayIn(partOf(answer, 'nve-flood'))).toEqual([nveWarning(2).identifier]);
      });

      it('the end of a warning of MET Norway, only when it is certain', async () => {
        const answer = await ask(...BERGEN, norway({ metAlerts: metList({ ...met('x'), expires: '2099-01-01T00:00:00+00:00' }, { ...met('y'), expires: 'soon' }) }));
        expect(partOf(answer, 'metalerts')?.printed?.map(({ endsMs }) => endsMs)).toEqual([Date.UTC(2099, 0, 1), undefined]);
      });

      it('the messages that say that a warning is over', async () => {
        const green = madeWarning({ identifier: 'green', colour: 'green', references: ['old', 'older'] });
        const notCounted = [{ identifier: 'n1', title: 'Cancelled' }, { title: 'No number' }];
        const lists = { landslides: ok({ ...NVE_LIST, notCounted }), nveFloods: ok({ ...NVE_LIST, warnings: [nveWarning(1)], notCounted }) };
        const answer = await ask(...BERGEN, norway({
          meteoAlarm: ok(Object.assign(warningList([green, wind]), { ended: ['cancelled'] })),
          metAlerts: metList(met('x'), { ...met('g'), state: 'ended' }, { ...met('t'), state: 'test' }, { ...met(undefined), state: 'ended' }), ...lists
        }));
        expect(partOf(answer, 'meteoalarm')?.over).toEqual(['cancelled', 'green', 'old', 'older']);
        expect(partOf(answer, 'metalerts')?.over).toEqual(['g', 't']);
        expect(partOf(answer, 'nve-landslide')?.over).toEqual(['n1']);
        expect(partOf(await ask(...BERGEN, norway({ meteoAlarm: meteoAlarmDown, ...lists })), 'nve-flood')?.over).toEqual(['n1']);
      });

      it('the numbers that a message of NVE withdraws, but none that its list still has', async () => {
        const [listed, unread] = [nveWarning(1), nveWarning(2)].map(({ identifier }) => identifier as string);
        const list = ok({
          ...NVE_LIST, warnings: [nveWarning(1)], unread: [{ identifier: unread, title: 'Unread' }, { title: 'No number' }],
          notCounted: [{ identifier: 'n1', title: 'Cancelled' }], withdrawn: ['gone', listed, unread]
        });
        const answer = await ask(...BERGEN, norway({ meteoAlarm: meteoAlarmDown, landslides: list, nveFloods: list }));
        for (const name of ['nve-landslide', 'nve-flood']) expect(partOf(answer, name)?.over).toEqual(['n1', 'gone']);
      });

      it('the first day of the level, also when that day was not read', async () => {
        const days = readDays(recordedNve().nordenskioldLand.slice(1), 3003, DECEMBER);
        const avalanche = ok({ state: 'region', region: { id: 3003, name: 'Region', type: 'A' }, days });
        expect(partOf(await ask(...BERGEN, norway({ avalanche })), 'avalanche')?.firstDay).toBe(DECEMBER[0]);
      });
    });

    describe('two tries, the avalanche danger read at the second one only', () => {
      /** The text of the shown try, and which one it is. */
      const shownOf = async (first: Reads, second: Reads): Promise<{ nth: number; text: string }> => {
        const tries = await Promise.all([{ ...first, avalanche: down }, { ...second, avalanche: level }].map(async reads => {
          const result = await ask(...BERGEN, norway(reads));
          return { note: alertNoteOf(result), lookupFailed: false, text: result.content[0].text };
        }));
        const released = nextChoice({ asBefore: tries[0], shown: tries[0], isFinal: false }, tries[1], Date.now()).shown;
        expect(released).toBe(tries[1]);
        const shown = withLostWarning(released, tries, Date.now());
        return { nth: tries.indexOf(shown), text: shown.text };
      };

      it.each<{ name: string; first: Reads; second: Reads; nth: number; keeps: string }>([
        {
          name: "MET Norway's warning is in neither list of MeteoAlarm: the lost warning is back", nth: 0, keeps: 'Wind A',
          first: { meteoAlarm: ok(warningList([wind])), metAlerts: metList(met('x')) },
          second: { meteoAlarm: ok(warningList([], unreadable)), metAlerts: metList(met('x')) }
        },
        {
          name: "the first try has MET Norway's warning in the words of MeteoAlarm", nth: 1, keeps: 'Do x',
          first: { meteoAlarm: ok(warningList([madeWarning({ identifier: 'x', event: 'Other words' }), wind])), metAlerts: metList(met('x')) },
          second: { meteoAlarm: ok(warningList([], unreadable)), metAlerts: metList(met('x')) }
        },
        {
          name: "beside MeteoAlarm's list a warning away from the point is only counted", nth: 1, keeps: 'Title far',
          first: { meteoAlarm: ok(warningList([wind])), metAlerts: metList(met('far', 60.6)) },
          second: { meteoAlarm: meteoAlarmDown, metAlerts: metList(met('far', 60.6)) }
        },
        {
          name: "without MeteoAlarm's list a warning beside the point is one line", nth: 1, keeps: 'Do near',
          first: { meteoAlarm: meteoAlarmDown, metAlerts: metList(met('near', 60.42)), nveFloods: ok({ ...NVE_LIST, warnings: [nveWarning(1)] }) },
          second: { meteoAlarm: ok(warningList([], unreadable)), metAlerts: metList(met('near', 60.42)) }
        },
        {
          name: "both without MeteoAlarm's list: the lost flood warning is back", nth: 0, keeps: 'Slide 1',
          first: { meteoAlarm: meteoAlarmDown, metAlerts: metList(met('near', 60.42)), nveFloods: ok({ ...NVE_LIST, warnings: [nveWarning(1)] }) },
          second: { meteoAlarm: meteoAlarmDown, metAlerts: metList(met('near', 60.42)), nveFloods: down }
        },
        ...(['landslides', 'nveFloods'] as const).flatMap(source => [
          { name: `${source}: withdrawn under a new number, with another document unread: the level stays`, nth: 1, keeps: 'Wind A', withdrawn: [String(nveWarning(1).identifier)] },
          { name: `${source}: a message that is over names no other: the lost warning is back`, nth: 0, keeps: 'Slide 1' }
        ].map(({ withdrawn, ...row }) => ({
          ...row,
          first: { meteoAlarm: meteoAlarmDown, metAlerts: metList(met('Wind A')), [source]: ok({ ...NVE_LIST, unread: [{ identifier: 'n2', title: 'Unread' }], warnings: [nveWarning(1)] }) },
          second: {
            meteoAlarm: meteoAlarmDown, metAlerts: metList(met('Wind A')),
            [source]: ok({ ...NVE_LIST, unread: [{ identifier: 'n2', title: 'Unread' }], notCounted: [{ identifier: 'n1', title: 'Cancelled' }], ...(withdrawn && { withdrawn }) })
          }
        })))
      ])('$name', async ({ first, second, nth, keeps }) => {
        const shown = await shownOf(first, second);
        expect(shown.text).toContain(keeps);
        expect(shown.nth).toBe(nth);
        expect(shown.text.includes("NVE's avalanche forecast could not be read")).toBe(nth === 0);
        expect(shown.text).not.toContain('✅');
      });
    });
  });

  it('a short list: a refused link is not worth another try, and in a list in place of a full one a refused document is not either', async () => {
    vi.useFakeTimers({ now: SAVED_AT, toFake: ['Date'] });
    const refused = { status: 403 };
    const dutch = madeReplies(['a', 'b', 'c']);
    dutch[INDEX_PATH] = shortList(['a', 'b', 'c', { name: 'x', link: 'https://example.org/x' }]);
    const { askAgain } = await exchange({
      ...dutch, [`${DOCUMENT_FOLDER}a`]: refused, [`${DOCUMENT_FOLDER}b`]: ''
    }).service.getWarnings('nl');
    expect(askAgain).toEqual({ missing: 0, refused: 2 });
    const germany = { slug: 'germany', code: 'DE' };
    const standIn = await exchange({
      ...madeReplies(['a', 'b', 'c'], undefined, germany),
      '/api/v1/warnings/feeds-germany': { code: 'ECONNABORTED' },
      [`${documentFolder(germany)}a`]: refused,
      [`${documentFolder(germany)}b`]: { status: 503 }
    }).service.getWarnings('de');
    expect(standIn.documentOutcomes).toMatchObject({ loaded: 1, refused: 1, unreachable: 1 });
    expect(standIn.askAgain).toEqual({ missing: 1, refused: 0 });
  });

  it('one language edition failed: the other one keeps its own part', async () => {
    const answer = await ask('qa', 25.28, 51.53, { national: ok(national({ unreadLanguages: ['Arabic'] })) });
    expect(partOf(answer, 'qa Arabic')).toMatchObject({ whole: false, missing: 1 });
    expect(partOf(answer, 'qa English')).toMatchObject({ whole: true, missing: 0 });
  });
});

describe('which of two answers is shown', () => {
  type Part = Partial<AlertPart>;
  const answer = (parts: Part[], lookupFailed = false): NotedAnswer => ({
    note: { parts: parts.map(part => ({ name: 'a', missing: 0, whole: !part.missing, shown: [], ...part })) },
    lookupFailed
  });
  const failed = (name: string): Part => ({ name, missing: 1 });
  /** Warnings that all have the identifier `w`. */
  const sameId = (...warnings: Array<[text: string, ...areas: string[]]>): Part => ({
    shown: warnings.map(() => 'w'), contents: warnings.map(([text, ...areas]) => ({ text, areas })), missing: 1
  });

  it.each<{ name: string; earlier: NotedAnswer; later: NotedAnswer; keeps: boolean }>([
    { name: 'the later one lacks nothing: the warning is over', keeps: false, earlier: answer([{ shown: ['w'] }, failed('b')]), later: answer([{}, { name: 'b' }]) },
    { name: 'the later one lost the source of the warning', keeps: true, earlier: answer([{ shown: ['w'] }, failed('b')]), later: answer([failed('a'), { name: 'b' }]) },
    { name: 'the later one read the whole source, and the warning is over', keeps: false, earlier: answer([{ shown: ['w'] }, failed('b')]), later: answer([{}, failed('b'), failed('c')]) },
    { name: 'a new warning in a source that the earlier one read whole, and the later one lacks more', keeps: false, earlier: answer([{}, failed('b')]), later: answer([{ shown: ['w'] }, failed('b'), failed('c')]) },
    { name: 'the later one has the warning from another source', keeps: false, earlier: answer([{ shown: ['w'] }, failed('b')]), later: answer([failed('a'), { name: 'b', shown: ['w'] }]) },
    { name: 'only the later one has a warning, and it lacks more', keeps: false, earlier: answer([failed('a')]), later: answer([{ shown: ['w'] }, failed('b'), failed('c')]) },
    { name: 'a whole answer of another route', keeps: false, earlier: answer([{ shown: ['w'] }, failed('b')]), later: answer([{ name: 'c' }]) },
    { name: 'the same warning in both, and the later one lacks more', keeps: true, earlier: answer([{ shown: ['w'] }, failed('b')]), later: answer([{ shown: ['w'], missing: 1 }, failed('b')]) },
    { name: 'no country and no warning, then a country and more gaps', keeps: false, earlier: answer([], true), later: answer([failed('b'), failed('c')]) },
    { name: 'a country and gaps, then no country', keeps: true, earlier: answer([failed('b'), failed('c')]), later: answer([], true) },
    { name: 'each has a warning that the other lacks', keeps: false, earlier: answer([{ shown: ['w'] }, failed('b')]), later: answer([failed('a'), { name: 'b', shown: ['v'] }, failed('c')]) },
    { name: 'no warning, and the later one lacks more', keeps: true, earlier: answer([failed('a')]), later: answer([failed('a'), failed('b')]) },
    { name: 'one identifier, and the later one has a second warning with it', keeps: false, earlier: answer([sameId(['rain', 'x'])]), later: answer([sameId(['rain', 'x'], ['wind', 'x']), failed('b')]) },
    { name: 'one identifier, and the earlier one has a second warning with it', keeps: true, earlier: answer([sameId(['rain', 'x'], ['wind', 'x'])]), later: answer([sameId(['rain', 'x'])]) },
    { name: 'one identifier, and one content', keeps: true, earlier: answer([sameId(['rain', 'x'])]), later: answer([sameId(['rain', 'x']), failed('b')]) },
    { name: 'the later one lacks an area of the warning', keeps: true, earlier: answer([sameId(['rain', 'x', 'y'])]), later: answer([sameId(['rain', 'y'])]) },
    { name: 'the identifier in another source, in other words', keeps: true, earlier: answer([sameId(['rain', 'x'])]), later: answer([failed('a'), { name: 'b', ...sameId(['regn', 'z']) }]) },
    { name: 'no warning, and they lack the same', keeps: false, earlier: answer([failed('a')]), later: answer([failed('b')]) }
  ])('$name: the earlier one is kept: $keeps', ({ earlier, later, keeps }) => {
    expect(keepsEarlier(earlier, later)).toBe(keeps);
  });

  describe('at the moment 1,000, and the later one still lacks a part of the source', () => {
    /** Warnings of one source that lacks `missing` parts: the identifier, the text and the end. */
    const ending = (missing: number, ...warnings: Array<[id: string, text: string, endsMs?: number]>): Part => ({
      shown: warnings.map(([id]) => id),
      contents: warnings.map(([, text, endsMs]) => ({ text, areas: ['x'], ...(endsMs !== undefined && { endsMs }) })),
      missing
    });

    it.each<{ name: string; earlier: NotedAnswer; later: NotedAnswer; keeps: boolean }>([
      { name: 'only the earlier one has the warning, and it has ended', keeps: false, earlier: answer([ending(1, ['w', 'wind', 400])]), later: answer([failed('a')]) },
      { name: 'it ends in 1 ms', keeps: true, earlier: answer([ending(1, ['w', 'wind', 1_001])]), later: answer([failed('a')]) },
      { name: 'it ends now', keeps: false, earlier: answer([ending(1, ['w', 'wind', 1_000])]), later: answer([failed('a')]) },
      { name: 'one that has ended, then one in force', keeps: true, earlier: answer([ending(1, ['w', 'wind', 400], ['v', 'rain', 9_000])]), later: answer([failed('a')]) },
      { name: 'one in force, then one that has ended', keeps: true, earlier: answer([ending(1, ['v', 'rain', 9_000], ['w', 'wind', 400])]), later: answer([failed('a')]) },
      { name: 'no certain end', keeps: true, earlier: answer([ending(1, ['w', 'wind'])]), later: answer([failed('a')]) },
      { name: 'it has ended, and the later one has no country', keeps: true, earlier: answer([ending(1, ['w', 'wind', 400])]), later: answer([], true) },
      {
        name: 'one identifier, the ended warning is gone, the other is in both, and the later one lacks more', keeps: false,
        earlier: answer([ending(1, ['w', 'wind', 400], ['w', 'rain', 9_000])]), later: answer([ending(2, ['w', 'rain', 9_000])])
      }
    ])('$name: the earlier one is kept: $keeps', ({ earlier, later, keeps }) => {
      expect(keepsEarlier(earlier, later, 1_000)).toBe(keeps);
    });

    it('without a moment, no warning counts as ended', () => {
      expect(keepsEarlier(answer([ending(1, ['w', 'wind', 400])]), answer([failed('a')]))).toBe(true);
    });
  });

  describe('beside an addition that failed or was read (SLF)', () => {
    const slf = (...shown: string[]): AlertPart =>
      ({ name: 'slf', missing: shown.length > 0 ? 0 : 1, whole: shown.length > 0, shown, isAddition: true });
    const list = (whole: boolean, missing: number, ...shown: string[]): AlertPart => ({
      name: 'a', missing, whole, shown, contents: shown.map(text => ({ text, areas: ['n'] }))
    });
    const shownOf = (first: NotedAnswer, ...later: NotedAnswer[]): NotedAnswer => {
      const start = { asBefore: first, shown: first, isFinal: !lacksSomething(withoutAdditions(first)) };
      return later.reduce((choice, last) => nextChoice(choice, last, 1_000), start).shown;
    };
    const first = answer([list(true, 0, 'A'), slf()]);

    it('a later try with the level is shown only when it has the warning too', () => {
      const withLevel = answer([list(true, 0, 'A'), slf('level 2')]);
      expect(shownOf(first, withLevel)).toBe(withLevel);
      // Unreadable, not reached, or gone: v1.127.0 did not ask again, so it shows the warning
      for (const without of [list(false, 0), list(false, 1), list(true, 0), list(false, 0, 'B')]) {
        expect(shownOf(first, answer([without, slf('level 2')]))).toBe(first);
      }
    });

    it('a third try for the level alone does not cost a warning that the second one brought', () => {
      const second = answer([list(true, 0, 'A', 'B'), slf()]);
      expect(shownOf(first, second, answer([list(false, 0, 'A'), slf('level 2')]))).toBe(second);
      const third = answer([list(true, 0, 'A', 'B'), slf('level 2')]);
      expect(shownOf(first, second, third)).toBe(third);
    });

    it('a third try that has lost the warning does not bring back the first one, with its older level', () => {
      const older = answer([list(false, 1, 'A'), slf('level 3')]);
      const second = answer([list(false, 2, 'A'), slf('level 5')]);
      const third = answer([list(false, 1), slf('level 5', 'level 1 beside it')]);
      expect(shownOf(older, second)).toBe(second);
      expect(shownOf(older, second, third)).toBe(second);
      // One that has the warning is shown
      const whole = answer([list(false, 1, 'A'), slf('level 5', 'level 1 beside it')]);
      expect(shownOf(older, second, whole)).toBe(whole);
    });

    it('a warning that only the second try has goes before the level that only the first one has', () => {
      const level = answer([list(false, 1, 'A'), slf('level 2')]);
      for (const missing of [0, 1, 2]) {
        const second = answer([list(missing === 0, missing, 'A', 'B'), slf()]);
        expect(shownOf(level, second), String(missing)).toBe(second);
      }
      // With nothing new in the second one, the level stays
      const same = answer([list(false, 1, 'A'), slf()]);
      expect(shownOf(level, same)).toBe(level);
      // And it has no say in what v1.127.0 would show
      expect(nextChoice({ asBefore: level, shown: level, isFinal: false }, same, 1_000).asBefore).toBe(same);
      const more = answer([list(false, 1, 'A', 'B'), slf()]);
      expect(nextChoice({ asBefore: level, shown: level, isFinal: true }, more, 1_000).shown).toBe(more);
    });
  });

  describe('beside a level that is no warning (NVE, Norway)', () => {
    const NOW = 1_000;
    type Printed = NonNullable<AlertPart['printed']>[number];
    const level = (read: boolean): AlertPart =>
      ({ name: 'avalanche', missing: read ? 0 : 1, whole: read, shown: read ? ['avalanche 1'] : [], isLevel: true });
    const list = (whole: boolean, ...warnings: Array<[text: string, endsMs?: number]>): AlertPart => ({
      name: 'a', missing: 0, whole, shown: warnings.map(([text]) => text), contents: warnings.map(([text, endsMs]) => ({ text, areas: ['n'], endsMs }))
    });
    const nve = (missing: number, ...printed: Printed[]): AlertPart => ({
      name: 'nve', missing, whole: missing === 0, shown: printed.flatMap(({ id, words }) => (words === undefined ? [] : id)), printed
    });
    const L = { id: 'L', words: 'landslide' };
    /** The first try could not read the level, the last one did. */
    const first = (...parts: AlertPart[]): NotedAnswer => answer([level(false), ...parts]);
    const last = (...parts: AlertPart[]): NotedAnswer => answer([level(true), ...parts]);
    const A = first(list(true, ['A']), nve(0));
    /** Both tries name the message `L`, and could not read it. */
    const titled = (before: Omit<Printed, 'id'>, chosen: Omit<Printed, 'id'>): NotedAnswer[] =>
      [first(list(true, ['A']), nve(1, { id: 'L', ...before })), last(list(false), nve(1, { id: 'L', ...chosen }))];
    /** Only the first try read the landslide warning, and it has this end. */
    const landslideEnds = (endsMs?: number): NotedAnswer[] => [first(list(true), nve(0, { ...L, endsMs })), last(list(true), nve(1))];

    it.each<{ name: string; tries: NotedAnswer[]; shown: number }>([
      { name: 'the level cost the warning: the warning is shown', tries: [A, last(list(false), nve(0))], shown: 0 },
      { name: 'the list was read whole: the warning is over', tries: [A, last(list(true), nve(0))], shown: 1 },
      { name: 'the warning ends now', tries: [first(list(true, ['A', NOW]), nve(0)), last(list(false), nve(0))], shown: 1 },
      { name: 'a new warning of the same source stays', tries: [A, last(list(false, ['B']), nve(0))], shown: 1 },
      { name: 'a new landslide warning stays', tries: [A, last(list(false), nve(0, L))], shown: 1 },
      { name: 'a landslide message that is only named stays', tries: [A, last(list(false), nve(1, { id: 'L' }))], shown: 1 },
      { name: 'the named message was read before', tries: [first(list(true, ['A']), nve(0, L)), last(list(false), nve(1, { id: 'L', title: 'Title' }))], shown: 0 },
      { name: 'the same number in other words stays', tries: [first(list(true, ['A']), nve(0, L)), last(list(false), nve(0, { id: 'L', words: 'new' }))], shown: 1 },
      { name: 'no part with a level: as before', tries: [answer([list(true, ['A']), failed('b')]), answer([list(false), { name: 'b' }])], shown: 1 },
      { name: 'the newest of two equal ones', tries: [A, first(list(true, ['A']), nve(0)), last(list(false), nve(0))], shown: 1 },
      { name: 'only the last one has a part with a level (another route)', tries: [answer([list(true, ['A']), nve(0)]), last(list(false), nve(0))], shown: 1 },
      { name: 'the landslide warning that it would bring back ends now', tries: landslideEnds(NOW), shown: 1 },
      { name: 'that one ends in 1 ms', tries: landslideEnds(NOW + 1), shown: 0 },
      { name: 'that one has no certain end', tries: landslideEnds(), shown: 0 },
      { name: 'one that the first one does not print from that source', tries: [first(list(true), { ...nve(0), shown: ['x'] }), last(list(true), nve(1))], shown: 1 },
      { name: 'a message with a title there and none before', tries: titled({}, { title: 'Title' }), shown: 1 },
      { name: 'a message with another title before', tries: titled({ title: 'Other' }, { title: 'Title' }), shown: 1 },
      { name: 'a message with the same title', tries: titled({ title: 'Title' }, { title: 'Title' }), shown: 0 },
      { name: 'a message with no title there', tries: titled({ title: 'Title' }, {}), shown: 0 }
    ])('$name', ({ tries, shown }) => {
      expect(tries.indexOf(withLostWarning(tries[tries.length - 1], tries, NOW))).toBe(shown);
    });

    /** The level that a try read for each day; a day that it could not read is left out. */
    const says = (days: Record<string, string>, ...parts: AlertPart[]): NotedAnswer => answer([
      { ...level(true), printed: Object.entries(days).map(([id, words]) => ({ id, words })) }, ...parts
    ]);
    const wind = list(true, ['A']);
    const gap = list(false);

    it.each<{ name: string; tries: NotedAnswer[]; shown: number }>([
      { name: 'the same level in both: the warning is back', tries: [says({ today: '1' }, wind), says({ today: '1' }, gap)], shown: 0 },
      { name: 'another level was read later: it stays', tries: [says({ today: '1' }, wind), says({ today: '5' }, gap)], shown: 1 },
      { name: 'a level where there was no rating before: it stays', tries: [says({ today: 'none' }, wind), says({ today: '5' }, gap)], shown: 1 },
      { name: 'another level on the second day alone: it stays', tries: [says({ today: '1', next: '1' }, wind), says({ today: '1', next: '4' }, gap)], shown: 1 },
      { name: 'the day with the new level was not read before', tries: [says({ next: '1' }, wind), says({ today: '5', next: '1' }, gap)], shown: 0 },
      { name: 'the second day, which was read before, was not read later', tries: [says({ today: '1', next: '1' }, wind), says({ today: '1' }, gap)], shown: 0 },
      { name: 'a try between them that has the warning and no level', tries: [says({ today: '1' }, wind), first(wind), says({ today: '5' }, gap)], shown: 1 },
      { name: 'an older level does not come back by way of a try with no level', tries: [says({ today: '1' }, list(true, ['A'], ['B'])), first(list(false, ['A'])), says({ today: '5' }, gap)], shown: 1 },
      { name: 'the newest level is the first one again', tries: [says({ today: '1' }, wind), says({ today: '5' }, gap), says({ today: '1' }, gap)], shown: 0 }
    ])('the level changes: $name', ({ tries, shown }) => {
      expect(tries.indexOf(withLostWarning(tries[tries.length - 1], tries, NOW))).toBe(shown);
    });

    it.each<{ name: string; tries: NotedAnswer[]; shown: number }>([
      { name: 'the whole list was read without it: it is over', tries: [first(wind), first(list(true)), last(gap)], shown: 2 },
      { name: 'the list between them was not read whole', tries: [first(wind), first(gap), last(gap)], shown: 0 },
      { name: 'the whole list between them has it', tries: [first(wind), first(wind), last(gap)], shown: 1 },
      { name: 'over, beside a landslide warning that is not: that one is back', tries: [first(wind, nve(0, L)), first(list(true), nve(1)), last(gap, nve(1))], shown: 0 },
      { name: 'one of two in the list is over: the other one is back', tries: [first(list(true, ['A'], ['B'])), first(list(true, ['B'])), last(gap)], shown: 1 },
      { name: 'one of two in the list is over, and the other one ends now', tries: [first(list(true, ['A'], ['B', NOW])), first(list(true, ['B', NOW])), last(gap)], shown: 2 },
      { name: 'a landslide warning that the whole list has no more', tries: [first(gap, nve(0, L)), first(gap, nve(0)), last(gap, nve(1))], shown: 2 }
    ])('a warning that the try between showed to be over: $name', ({ tries, shown }) => {
      expect(tries.indexOf(withLostWarning(tries[tries.length - 1], tries, NOW))).toBe(shown);
    });

    /** `part` with this mark on each warning that it has. */
    const marked = (part: AlertPart): AlertPart => ({
      ...part, ...(part.contents && { contents: part.contents.map(content => ({ ...content, isAway: true })) }),
      ...(part.printed && { printed: part.printed.map(entry => ({ ...entry, isAway: true })) })
    });
    const over = (part: AlertPart, ...ids: string[]): AlertPart => ({ ...part, over: ids });
    const from = (firstDay: string, days: Record<string, string>, ...parts: AlertPart[]): NotedAnswer => {
      const { note, lookupFailed } = says(days, ...parts);
      return { note: { parts: note!.parts.map((part, nth) => (nth === 0 ? { ...part, firstDay } : part)) }, lookupFailed };
    };

    it.each<{ name: string; tries: NotedAnswer[]; shown: number }>([
      { name: 'a warning away from the point is no reason', tries: [first(marked(wind)), last(gap)], shown: 1 },
      { name: 'one of NVE neither', tries: [first(gap, marked(nve(0, L))), last(gap, nve(1))], shown: 1 },
      { name: 'one away beside one for the point: that one is a reason', tries: [first(wind, marked(nve(0, L))), last(gap, nve(1))], shown: 0 },
      { name: 'the chosen one has one away that the other one lacks: it stays', tries: [first(wind, nve(1)), last(gap, marked(nve(0, L)))], shown: 1 },
      { name: 'a later list, not read whole, says that it is over', tries: [first(wind), last(over(gap, 'A'))], shown: 1 },
      { name: 'the list of another source says so', tries: [first(wind, nve(0)), last(gap, over(nve(1), 'A'))], shown: 1 },
      { name: 'the list of a try between them says so', tries: [first(wind), first(over(gap, 'A')), last(gap)], shown: 2 },
      { name: 'only an earlier list says so: it is new', tries: [first(over(gap, 'A')), first(wind), last(gap)], shown: 1 },
      { name: 'another warning is over', tries: [first(wind), last(over(gap, 'B'))], shown: 0 },
      { name: 'over in one list, and still in another one of that try', tries: [first(wind, nve(0)), first(over(list(false, ['A']), 'A')), last(gap, nve(0))], shown: 1 },
      { name: 'the same, where only the first try can be shown', tries: [first(wind), answer([over(list(false, ['A']), 'A')]), last(gap)], shown: 0 },
      {
        name: 'one is away, and the other one ends now',
        tries: [first({ ...list(true, ['A'], ['B', NOW]), contents: [{ text: 'A', areas: ['n'], isAway: true }, { text: 'B', areas: ['n'], endsMs: NOW }] }), last(gap)],
        shown: 1
      },
      { name: 'the days of the level begin later now, with none in common', tries: [from('26', { 26: '1' }, wind), from('27', { 28: '1' }, gap)], shown: 1 },
      { name: 'the same first day', tries: [from('26', { 26: '1' }, wind), from('26', { 27: '1' }, gap)], shown: 0 },
      { name: 'a later first day, and nothing was read of the level then', tries: [from('26', { 26: '1' }, wind), from('27', {}, gap)], shown: 0 },
      { name: 'a later first day, and the older try read no level', tries: [from('26', {}, wind), from('27', { 27: '1' }, gap)], shown: 0 }
    ])('what is a reason: $name', ({ tries, shown }) => {
      expect(tries.indexOf(withLostWarning(tries[tries.length - 1], tries, NOW))).toBe(shown);
    });

    it('nothing of this has a say in the released choice', () => {
      const plain = [first(wind), first(list(true)), last(gap)];
      const withMarks = [first(marked(wind)), first(over(list(true), 'A')), last(over(gap, 'A'))];
      const chosenOf = (tries: NotedAnswer[]): number => tries.indexOf(
        tries.slice(1).reduce((choice, next) => nextChoice(choice, next, NOW), { asBefore: tries[0], shown: tries[0], isFinal: false }).shown);
      expect(chosenOf(withMarks)).toBe(chosenOf(plain));
    });

    it('random tries that collide on purpose: nothing that the released choice prints goes', () => {
      let seed = 11;
      const random = (): number => (seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32) / 2 ** 32;
      const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)];
      const SOURCES = ['meteoalarm', 'metalerts', 'nve-landslide', 'nve-flood'];
      type Warning = { source: string; id: string; text: string; endsMs?: number };
      /** `prints`: each live warning in its words. `names`: each message with no words. `level`: whether that was read. */
      type Try = NotedAnswer & { error?: unknown; prints: string[]; names: Array<Printed & { source: string }>; level: boolean };
      const isLive = ({ endsMs = Infinity }: Warning): boolean => endsMs > NOW;
      const tryOf = (pool: Warning[]): Try => {
        const made: Try = { note: undefined, lookupFailed: false, prints: [], names: [], level: random() < 0.5 };
        if (random() < 0.05) return { ...made, error: new Error('down') };
        const parts = SOURCES.map((name): AlertPart => {
          const state = pick(['failed', 'gap', 'gap', 'whole', 'whole']);
          if (state === 'failed') return { name, missing: 1, whole: false, shown: [] };
          const own = pool.filter(({ source }) => source === name);
          const read = own.filter(() => random() < (state === 'whole' ? 0.8 : 0.5));
          const part = { name, missing: state === 'gap' && name.startsWith('nve') ? 1 : 0, whole: state === 'whole', shown: read.map(({ id }) => id) };
          if (name === 'meteoalarm') {
            made.prints.push(...read.filter(isLive).map(({ text }) => `${name} ${text}`));
            return { ...part, contents: read.map(({ text, endsMs }) => ({ text, areas: ['n'], endsMs })) };
          }
          // MET Norway's warnings that MeteoAlarm's list has too are not printed from this source
          const printed = name === 'metalerts' ? read.filter(() => random() < 0.7) : read;
          made.prints.push(...printed.filter(isLive).map(({ text }) => `${name} ${text}`));
          const named = part.missing > 0 ? own.filter(warning => !read.includes(warning)).map(({ id }) => ({ id, title: pick(['T', 'U', undefined]) })) : [];
          made.names.push(...named.map(message => ({ source: name, ...message })));
          return { ...part, printed: [...printed.map(({ id, text, endsMs }) => ({ id, words: text, endsMs })), ...named] };
        });
        return { ...made, note: { parts: [...parts, level(made.level)] } };
      };
      let kept = 0;
      for (let run = 0; run < 5_000; run++) {
        const pool = Array.from({ length: 1 + Math.floor(random() * 5) }, (): Warning => {
          const id = pick(['v', 'w']);
          const source = pick(SOURCES);
          // MET Norway's list says itself what is in force, so no end is noted
          const endsMs = source === 'metalerts' ? undefined : pick([400, 1_000, 1_001, 9_000, undefined]);
          return { source, id, text: [id, pick(['rain', 'wind']), endsMs].join(), endsMs };
        });
        const tries = [tryOf(pool), tryOf(pool), tryOf(pool)];
        const released = tries.slice(1).reduce((choice, next) => nextChoice(choice, next, NOW), { asBefore: tries[0], shown: tries[0], isFinal: false }).shown;
        const shown = withLostWarning(released, tries, NOW);
        if (shown === released) continue;
        expect(released.prints.filter(warning => !shown.prints.includes(warning))).toEqual([]);
        expect(released.names.filter(({ source, id, title }) =>
          !shown.note?.parts.some(part => part.name === source && part.printed?.some(entry => entry.id === id && entry.words !== undefined)) &&
          !shown.names.some(other => other.source === source && other.id === id && (title === undefined || other.title === title))
        )).toEqual([]);
        // Each time for a live warning that is printed: one that has ended, or a level, is no reason
        expect(shown.prints.some(warning => !released.prints.includes(warning))).toBe(true);
        kept += 1;
      }
      expect(kept).toBeGreaterThan(100);
    });
  });

  it('random tries that collide on purpose: next to the rule of v1.127.0, only ended warnings go', () => {
    const NOW = 1_000;
    let seed = 7;
    const random = (): number => (seed = (seed * 1_664_525 + 1_013_904_223) % 2 ** 32) / 2 ** 32;
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
    const EDITIONS = ['x English', 'x Arabic'];
    type Warning = { id: string; text: string; areas: string[]; endsMs?: number; feed: string; stated: string };
    type Try = NotedAnswer & { error?: unknown; warnings: Warning[] };
    const listsOf = (warnings: Warning[]): Pick<AlertPart, 'shown' | 'contents'> => ({
      shown: warnings.map(({ id }) => id), contents: warnings.map(({ text, areas, endsMs }) => ({ text, areas, endsMs }))
    });
    /** One try: each feed can fail, and each warning can be missing. */
    const tryOf = (pool: Warning[]): Try => {
      if (random() < 0.05) return { lookupFailed: false, error: new Error('down'), warnings: [] };
      const unread = pick([...EDITIONS, undefined, undefined]);
      const missing = pick([0, 0, 1, 2]);
      const warnings = pool.filter(({ feed }) => feed !== unread && (random() < 0.6 || (missing === 0 && unread === undefined)));
      const parts = EDITIONS.map((name, nth): AlertPart => name === unread ? { name, missing: 1, whole: false, shown: [] } : {
        name, missing: nth === 0 ? missing : 0, whole: missing === 0,
        ...listsOf(warnings.filter(({ feed }) => feed === name)), asStated: listsOf(warnings.filter(({ stated }) => stated === name))
      });
      const addition: AlertPart = random() < 0.5
        ? { name: 'slf', missing: 1, whole: false, shown: [], isAddition: true }
        : { name: 'slf', missing: 0, whole: true, shown: [pick(['level 1', 'level 2'])], isAddition: true };
      return { note: { parts: random() < 0.7 ? [...parts, addition] : parts }, lookupFailed: random() < 0.1, warnings };
    };
    const inForce = ({ warnings }: Try): Set<string> => new Set(
      warnings.filter(({ endsMs = Infinity }) => endsMs > NOW).flatMap(({ text, areas }) => areas.map(area => `${text} ${area}`))
    );
    let differs = 0;
    let gained = 0;
    let final = 0;
    for (let run = 0; run < 5_000; run++) {
      const pool = Array.from({ length: 1 + Math.floor(random() * 4) }, (): Warning => {
        const id = pick(['v', 'w']);
        const endsMs = pick([400, 1_000, 1_001, 9_000, undefined]);
        const feed = pick(EDITIONS);
        const stated = pick([feed, feed, ...EDITIONS, 'x fa']);
        return { id, text: [id, pick(['rain', 'wind']), endsMs, stated].join(), areas: pick([['n'], ['s'], ['n', 's']]), endsMs, feed, stated };
      });
      const first = tryOf(pool);
      // With no gap outside the addition, v1.127.0 asked no more: `first` is what it shows, whatever comes later
      const isFinal = !('error' in first) && !lacksSomething(withoutAdditions(first));
      let choice = { asBefore: first, shown: first, isFinal };
      final += isFinal ? 1 : 0;
      for (let nth = 0; nth < 2; nth++) {
        const shownBefore = inForce(choice.shown);
        choice = nextChoice(choice, tryOf(pool), NOW);
        const shown = inForce(choice.shown);
        if (isFinal) {
          expect(choice.asBefore).toBe(first);
          expect([...shownBefore].filter(warning => !shown.has(warning))).toEqual([]);
        }
        const before = inForce(choice.asBefore);
        expect([...before].filter(warning => !shown.has(warning))).toEqual([]);
        differs += choice.shown === choice.asBefore ? 0 : 1;
        gained += shown.size > before.size ? 1 : 0;
      }
    }
    expect(differs).toBeGreaterThan(500);
    expect(gained).toBeGreaterThan(50);
    expect(final).toBeGreaterThan(500);
  });
});
