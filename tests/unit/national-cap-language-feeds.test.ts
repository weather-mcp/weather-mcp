/**
 * A national CAP feed read in several language editions (`languageFeeds`), through the real
 * NationalCapService behind the axios seam.
 *
 * The feed map is the test's own, keyed `tc`, so these rows do not depend on the shipped entry. Every
 * document is synthetic: the sender and the person are placeholders.
 *
 * axios is mocked down to `default.create`, so the budget rows do not pass the request seam: there,
 * only `capBudgetSpent` can answer a caller at the end of its budget.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';

// CacheConfig reads this at import.
const { mockGet, savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  return { mockGet: vi.fn(), savedCacheEnabled: saved };
});

afterAll(() => {
  if (savedCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = savedCacheEnabled;
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args) as Promise<unknown>,
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { NationalCapService } from '../../src/services/nationalCap.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { logger } from '../../src/utils/logger.js';
import type { NationalCapFeed, NationalCapResult } from '../../src/types/cap.js';

const BUCKET = 'https://cap-sources.s3.amazonaws.com';
const SENDER = 'forecaster@example.invalid';
const PUBLISHER = 'Test Alerts service';
const NOW = new Date('2026-12-04T15:00:00Z');
const SENT = '2026-12-04T09:00:00-05:00';
const IN_FORCE = '2026-12-06T00:00:00-05:00';
const EXPIRED = '2026-12-04T09:30:00-05:00';

type Lang = 'en' | 'ht' | 'es';
const LANGS: Lang[] = ['en', 'ht', 'es'];
const NAMES: Record<Lang, string> = { en: 'English', ht: 'Haitian Creole', es: 'Spanish' };
const KEYS: Record<Lang, string> = { en: 'tc', ht: 'tc/ht', es: 'tc/es' };

const folder = (lang: Lang) => `/tc-gov-${lang}/`;
const indexUrl = (lang: Lang) => `${BUCKET}${folder(lang)}rss.xml`;
const docUrl = (lang: Lang, id: string) => `${BUCKET}${folder(lang)}${id}.xml`;

const SINGLE: NationalCapFeed = {
  name: 'Testland',
  indexUrl: indexUrl('en'),
  indexKind: 'rss',
  polygonSource: 'inline',
  preferLanguage: 'en',
  publisher: PUBLISHER,
  attribution: 'Test Alerts',
  allowedHosts: ['cap-sources.s3.amazonaws.com'],
  allowedPathPrefixes: [folder('en')],
  strictIndexShape: true,
  checkQuietLinkPath: true,
  omitSenderName: true
};

const MULTI: NationalCapFeed = {
  ...SINGLE,
  languageName: NAMES.en,
  languageFeeds: (['ht', 'es'] as const).map(lang => ({
    language: lang,
    languageName: NAMES[lang],
    indexUrl: indexUrl(lang),
    allowedPathPrefixes: [folder(lang)]
  }))
};

interface Doc {
  id: string;
  msgType?: string;
  expires?: string;
  references?: string;
  polygon?: string;
}

function info(lang: string, doc: Doc): string {
  return `<info><language>${lang}</language><category>Met</category><event>event ${lang}</event>
<urgency>Expected</urgency><severity>Moderate</severity><certainty>Likely</certainty>
<expires>${doc.expires ?? IN_FORCE}</expires><senderName>Example Person</senderName>
<headline>${doc.id} in ${lang}</headline>
<area><areaDesc>Testland</areaDesc>${doc.polygon ? `<polygon>${doc.polygon}</polygon>` : ''}</area></info>`;
}

function capDoc(infos: string, doc: Doc): string {
  return `<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
<identifier>${doc.id}</identifier><sender>${SENDER}</sender><sent>${SENT}</sent>
<status>Actual</status><msgType>${doc.msgType ?? 'Alert'}</msgType><scope>Public</scope>
${doc.references ? `<references>${doc.references}</references>` : ''}
${infos}</alert>`;
}

/** The full `sender,identifier,sent` triple that names a message. */
const triple = (id: string) => `${SENDER},${id},${SENT}`;

