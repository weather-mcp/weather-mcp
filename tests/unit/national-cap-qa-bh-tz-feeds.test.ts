/**
 * The Qatar, Bahrain and Tanzania national CAP feeds, the shipped map entries, driven through the real
 * NationalCapService behind the axios seam, then through get_alerts and get_weather_summary. Each
 * publisher sends English and one other language through a feed of its own, and neither is complete, so
 * the contract is: no ✅ while a feed was not read, and every message in force is in the text.
 *
 * The documents carry the times, severity and public text of real ones. The sender, the contact and
 * Bahrain's English `senderName` are placeholders, because the live ones are accounts in address form.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { inspect } from 'node:util';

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

import { NationalCapService, NATIONAL_CAP_FEEDS, isNationalCapCountry } from '../../src/services/nationalCap.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { groupCapTranslations } from '../../src/utils/capTranslations.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const BUCKET = 'https://cap-sources.s3.amazonaws.com';
const SENDER = 'forecaster@example.invalid';
const CONTACT = 'placeholder contact';

type Code = 'qa' | 'bh' | 'tz';
type Detail = 'summary' | 'standard' | 'full';
type Edition = 'main' | 'other';
const DETAILS: Detail[] = ['summary', 'standard', 'full'];

interface Doc {
  id: string;
  sent: string;
  onset: string;
  expires: string;
  event: string;
  headline: string;
  description: string;
  severity?: string;
  senderName?: string;
  areaDesc?: string;
  /** The document's own language tag, when it is not its folder's. */
  language?: string;
  status?: string;
  msgType?: string;
  references?: string;
}

interface Country {
  code: Code;
  name: string;
  publisher: string;
  folder: Record<Edition, string>;
  /** Name and code of the second language. */
  other: { name: string; code: string };
  point: { latitude: number; longitude: number };
  now: Date;
  /** One real warning in each language, both in force at `now`. */
  doc: Record<Edition, Doc>;
}

const QA: Country = {
  code: 'qa',
  name: 'Qatar',
  publisher: 'Qatar Civil Aviation Authority',
  folder: { main: 'qa-caa-en', other: 'qa-caa-ar' },
  other: { name: 'Arabic', code: 'ar' },
  point: { latitude: 25.2854, longitude: 51.531 },
  now: new Date('2026-12-18T09:00:00Z'),
  // One warning, typed twice: the two start and end 4 min 21 s apart. `sent` is at +04:00.
  doc: {
    main: {
      id: 'urn:oid:2.49.0.1.634.0.2026.12.17.11.23.32',
      sent: '2026-12-17T15:23:32+04:00',
      onset: '2026-12-17T21:22:48+03:00',
      expires: '2026-12-20T15:22:48+03:00',
      event: 'strong wind',
      headline: 'North-westerly winds to be fresh to strong',
      description:
        'North-westerly winds ranging from fresh to strong speed . A marine warning is also in effect  , as wave heights are expected to range between 7 to 13 feet.',
      senderName: 'QMD',
      areaDesc: 'Qatar'
    },
    other: {
      id: 'urn:oid:2.49.0.1.634.0.2026.12.17.11.21.21',
      sent: '2026-12-17T15:21:21+04:00',
      onset: '2026-12-17T21:18:27+03:00',
      expires: '2026-12-20T15:18:27+03:00',
      event: 'رياح قوية',
      headline: 'رياح شمالية غربية من نشطة إلى قوية السرعة',
      description: 'رياح شمالية غربية من نشطة إلى قوية السرعة تتسبب في إثارة الغبار وتدني في مدى الرؤية الأفقية على بعض المناطق',
      senderName: 'QMD',
      areaDesc: 'دولة قطر'
    }
  }
};

