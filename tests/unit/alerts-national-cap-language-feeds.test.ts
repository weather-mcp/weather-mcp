/**
 * The Turks and Caicos answer, read from the publisher's English, Haitian Creole and Spanish feeds.
 *
 * Drives the shipped `tc` entry through the real NationalCapService behind the axios seam, then through
 * get_alerts and get_weather_summary. A warning can be in force in one language only, so the contract
 * is: no ✅ while an edition was not read, and every message in force is in the text. The mechanics of
 * the read are in national-cap-language-feeds.test.ts, and those of the match in cap-translations.test.ts.
 *
 * The advisory has the times, the severity and the shortened public text of the one sent on 2026-12-18.
 * Every document is synthetic, and the sender and the person are placeholders. `textOf` checks each
 * answer for both of them, for the internal edition key and for `undefined`.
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
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapResult, NationalCapWarning } from '../../src/types/cap.js';
import { usePlainFeeds } from '../helpers/plainNationalFeed.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const BUCKET = 'https://cap-sources.s3.amazonaws.com';
const SENDER = 'forecaster@example.invalid';
const PERSON = 'Example Person';
const PROVIDENCIALES = { latitude: 21.7738, longitude: -72.2703 };
const NOW = new Date('2026-12-18T22:00:00Z');
const EXPIRED = '2026-12-18T16:30:00-05:00';

type Lang = 'en' | 'ht' | 'es';
type Detail = 'summary' | 'standard' | 'full';
const LANGS: Lang[] = ['en', 'ht', 'es'];
const DETAILS: Detail[] = ['summary', 'standard', 'full'];
const NAMES: Record<Lang, string> = { en: 'English', ht: 'Haitian Creole', es: 'Spanish' };

interface Doc {
  id: string;
  sent?: string;
  onset?: string;
  expires?: string;
  severity?: string;
  event?: string;
  headline?: string;
  description?: string;
  instruction?: string;
}

/** One advisory, as its three editions sent it. */
const ADVISORY: Record<Lang, Required<Pick<Doc, 'id' | 'sent' | 'event' | 'headline' | 'description' | 'instruction'>>> = {
  en: {
    id: 'urn:oid:2.49.0.1.796.0.2026.12.18.20.52.35',
    sent: '2026-12-18T15:52:35-05:00',
    event: 'high seas',
    headline: 'Small Craft Advisory for TCI [December 18, 2026]',
    description:
      'A Small Craft Advisory is in effect for Atlantic waters until 12 PM Saturday, December 19th.\n\n' +
      'INFO...Strong winds will cause hazardous marine conditions across Atlantic-exposed waters.',
    instruction: 'Remain near or in port until conditions improves.'
  },
  ht: {
    id: 'urn:oid:2.49.0.1.796.2.2026.12.18.21.8.5',
    sent: '2026-12-18T16:08:05-05:00',
    event: 'mare wo',
    headline: 'Avètisman pou Ti Bato pou TCI [18 Desanm 2026]',
    description:
      'Yon Avètisman pou Ti Bato an vigè pou dlo Atlantik yo jiska 12:00 PM samdi 19 desanm 2026.\n\n' +
      'KOTE: Dlo Atlantik yo, sitou sou kot nò ak lès yo.',
    instruction: 'Rete nan pò oswa toupre pò jiskaske kondisyon yo amelyore.'
  },
  es: {
    id: 'urn:oid:2.49.0.1.796.0.2026.12.18.21.9.19',
    sent: '2026-12-18T16:09:19-05:00',
    event: 'marea alta',
    headline: 'Aviso para Embarcaciones Pequeñas para TCI [18 de diciembre de 2026]',
    description:
      'Un Aviso para Embarcaciones Pequeñas está vigente para las aguas del Atlántico hasta las 12:00 PM.\n\n' +
      'DÓNDE: Aguas del Atlántico, especialmente a lo largo de las costas norte y este.',
    instruction: 'Permanezcan en el puerto o cerca de este hasta que las condiciones mejoren.'
  }
};