function index(lang: Lang, ids: string[], linkFolder: string = folder(lang)): string {
  const items = ids
    .map(id => `<item><title>${id}</title><guid isPermaLink="false">${id}</guid><link>${docUrl(lang, id)}</link></item>`)
    .join('');
  return `<?xml version="1.0"?><rss version="2.0"><channel><title>Latest alerts</title>
<link>${BUCKET}${linkFolder}rss.xml</link><description>d</description>${items}</channel></rss>`;
}

type Reply = () => Promise<{ data: string; status: number }>;
const ok = (data: string): Reply => () => Promise.resolve({ data, status: 200 });
const status = (code: number): Reply => () => Promise.reject({ response: { status: code } });
const noConnection: Reply = () => Promise.reject({ code: 'ENOTFOUND' });
const never: Reply = () => new Promise(() => undefined);

let replies: Map<string, Reply>;

/** Serve one edition: its index, and each document in its own folder. */
function serve(lang: Lang, docs: Doc[], linkFolder?: string): void {
  replies.set(indexUrl(lang), ok(index(lang, docs.map(doc => doc.id), linkFolder)));
  for (const doc of docs) {
    replies.set(docUrl(lang, doc.id), ok(capDoc(info(lang, doc), doc)));
  }
}

const requested = (url: string) => mockGet.mock.calls.filter(call => call[0] === url).length;
const headlines = (result: NationalCapResult) => result.warnings.map(warning => warning.headline);

function build(feed: NationalCapFeed = MULTI, now: () => Date = () => NOW): NationalCapService {
  return new NationalCapService({ feeds: { tc: feed }, now, backoffJitter: () => 0.5 });
}

/** The warns of one kind, as [key, reason]. */
function unreadWarns(): unknown[][] {
  return vi
    .mocked(logger.warn)
    .mock.calls.filter(call => call[0] === 'National CAP language edition not read')
    .map(call => {
      const meta = call[1] as Record<string, unknown>;
      expect(Object.keys(meta).sort()).toEqual(['country', 'reason', 'securityEvent']);
      expect(meta.securityEvent).toBe(true);
      return [meta.country, meta.reason];
    });
}

beforeEach(() => {
  replies = new Map();
  for (const lang of LANGS) serve(lang, []);
  mockGet.mockReset();
  mockGet.mockImplementation((url: string) => {
    const reply = replies.get(url);
    return reply ? reply() : Promise.reject(new Error('unexpected url'));
  });
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a national feed in several language editions', () => {
  it.each(LANGS)('returns a warning that only the %s edition has', async lang => {
    serve(lang, [{ id: 'only' }]);
    const result = await build().getWarnings('tc');

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatchObject({
      headline: `only in ${lang}`,
      language: lang,
      editionLanguage: NAMES[lang],
      countryCode: 'tc'
    });
    expect(result.unavailableCount).toBe(0);
    expect(result).not.toHaveProperty('unreadLanguages');
    expect(unreadWarns()).toEqual([]);
  });

  it('returns the warnings in edition order, whichever edition answers first', async () => {
    for (const lang of LANGS) serve(lang, [{ id: 'a' }]);
    const english = replies.get(indexUrl('en')) as Reply;
    replies.set(indexUrl('en'), async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
      return english();
    });
    const result = await build().getWarnings('tc');
    expect(result.warnings.map(warning => warning.editionLanguage)).toEqual(['English', 'Haitian Creole', 'Spanish']);
  });

  it('prefers the language of the edition in a document that has several', async () => {
    serve('ht', [{ id: 'both' }]);
    replies.set(docUrl('ht', 'both'), ok(capDoc(info('en', { id: 'both' }) + info('ht', { id: 'both' }), { id: 'both' })));
    const result = await build().getWarnings('tc');
    expect(headlines(result)).toEqual(['both in ht']);
  });

  it('marks the returned copy only: a warm read gives the same answer', async () => {
    for (const lang of LANGS) serve(lang, [{ id: 'a' }]);
    const service = build();
    const first = await service.getWarnings('tc');
    const snapshot = structuredClone(first);
    for (const warning of first.warnings) warning.editionLanguage = 'changed by a caller';
    expect(await service.getWarnings('tc')).toEqual(snapshot);
    for (const lang of LANGS) expect(requested(indexUrl(lang))).toBe(1);
  });
});

