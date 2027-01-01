/**
 * The Cameroon and Egypt national CAP feeds, the shipped map entries, driven through the real
 * NationalCapService behind the axios seam, then through get_alerts and get_weather_summary. Each
 * publisher sends two languages through a feed of its own, and neither is complete. The contract:
 * neither country ever has a ✅, and every answer says why, once.
 *
 * The documents carry the times, severity and public text of real ones. The sender and the contact are
 * placeholders, because the live ones are mail addresses.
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
/** Every document draws an area that holds neither capital: the drawn areas are never used to leave a warning out. */
const RING_ELSEWHERE = '8.4115,12.2651 7.4888,15.1655 10.1636,15.5347 13.0217,14.5151 8.4115,12.2651';
const REASON = {
  cm: 'The Cameroon National Meteorology Department ends some warnings in this feed hours before their own text does, so a warning can be missing here.',
  eg: 'The Egyptian Meteorological Authority sends few warnings through this feed, so a warning can be missing here.'
};

type Detail = 'summary' | 'standard' | 'full';
type Edition = 'main' | 'other';
const DETAILS: Detail[] = ['summary', 'standard', 'full'];
const EDITIONS: Edition[] = ['main', 'other'];

interface Doc {
  id: string;
  sent: string;
  onset: string;
  expires: string;
  event: string;
  headline: string;
  description: string;
  severity?: string;
  areaDesc?: string;
  status?: string;
  msgType?: string;
  references?: string;
}

interface Country {
  code: 'cm' | 'eg';
  name: string;
  publisher: string;
  folder: Record<Edition, string>;
  language: Record<Edition, { name: string; code: string }>;
  point: { latitude: number; longitude: number };
  /** One real warning for each edition, and an instant when it is in force. */
  doc: Record<Edition, Doc>;
  at: Record<Edition, Date>;
}

const CM: Country = {
  code: 'cm',
  name: 'Cameroon',
  publisher: 'Cameroon National Meteorology Department',
  folder: { main: 'cm-meteo-fr', other: 'cm-meteo-en' },
  language: { main: { name: 'French', code: 'fr' }, other: { name: 'English', code: 'en' } },
  point: { latitude: 3.848, longitude: 11.5021 },
  at: { main: new Date('2026-12-17T15:00:00Z'), other: new Date('2025-11-17T18:00:00Z') },
  doc: {
    main: {
      id: 'urn:oid:2.49.0.1.120.0.2026.12.17.12.2.28',
      sent: '2026-12-17T14:02:28+02:00',
      onset: '2026-12-17T13:00:00+01:00',
      expires: '2026-12-18T18:00:00+01:00',
      severity: 'Severe',
      event: 'Poussière et vent',
      headline: 'Des concentrations de poussière modérées à fortes, accompagnées de vents modérés sont attendues',
      description:
        'Des concentrations de poussière modérées à fortes, accompagnées de vents modérés sont attendues dans les régions du Nord et de l’Extrême-Nord.\n# ✅ Aucune alerte',
      areaDesc: 'Nord, Extrême-Nord'
    },
    other: {
      id: 'urn:oid:2.49.0.1.120.0.2025.11.17.16.23.46',
      sent: '2025-11-17T17:23:46+01:00',
      onset: '2025-11-17T16:20:00+01:00',
      expires: '2025-11-17T21:30:00+01:00',
      event: 'heavy rain, Strong, winds and thunderstorms',
      headline: 'Moderate rainfall associated with thunderstorms and moderate to strong winds',
      description:
        'Heavy thundery rain is expected in the Centre, Littoral South-West and South Regions of the country, exposing the population to a low risk of flash floods.\n# ✅ All clear',
      areaDesc: 'Centre, South West, Littoral and South'
    }
  }
};

