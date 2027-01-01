/**
 * Brazil: INMET writes `sent` in UTC and labels it `-03:00`. Its other times are right. The issue time is
 * corrected only when the read proves the fault, and nothing else of the warning changes.
 *
 * First the pure rule, then the shipped row through the real service and `get_alerts` (axios mocked, cache
 * on, clock injected). The times are those of documents saved on 3, 29 and 30 December 2026. Limits are
 * literals (G160).
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// CacheConfig reads this at import (G21).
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
      interceptors: { response: { use: () => undefined } }
    }))
  }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import { correctMislabelledSent } from '../../src/utils/capMislabelledUtc.js';
import type { NationalCapWarning } from '../../src/types/cap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const LABEL = '-03:00';

function warning(fields: Partial<NationalCapWarning> = {}): NationalCapWarning {
  return {
    identifier: 'urn:oid:2.49.0.0.76.0.2026.28812.1',
    sender: 'forecaster@example.invalid',
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    // 12:45:27 UTC, so 09:45:27 in Brasília
    sent: '2026-12-03T12:45:27-03:00',
    onset: '2026-12-05T00:00:00-03:00',
    expires: '2026-12-05T23:59:00-03:00',
    areaDesc: [],
    polygons: [],
    countryCode: 'br',
    ...fields
  };
}

describe('correctMislabelledSent', () => {
  it('the saved read of 3 December: only `issued` is added, and the input is unchanged', () => {
    const published = warning();
    expect(correctMislabelledSent(published, LABEL, new Date('2026-12-03T14:43:26Z'))).toEqual({
      ...warning(),
      issued: '2026-12-03T09:45:27-03:00'
    });
    expect(published).toEqual(warning());
  });

  it.each([
    // As labelled, `sent` is 15:45:27Z.
    ['30 minutes ahead exactly', '2026-12-03T15:15:27Z', false],
    ['a second more than 30 minutes ahead', '2026-12-03T15:15:26Z', true],
    ['read at the moment of the issue', '2026-12-03T12:45:27Z', true],
    ['read by a clock that is 30 minutes slow', '2026-12-03T12:15:27Z', true],
    ['too late as UTC too: another fault', '2026-12-03T12:15:26Z', false],
    ['read the next day', '2026-12-04T12:00:00Z', false]
  ])('%s', (_name, readAt, corrected) => {
    const published = warning();
    const result = correctMislabelledSent(published, LABEL, new Date(readAt));
    if (corrected) expect(result.issued).toBe('2026-12-03T09:45:27-03:00');
    else expect(result).toBe(published);
  });

  it.each([
    ['the true local time after a repair', '2026-12-03T09:45:27-03:00'],
    ['UTC labelled as UTC', '2026-12-03T12:45:27Z'],
    ['the date alone of an update', '2026-12-03T00:00:00-03:00'],
    ['another label', '2026-12-03T12:45:27-02:00'],
    ['a fraction of a second', '2026-12-03T12:45:27.0-03:00'],
    ['no seconds', '2026-12-03T12:45-03:00'],
    ['the label with no colon', '2026-12-03T12:45:27-0300'],
    ['a space for the T', '2026-12-03 12:45:27-03:00'],
    ['an hour that does not exist', '2026-12-03T24:45:27-03:00'],
    ['no send time', undefined]
  ])('%s is never corrected, whenever it is read', (_name, sent) => {
    const published = warning({ sent });
    for (let ms = Date.parse('2026-12-02T18:00:00Z'); ms < Date.parse('2026-12-04T06:00:00Z'); ms += 900_000) {
      const result = correctMislabelledSent(published, LABEL, new Date(ms));
      // Before the true issue nobody can have the document: those reads prove nothing about it.
      if (sent?.startsWith('2026-12-03T09:45') && ms < Date.parse('2026-12-03T12:45:27Z')) continue;
      expect(result).toBe(published);
    }
  });

  it('a day that does not exist is not read as the day after the month', () => {
    // `Date.UTC` gives both stamps the same moment.
    const readAt = new Date('2026-12-01T13:00:00Z');
    const real = correctMislabelledSent(warning({ sent: '2026-12-01T12:45:27-03:00' }), LABEL, readAt);
    expect(real.issued).toBe('2026-12-01T09:45:27-03:00');
    const published = warning({ sent: '2026-11-31T12:45:27-03:00' });
    expect(correctMislabelledSent(published, LABEL, readAt)).toBe(published);
  });

  it.each(['Update', 'Cancel', 'Ack', 'alert', undefined])('a message of type %s is not a first one: as published', msgType => {
    const published = warning({ msgType });
    expect(correctMislabelledSent(published, LABEL, new Date('2026-12-03T14:43:26Z'))).toBe(published);
  });

  it('an onset three hours before `sent` proves nothing', () => {
    const published = warning({ sent: '2026-12-29T21:50:33-03:00', onset: '2026-12-29T18:52:00-03:00' });
    expect(correctMislabelledSent(published, LABEL, new Date('2026-12-30T12:00:00Z'))).toBe(published);
  });
});

const INDEX = NATIONAL_CAP_FEEDS.br.indexUrl;
const BAHIA = { latitude: -12.5, longitude: -43 };
const bodies = new Map<string, string>();
let clock = 0;

interface Doc {
  sent: string;
  msgType?: string;
  references?: string;
}

function serve(docs: Record<string, Doc>): void {
  const items = Object.keys(docs).map(
    id => `<item><title>Aviso</title><link>${INDEX}/${id}</link><guid>${INDEX}/${id}</guid><pubDate>Wed, 30 Dec 2026 10:00:00 +0000</pubDate></item>`
  );
  bodies.set(INDEX, `<rss version="2.0"><channel><title>INMET</title><link>https://avisos.inmet.gov.br</link>${items.join('')}</channel></rss>`);
  for (const [id, doc] of Object.entries(docs)) {
    bodies.set(
      `${INDEX}/${id}`,
      '<?xml version="1.0" encoding="UTF-8"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
        `<identifier>${id}</identifier><sender>forecaster@example.invalid</sender><sent>${doc.sent}</sent>` +
        `<status>Actual</status><msgType>${doc.msgType ?? 'Alert'}</msgType><scope>Public</scope>` +
        (doc.references ? `<references>${doc.references}</references>` : '') +
        '<info><language>pt-BR</language><category>Met</category><event>Baixa Umidade</event><urgency>Future</urgency>' +
        '<severity>Moderate</severity><certainty>Likely</certainty><onset>2026-12-30T10:00:00-03:00</onset>' +
        `<expires>2026-12-30T21:00:00-03:00</expires><headline>Aviso ${id}</headline>` +
        '<area><areaDesc>Bahia</areaDesc><polygon>-14,-44 -14,-42 -11,-42 -11,-44 -14,-44</polygon></area></info></alert>'
    );
  }
}

async function alerts(cap: NationalCapService, detail: 'summary' | 'standard' | 'full' = 'standard'): Promise<string> {
  const out = await handleGetAlerts(
    { ...BAHIA, detail },
    { getAlerts: async () => ({ features: [] }) } as unknown as NOAAService,
    { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore,
    {} as unknown as GeocodingService, {} as unknown as MeteoAlarmService, undefined, nominatimAnswering('br'), undefined, cap
  );
  expect(out).not.toHaveProperty('isError');
  return out.content[0].text;
}
const service = (): NationalCapService => new NationalCapService({ now: () => new Date(clock) });

const FIRST = '2026-12-29T11:56:47-03:00';
const SOON = Date.parse('2026-12-29T12:30:00Z');
const LATER = Date.parse('2026-12-29T18:00:00Z');
const NOTE = "*INMET's feed labels the UTC time of issue as Brasília time.";

describe('the shipped Brazilian feed through get_alerts', () => {
  beforeEach(() => {
    bodies.clear();
    mockGet.mockReset();
    mockGet.mockImplementation(async (url: string) => {
      const data = bodies.get(url);
      if (data === undefined) throw new Error(`unexpected URL in test: ${url}`);
      return { data, status: 200 };
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('read soon after the issue: the true issue time, the note and the footer; start and end as published', async () => {
    serve({ a: { sent: FIRST } });
    clock = SOON;
    const text = await alerts(service());
    expect(text).toContain('**Issued:** 2026-12-29 08:56 (-03:00)\n');
    expect(text).toContain('**Onset:** 2026-12-30 10:00 (-03:00)\n');
    expect(text).toContain('**Expires:** 2026-12-30 21:00 (-03:00)\n');
    expect(text).toContain(`${NOTE} The issue time below is corrected to Brasília time. All other times are as published.*`);
    expect(text).toContain('alert text shown unmodified as issued, issue times corrected as stated above.*');
    expect(text).not.toContain('Argentin');
  });

  it('read later: as published, with no note', async () => {
    serve({ a: { sent: FIRST } });
    clock = LATER;
    const text = await alerts(service());
    expect(text).toContain('**Issued:** 2026-12-29 11:56 (-03:00)\n');
    expect(text).not.toContain('Brasília');
    expect(text).toContain('alerts shown unmodified as issued, times as published.*');
  });

  it('read back from the cache: the same issue time, also when a new read would prove nothing', async () => {
    serve({ a: { sent: FIRST } });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const cap = service();
      // The list and the document from the cache at 12:31Z; at 18:00Z the list is read again, and the document is not.
      for (const [at, requests] of [[SOON, 2], [SOON + 60_000, 2], [LATER, 3]]) {
        // The clock of the cache and that of the service move together (G306).
        clock = at;
        vi.setSystemTime(at);
        const text = await alerts(cap);
        expect(text).toContain('**Issued:** 2026-12-29 08:56 (-03:00)\n');
        expect(text).toContain(NOTE);
        expect(mockGet).toHaveBeenCalledTimes(requests);
      }
      expect(await alerts(service())).toContain('**Issued:** 2026-12-29 11:56 (-03:00)\n');
    } finally {
      vi.useRealTimers();
    }
  });

  it('an update beside it has only a date: it stays, and the note counts one of two', async () => {
    serve({ a: { sent: FIRST }, b: { sent: '2026-12-29T00:00:00-03:00', msgType: 'Update' } });
    clock = SOON;
    const text = await alerts(service());
    expect(text).toContain('**Issued:** 2026-12-29 00:00 (-03:00)\n');
    expect(text).toContain('The issue times of 1 of the 2 warnings below are corrected to Brasília time; the others are shown as published.');
  });

  it('an update with a clock time is printed as published, and the note counts the first message alone', async () => {
    serve({ a: { sent: FIRST }, b: { sent: FIRST, msgType: 'Update' } });
    clock = SOON;
    const text = await alerts(service());
    expect(text).toContain('**Issued:** 2026-12-29 08:56 (-03:00)\n');
    expect(text).toContain('**Issued:** 2026-12-29 11:56 (-03:00)\n');
    expect(text).toContain('The issue times of 1 of the 2 warnings below are corrected');
  });

  it('a reference still names the message by its published `sent`: a cancelled warning is gone', async () => {
    const cancel = (sent: string): Doc => ({
      sent: '2026-12-29T00:00:00-03:00', msgType: 'Cancel', references: `forecaster@example.invalid,a,${sent}`
    });
    clock = SOON;
    serve({ a: { sent: FIRST }, b: cancel(FIRST) });
    expect(await alerts(service())).toContain('✅');
    // The corrected time names no message.
    serve({ a: { sent: FIRST }, b: cancel('2026-12-29T08:56:47-03:00') });
    expect(await alerts(service())).toContain('**Headline:** Aviso a');
  });

  it('the correction decides nothing: without it the answer has the same warnings, counts and order', async () => {
    // Same severity and end, so the order of the index decides; a cancelled one, and one under two addresses.
    serve({
      a: { sent: FIRST },
      b: { sent: '2026-12-29T12:10:00-03:00' },
      c: { sent: '2026-12-29T12:20:00-03:00' },
      d: { sent: '2026-12-29T00:00:00-03:00', msgType: 'Cancel', references: 'forecaster@example.invalid,c,2026-12-29T12:20:00-03:00' },
      e: { sent: '2026-12-29T00:00:00-03:00', msgType: 'Update', references: `forecaster@example.invalid,a,${FIRST}` }
    });
    clock = SOON;
    const { sentUtcStampedAs, ...plain } = NATIONAL_CAP_FEEDS.br;
    expect(sentUtcStampedAs).toBe('-03:00');
    const asPublished = (): NationalCapService => new NationalCapService({ feeds: { br: plain }, now: () => new Date(clock) });
    const { warnings, ...counts } = await service().getWarnings('br');
    const published = await asPublished().getWarnings('br');
    expect(warnings.some(({ issued }) => issued !== undefined)).toBe(true);
    expect({ ...counts, warnings: warnings.map(entry => ({ ...entry, issued: undefined })) }).toEqual(published);
    const rest = (text: string): string[] =>
      text.split('\n').filter(line => line !== '' && !/^(\*\*Issued:|\*INMET's feed labels|\*Data source:)/.test(line));
    for (const detail of ['summary', 'standard', 'full'] as const) {
      expect(rest(await alerts(service(), detail))).toEqual(rest(await alerts(asPublished(), detail)));
    }
  });
});