describe('an edition that cannot be read', () => {
  const SENTENCE = `${PUBLISHER} alert feed returned status 404`;
  const failedSets: Lang[][] = [['en'], ['ht'], ['es'], ['en', 'ht'], ['en', 'es'], ['ht', 'es']];

  it.each(failedSets.map(set => [set.join(' and '), set] as const))(
    'names %s and returns the warnings of the rest',
    async (_label, failed) => {
      for (const lang of LANGS) serve(lang, [{ id: 'a' }]);
      for (const lang of failed) replies.set(indexUrl(lang), status(404));
      const result = await build().getWarnings('tc');

      expect(result.unreadLanguages).toEqual(failed.map(lang => NAMES[lang]));
      expect(headlines(result)).toEqual(LANGS.filter(lang => !failed.includes(lang)).map(lang => `a in ${lang}`));
      expect(unreadWarns()).toEqual(failed.map(lang => [KEYS[lang], SENTENCE]));
    }
  );

  it('throws the main feed error when all fail, although it fails last, with no line of its own', async () => {
    let failMain!: () => void;
    const mainHeld = new Promise<void>(resolve => {
      failMain = resolve;
    });
    replies.set(indexUrl('en'), async () => {
      await mainHeld;
      return status(404)();
    });
    replies.set(indexUrl('ht'), noConnection);
    replies.set(indexUrl('es'), status(403));

    const outcome = build()
      .getWarnings('tc')
      .catch((error: unknown) => error);
    await new Promise(resolve => setTimeout(resolve, 10));
    failMain();
    expect((await outcome) as Error).toEqual(new Error(SENTENCE));
    expect(unreadWarns()).toEqual([]);
  });

  it('is asked again on the next call, and the others are not', async () => {
    for (const lang of LANGS) serve(lang, [{ id: 'a' }]);
    const creole = replies.get(indexUrl('ht')) as Reply;
    replies.set(indexUrl('ht'), status(404));
    const service = build();
    expect((await service.getWarnings('tc')).unreadLanguages).toEqual(['Haitian Creole']);

    replies.set(indexUrl('ht'), creole);
    const second = await service.getWarnings('tc');
    expect(second).not.toHaveProperty('unreadLanguages');
    expect(headlines(second)).toEqual(['a in en', 'a in ht', 'a in es']);
    expect(requested(indexUrl('ht'))).toBe(2);
    expect(requested(indexUrl('en'))).toBe(1);
    expect(requested(indexUrl('es'))).toBe(1);
  });

  it('logs no text of an error that the service did not write', async () => {
    const service = build();
    await service.getWarnings('tc');
    // A runtime error inside the read of one edition only.
    vi.mocked(logger.info).mockImplementation((_message, meta) => {
      if ((meta as { country?: string } | undefined)?.country === 'tc/ht') throw new TypeError('sentinel text');
    });
    const result = await service.getWarnings('tc');
    expect(result.unreadLanguages).toEqual(['Haitian Creole']);
    expect(unreadWarns()).toEqual([['tc/ht', 'unclassified']]);
    expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('sentinel');
  });
});

describe('an index whose channel names the folder of another edition', () => {
  it.each(LANGS)('is refused for %s when it has no member', async lang => {
    const other = lang === 'en' ? 'ht' : 'en';
    serve(lang, [], folder(other));
    const result = await build().getWarnings('tc');
    expect(result.unreadLanguages).toEqual([NAMES[lang]]);
  });

  it('is refused when its only warning has expired', async () => {
    serve('ht', [{ id: 'old', expires: EXPIRED }], folder('en'));
    const result = await build().getWarnings('tc');
    expect(result.unreadLanguages).toEqual(['Haitian Creole']);
    expect(requested(docUrl('ht', 'old'))).toBe(1);
    expect(unreadWarns()).toEqual([['tc/ht', `${PUBLISHER} alert feed index has an unexpected shape`]]);
  });

  it('still gives a warning in force from its own folder', async () => {
    serve('ht', [{ id: 'live' }], folder('en'));
    const result = await build().getWarnings('tc');
    expect(headlines(result)).toEqual(['live in ht']);
    expect(result).not.toHaveProperty('unreadLanguages');
  });
});

