/**
 * What counts as naming an earlier message (plan-alert-list-order D2): a message marked `AllClear` ends a
 * warning only when one of its references can name another message, or an earlier version of itself. A
 * reference to nothing, to the message itself, or without a sender names none. Then a national document
 * counts as not loaded, with no ✅, and a MeteoAlarm entry is listed.
 *
 * The first group calls `namesEarlierMessage` on parsed references. The others go from the raw text through
 * the real services (G159), under the codes of shipped feeds (G225), to `get_alerts` and `get_weather_summary`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'cap-names-earlier-message-test';
});

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { namesEarlierMessage, parseCapReferences } from '../../src/utils/capActiveFilter.js';
import { alertsAnswer } from '../helpers/meteoAlarmAnswer.js';
import { exchange } from '../helpers/meteoAlarmShortList.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';
import { usePlainPhilippineFeed } from '../helpers/plainNationalFeed.js';

const ME = 'https://met.example/';
const SENT = '2026-12-24T11:00:00+00:00';
const NOW = Date.parse('2026-12-24T12:00:00Z');
const EXPIRES = '2026-12-24T20:00:00+00:00';
const OWN_TRIPLE = `${ME},A,${SENT}`;

describe('namesEarlierMessage', () => {
  const names = (references: string, own: { sent?: string } = { sent: SENT }): boolean =>
    namesEarlierMessage({ identifier: 'A', ...own, referenceIdentities: parseCapReferences(references) });

  it.each([
    ['the word none', 'none'],
    ['another identifier without a sender', 'B'],
    ['another identifier with an empty sender', `,B,${SENT}`],
    ['its own triple', OWN_TRIPLE],
    ['its own triple in another time zone', `${ME},A,2026-12-24T19:00:00+08:00`],
    ['its own identifier without a time', `${ME},A`],
    ['its own identifier with an unreadable time', `${ME},A,yesterday`],
    ['its own identifier with a time that has no zone', `${ME},A,2026-12-23T11:00:00`],
    ['its own identifier with a later time', `${ME},A,2026-12-24T11:00:01+00:00`],
    ['two of these', `none ${OWN_TRIPLE}`],
    ['nothing', '']
  ])('%s names nothing', (_label, references) => {
    expect(names(references)).toBe(false);
  });

  it.each([[undefined], ['yesterday']])('its own identifier, when its own time is %s, names nothing', sent => {
    expect(names(`${ME},A,2026-12-24T10:00:00+00:00`, { sent })).toBe(false);
  });

  it.each([
    ['another identifier', `${ME},B,${SENT}`],
    ['another identifier without a time', `${ME},B`],
    ['its own identifier with an earlier time', `${ME},A,2026-12-24T10:59:59+00:00`],
    // As text this one is the later of the two.
    ['its own identifier with an earlier time in another zone', `${ME},A,2026-12-24T18:00:00+08:00`],
    ['none beside a real triple', `none ${ME},B,${SENT}`],
    ['its own triple beside a real one', `${OWN_TRIPLE} ${ME},B,${SENT}`]
  ])('%s names an earlier message', (_label, references) => {
    expect(names(references)).toBe(true);
  });

  it('a record without referenceIdentities keeps the old reading', () => {
    expect(namesEarlierMessage({ identifier: 'A', sent: SENT, references: ['A'] })).toBe(true);
    expect(namesEarlierMessage({ identifier: 'A', sent: SENT, references: [] })).toBe(false);
    expect(namesEarlierMessage({ identifier: 'A', sent: SENT })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// National CAP
// ---------------------------------------------------------------------------

type Code = 'ph' | 'sb';
const POINT = { ph: { latitude: 14.5995, longitude: 120.9842 }, sb: { latitude: -9.43, longitude: 159.95 } };
const FOLDER = {
  ph: 'https://publicalert.pagasa.dost.gov.ph/output/',
  sb: 'https://cap-sources.s3.amazonaws.com/sb-met-en/'
};
const COUNT = '⚠️ *1 alert in the PAGASA-DOST feed could not be loaded and is not shown — this is not an all-clear for those alerts.*';
const NONE_IN_FORCE = 'ℹ️ **No alert in force among those that could be read.**';
const CLEAR = {
  ph: '✅ **No active weather alerts for your location in the Philippines.**',
  // That feed never gives a ✅; this is its answer when everything was read and nothing is in force.
  sb: "ℹ️ **No active warning found in Solomon Islands Meteorological Service's feed. This is not an all-clear.**"
};

const bodies = new Map<string, string>();
let clock = NOW;

/** One document, `A`, marked `AllClear`, with this raw text as its `references`. */
function serve(code: Code, references: string, msgType = 'Alert'): void {
  const url = `${FOLDER[code]}A.xml`;
  const { indexUrl } = NATIONAL_CAP_FEEDS[code];
  bodies.set(
    indexUrl,
    code === 'ph'
      ? `<feed xmlns="http://www.w3.org/2005/Atom"><id>urn:feed</id><title>PAGASA</title><updated>${SENT}</updated>` +
          `<entry><id>A</id><updated>${SENT}</updated><link type="application/cap+xml" href="${url}"/></entry></feed>`
      : `<rss version="2.0"><channel><title>Alerts</title><link>${indexUrl}</link><item><guid>A</guid>` +
          `<pubDate>Thu, 24 Dec 2026 11:00:00 +0000</pubDate><link>${url}</link></item></channel></rss>`
  );
  bodies.set(
    url,
    '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
      `<identifier>A</identifier><sender>${ME}</sender><sent>${SENT}</sent><status>Actual</status>` +
      `<msgType>${msgType}</msgType><scope>Public</scope><references>${references}</references>` +
      '<info><language>en</language><category>Met</category><event>Heavy Rain</event><responseType>AllClear</responseType>' +
      `<urgency>Future</urgency><severity>Severe</severity><certainty>Likely</certainty><expires>${EXPIRES}</expires>` +
      '<headline>Headline A</headline><description>Description A</description><area><areaDesc>Zone</areaDesc></area></info></alert>'
  );
}

