/**
 * A feed with several language editions and no `matchTranslations`: every message is an entry of its
 * own, with its own text and its language, because equal times and severity can mean two warnings at
 * such a publisher. Read through a copy of the shipped `tc` entry without the field, and the shipped
 * entry is the control. Every document is synthetic.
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

import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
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
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const BUCKET = 'https://cap-sources.s3.amazonaws.com';
const SENDER = 'forecaster@example.invalid';
const PERSON = 'Example Person';
const JOINED = NATIONAL_CAP_FEEDS.tc;
const PROVIDENCIALES = { latitude: 21.7738, longitude: -72.2703 };
const NOW = new Date('2026-12-18T22:00:00Z');

type Lang = 'en' | 'ht' | 'es';
type Detail = 'summary' | 'standard' | 'full';
const LANGS: Lang[] = ['en', 'ht', 'es'];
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
const JOINED_NOTE = '*A warning and its translations count as one where their times and severity agree; otherwise each is counted.*';
const SEPARATE_NOTE = "*Each language's message is counted on its own, so one warning can be counted more than once.*";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  const separate = { ...JOINED };
  delete separate.matchTranslations;
  NATIONAL_CAP_FEEDS.tc = separate;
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
  NATIONAL_CAP_FEEDS.tc = JOINED;
  expect(googleCalls, 'Google must never be asked for this country').toBe(0);
});

describe.each(CALLERS)('language editions that are not joined, through %s', (_name, call) => {
  it.each<Detail>(['standard', 'full'])('one advisory in three languages is three entries, each with its own text, at %s', async detail => {
    for (const lang of LANGS) serve(lang, [ADVISORY[lang]]);
    const text = await textOf(call, detail);
    for (const lang of LANGS) {
      const language = lang === 'en' ? '' : `**Language:** ${NAMES[lang]}\n`;
      expect(text).toContain(`**${ADVISORY[lang].event}**\n\n---\n${language}**Headline:** ${ADVISORY[lang].headline}\n`);
      expect(count(text, `**Description:**\n\`\`\`\n${ADVISORY[lang].description}\n\`\`\`\n`)).toBe(1);
      expect(text).not.toContain(`**${NAMES[lang]}:** `);
    }
    expect(count(text, '**Headline:**')).toBe(3);
  });

  it('counts each message at summary, and says so', async () => {
    for (const lang of LANGS) serve(lang, [ADVISORY[lang]]);
    const text = await textOf(call, 'summary');
    expect(lines(text)).toContain('**Country-level (no usable geometry):** Moderate: 3');
    expect(lines(text)).toContain(SEPARATE_NOTE);
    expect(text).not.toContain(JOINED_NOTE);
  });

  it('control: with the shipped entry the same three messages are one entry, with the old note', async () => {
    NATIONAL_CAP_FEEDS.tc = JOINED;
    for (const lang of LANGS) serve(lang, [ADVISORY[lang]]);
    const standard = await textOf(call, 'standard');
    expect(count(standard, '**Headline:**')).toBe(1);
    expect(standard).toContain(`**Haitian Creole:** ${ADVISORY.ht.headline}`);
    const summary = await textOf(call, 'summary');
    expect(lines(summary)).toContain('**Country-level (no usable geometry):** Moderate: 1');
    expect(lines(summary)).toContain(JOINED_NOTE);
    expect(summary).not.toContain(SEPARATE_NOTE);
  });

  it('lists the most severe message first, whatever its language', async () => {
    serve('en', [{ ...ADVISORY.en, severity: 'Minor' }]);
    serve('ht', [{ ...ADVISORY.ht, severity: 'Moderate' }]);
    serve('es', [{ ...ADVISORY.es, severity: 'Severe' }]);
    const text = await textOf(call, 'standard');
    const order = (['es', 'ht', 'en'] as const).map(lang => text.indexOf(ADVISORY[lang].headline));
    expect(order.every(at => at > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('counts each message elsewhere in the country, where the joined entry counts one', async () => {
    const away = (lang: Lang): NationalCapWarning => ({
      identifier: lang,
      references: [],
      headline: `elsewhere ${lang}`,
      severity: 'Moderate',
      onset: '2026-12-18T16:00:00-05:00',
      expires: '2026-12-19T12:00:00-05:00',
      areaDesc: [],
      polygons: [[[10, 10], [10, 11], [11, 11], [11, 10], [10, 10]]],
      countryCode: 'tc',
      editionLanguage: NAMES[lang]
    });
    const result: NationalCapResult = {
      warnings: [away('en'), away('es')],
      unavailableCount: 0,
      polygonUnavailableCount: 0,
      indexTrimmed: false,
      unreadLanguages: ['Haitian Creole']
    };
    const source: Source = { getWarnings: async () => result };
    const checked = `*Checked against ${SERVICE}'s public CAP feeds in English and Spanish — `;
    expect(await textOf(call, 'standard', source)).toContain(`${checked}2 active warnings elsewhere in the Turks and Caicos Islands.`);
    NATIONAL_CAP_FEEDS.tc = JOINED;
    expect(await textOf(call, 'standard', source)).toContain(`${checked}1 active warning elsewhere in the Turks and Caicos Islands.`);
  });
});