describe('references stay inside one edition', () => {
  it.each(['Cancel', 'Update'])('an English %s of a Creole message retires nothing', async msgType => {
    serve('en', [{ id: 'later', msgType, references: triple('creole') }]);
    serve('ht', [{ id: 'creole' }]);
    const result = await build().getWarnings('tc');
    expect(headlines(result)).toEqual(msgType === 'Cancel' ? ['creole in ht'] : ['later in en', 'creole in ht']);
  });

  it.each(['Cancel', 'Update'])('control: the same %s in the Creole edition retires it', async msgType => {
    serve('ht', [{ id: 'creole' }, { id: 'later', msgType, references: triple('creole') }]);
    const result = await build().getWarnings('tc');
    expect(headlines(result)).toEqual(msgType === 'Cancel' ? [] : ['later in ht']);
  });
});

describe('the joined counts', () => {
  /** Serve `loaded` good documents, the first `badGeometry` with an unreadable area, and some that fail. */
  function serveMix(lang: Lang, loaded: number, badGeometry: number, failures: Array<[Reply, number]>): void {
    const docs: Doc[] = Array.from({ length: loaded }, (_, i) => ({
      id: `ok-${i}`,
      polygon: i < badGeometry ? 'not a ring' : '10,10 10,20 20,20 10,10'
    }));
    const failing = failures.flatMap(([reply, count], kind) =>
      Array.from({ length: count }, (_, i) => ({ id: `bad-${kind}-${i}`, reply }))
    );
    serve(lang, docs);
    replies.set(indexUrl(lang), ok(index(lang, [...docs, ...failing].map(doc => doc.id))));
    for (const doc of failing) replies.set(docUrl(lang, doc.id), doc.reply);
  }

  it('adds the counts of every edition', async () => {
    const unusable = ok('<html>maintenance</html>');
    serveMix('en', 1, 1, [[status(404), 1], [unusable, 3]]);
    serveMix('ht', 2, 2, [[status(404), 2], [noConnection, 1]]);
    serveMix('es', 4, 0, [[unusable, 1], [noConnection, 4]]);
    const result = await build().getWarnings('tc');

    expect(result.warnings).toHaveLength(7);
    expect(result.polygonUnavailableCount).toBe(3);
    expect(result.unavailableCount).toBe(12);
    expect(result.documentOutcomes).toEqual({ loaded: 7, refused: 3, unusable: 4, unreachable: 5, unsettled: 0 });
    expect(result.indexTrimmed).toBe(false);
  });

  it.each(LANGS)('is trimmed when the %s index is trimmed', async lang => {
    serve(lang, Array.from({ length: 201 }, (_, i) => ({ id: `n-${i}` })));
    const result = await build().getWarnings('tc');
    expect(result.warnings).toHaveLength(200);
    expect(result.indexTrimmed).toBe(true);
  });
});