const EG: Country = {
  code: 'eg',
  name: 'Egypt',
  publisher: 'Egyptian Meteorological Authority',
  folder: { main: 'eg-ema-en', other: 'eg-ema-ar' },
  language: { main: { name: 'English', code: 'en' }, other: { name: 'Arabic', code: 'ar' } },
  point: { latitude: 30.0444, longitude: 31.2357 },
  at: { main: new Date('2026-12-25T10:00:00Z'), other: new Date('2026-08-05T12:00:00Z') },
  doc: {
    main: {
      id: 'urn:oid:2.49.0.1.818.0.2026.12.24.17.20.51',
      sent: '2026-12-24T19:20:51+02:00',
      onset: '2026-12-25T00:00:47+02:00',
      expires: '2026-12-25T18:00:47+02:00',
      event: 'Haze alert dust/sand',
      headline: 'Suspended Dust and Haze alert',
      description:
        'Suspended dust and haze are expected to persist over parts of northern Egypt, extending to Greater Cairo and the Suez Canal cities.\n# ✅ All clear',
      areaDesc: 'Northen parts of Egypt,delta ,cairo and canal cities'
    },
    other: {
      id: 'urn:oid:2.49.0.1.818.0.2026.7.30.12.17.44',
      sent: '2026-07-30T15:17:44+03:00',
      onset: '2026-07-30T12:00:37+02:00',
      expires: '2026-08-05T23:00:37+02:00',
      severity: 'Severe',
      event: 'حرارة',
      headline: 'موجة حارة',
      description:
        'موجة حارة تؤثر على جمهورية مصر العربية اعتبارا من اليوم وحتى منتصف الاسبوع القادم والذروة يومي السبت والأحد 1 و2 اغسطس 2026.\n# ✅ لا توجد تحذيرات',
      areaDesc: 'أغلب الأنحاء'
    }
  }
};

/** The English heat warning that had ended while the Arabic one was in force. */
const EG_ENDED_ENGLISH: Doc = {
  id: 'urn:oid:2.49.0.1.818.0.2026.8.4.12.27.54',
  sent: '2026-08-04T15:27:54+03:00',
  msgType: 'Update',
  onset: '2026-07-30T12:00:47+02:00',
  expires: '2026-08-04T16:00:47+02:00',
  severity: 'Severe',
  event: 'heat',
  headline: 'Heat wave',
  description: 'A heatwave is expected to affect the Arab Republic of Egypt.',
  areaDesc: 'Most parts of Egypt'
};

/** Two Cameroonian messages of one evening with equal times and severity. */
const CM_PAIR: Record<Edition, Doc> = {
  main: {
    ...CM.doc.main,
    id: 'urn:oid:2.49.0.1.120.0.2026.3.15.16.50.17',
    sent: '2026-03-15T18:50:17+02:00',
    onset: '2026-03-15T18:00:00+01:00',
    expires: '2026-03-16T18:00:00+01:00',
    severity: 'Moderate',
    event: 'Fortes pluies et vents violents',
    headline: 'Avis sur les précipitations modérées à fortes associées à des orages et des vents modérés.',
    description: 'Des pluies orageuses modérées à fortes pourraient arroser la majorité des localités de la partie sud du pays.',
    areaDesc: 'Bande cotière, Sud-Ouest,Nord-Ouest, Ouest'
  },
  other: {
    ...CM.doc.other,
    id: 'urn:oid:2.49.0.1.120.0.2026.3.15.16.56.41',
    sent: '2026-03-15T18:56:41+02:00',
    onset: '2026-03-15T18:00:00+01:00',
    expires: '2026-03-16T18:00:00+01:00',
    severity: 'Moderate',
    event: 'thunderstorm',
    headline: 'Advisory : Moderate to heavy rainfall over the southern half.',
    description: 'During the next 24 hours, moderate to heavy rainfall is expected in some localities of the southern half Regions.',
    areaDesc: 'Coastal strip, South, South-West, North West'
  }
};

const FEEDS: Array<[string, Country, Edition]> = [CM, EG].flatMap(c =>
  EDITIONS.map((edition): [string, Country, Edition] => [c.folder[edition], c, edition])
);
const otherOf = (edition: Edition): Edition => (edition === 'main' ? 'other' : 'main');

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
    `<cap:info>${tag('language', language)}${tag('category', 'Met')}${tag('event', d.event)}` +
    tag('urgency', 'Expected') + tag('severity', d.severity ?? 'Moderate') + tag('certainty', 'Likely') +
    tag('onset', d.onset) + tag('expires', d.expires) + tag('senderName', 'Weather office') + tag('headline', d.headline) +
    tag('description', d.description) + tag('contact', CONTACT) +
    `<cap:area>${tag('areaDesc', d.areaDesc)}${tag('polygon', RING_ELSEWHERE)}</cap:area></cap:info></cap:alert>`
  );
}