const BH: Country = {
  code: 'bh',
  name: 'Bahrain',
  publisher: 'Bahrain Meteorological Directorate',
  folder: { main: 'bh-meteo-en', other: 'bh-meteo-ar' },
  other: { name: 'Arabic', code: 'ar' },
  point: { latitude: 26.2285, longitude: 50.586 },
  now: new Date('2026-12-21T09:00:00Z'),
  doc: {
    main: {
      id: 'urn:oid:2.49.0.1.48.0.2026.12.21.6.58.19',
      sent: '2026-12-21T09:58:19+03:00',
      onset: '2026-12-21T10:00:00+03:00',
      expires: '2026-12-21T15:00:00+03:00',
      event: 'Strong winds and high seas',
      headline: 'Strong winds and high seas',
      description: "Strong NW'ly winds reaching 25kt at times and seas rising up to 6ft offshore.",
      senderName: SENDER,
      areaDesc: 'The Kingdom of Bahrain and Nearby Areas'
    },
    other: {
      id: 'urn:oid:2.49.0.1.48.0.2026.12.21.6.57.2',
      sent: '2026-12-21T09:57:02+03:00',
      onset: '2026-12-21T10:00:00+03:00',
      expires: '2026-12-21T15:00:00+03:00',
      event: 'رياح قوية السرعة وأمواج عالية',
      headline: 'رياح قوية السرعة وأمواج عالية',
      description: 'رياح شمالية غربية قوية السرعة تصل إلى 25 عقدة أحياناً، ويصل ارتفاع الموج إلى 6 أقدام في عرض البحر.',
      senderName: 'إدارة الارصاد الجوية بمملكة البحرين',
      areaDesc: 'مملكة البحرين والمناطق المحيطة بها'
    }
  }
};

const TZ: Country = {
  code: 'tz',
  name: 'Tanzania',
  publisher: 'Tanzania Meteorological Authority',
  folder: { main: 'tz-tma-en', other: 'tz-tma-sw' },
  other: { name: 'Swahili', code: 'sw' },
  point: { latitude: -6.7924, longitude: 39.2083 },
  now: new Date('2026-09-08T13:00:00Z'),
  // Equal times and severity, two lakes: Rukwa in English, Victoria in Swahili.
  doc: {
    main: {
      id: 'urn:oid:2.49.0.1.834.0.2026.9.8.12.49.37',
      sent: '2026-09-08T15:49:37+03:00',
      onset: '2026-09-08T21:00:00+03:00',
      expires: '2026-09-09T20:59:00+03:00',
      event: 'STRONG WINDS AND LARGE WAVES',
      headline: 'ADVISORY: STRONG WINDS AND LARGE WAVES',
      description:
        'ADVISORY of strong winds reaching 40km/hr and large waves reaching 2m is issued for some areas along the lake Rukwa (Katavi, Rukwa Songwe).',
      senderName: 'Tanzania Meteorological Authority',
      areaDesc: 'areas along the lake Rukwa (Katavi, Rukwa Songwe).'
    },
    other: {
      id: 'urn:oid:2.49.0.1.834.0.2026.9.8.12.37.23',
      sent: '2026-09-08T15:37:23+03:00',
      onset: '2026-09-08T21:00:00+03:00',
      expires: '2026-09-09T20:59:00+03:00',
      event: 'UPEPO MKALI NA MAWIMBI MAKUBWA',
      headline: 'ANGALIZO: UPEPO MKALI NA MAWIMBI MAKUBWA',
      description:
        'ANGALIZO la upepo mkali unaofikia kilomita 40 kwa saa limetolewa kwa baadhi ya maeneo ya ukanda wa ziwa Viktoria (mikoa ya Kagera, Geita, Mwanza, Mara na Simiyu).',
      senderName: 'Mamlaka ya Hali ya Hewa Tanzania',
      areaDesc: 'baadhi ya maeneo ya ukanda wa ziwa Viktoria (mikoa ya Kagera, Geita, Mwanza, Mara na Simiyu).'
    }
  }
};

/** The second Tanzanian pair: heavy rain on one day, west in English and north in Swahili. */
const TZ_RAIN: Country = {
  ...TZ,
  now: new Date('2026-11-12T14:00:00Z'),
  doc: {
    main: {
      ...TZ.doc.main,
      id: 'urn:oid:2.49.0.1.834.0.2026.11.12.13.56.10',
      sent: '2026-11-12T16:56:10+03:00',
      msgType: 'Update',
      onset: '2026-11-13T21:00:00+03:00',
      expires: '2026-11-14T20:59:00+03:00',
      event: 'HEAVY RAIN',
      headline: 'ADVISORY: HEAVY RAIN',
      description: 'ADVISORY  of heavy rain is issued over few areas of Kagera, Geita, Mwanza, Shinyanga, Simiyu, Mara, Rukwa, Kigoma, Tabora and Katavi regions.',
      areaDesc: 'areas of Kagera, Geita, Mwanza, Shinyanga, Simiyu, Mara, Rukwa, Kigoma, Tabora and Katavi regions.'
    },
    other: {
      ...TZ.doc.other,
      id: 'urn:oid:2.49.0.1.834.0.2026.11.11.16.1.41',
      sent: '2026-11-11T19:01:41+03:00',
      onset: '2026-11-13T21:00:00+03:00',
      expires: '2026-11-14T20:59:00+03:00',
      event: 'MVUA KUBWA',
      headline: 'ANGALIZO: MVUA KUBWA',
      description: 'ANGALIZO la mvua kubwa limetolewa kwa maeneo machache ya mikoa ya Arusha, Manyar na Singida.',
      areaDesc: 'ANGALIZO la mvua kubwa limetolewa kwa maeneo machache ya mikoa ya Arusha, Manyara na Singida.'
    }
  }
};