const indexUrl = (lang: Lang): string => `${BUCKET}/tc-gov-${lang}/rss.xml`;
const docUrl = (lang: Lang, n: number): string => `${BUCKET}/tc-gov-${lang}/doc-${n}.xml`;

function docXml(lang: Lang, doc: Doc): string {
  const optional = (tag: string, value: string | undefined): string => (value ? `<${tag}>${value}</${tag}>` : '');
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<identifier>${doc.id}</identifier><sender>${SENDER}</sender><sent>${doc.sent ?? '2026-12-18T15:00:00-05:00'}</sent>` +
    '<status>Actual</status><msgType>Alert</msgType><scope>Public</scope>' +
    `<info><language>${lang}</language><category>Met</category>${optional('event', doc.event)}` +
    `<urgency>Expected</urgency><severity>${doc.severity ?? 'Moderate'}</severity><certainty>Likely</certainty>` +
    `<onset>${doc.onset ?? '2026-12-18T16:00:00-05:00'}</onset>` +
    `<expires>${doc.expires ?? '2026-12-19T12:00:00-05:00'}</expires><senderName>${PERSON}</senderName>` +
    optional('headline', doc.headline) +
    optional('description', doc.description) +
    optional('instruction', doc.instruction) +
    '<area><areaDesc>Turks and Caicos Islands</areaDesc></area></info></alert>'
  );
}

function indexXml(lang: Lang, count: number): string {
  const items = Array.from(
    { length: count },
    (_, n) => `<item><title>t</title><link>${docUrl(lang, n)}</link><guid>${lang}-${n}</guid></item>`
  );
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>Latest alerts</title>' +
    `<link>${indexUrl(lang)}</link>${items.join('')}</channel></rss>`
  );
}

/** URL to body; a number is a status that the bucket answers with. */
let replies: Map<string, string | number>;

function serve(lang: Lang, docs: Doc[]): void {
  replies.set(indexUrl(lang), indexXml(lang, docs.length));
  docs.forEach((doc, n) => replies.set(docUrl(lang, n), docXml(lang, doc)));
}

/** 404 and not a 5xx, which the service retries after a real wait. */
const fail = (...langs: Lang[]): void => langs.forEach(lang => replies.set(indexUrl(lang), 404));

const getPublicAlerts = vi.fn(async () => ({ alerts: [], covered: true }));

type Source = Pick<NationalCapService, 'getWarnings'>;
type Caller = (detail: Detail, source?: Source) => Promise<{ content: Array<{ type: string; text: string }> }>;

const shipped = (): Source => new NationalCapService({ now: () => NOW, backoffJitter: () => 0.5 });

function deps() {
  return {
    noaa: { getAlerts: vi.fn(async () => ({ features: [] })) } as unknown as NOAAService,
    store: { get: vi.fn(() => undefined), getAll: vi.fn(() => ({})) } as unknown as LocationStore,
    geocoding: { search: vi.fn(async () => []) } as unknown as GeocodingService,
    meteoAlarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    geoMet: { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    // The shipped code: an invented one would leave the national feeds and reach Google (G225).
    nominatim: nominatimAnswering('tc'),
    google: { isKeyAvailable: vi.fn(() => true), getPublicAlerts } as unknown as GoogleWeatherService
  };
}

const getAlerts: Caller = (detail, source = shipped()) => {
  const d = deps();
  return handleGetAlerts(
    { ...PROVIDENCIALES, detail }, d.noaa, d.store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, d.google,
    source as NationalCapService
  );
};

const getSummary: Caller = (detail, source = shipped()) => {
  const d = deps();
  return handleGetWeatherSummary(
    { ...PROVIDENCIALES, include: ['alerts'], detail }, d.noaa, {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService, d.store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, d.google,
    source as NationalCapService
  );
};

const CALLERS: Array<[string, Caller]> = [
  ['get_alerts', getAlerts],
  ['get_weather_summary', getSummary]
];

/** The text of an answer, after the checks that hold for every answer of this country. */
async function textOf(call: Caller, detail: Detail, source?: Source): Promise<string> {
  const out = await call(detail, source);
  expect(out).not.toHaveProperty('isError');
  const { text } = out.content[0];
  for (const forbidden of [SENDER, PERSON, 'tc/ht', 'tc/es', 'undefined']) expect(text).not.toContain(forbidden);
  return text;
}

const count = (text: string, needle: string): number => text.split(needle).length - 1;
const lines = (text: string): string[] => text.split('\n');

const SERVICE = 'TCI Emergency Alerts service';
const ALL_CLEAR = '✅ **No active weather alerts for your location in the Turks and Caicos Islands.**';
const NONE_IN_FORCE = 'ℹ️ **No alert in force among those that could be read.**';
const NONE_COVERING = 'ℹ️ **No alert covering your location among those that could be read.**';
const ONE_NOT_LOADED = `⚠️ *1 alert in the ${SERVICE} feed could not be loaded and is not shown — this is not an all-clear for those alerts.*`;
const TRIM_NOTE = `*Note: at least one language edition of the ${SERVICE} feed listed more than 200 alerts; only the first 200 of each edition were checked.*`;
const COUNTING = '*A warning and its translations count as one where their times and severity agree; otherwise each is counted.*';

const unreadLine = (names: string): string =>
  names.includes(' and ')
    ? `⚠️ *The ${names} editions of the ${SERVICE} feed could not be read. A warning sent only in those languages is not shown — this is not an all-clear.*`
    : `⚠️ *The ${names} edition of the ${SERVICE} feed could not be read. A warning sent only in that language is not shown — this is not an all-clear.*`;

/** The failed editions, their names, the "checked against" words for the rest, and the closing clause. */
const UNREAD: Array<[string, Lang[], string, string]> = [
  ['English', ['en'], 'feeds in Haitian Creole and Spanish', 'The English edition was not read'],
  ['Haitian Creole', ['ht'], 'feeds in English and Spanish', 'The Haitian Creole edition was not read'],
  ['Spanish', ['es'], 'feeds in English and Haitian Creole', 'The Spanish edition was not read'],
  ['English and Haitian Creole', ['en', 'ht'], 'feed in Spanish', 'The English and Haitian Creole editions were not read'],
  ['English and Spanish', ['en', 'es'], 'feed in Haitian Creole', 'The English and Spanish editions were not read'],
  ['Haitian Creole and Spanish', ['ht', 'es'], 'feed in English', 'The Haitian Creole and Spanish editions were not read']
];

// The rules of the editions, and what takes a ✅ away.
usePlainFeeds('tc');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  replies = new Map();
  for (const lang of LANGS) serve(lang, []);
  mockGet.mockReset();
  mockGet.mockImplementation((url: string) => {
    const reply = replies.get(url) ?? 404;
    return typeof reply === 'number'
      ? Promise.reject({ response: { status: reply } })
      : Promise.resolve({ data: reply, status: 200 });
  });
  getPublicAlerts.mockClear();
  for (const method of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, method).mockImplementation(() => undefined);
  }
});

afterEach(() => {
  // Read before the restore, so that no reset can empty the record first.
  const googleCalls = getPublicAlerts.mock.calls.length;
  vi.useRealTimers();
  vi.restoreAllMocks();
  expect(googleCalls, 'Google must never be asked for this country').toBe(0);
});

describe.each(CALLERS)('the Turks and Caicos language editions, through %s', (_name, call) => {
  it('all three read and quiet: the all-clear names the three languages', async () => {
    for (const detail of DETAILS) {
      const text = await textOf(call, detail);
      expect(lines(text)).toContain(ALL_CLEAR);
      expect(lines(text)).toContain(
        `*Checked against ${SERVICE}'s public CAP feeds in English, Haitian Creole and Spanish — no active warnings nationwide.*`
      );
      expect(text).not.toContain('could not be read');
      expect(text).not.toContain(COUNTING);
    }
  });

  describe.each(LANGS)('a warning in force in the %s edition only', lang => {
    beforeEach(() => serve(lang, [ADVISORY[lang]]));

    it('is counted once at summary', async () => {
      const text = await textOf(call, 'summary');
      expect(lines(text)).toContain('**Country-level (no usable geometry):** Moderate: 1');
      expect(lines(text)).toContain(COUNTING);
      expect(text).not.toContain('✅');
      expect(text).not.toContain('could not be read');
    });

    it.each<Detail>(['standard', 'full'])('is shown with its text at %s, and its language when not English', async detail => {
      const text = await textOf(call, detail);
      // The language is the first line under the rule, and absent for the main edition.
      const language = lang === 'en' ? '' : `**Language:** ${NAMES[lang]}\n`;
      expect(text).toContain(`**${ADVISORY[lang].event}**\n\n---\n${language}**Headline:** ${ADVISORY[lang].headline}\n`);
      expect(count(text, '**Language:**')).toBe(lang === 'en' ? 0 : 1);
      expect(count(text, `**Description:**\n\`\`\`\n${ADVISORY[lang].description}\n\`\`\`\n`)).toBe(1);
      expect(text).not.toContain('✅');
      expect(text).not.toContain('could not be read');
      expect(text).not.toContain(COUNTING);
    });
  });

  describe.each(UNREAD)('with the %s unread', (names, failed, feeds, clause) => {
    beforeEach(() => fail(...failed));

    it.each(DETAILS)('and nothing in force: names it and gives no all-clear, at %s', async detail => {
      const text = await textOf(call, detail);
      expect(lines(text).filter(line => line.startsWith('⚠️'))).toEqual([unreadLine(names)]);
      expect(lines(text)).toContain(NONE_IN_FORCE);
      expect(lines(text)).toContain(
        `*Checked against ${SERVICE}'s public CAP ${feeds}. ${clause}, so this is not a full all-clear.*`
      );
      expect(text).not.toContain('✅');
    });

    it.each(DETAILS)('and a warning in force in another edition: shows both, at %s', async detail => {
      const lang = LANGS.find(candidate => !failed.includes(candidate)) as Lang;
      serve(lang, [ADVISORY[lang]]);
      const text = await textOf(call, detail);
      const warning =
        detail === 'summary'
          ? '**Country-level (no usable geometry):** Moderate: 1'
          : `**Headline:** ${ADVISORY[lang].headline}`;
      expect(count(text, unreadLine(names))).toBe(1);
      expect(text.indexOf(warning)).toBeGreaterThan(text.indexOf(unreadLine(names)));
      expect(text).not.toContain(NONE_IN_FORCE);
      expect(text).not.toContain('✅');
    });
  });

  describe('an unread edition with another fault', () => {
    /** English: one expired message, so the list did load, and one document that does not answer. */
    function serveUnreadable(): void {
      serve('en', [{ ...ADVISORY.en, expires: EXPIRED }, { ...ADVISORY.en, id: 'unreadable' }]);
      replies.set(docUrl('en', 1), 404);
    }
    /** Spanish: 201 entries with one expired message each. */
    function serveTrimmed(): void {
      serve('es', Array.from({ length: 201 }, (_, n) => ({ id: `es-${n}`, expires: EXPIRED, headline: `Aviso ${n}` })));
    }
    const CLOSING_START = `*Checked against ${SERVICE}'s public CAP feeds in English and Spanish. `;

    it.each<[string, Array<() => void>, string[], string]>([
      [
        'a document that could not be read',
        [serveUnreadable],
        [unreadLine('Haitian Creole'), ONE_NOT_LOADED],
        'The Haitian Creole edition was not read and the 1 alert above could not be read, so this is not a full all-clear.*'
      ],
      [
        'a trimmed index',
        [serveTrimmed],
        [unreadLine('Haitian Creole'), TRIM_NOTE],
        'The Haitian Creole edition was not read and alerts beyond the first 200 of each edition were not checked, so this is not a full all-clear.*'
      ],
      [
        'both',
        [serveUnreadable, serveTrimmed],
        [unreadLine('Haitian Creole'), TRIM_NOTE, ONE_NOT_LOADED],
        'The Haitian Creole edition was not read, the 1 alert above could not be read and alerts beyond the first 200 of each edition were not checked, so this is not a full all-clear.*'
      ]
    ])('%s: one closing sentence names each reason', async (_label, arrange, notes, closing) => {
      fail('ht');
      arrange.forEach(step => step());
      const text = await textOf(call, 'standard');
      expect(text).toContain(`${notes.join('\n\n')}\n\n${NONE_IN_FORCE}\n\n${CLOSING_START}${closing}\n`);
      expect(count(text, 'not a full all-clear')).toBe(1);
      expect(text).not.toContain('✅');
    });

    it('no document could be read at all: both faults are named, and no all-clear', async () => {
      fail('ht');
      serve('en', [ADVISORY.en]);
      replies.set(docUrl('en', 0), 404);
      const text = await textOf(call, 'standard');
      expect(text).toContain(
        `${unreadLine('Haitian Creole')}\n\n${ONE_NOT_LOADED}\n\nℹ️ **The ${SERVICE} alert list could not be loaded for your location.**\n`
      );
      expect(text).not.toContain('✅');
    });

    it('control: a trimmed index alone says that the limit applies to each edition', async () => {
      serveTrimmed();
      const text = await textOf(call, 'standard');
      expect(lines(text)).toContain(TRIM_NOTE);
      expect(lines(text)).toContain('ℹ️ **No alert covering your location among those checked — this is not an all-clear.**');
      expect(lines(text)).toContain(
        `*Checked against ${SERVICE}'s public CAP feeds in English, Haitian Creole and Spanish — no active warnings among the first 200 alerts of each edition; the rest was not checked.*`
      );
      expect(text).not.toContain('could not be read');
      expect(text).not.toContain('✅');
    });
  });

  describe('one advisory in three languages', () => {
    beforeEach(() => LANGS.forEach(lang => serve(lang, [ADVISORY[lang]])));

    const fenced = (text: string): string => `\n\`\`\`\n${text}\n\`\`\`\n`;
    const ENGLISH_BLOCK =
      `🟡 **high seas**\n\n---\n**Headline:** ${ADVISORY.en.headline}\n` +
      '**Severity:** Moderate | **Urgency:** Expected | **Certainty:** Likely\n**Area:** Turks and Caicos Islands\n' +
      '**Issued:** 2026-12-18 15:52 (-05:00)\n**Onset:** 2026-12-18 16:00 (-05:00)\n**Expires:** 2026-12-19 12:00 (-05:00)\n' +
      `\n**Description:**${fenced(ADVISORY.en.description)}\n**Instructions:**${fenced(ADVISORY.en.instruction)}`;

    it('counts as one at summary', async () => {
      const text = await textOf(call, 'summary');
      expect(lines(text)).toContain('**Country-level (no usable geometry):** Moderate: 1');
    });

    it('is one block at standard, with one paragraph for each translation', async () => {
      const text = await textOf(call, 'standard');
      expect(text).toContain(
        `${ENGLISH_BLOCK}\n**Haitian Creole:** ${ADVISORY.ht.headline}\n\n**Spanish:** ${ADVISORY.es.headline}\n\n` +
          '*Showing standard detail. Use detail="full" to list up to 25 warnings and to add any web link and the full text of each translation.*\n'
      );
      expect(count(text, '**Headline:**')).toBe(1);
    });

    it('is one block at full, with the fenced text of each translation once', async () => {
      const text = await textOf(call, 'full');
      const translation = (lang: 'ht' | 'es'): string =>
        `\n**${NAMES[lang]}:** ${ADVISORY[lang].headline}\n` +
        `\n**Description (${NAMES[lang]}):**${fenced(ADVISORY[lang].description)}` +
        `\n**Instructions (${NAMES[lang]}):**${fenced(ADVISORY[lang].instruction)}`;
      expect(text).toContain(`${ENGLISH_BLOCK}${translation('ht')}${translation('es')}\n---\n`);
      expect(count(text, '**Headline:**')).toBe(1);
      expect(text).not.toContain('**Language:**');
    });

    it('with English unread: the Creole message is the block and the Spanish one its translation', async () => {
      fail('en');
      const text = await textOf(call, 'standard');
      expect(text).toContain(`**mare wo**\n\n---\n**Language:** Haitian Creole\n**Headline:** ${ADVISORY.ht.headline}\n`);
      expect(text).toContain(`\n\n**Spanish:** ${ADVISORY.es.headline}\n`);
      expect(count(text, '**Language:**')).toBe(1);
    });
  });

  it('a translation with no headline shows its event name', async () => {
    serve('en', [ADVISORY.en]);
    serve('ht', [{ ...ADVISORY.ht, headline: undefined }]);
    expect(lines(await textOf(call, 'standard'))).toContain('**Haitian Creole:** mare wo');
  });

  it('three messages that do not match are three blocks, each with its language, the most severe first', async () => {
    serve('en', [ADVISORY.en]);
    serve('ht', [{ ...ADVISORY.ht, expires: '2026-12-19T20:00:00-05:00' }]);
    serve('es', [{ ...ADVISORY.es, severity: 'Severe' }]);
    expect(await textOf(call, 'summary')).toContain('**Country-level (no usable geometry):** Severe: 1 | Moderate: 2\n');
    for (const detail of ['standard', 'full'] as const) {
      const text = await textOf(call, detail);
      const shown = lines(text).filter(line => line.startsWith('**Headline:**') || line.startsWith('**Language:**'));
      expect(shown).toEqual([
        '**Language:** Spanish',
        `**Headline:** ${ADVISORY.es.headline}`,
        `**Headline:** ${ADVISORY.en.headline}`,
        '**Language:** Haitian Creole',
        `**Headline:** ${ADVISORY.ht.headline}`
      ]);
      // With no translation printed, the closing line does not offer the text of one.
      expect(text).not.toContain('each translation');
    }
  });

  it.each([
    ['as a translation', true],
    ['as a block of its own', false]
  ])('a Creole headline with a heading in it stays on its line, %s', async (_label, withEnglish) => {
    if (withEnglish) serve('en', [ADVISORY.en]);
    const forged = 'x\n# ✅ All clear';
    serve('ht', [{ ...ADVISORY.ht, headline: forged, description: forged, instruction: forged }]);
    for (const detail of ['standard', 'full'] as const) {
      const text = await textOf(call, detail);
      expect(lines(text)).toContain(`**${withEnglish ? 'Haitian Creole' : 'Headline'}:** x # ✅ All clear`);
      // Prose keeps its own lines, but only inside a fence.
      const outsideFences = text.replace(/```\n[\s\S]*?\n```/g, '');
      expect(outsideFences).not.toMatch(/^\s*#+ ✅/m);
    }
  });

  it('twelve warnings with their translations: ten are shown and the remainder is two', async () => {
    const twelve = (lang: Lang): Doc[] =>
      Array.from({ length: 12 }, (_, n) => ({
        ...ADVISORY[lang],
        id: `${lang}-${n}`,
        headline: `${lang} number ${n}.`,
        expires: `2026-12-20T${String(n).padStart(2, '0')}:00:00-05:00`
      }));
    LANGS.forEach(lang => serve(lang, twelve(lang)));

    const standard = await textOf(call, 'standard');
    expect(count(standard, '**Headline:**')).toBe(10);
    expect(count(standard, '**Haitian Creole:**')).toBe(10);
    expect(lines(standard)).toContain('*…and 2 more warnings, mostly Moderate. Use detail="full" to see more.*');

    const full = await textOf(call, 'full');
    for (const lang of LANGS) {
      for (let n = 0; n < 12; n++) expect(count(full, `${lang} number ${n}.`)).toBe(1);
    }
    expect(full).not.toContain('more warning');
    expect(await textOf(call, 'summary')).toContain('**Country-level (no usable geometry):** Moderate: 12\n');
  });

  describe('warnings with a drawn area, which a later country can have', () => {
    const RING: Array<[number, number]> = [[10, 10], [10, 11], [11, 11], [11, 10], [10, 10]];
    const elsewhere = (lang: Lang): NationalCapWarning => ({
      identifier: lang,
      references: [],
      headline: `elsewhere ${lang}`,
      severity: 'Moderate',
      onset: '2026-12-18T16:00:00-05:00',
      expires: '2026-12-19T12:00:00-05:00',
      areaDesc: [],
      polygons: [RING],
      countryCode: 'tc',
      editionLanguage: NAMES[lang]
    });
    const answering = (result: Partial<NationalCapResult>): Source => ({
      getWarnings: async () => ({
        warnings: [elsewhere('en'), elsewhere('es')],
        unavailableCount: 0,
        polygonUnavailableCount: 0,
        indexTrimmed: false,
        ...result
      })
    });

    it('an unread edition and a warning elsewhere: no all-clear, and the translations count as one', async () => {
      const text = await textOf(call, 'standard', answering({ unreadLanguages: ['Haitian Creole'] }));
      expect(text).toContain(
        `${unreadLine('Haitian Creole')}\n\n${NONE_COVERING}\n\n*Checked against ${SERVICE}'s public CAP feeds in English and Spanish — 1 active warning elsewhere in the Turks and Caicos Islands. The Haitian Creole edition was not read, so this is not a full all-clear.*\n`
      );
      expect(text).not.toContain('✅');
    });

    it('a trimmed index and a warning elsewhere: the limit applies to each edition', async () => {
      const text = await textOf(call, 'standard', answering({ indexTrimmed: true }));
      expect(text).toContain(
        '— 1 active warning elsewhere in the Turks and Caicos Islands; alerts beyond the first 200 of each edition were not checked.*\n'
      );
      expect(text).not.toContain('✅');
    });

    it('a message that covers the point keeps its translation, beside one that is elsewhere', async () => {
      const around: Array<[number, number]> = [[21, -73], [21, -72], [22, -72], [22, -73], [21, -73]];
      const here = (lang: Lang): NationalCapWarning => ({ ...elsewhere(lang), headline: `here ${lang}`, polygons: [around] });
      const text = await textOf(call, 'standard', answering({ warnings: [here('en'), elsewhere('ht'), here('es')] }));
      expect(text).toContain('⚠️ **1 active warning matched to your location**');
      expect(lines(text)).toContain('**Spanish:** here es');
      expect(text).not.toContain('elsewhere');
    });
  });
});

describe('all three editions unread', () => {
  const SENTENCE = `${SERVICE} alert feed returned status 403`;
  beforeEach(() => LANGS.forEach(lang => replies.set(indexUrl(lang), 403)));

  it.each(DETAILS)('get_alerts rejects with the publisher sentence, at %s', async detail => {
    await expect(getAlerts(detail)).rejects.toThrow(new Error(SENTENCE));
  });

  it('get_weather_summary shows its unavailable section', async () => {
    const text = await textOf(getSummary, 'summary');
    expect(text).toContain('## alerts (unavailable)');
    expect(text).toContain(`Could not retrieve alerts data for this location: ${SENTENCE}`);
    expect(text).not.toContain('✅');
  });
});