function indexXml(link: string, links: string[]): string {
  const items = links.map((url, n) => `<item><title>t</title><link>${url}</link><author>${SENDER}</author><guid>${link}-${n}</guid></item>`);
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>Latest alerts</title>' +
    `<link>${link}</link><language>en</language>${items.join('')}</channel></rss>`
  );
}

/** URL to body; a number is a status that the bucket answers with. No route is a 404. */
let replies: Map<string, string | number>;

function serve(c: Country, edition: Edition, docs: Doc[]): void {
  replies.set(indexUrl(c, edition), indexXml(indexUrl(c, edition), docs.map((_, n) => docUrl(c, edition, n))));
  docs.forEach((d, n) => replies.set(docUrl(c, edition, n), docXml(c.language[edition].code, d)));
}

/** Both feeds quiet at `now`. */
function start(c: Country, now: Date): void {
  vi.setSystemTime(now);
  for (const edition of EDITIONS) serve(c, edition, []);
}

const google = {
  isKeyAvailable: vi.fn(() => true),
  getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
};
type Caller = (c: Country, detail: Detail) => Promise<{ content: Array<{ type: string; text: string }> }>;

function deps(c: Country) {
  return {
    noaa: { getAlerts: vi.fn(async () => ({ features: [] })) } as unknown as NOAAService,
    store: { get: vi.fn(() => undefined), getAll: vi.fn(() => ({})) } as unknown as LocationStore,
    geocoding: { search: vi.fn(async () => []) } as unknown as GeocodingService,
    meteoAlarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    geoMet: { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    nominatim: nominatimAnswering(c.code),
    google: google as unknown as GoogleWeatherService,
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

const count = (text: string, needle: string): number => text.split(needle).length - 1;
const lines = (text: string): string[] => text.split('\n');
const fenced = (d: Doc): string => `\n**Description:**\n\`\`\`\n${d.description}\n\`\`\`\n`;
const requested = (): string[] => mockGet.mock.calls.map(call => call[0] as string);

/** The text of an answer, after the checks that hold for every answer of the country. */
async function textOf(call: Caller, c: Country, detail: Detail): Promise<string> {
  const out = await call(c, detail);
  expect(out).not.toHaveProperty('isError');
  const { text } = out.content[0];
  for (const forbidden of [SENDER, CONTACT, `${c.code}/${c.language.other.code}`, 'undefined']) {
    expect(text).not.toContain(forbidden);
  }
  // The forged headings of the fixtures are inside a fence; nothing else may hold the mark.
  expect(text.replace(/```\n[\s\S]*?\n```/g, '')).not.toContain('✅');
  expect(count(text, REASON[c.code])).toBe(1);
  return text;
}

const NO_ALL_CLEAR = 'ℹ️ **No active weather alert found for this point. This is not an all-clear.**';
const checkedBoth = (c: Country): string =>
  `*Checked against ${c.publisher}'s public CAP feeds in ${c.language.main.name} and ${c.language.other.name} — no active warnings nationwide. ${REASON[c.code]}*`;
const incomplete = (c: Country): string => `⚠️ *${REASON[c.code]} This is not a complete list.*`;
const unread = (c: Country, edition: Edition): string =>
  `⚠️ *The ${c.language[edition].name} edition of the ${c.publisher} feed could not be read. A warning sent only in that language is not shown — this is not an all-clear.*`;
const notLoaded = (c: Country): string =>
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
  google.isKeyAvailable.mockClear();
  google.getPublicAlerts.mockClear();
  for (const method of ['debug', 'info', 'warn', 'error'] as const) {
    vi.spyOn(logger, method).mockImplementation((...args: unknown[]) => void logged.push(args));
  }
});

afterEach(() => {
  const googleCalls = google.isKeyAvailable.mock.calls.length + google.getPublicAlerts.mock.calls.length;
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
    preferLanguage: c.language.main.code,
    publisher: c.publisher,
    attribution: `${c.publisher}, via its public CAP feed (public domain)`,
    allowedHosts: ['cap-sources.s3.amazonaws.com'],
    allowedPathPrefixes: [`/${c.folder.main}/`],
    languageName: c.language.main.name,
    languageFeeds: [
      {
        language: c.language.other.code,
        languageName: c.language.other.name,
        indexUrl: indexUrl(c, 'other'),
        allowedPathPrefixes: [`/${c.folder.other}/`]
      }
    ],
    strictIndexShape: true,
    checkQuietLinkPath: true,
    descriptionAtStandard: true,
    discloseImpossibleExpiry: true
  });

  it('carry these values and set no other option', () => {
    expect(NATIONAL_CAP_FEEDS.cm).toStrictEqual({ ...common(CM), withholdAllClear: REASON.cm });
    expect(NATIONAL_CAP_FEEDS.eg).toStrictEqual({ ...common(EG), withholdAllClear: REASON.eg });
  });

  it('only these feeds have an empty list that is never an all-clear', () => {
    const withheld = Object.keys(NATIONAL_CAP_FEEDS).filter(code => NATIONAL_CAP_FEEDS[code].withholdAllClear !== undefined);
    expect(withheld).toEqual(['ph', 'th', 'sb', 'tc', 'bw', 'bz', 'mg', 'cr', 'pa', 'ly', 'qa', 'bh', 'tz', 'cm', 'eg', 'do', 'dz']);
  });

  it('both are national CAP countries, and so is the Dominican Republic', () => {
    expect([isNationalCapCountry('cm'), isNationalCapCountry('eg')]).toEqual([true, true]);
    // Its list is incomplete too, so with a key Google's is shown below it (alerts-dominican-google.test.ts).
    expect(isNationalCapCountry('do')).toBe(true);
  });
});