const noaa = {} as unknown as NOAAService;
const store = { get: () => undefined } as unknown as LocationStore;
const geocoding = {} as unknown as GeocodingService;

/** The real service, whose client answers from `bodies`. */
function capService(): NationalCapService {
  const service = new NationalCapService({ now: () => new Date(clock) });
  (service as unknown as { client: { get: (url: string) => Promise<unknown> } }).client = {
    get: async url => {
      const data = bodies.get(url);
      if (data === undefined) throw new Error(`unexpected URL in test: ${url}`);
      return { data, status: 200 };
    }
  };
  return service;
}

async function alerts(cap: NationalCapService, code: Code = 'ph'): Promise<string> {
  const out = await handleGetAlerts(POINT[code], noaa, store, geocoding, undefined, undefined, nominatimAnswering(code), undefined, cap);
  expect(out).not.toHaveProperty('isError');
  return out.content[0].text;
}

async function summary(cap: NationalCapService): Promise<string> {
  const out = await handleGetWeatherSummary(
    { ...POINT.ph, include: ['alerts'] },
    noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    store,
    geocoding,
    undefined,
    undefined,
    nominatimAnswering('ph'),
    undefined,
    cap
  );
  expect(out).not.toHaveProperty('isError');
  return out.content[0].text;
}

usePlainPhilippineFeed();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  clock = NOW;
  vi.setSystemTime(clock);
  bodies.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('a national message marked AllClear', () => {
  describe.each(['Alert', 'Update'])('an %s', msgType => {
    it.each([
      ['itself', OWN_TRIPLE],
      ['itself in another time zone', `${ME},A,2026-12-24T19:00:00+08:00`],
      ['none', 'none'],
      ['another message without a sender', 'B']
    ])('that names only %s: counted, not shown and no ✅, in both tools', async (_label, references) => {
      serve('ph', references, msgType);
      for (const text of [await alerts(capService()), await summary(capService())]) {
        expect(text).toContain(`${COUNT}\n\n${NONE_IN_FORCE}`);
        expect(text).not.toContain('✅');
        expect(text).not.toContain('Headline A');
      }
    });
  });

  it('after its expiry the ✅ is back', async () => {
    serve('ph', OWN_TRIPLE);
    const cap = capService();
    expect(await alerts(cap)).toContain(COUNT);
    clock = Date.parse(EXPIRES);
    vi.setSystemTime(clock);
    const text = await alerts(cap);
    expect(text).toContain(CLEAR.ph);
    expect(text).not.toContain('could not be loaded');
  });

  it.each<[string, Code, string, string]>([
    ["PAGASA's Final", 'ph', 'Alert', `${ME},B,2026-12-24T05:00:00+00:00`],
    ['a Solomon Islands Update', 'sb', 'Update', `${ME},B,2026-12-24T05:00:00+00:00`],
    ['an earlier version of the same message', 'ph', 'Update', `${ME},A,2026-12-24T05:00:00+00:00`],
    ['itself and another one', 'ph', 'Update', `${OWN_TRIPLE} ${ME},B,2026-12-24T05:00:00+00:00`]
  ])('%s, with a real reference: a true end, the quiet answer and no count', async (_label, code, msgType, references) => {
    serve(code, references, msgType);
    const text = await alerts(capService(), code);
    expect(text).toContain(CLEAR[code]);
    expect(text).not.toContain('could not be loaded');
    expect(text).not.toContain('Headline A');
  });
});