const COUNTRIES: Array<[string, Country]> = [['qa', QA], ['bh', BH], ['tz', TZ]];
const EDITIONS: Edition[] = ['main', 'other'];
/** The six feeds. */
const FEEDS: Array<[string, Country, Edition]> = COUNTRIES.flatMap(([code, country]) =>
  EDITIONS.map((edition): [string, Country, Edition] => [`${code} ${edition}`, country, edition])
);
const otherOf = (edition: Edition): Edition => (edition === 'main' ? 'other' : 'main');
const languageOf = (c: Country, edition: Edition): string => (edition === 'main' ? 'English' : c.other.name);

const indexUrl = (c: Country, edition: Edition): string => `${BUCKET}/${c.folder[edition]}/rss.xml`;
const docUrl = (c: Country, edition: Edition, n: number): string => `${BUCKET}/${c.folder[edition]}/doc-${n}.xml`;
/** The full `sender,identifier,sent` triple that a reference needs. */
const tripleOf = (d: Doc): string => `${SENDER},${d.id},${d.sent}`;

function docXml(language: string, d: Doc): string {
  const tag = (name: string, value: string | undefined): string => (value ? `<cap:${name}>${value}</cap:${name}>` : '');
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">' +
    tag('identifier', d.id) + tag('sender', SENDER) + tag('sent', d.sent) + tag('status', d.status ?? 'Actual') +
    tag('msgType', d.msgType ?? 'Alert') + tag('scope', 'Public') + tag('references', d.references) +
    `<cap:info>${tag('language', d.language ?? language)}${tag('category', 'Met')}${tag('event', d.event)}` +
    tag('urgency', 'Expected') + tag('severity', d.severity ?? 'Moderate') + tag('certainty', 'Likely') +
    tag('onset', d.onset) + tag('expires', d.expires) + tag('senderName', d.senderName) + tag('headline', d.headline) +
    tag('description', d.description) + tag('contact', CONTACT) +
    `<cap:area>${tag('areaDesc', d.areaDesc)}</cap:area></cap:info></cap:alert>`
  );
}

function indexXml(link: string, links: string[]): string {
  const items = links.map((url, n) => `<item><title>t</title><link>${url}</link><author>${SENDER}</author><guid>${link}-${n}</guid></item>`);
  // Every live channel says "en", the Arabic and Swahili ones included.
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>Latest alerts</title>' +
    `<link>${link}</link><language>en</language>${items.join('')}</channel></rss>`
  );
}

/** URL to body; a number is a status that the bucket answers with. No route is a 404. */
let replies: Map<string, string | number>;

function serve(c: Country, edition: Edition, docs: Doc[]): void {
  replies.set(indexUrl(c, edition), indexXml(indexUrl(c, edition), docs.map((_, n) => docUrl(c, edition, n))));
  docs.forEach((d, n) => replies.set(docUrl(c, edition, n), docXml(edition === 'main' ? 'en' : c.other.code, d)));
}

/** Both feeds quiet, with the clock inside the country's own warnings. */
function start(c: Country): void {
  vi.setSystemTime(c.now);
  for (const edition of EDITIONS) serve(c, edition, []);
}

const getPublicAlerts = vi.fn(async () => ({ alerts: [], covered: true }));
type Caller = (c: Country, detail: Detail) => Promise<{ content: Array<{ type: string; text: string }> }>;