describe('a caller whose tool budget ends first', () => {
  /**
   * Spend 30 s of a 55 s budget, then read. That leaves 25 s, less than the 40 s deadline of a
   * refresh, so an answer at 55 s is the budget's and not the refresh's own.
   */
  function refreshAfter(service: NationalCapService, spentMs: number) {
    const state: { settled: boolean; value?: NationalCapResult; error?: unknown } = { settled: false };
    runWithToolBudget(
      55_000,
      async () => {
        await new Promise<void>(resolve => setTimeout(resolve, spentMs));
        return service.getWarnings('tc');
      },
      { now: () => Date.now() }
    ).then(
      value => Object.assign(state, { settled: true, value }),
      (error: unknown) => Object.assign(state, { settled: true, error })
    );
    return state;
  }

  async function answerAtBudget(): Promise<NationalCapResult> {
    // Built before the fake timers (G133).
    const service = build(MULTI, () => new Date(Date.now()));
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const state = refreshAfter(service, 30_000);
    await vi.advanceTimersByTimeAsync(54_999);
    expect(state.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(state.settled).toBe(true);
    expect(state.error).toBeUndefined();
    return state.value as NationalCapResult;
  }

  it.each(LANGS)('gets the other editions whole and %s named, when that index never answers', async slow => {
    for (const lang of LANGS) serve(lang, [{ id: 'a' }, { id: 'b' }]);
    replies.set(indexUrl(slow), never);
    const result = await answerAtBudget();

    expect(result.unreadLanguages).toEqual([NAMES[slow]]);
    expect(headlines(result)).toEqual(
      LANGS.filter(lang => lang !== slow).flatMap(lang => [`a in ${lang}`, `b in ${lang}`])
    );
    expect(result.unavailableCount).toBe(0);
    expect(unreadWarns()).toEqual([[KEYS[slow], `${PUBLISHER} alert feed request timed out`]]);
  });

  it('gets an edition whose document never answers as read, with that document counted', async () => {
    for (const lang of LANGS) serve(lang, [{ id: 'a' }, { id: 'b' }, { id: 'c' }]);
    replies.set(docUrl('ht', 'b'), never);
    replies.set(docUrl('es', 'a'), never);
    replies.set(docUrl('es', 'b'), never);
    const result = await answerAtBudget();

    expect(result).not.toHaveProperty('unreadLanguages');
    expect(headlines(result)).toEqual(['a in en', 'b in en', 'c in en', 'a in ht', 'c in ht', 'c in es']);
    expect(result.unavailableCount).toBe(3);
    expect(result.documentOutcomes).toEqual({ loaded: 6, refused: 0, unusable: 0, unreachable: 0, unsettled: 3 });
  });

  it('gets the main feed error when its budget is spent at entry, and starts nothing', async () => {
    await expect(runWithToolBudget(0, () => build().getWarnings('tc'))).rejects.toThrow(
      `${PUBLISHER} alert feed request timed out`
    );
    expect(mockGet).not.toHaveBeenCalled();
  });
});

describe('requests', () => {
  it('two overlapping calls request each index and document once', async () => {
    for (const lang of LANGS) serve(lang, [{ id: 'a' }]);
    const service = build();
    const [first, second] = await Promise.all([service.getWarnings('tc'), service.getWarnings('tc')]);
    expect(second).toEqual(first);
    expect(first.warnings).toHaveLength(3);
    expect(mockGet).toHaveBeenCalledTimes(6);
    for (const lang of LANGS) expect(requested(indexUrl(lang))).toBe(1);
  });

  it.each([
    ['no languageFeeds', SINGLE],
    ['an empty languageFeeds', { ...SINGLE, languageFeeds: [] }]
  ])('a feed with %s reads its own index only and gets neither new key', async (_label, feed) => {
    for (const lang of LANGS) serve(lang, [{ id: 'a' }]);
    const result = await build(feed).getWarnings('tc');
    expect(headlines(result)).toEqual(['a in en']);
    expect(result).not.toHaveProperty('unreadLanguages');
    expect(result.warnings[0]).not.toHaveProperty('editionLanguage');
    expect(mockGet.mock.calls.map(call => call[0])).toEqual([indexUrl('en'), docUrl('en', 'a')]);
  });

  it('a feed without languageFeeds rejects with its own error', async () => {
    replies.set(indexUrl('en'), status(404));
    await expect(build(SINGLE).getWarnings('tc')).rejects.toThrow(`${PUBLISHER} alert feed returned status 404`);
    expect(unreadWarns()).toEqual([]);
  });

  it('refuses a country with no feed, and an edition key is not a country', async () => {
    for (const code of ['zz', 'tc/ht']) {
      await expect(build().getWarnings(code)).rejects.toThrow(`No national CAP feed for country code "${code}"`);
    }
    expect(mockGet).not.toHaveBeenCalled();
  });
});