describe('a national message with two texts in one language', () => {
  const EARLY = '2026-12-24T13:00:00+00:00';
  const FIRST_END = Date.parse(EARLY);
  const LAST_END = Date.parse(EXPIRES);

  interface Text {
    expires: string;
    /** Marked `AllClear` unless this is `false`. */
    marked?: boolean;
  }

  /** The document of `serve` with these texts in place of its own, and other fields of the message. */
  function serveTexts(references: string, texts: Text[], { msgType = 'Alert', status = 'Actual', emptyFirst = false } = {}): void {
    serve('ph', references, msgType);
    const url = `${FOLDER.ph}A.xml`;
    const xml = bodies.get(url) ?? '';
    const own = xml.slice(xml.indexOf('<info>'), xml.indexOf('</alert>'));
    const infos = texts.map(({ expires, marked }, i) => {
      const text = own.replace(EXPIRES, expires).replaceAll('A</', `A${i}</`);
      return marked === false ? text.replace('<responseType>AllClear</responseType>', '') : text;
    });
    bodies.set(
      url,
      xml.replace('>Actual<', `>${status}<`).replace(own, (emptyFirst ? '<info><language>en</language></info>' : '') + infos.join(''))
    );
  }

  /** The number of alerts that could not be loaded, from both tools; 0 needs the ✅, any other number forbids it. */
  async function counted(cap: NationalCapService, at: number): Promise<number> {
    clock = at;
    vi.setSystemTime(at);
    const numbers = [await alerts(cap), await summary(cap)].map(text => {
      const count = Number(/(\d+) alerts? in the PAGASA-DOST feed could not be loaded/.exec(text)?.[1] ?? 0);
      expect(text.includes('✅')).toBe(count === 0);
      expect(text).not.toContain('Headline');
      return count;
    });
    expect(numbers[1]).toBe(numbers[0]);
    return numbers[0];
  }

  describe.each([
    ['the one that ends first stands first', [{ expires: EARLY }, { expires: EXPIRES }]],
    ['the one that ends first stands last', [{ expires: EXPIRES }, { expires: EARLY }]]
  ])('both marked AllClear, %s', (_order, texts) => {
    it.each([['none'], [OWN_TRIPLE], ['B']])('with the reference %s: each counts until its own end', async references => {
      serveTexts(references, texts);
      const cap = capService();
      const counts: number[] = [];
      for (const at of [NOW, FIRST_END - 1, FIRST_END, FIRST_END + 1, LAST_END - 1, LAST_END]) {
        counts.push(await counted(cap, at));
      }
      expect(counts).toEqual([2, 2, 1, 1, 1, 0]);
    });

    it('with the triple of another message: a true end, never counted', async () => {
      serveTexts(`${ME},B,2026-12-24T05:00:00+00:00`, texts, { msgType: 'Update' });
      const cap = capService();
      expect([await counted(cap, NOW), await counted(cap, FIRST_END), await counted(cap, LAST_END)]).toEqual([0, 0, 0]);
    });

    it('a Cancel never counts', async () => {
      serveTexts('none', texts, { msgType: 'Cancel' });
      expect(await counted(capService(), FIRST_END)).toBe(0);
    });

    it('a Test never counts: it is named, because it names nothing that it could end', async () => {
      serveTexts('none', texts, { status: 'Test' });
      const cap = capService();
      for (const at of [NOW, FIRST_END, LAST_END]) {
        clock = at;
        vi.setSystemTime(at);
        for (const text of [await alerts(cap), await summary(cap)]) {
          expect(text.includes('feed is marked as a test')).toBe(at !== LAST_END);
          expect(text.includes('✅')).toBe(at === LAST_END);
          expect(text).not.toContain('could not be loaded');
        }
      }
    });

    it('with an unreadable status: the same counts', async () => {
      serveTexts('none', texts, { status: 'actual' });
      const cap = capService();
      expect([await counted(cap, NOW), await counted(cap, FIRST_END), await counted(cap, LAST_END)]).toEqual([2, 1, 0]);
    });
  });

  it('two equal texts are one', async () => {
    serve('ph', 'none');
    const url = `${FOLDER.ph}A.xml`;
    bodies.set(url, (bodies.get(url) ?? '').replace(/(<info>.*<\/info>)/, '$1$1'));
    expect(await counted(capService(), NOW)).toBe(1);
  });

  it('a skipped empty text before one marked AllClear: one count, as before', async () => {
    serveTexts('none', [{ expires: EXPIRES }], { emptyFirst: true });
    expect(await counted(capService(), NOW)).toBe(1);
  });

  it('beside a listed text the marked one is counted', async () => {
    serveTexts('none', [{ expires: EXPIRES, marked: false }, { expires: EXPIRES }]);
    const text = await alerts(capService());
    expect(text).toContain(COUNT);
    expect(text).toContain('**Headline:** Headline A0');
    expect(text).not.toContain('Headline A1');
  });

  it.each([['Cancel'], ['Update']])('a later %s that names it ends both texts', async msgType => {
    serveTexts('none', [{ expires: EARLY }, { expires: EXPIRES }]);
    const { indexUrl } = NATIONAL_CAP_FEEDS.ph;
    const first = bodies.get(`${FOLDER.ph}A.xml`) ?? '';
    const index = bodies.get(indexUrl) ?? '';
    const entry = index.slice(index.indexOf('<entry>'), index.indexOf('</feed>'));
    bodies.set(indexUrl, index.replace('</feed>', `${entry.replace('<id>A<', '<id>Z<').replace('A.xml', 'Z.xml')}</feed>`));
    bodies.set(
      `${FOLDER.ph}Z.xml`,
      first
        .replace('<identifier>A<', '<identifier>Z<')
        .replace('<msgType>Alert<', `<msgType>${msgType}<`)
        .replace('<references>none<', `<references>${OWN_TRIPLE}<`)
        .replace(EARLY, EXPIRES)
    );
    expect(await counted(capService(), FIRST_END)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// MeteoAlarm
// ---------------------------------------------------------------------------

describe('a MeteoAlarm entry marked AllClear that ends when it was sent, five minutes ahead of the clock', () => {
  const AHEAD = '2026-12-24T12:05:00+00:00';
  const answer = async (references: string): Promise<string> => {
    const info = {
      language: 'en-GB',
      event: 'frost',
      responseType: ['AllClear'],
      severity: 'Minor',
      urgency: 'Immediate',
      certainty: 'Observed',
      expires: AHEAD,
      headline: 'Headline A',
      area: [{ areaDesc: 'Kreis' }],
      parameter: [{ valueName: 'awareness_level', value: '2; yellow; Moderate' }]
    };
    const alert = { identifier: 'A', sender: ME, sent: AHEAD, status: 'Actual', msgType: 'Update', scope: 'Public', references };
    const body = JSON.stringify({ warnings: [{ uuid: 'uuid-1', alert: { ...alert, info: [info] } }] });
    const { service } = exchange({ '/api/v1/warnings/feeds-germany': body });
    return alertsAnswer('de', await service.getWarnings('de'));
  };

  it.each([['none'], [`${ME},A,${AHEAD}`], ['B']])('with the reference %s: listed', async references => {
    const text = await answer(references);
    expect(text).toContain('⚠️ **1 active warning for Germany**');
    expect(text).toContain('**Headline:** Headline A');
    expect(text).not.toContain('✅');
  });

  it('with the triple of another message: left out, and said so', async () => {
    const text = await answer(`${ME},B,${SENT}`);
    expect(text).toContain('✅ **No active weather alerts for Germany.**');
    expect(text).toContain('*1 entry not listed: Deutscher Wetterdienst marks it as no warning');
    expect(text).not.toContain('Headline A');
  });
});