function deps(c: Country) {
  return {
    noaa: { getAlerts: vi.fn(async () => ({ features: [] })) } as unknown as NOAAService,
    store: { get: vi.fn(() => undefined), getAll: vi.fn(() => ({})) } as unknown as LocationStore,
    geocoding: { search: vi.fn(async () => []) } as unknown as GeocodingService,
    meteoAlarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    geoMet: { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    // The shipped code: an invented one would leave the national feeds and reach Google (G225).
    nominatim: nominatimAnswering(c.code),
    google: { isKeyAvailable: vi.fn(() => true), getPublicAlerts } as unknown as GoogleWeatherService,
    cap: new NationalCapService({ now: () => new Date(), backoffJitter: () => 0.5 })
  };
}

const getAlerts: Caller = (c, detail) => {
  const d = deps(c);
  return handleGetAlerts(
    { ...c.point, detail }, d.noaa, d.store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, d.google, d.cap
  );
};

const getSummary: Caller = (c, detail) => {
  const d = deps(c);
  return handleGetWeatherSummary(
    { ...c.point, include: ['alerts'], detail }, d.noaa, {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService, d.store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, d.google, d.cap
  );
};

const CALLERS: Array<[string, Caller]> = [['get_alerts', getAlerts], ['get_weather_summary', getSummary]];

/** The text of an answer, after the checks that hold for every answer. */
async function textOf(call: Caller, c: Country, detail: Detail): Promise<string> {
  const out = await call(c, detail);
  expect(out).not.toHaveProperty('isError');
  const { text } = out.content[0];
  for (const forbidden of [SENDER, CONTACT, `${c.code}/${c.other.code}`, 'undefined']) expect(text).not.toContain(forbidden);
  return text;
}

const count = (text: string, needle: string): number => text.split(needle).length - 1;
const lines = (text: string): string[] => text.split('\n');
const fenced = (d: Doc): string => `\n**Description:**\n\`\`\`\n${d.description}\n\`\`\`\n`;
const counted = (n: number): string => `**Country-level (no usable geometry):** Moderate: ${n}`;
const requested = (): string[] => mockGet.mock.calls.map(call => call[0] as string);

const JOINED_NOTE = '*A warning and its translations count as one where their times and severity agree; otherwise each is counted.*';
const SEPARATE_NOTE = "*Each language's message is counted on its own, so one warning can be counted more than once.*";
/** Why no answer of a feed is an all-clear. */
const WITHHELD: Record<string, string> = {
  tz: 'Press reports name advisories of heavy rain for late December 2026 that were not in this feed, so a warning can be missing here (its own page: https://www.meteo.go.tz/pages/severe-weather-alerts).',
  qa: "Press headlines of March, May and July 2026 name warnings of strong wind and high seas that were not in this feed, so a warning can be missing here (the department's own site: https://www.qweather.gov.qa).",
  bh: 'The Bahrain Meteorological Directorate has sent messages with the text of a usual warning through this feed marked as tests, so a warning can be missing here (its own site: https://www.bahrainweather.gov.bh/).'
};
const withheldFields = (code: string): object =>
  WITHHELD[code] === undefined ? {} : { withholdAllClear: WITHHELD[code], scopeEmptyAnswerToFeed: true };
/** The two lines of a quiet answer: the all-clear, but for a feed in `WITHHELD`. */
const quietHeadline = (c: Country): string =>
  WITHHELD[c.code] === undefined
    ? `✅ **No active weather alerts for your location in ${c.name}.**`
    : `ℹ️ **No active warning found in ${c.publisher}'s feed. This is not an all-clear.**`;
const checkedBoth = (c: Country): string =>
  `*Checked against ${c.publisher}'s public CAP feeds in English and ${c.other.name}` +
  (WITHHELD[c.code] === undefined ? ' — no active warnings nationwide.*' : `. ${WITHHELD[c.code]}*`);
const unread = (c: Country, edition: Edition): string =>
  `⚠️ *The ${languageOf(c, edition)} edition of the ${c.publisher} feed could not be read. A warning sent only in that language is not shown — this is not an all-clear.*`;
const oneNotLoaded = (c: Country): string =>
  `⚠️ *1 alert in the ${c.publisher} feed could not be loaded and is not shown — this is not an all-clear for those alerts.*`;

const logged: unknown[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  replies = new Map();
  logged.length = 0;
  mockGet.mockReset();
  mockGet.mockImplementation((url: string) => {
    const reply = replies.get(url) ?? 404;
    return typeof reply === 'number'
      ? Promise.reject({ response: { status: reply } })
      : Promise.resolve({ data: reply, status: 200 });
  });
  getPublicAlerts.mockClear();
  for (const method of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, method).mockImplementation((...args: unknown[]) => void logged.push(args));
  }
});