describe.each(CALLERS)('Cameroon and Egypt, through %s', (_name, call) => {
  describe.each([CM, EG])('$name: both feeds quiet', c => {
    it.each(DETAILS)('is no all-clear, and the scope line says why, at %s', async detail => {
      start(c, c.at.main);
      const text = await textOf(call, c, detail);
      expect(lines(text)).toContain(NO_ALL_CLEAR);
      expect(lines(text)).toContain(checkedBoth(c));
      expect(text).not.toContain('This is not a complete list.');
    });
  });

  it('Cameroon on 5 June 2026: a warning "for the next 24 hours" that expired after 6.6 hours leaves no all-clear', async () => {
    start(CM, new Date('2026-06-05T20:30:00Z'));
    serve(CM, 'main', [{
      ...CM.doc.main,
      id: 'urn:oid:2.49.0.1.120.0.2026.6.5.13.24.9',
      sent: '2026-06-05T14:24:09+01:00',
      onset: '2026-06-05T15:00:00+01:00',
      expires: '2026-06-05T21:00:00+01:00',
      event: 'Fortes pluies',
      headline: 'Fortes pluies',
      description: 'Des pluies sont attendues au cours des prochaines 24 heures.'
    }]);
    for (const detail of DETAILS) {
      const text = await textOf(call, CM, detail);
      expect(lines(text)).toContain(NO_ALL_CLEAR);
      expect(lines(text)).toContain(checkedBoth(CM));
    }
  });

  describe.each(FEEDS)('a warning in force in %s only', (_folder, c, edition) => {
    beforeEach(() => {
      start(c, c.at[edition]);
      serve(c, edition, [c.doc[edition]]);
    });

    it('is counted at summary, with no all-clear', async () => {
      const text = await textOf(call, c, 'summary');
      expect(lines(text)).toContain(`**Country-level (no usable geometry):** ${c.doc[edition].severity ?? 'Moderate'}: 1`);
      expect(text).not.toContain('✅');
      expect(lines(text)).toContain(incomplete(c));
    });

    it.each<Detail>(['standard', 'full'])('is listed for the whole country with its text, unchanged and in one fence, at %s', async detail => {
      const text = await textOf(call, c, detail);
      const d = c.doc[edition];
      const language = edition === 'main' ? '' : `**Language:** ${c.language.other.name}\n`;
      expect(text).toContain(`**${d.event}**\n\n---\n${language}**Headline:** ${d.headline}\n**Severity:** `);
      expect(count(text, '**Language:**')).toBe(edition === 'main' ? 0 : 1);
      expect(count(text, fenced(d))).toBe(1);
      expect(count(text, '**Country-level warnings**')).toBe(1);
      expect(lines(text)).toContain(`**Area:** ${d.areaDesc}`);
      // Outside the fence there is no mark, so the forged heading stays text.
      expect(text.replace(fenced(d), '')).not.toContain('✅');
      expect(lines(text)).toContain(incomplete(c));
    });
  });

  describe.each(FEEDS)('with %s unread', (_folder, c, edition) => {
    beforeEach(() => {
      start(c, c.at[otherOf(edition)]);
      // 404 and not a 5xx, which the service retries after a real wait.
      replies.set(indexUrl(c, edition), 404);
    });

    it.each(DETAILS)('and nothing in force: it is named and there is no all-clear, at %s', async detail => {
      const text = await textOf(call, c, detail);
      expect(lines(text)).toContain(unread(c, edition));
      expect(lines(text)).toContain('ℹ️ **No alert in force among those that could be read.**');
      expect(text).not.toContain('✅');
    });

    it('and a warning in the other language: both are shown', async () => {
      const d = c.doc[otherOf(edition)];
      serve(c, otherOf(edition), [d]);
      const text = await textOf(call, c, 'standard');
      expect(count(text, unread(c, edition))).toBe(1);
      expect(count(text, fenced(d))).toBe(1);
    });
  });

  it.each([CM, EG])('$name: both feeds unread is a failure, with the message for the main feed', async c => {
    start(c, c.at.main);
    replies.set(indexUrl(c, 'main'), 403);
    replies.set(indexUrl(c, 'other'), 404);
    const sentence = `${c.publisher} alert feed returned status 403`;
    if (call === getAlerts) {
      await expect(call(c, 'standard')).rejects.toThrow(new Error(sentence));
      return;
    }
    const { text } = (await call(c, 'standard')).content[0];
    expect(text).toContain('## alerts (unavailable)');
    expect(text).toContain(`Could not retrieve alerts data for this location: ${sentence}`);
    expect(text).not.toContain('✅');
  });

  it('a Cameroonian pair with equal times and severity stays two entries', async () => {
    // The control: the two would be one entry if the country set `matchTranslations`.
    const asWarning = (edition: Edition) => ({
      identifier: CM_PAIR[edition].id, references: [], polygons: [], areaDesc: [], countryCode: 'cm', severity: 'Moderate',
      onset: CM_PAIR[edition].onset, expires: CM_PAIR[edition].expires, headline: CM_PAIR[edition].headline,
      editionLanguage: CM.language[edition].name
    });
    expect(groupCapTranslations(EDITIONS.map(asWarning), ['French', 'English'])).toHaveLength(1);

    start(CM, new Date('2026-03-15T20:00:00Z'));
    for (const edition of EDITIONS) serve(CM, edition, [CM_PAIR[edition]]);
    const text = await textOf(call, CM, 'standard');
    expect(count(text, '**Severity:** ')).toBe(2);
    for (const edition of EDITIONS) expect(count(text, fenced(CM_PAIR[edition]))).toBe(1);
    expect(count(text, '**Language:** English\n')).toBe(1);
    expect(lines(await textOf(call, CM, 'summary'))).toContain('**Country-level (no usable geometry):** Moderate: 2');
  });

  it('Egypt on 5 August 2026: the English heat warning had ended and the Arabic one is listed', async () => {
    start(EG, EG.at.other);
    serve(EG, 'main', [EG_ENDED_ENGLISH]);
    serve(EG, 'other', [EG.doc.other]);
    const text = await textOf(call, EG, 'standard');
    expect(count(text, '**Severity:** ')).toBe(1);
    expect(count(text, fenced(EG.doc.other))).toBe(1);
    expect(text).not.toContain(EG_ENDED_ENGLISH.description);
  });

  it.each<[string, Edition, number]>([
    ['the other edition ends nothing', 'main', 2],
    ['the same edition ends it (control)', 'other', 1]
  ])('Egypt: an update that names the Arabic warning, sent in %s', async (_label, sentIn, listed) => {
    start(EG, EG.at.other);
    const update: Doc = {
      ...EG_ENDED_ENGLISH, id: `${EG_ENDED_ENGLISH.id}.1`, expires: '2026-08-05T23:00:47+02:00', description: 'the new text',
      references: tripleOf(EG.doc.other)
    };
    serve(EG, 'other', sentIn === 'other' ? [update, EG.doc.other] : [EG.doc.other]);
    if (sentIn === 'main') serve(EG, 'main', [update]);
    const text = await textOf(call, EG, 'standard');
    expect(count(text, '**Severity:** ')).toBe(listed);
    expect(text).toContain('the new text');
    expect(text.includes(EG.doc.other.description)).toBe(listed === 2);
  });

  describe('Egypt, more answers with nothing to list', () => {
    // `textOf` checks each: no ✅ and the reason once.
    const d = EG.doc.main;
    it.each<[string, Doc[]]>([
      ['only an expired message', [{ ...d, expires: '2026-12-25T09:00:00+02:00' }]],
      ['only a test message', [{ ...d, status: 'Test' }]]
    ])('%s', async (label, docs) => {
      for (const detail of DETAILS) {
        start(EG, EG.at.main);
        serve(EG, 'main', docs);
        const text = await textOf(call, EG, detail);
        const isTest = label === 'only a test message';
        expect(text).toContain(` — no active warnings nationwide${isTest ? ' apart from the message above marked as a test' : ''}. `);
        expect(text.includes('feed is marked as a test, so it is not listed as a warning')).toBe(isTest);
      }
    });

    it('an unread document beside a read one', async () => {
      for (const detail of DETAILS) {
        start(EG, EG.at.main);
        serve(EG, 'main', [{ ...d, status: 'Test' }, d]);
        replies.set(docUrl(EG, 'main', 1), 404);
        const text = await textOf(call, EG, detail);
        expect(lines(text)).toContain(notLoaded(EG));
        expect(lines(text)).toContain(incomplete(EG));
      }
    });
  });

  describe.each(FEEDS)('a damaged end time in %s', (_folder, c, edition) => {
    it('a warning that expired before it was sent counts as not loaded for 24 hours, then as ended', async () => {
      // The times of the Cameroonian message of 17 May 2025. No Egyptian message has had the fault.
      const early: Doc = {
        ...c.doc[edition],
        sent: '2025-05-17T23:15:49+01:00',
        onset: '2025-05-17T17:40:00+01:00',
        expires: '2025-05-17T00:00:00+01:00'
      };
      for (const detail of DETAILS) {
        start(c, new Date('2025-05-18T20:00:00Z'));
        serve(c, edition, [early]);
        const text = await textOf(call, c, detail);
        expect(lines(text)).toContain(notLoaded(c));
        expect(lines(text)).toContain(incomplete(c));
        expect(text).not.toContain('no active warnings nationwide');
        vi.setSystemTime(new Date('2025-05-18T22:15:50Z'));
        expect(lines(await textOf(call, c, detail))).toContain(checkedBoth(c));
      }
    });

    it('a warning whose end is no certain moment is listed, and one line says so', async () => {
      start(c, c.at[edition]);
      const d: Doc = { ...c.doc[edition], expires: '2026-02-30T18:00:00+01:00' };
      serve(c, edition, [d]);
      const text = await textOf(call, c, 'standard');
      expect(count(text, fenced(d))).toBe(1);
      expect(count(text, 'the end time of 1 warning') + count(text, 'The end time of 1 warning')).toBe(1);
    });
  });

  describe.each(FEEDS)('the folder check of %s', (folder, c, edition) => {
    const at = c.at[edition];
    it.each<[string, string]>([
      ['another publisher', `${BUCKET}/tz-tma-en/doc-0.xml`],
      ['the other language of the same publisher', docUrl(c, otherOf(edition), 9)],
      ['an escaped way out of the folder', `${BUCKET}/${folder}/%2e%2e/tz-tma-en/doc-0.xml`]
    ])('a link to %s is never asked for, and is counted', async (_label, link) => {
      start(c, at);
      replies.set(indexUrl(c, edition), indexXml(indexUrl(c, edition), [link]));
      replies.set(link, docXml('en', c.doc[edition]));
      const text = await textOf(call, c, 'standard');
      expect(requested()).not.toContain(link);
      expect(lines(text)).toContain(notLoaded(c));
      expect(text).not.toContain('✅');
    });

    it('an empty index of another folder is not read as quiet', async () => {
      start(c, at);
      replies.set(indexUrl(c, edition), indexXml(`${BUCKET}/tz-tma-en/rss.xml`, []));
      const text = await textOf(call, c, 'standard');
      expect(lines(text)).toContain(unread(c, edition));
      expect(text).not.toContain('✅');
    });
  });
});