afterEach(() => {
  // Read before the restore, so that no reset can empty the record first.
  const googleCalls = getPublicAlerts.mock.calls.length;
  vi.useRealTimers();
  vi.restoreAllMocks();
  expect(googleCalls, 'Google must never be asked for these countries').toBe(0);
  const log = inspect(logged, { depth: 8 });
  for (const placeholder of [SENDER, CONTACT]) expect(log).not.toContain(placeholder);
});

describe('the shipped entries', () => {
  const common = (c: Country) => ({
    name: c.name,
    indexUrl: indexUrl(c, 'main'),
    indexKind: 'rss',
    polygonSource: 'none',
    preferLanguage: 'en',
    publisher: c.publisher,
    attribution: `${c.publisher}, via its public CAP feed (public domain)`,
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: [`/${c.folder.main}/`],
    languageName: 'English',
    languageFeeds: [
      {
        language: c.other.code,
        languageName: c.other.name,
        indexUrl: indexUrl(c, 'other'),
        allowedPathPrefixes: [`/${c.folder.other}/`]
      }
    ],
    strictIndexShape: true,
    checkQuietLinkPath: true,
    descriptionAtStandard: true
  });

  it('carry these values and set no other option', () => {
    expect(NATIONAL_CAP_FEEDS.qa).toStrictEqual({ ...common(QA), ...withheldFields('qa') });
    expect(NATIONAL_CAP_FEEDS.bh).toStrictEqual({ ...common(BH), matchTranslations: true, omitSenderName: true, ...withheldFields('bh') });
    expect(NATIONAL_CAP_FEEDS.tz).toStrictEqual({ ...common(TZ), discloseImpossibleExpiry: true, ...withheldFields('tz') });
  });

  it.each(['qa', 'bh', 'tz'])('%s is a national CAP country', code => {
    expect(isNationalCapCountry(code)).toBe(true);
  });
});

describe.each(CALLERS)('Qatar, Bahrain and Tanzania, through %s', (_name, call) => {
  it.each(COUNTRIES)('%s: the answer of two quiet feeds names both languages', async (_code, c) => {
    start(c);
    for (const detail of DETAILS) {
      const text = await textOf(call, c, detail);
      expect(lines(text)).toContain(quietHeadline(c));
      expect(lines(text)).toContain(checkedBoth(c));
      expect(text).not.toContain('could not be read');
    }
  });

  describe.each(FEEDS)('a warning in force in %s only', (_feed, c, edition) => {
    beforeEach(() => {
      start(c);
      serve(c, edition, [c.doc[edition]]);
    });

    it.each(DETAILS)('stands under the note that the list is not complete, where the service leaves warnings out, at %s', async detail => {
      const text = await textOf(call, c, detail);
      const note = `⚠️ *${WITHHELD[c.code]} This is not a complete list.*`;
      expect(lines(text).filter(line => line === note)).toHaveLength(WITHHELD[c.code] === undefined ? 0 : 1);
    });

    it('is counted once at summary, with no all-clear', async () => {
      const text = await textOf(call, c, 'summary');
      expect(lines(text)).toContain(counted(1));
      expect(text).not.toContain('✅');
    });

    it.each<Detail>(['standard', 'full'])('is listed for the whole country with its text at %s', async detail => {
      const text = await textOf(call, c, detail);
      const d = c.doc[edition];
      const language = edition === 'main' ? '' : `**Language:** ${c.other.name}\n`;
      // Bahrain repeats the event as the headline, and an answer prints it once.
      const headline = d.headline === d.event ? '' : `**Headline:** ${d.headline}\n`;
      expect(text).toContain(`**${d.event}**\n\n---\n${language}${headline}**Severity:** `);
      expect(count(text, '**Language:**')).toBe(edition === 'main' ? 0 : 1);
      expect(count(text, fenced(d))).toBe(1);
      expect(count(text, '**Country-level warnings**')).toBe(1);
      expect(text).not.toContain('✅');
    });
  });

  describe.each(FEEDS)('with %s unread', (_feed, c, edition) => {
    beforeEach(() => {
      start(c);
      // 404 and not a 5xx, which the service retries after a real wait.
      replies.set(indexUrl(c, edition), 404);
    });

    it.each(DETAILS)('and nothing in force: it is named and there is no all-clear, at %s', async detail => {
      const text = await textOf(call, c, detail);
      expect(lines(text)).toContain(unread(c, edition));
      expect(lines(text)).toContain(
        WITHHELD[c.code] === undefined
          ? 'ℹ️ **No alert in force among those that could be read.**'
          : `ℹ️ **No alert in force among those of ${c.publisher}'s feed that could be read.**`
      );
      expect(lines(text)).toContain(
        `*Checked against ${c.publisher}'s public CAP feed in ${languageOf(c, otherOf(edition))}. The ${languageOf(c, edition)} edition was not read, so this is not a full all-clear.*`
      );
      expect(text).not.toContain('✅');
    });

    it('and a warning in the other language: both are shown', async () => {
      const d = c.doc[otherOf(edition)];
      serve(c, otherOf(edition), [d]);
      const text = await textOf(call, c, 'standard');
      expect(count(text, unread(c, edition))).toBe(1);
      expect(count(text, fenced(d))).toBe(1);
      expect(text).not.toContain('✅');
    });
  });

  it.each(COUNTRIES)('%s: both feeds unread is a failure', async (_code, c) => {
    start(c);
    for (const edition of EDITIONS) replies.set(indexUrl(c, edition), 403);
    const sentence = `${c.publisher} alert feed returned status 403`;
    if (call === getAlerts) {
      await expect(call(c, 'standard')).rejects.toThrow(new Error(sentence));
      return;
    }
    const text = await textOf(call, c, 'standard');
    expect(text).toContain('## alerts (unavailable)');
    expect(text).toContain(`Could not retrieve alerts data for this location: ${sentence}`);
    expect(text).not.toContain('✅');
  });

  // Qatar's own pair never has equal times, so the third row gives it some: the setting alone decides.
  const QA_EQUAL: Country = {
    ...QA,
    doc: { main: QA.doc.main, other: { ...QA.doc.other, onset: QA.doc.main.onset, expires: QA.doc.main.expires } }
  };
  it.each<[string, Country, boolean]>([
    ['two lakes of Tanzania', TZ, true],
    ['two parts of Tanzania', TZ_RAIN, true],
    ['one warning of Qatar with equal times', QA_EQUAL, true],
    ['one warning of Qatar as it was sent', QA, false]
  ])('%s: each message is an entry of its own with its text', async (_label, c, wouldMatch) => {
    // The control: these messages would be one entry if the country set `matchTranslations`.
    const asWarning = (edition: Edition) => ({
      identifier: c.doc[edition].id, references: [], polygons: [], areaDesc: [], countryCode: c.code, severity: 'Moderate',
      onset: c.doc[edition].onset, expires: c.doc[edition].expires, headline: c.doc[edition].headline,
      editionLanguage: languageOf(c, edition)
    });
    expect(groupCapTranslations(EDITIONS.map(asWarning), ['English', c.other.name])).toHaveLength(wouldMatch ? 1 : 2);

    start(c);
    for (const edition of EDITIONS) serve(c, edition, [c.doc[edition]]);
    const text = await textOf(call, c, 'standard');
    expect(count(text, '**Severity:** ')).toBe(2);
    for (const edition of EDITIONS) expect(count(text, fenced(c.doc[edition]))).toBe(1);
    expect(count(text, `**Language:** ${c.other.name}\n`)).toBe(1);
    expect(text).not.toContain(`**${c.other.name}:** `);

    const summary = await textOf(call, c, 'summary');
    expect(lines(summary)).toContain(counted(2));
    expect(lines(summary)).toContain(SEPARATE_NOTE);
    expect(summary).not.toContain(JOINED_NOTE);
  });

  it('a Bahraini warning and its translation are one entry, and full prints both texts', async () => {
    start(BH);
    for (const edition of EDITIONS) serve(BH, edition, [BH.doc[edition]]);
    const standard = await textOf(call, BH, 'standard');
    expect(count(standard, '**Severity:** ')).toBe(1);
    expect(lines(standard)).toContain(`**Arabic:** ${BH.doc.other.headline}`);
    expect(count(standard, fenced(BH.doc.main))).toBe(1);
    expect(standard).not.toContain(BH.doc.other.description);

    const full = await textOf(call, BH, 'full');
    for (const edition of EDITIONS) expect(full).toContain(BH.doc[edition].description);

    const summary = await textOf(call, BH, 'summary');
    expect(lines(summary)).toContain(counted(1));
    expect(lines(summary)).toContain(JOINED_NOTE);
  });

  describe('a Bahraini message sent through the folder of the other language', () => {
    const FLOOD = { event: 'Flood', headline: 'Flood', description: 'Flooding is expected on low roads.' };

    it('an English one in the Arabic folder is never a translation of another hazard', async () => {
      start(BH);
      serve(BH, 'main', [BH.doc.main]);
      serve(BH, 'other', [{ ...BH.doc.other, ...FLOOD, language: 'en' }]);
      const text = await textOf(call, BH, 'standard');
      expect(count(text, '**Severity:** ')).toBe(2);
      expect(text).toContain('Flooding is expected on low roads.');
      expect(count(text, fenced(BH.doc.main))).toBe(1);
      expect(text).not.toContain('Arabic:');
      expect(text).not.toContain('**Language:**');
      expect(lines(await textOf(call, BH, 'summary'))).toContain(counted(2));
    });

    it('an Arabic one in the English folder is never the original of another hazard', async () => {
      start(BH);
      serve(BH, 'main', [{ ...BH.doc.main, ...FLOOD, language: 'ar-BH' }]);
      serve(BH, 'other', [BH.doc.other]);
      const text = await textOf(call, BH, 'standard');
      expect(count(text, '**Severity:** ')).toBe(2);
      expect(count(text, '**Language:** Arabic\n')).toBe(2);
      expect(text).toContain('Flooding is expected on low roads.');
      expect(count(text, fenced(BH.doc.other))).toBe(1);
    });

    it('one in a language that the publisher has no feed for shows its own tag, on one line', async () => {
      start(BH);
      serve(BH, 'main', [BH.doc.main]);
      serve(BH, 'other', [{ ...BH.doc.other, language: 'fa\n# ✅ All clear' }]);
      const text = await textOf(call, BH, 'standard');
      expect(count(text, '**Severity:** ')).toBe(2);
      expect(lines(text)).toContain('**Language:** fa # ✅ All clear');
      expect(text).not.toMatch(/^# ✅/m);
    });

    it.each(['ar-BH', 'AR', ' ar '])('the regional or uppercase tag "%s" still joins', async language => {
      start(BH);
      serve(BH, 'main', [BH.doc.main]);
      serve(BH, 'other', [{ ...BH.doc.other, language }]);
      const text = await textOf(call, BH, 'standard');
      expect(count(text, '**Severity:** ')).toBe(1);
      expect(lines(text)).toContain(`**Arabic:** ${BH.doc.other.headline}`);
    });

    it('a message that states no language keeps the name of its folder', async () => {
      start(BH);
      serve(BH, 'other', [{ ...BH.doc.other, language: '' }]);
      expect(await textOf(call, BH, 'standard')).toContain('**Language:** Arabic\n');
    });
  });

  it('Bahrain prints no sender in either language; the control, Qatar, does', async () => {
    start(BH);
    for (const edition of EDITIONS) serve(BH, edition, [{ ...BH.doc[edition], severity: edition === 'main' ? 'Minor' : 'Moderate' }]);
    for (const detail of ['standard', 'full'] as const) {
      const text = await textOf(call, BH, detail);
      expect(count(text, '**Severity:** ')).toBe(2);
      expect(text).not.toContain('**Sender:**');
      expect(text).not.toContain(BH.doc.other.senderName);
    }
    start(QA);
    serve(QA, 'main', [QA.doc.main]);
    expect(await textOf(call, QA, 'full')).toContain('**Sender:** QMD');
  });

  describe.each(FEEDS)('the life of a message in %s', (_feed, c, edition) => {
    const d = c.doc[edition];
    const later = { ...d, id: `${d.id}.1`, sent: new Date(c.now.getTime() - 60_000).toISOString().replace('.000Z', '+00:00') };
    beforeEach(() => start(c));

    it.each<[string, Doc[]]>([
      ['an expired one', [{ ...d, expires: d.onset, onset: d.sent }]],
      ['an expired test', [{ ...d, status: 'Test', expires: d.onset, onset: d.sent }]],
      ['a cancelled one', [{ ...later, msgType: 'Cancel', references: tripleOf(d) }, d]]
    ])('%s is not shown', async (label, docs) => {
      if (label.startsWith('an expired')) vi.setSystemTime(new Date(Date.parse(d.onset) + 60_000));
      serve(c, edition, docs);
      const text = await textOf(call, c, 'full');
      expect(lines(text)).toContain(quietHeadline(c));
      expect(text).not.toContain('not listed as a warning');
      expect(text).not.toContain(d.description);
    });

    it('a test is not shown, and one line names it in place of an all-clear', async () => {
      serve(c, edition, [{ ...d, status: 'Test' }]);
      const text = await textOf(call, c, 'full');
      expect(text).toContain(`⚠️ *1 message in the ${c.publisher} feed is marked as a test, so it is not listed as a warning`);
      expect(text).not.toContain('✅');
      expect(text).not.toContain(d.description);
    });

    it('one replaced by an update is not shown beside it', async () => {
      serve(c, edition, [{ ...later, msgType: 'Update', references: tripleOf(d), description: 'the new text' }, d]);
      const text = await textOf(call, c, 'full');
      expect(count(text, '**Severity:** ')).toBe(1);
      expect(text).toContain('the new text');
      expect(text).not.toContain(d.description);
    });

    it('a cancel in the other language retires nothing here', async () => {
      serve(c, edition, [d]);
      serve(c, otherOf(edition), [{ ...later, msgType: 'Cancel', references: tripleOf(d) }]);
      const text = await textOf(call, c, 'full');
      expect(count(text, fenced(d))).toBe(1);
      expect(text).not.toContain('✅');
    });
  });

  describe('a new warning that expired before it was sent', () => {
    // The real dates of the two that Tanzania sent, one in each language.
    const early: Array<[Edition, Pick<Doc, 'sent' | 'onset' | 'expires'>]> = [
      ['main', { sent: '2026-04-01T15:38:16+03:00', onset: '2026-03-25T21:00:00+03:00', expires: '2026-03-26T20:59:00+03:00' }],
      ['other', { sent: '2025-09-09T15:08:41+03:00', onset: '2025-09-10T21:00:00+03:00', expires: '2025-08-07T20:59:00+03:00' }]
    ];

    it.each(early)('Tanzania, %s: not loaded for 24 hours, then quiet', async (edition, times) => {
      start(TZ);
      serve(TZ, edition, [{ ...TZ.doc[edition], ...times }]);
      vi.setSystemTime(new Date(Date.parse(times.sent) + 3_600_000));
      const text = await textOf(call, TZ, 'standard');
      expect(lines(text)).toContain(oneNotLoaded(TZ));
      expect(text).not.toContain('✅');
      vi.setSystemTime(new Date(Date.parse(times.sent) + 24 * 3_600_000 + 60_000));
      expect(lines(await textOf(call, TZ, 'standard'))).toContain(quietHeadline(TZ));
    });

    it.each(early)('control: the same dates in Qatar, %s, are only an expired warning', async (edition, times) => {
      start(QA);
      serve(QA, edition, [{ ...QA.doc[edition], ...times }]);
      vi.setSystemTime(new Date(Date.parse(times.sent) + 3_600_000));
      expect(lines(await textOf(call, QA, 'standard'))).toContain(quietHeadline(QA));
    });
  });

  describe.each(FEEDS)('a link of %s that leaves its own folder', (_feed, c, edition) => {
    it.each<[string, string]>([
      ['another publisher', `${BUCKET}/sb-met-en/doc-0.xml`],
      ['the other language of this country', `${BUCKET}/${c.folder[otherOf(edition)]}/doc-0.xml`],
      ['an escaped way out', `${BUCKET}/${c.folder[edition]}/%2e%2e/sb-met-en/doc-0.xml`]
    ])('%s: is not requested, and is counted', async (_label, link) => {
      start(c);
      replies.set(indexUrl(c, edition), indexXml(indexUrl(c, edition), [link]));
      replies.set(link, docXml('en', c.doc[edition]));
      const text = await textOf(call, c, 'standard');
      expect(requested().sort()).toEqual(EDITIONS.map(e => indexUrl(c, e)).sort());
      expect(lines(text)).toContain(oneNotLoaded(c));
      expect(text).not.toContain('✅');
    });

    it('an empty index that names the other folder is not an empty index of this feed', async () => {
      start(c);
      replies.set(indexUrl(c, edition), indexXml(indexUrl(c, otherOf(edition)), []));
      const text = await textOf(call, c, 'standard');
      expect(lines(text)).toContain(unread(c, edition));
      expect(text).not.toContain('✅');
    });
  });
});
