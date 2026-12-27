/**
 * Tanzania's warnings for two periods, as recorded: the office sends the warning for the next period as an `Update` of
 * the running one, hours before that one ends. Both must be listed until then (plan-cap-early-updates).
 *
 * The real `NationalCapService` behind the axios seam, then get_alerts and get_weather_summary. Identifiers, times and
 * references are the recorded ones; the texts are shortened, and the sender is a placeholder, because the real ones are
 * mail addresses.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn<(url: string) => Promise<{ status: number; data: string }>>() }));
vi.mock('axios', () => ({
  default: { create: vi.fn(() => ({ get: mockGet, interceptors: { response: { use: vi.fn() } } })) }
}));

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { NationalCapService } from '../../src/services/nationalCap.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

const SENDER = 'forecaster@example.invalid';
const PREFIX = 'urn:oid:2.49.0.1.834.0.';
const DAR_ES_SALAAM = { latitude: -6.7924, longitude: 39.2083 };

type Feed = 'en' | 'sw';
type Period = readonly [onset: string, expires: string];
interface Doc {
  feed: Feed;
  id: string;
  sent: string;
  type: 'Alert' | 'Update' | 'Cancel';
  names: string[];
  period: Period;
  text: string;
}
const doc = (feed: Feed, id: string, sent: string, type: Doc['type'], names: string[], period: Period, text: string): Doc =>
  ({ feed, id, sent: `${sent}+03:00`, type, names, period, text });

const RUNNING: Period = ['2025-10-26T21:00:00+03:00', '2025-10-28T20:59:00+03:00'];
const NEXT: Period = ['2025-10-28T21:00:00+03:00', '2025-10-29T20:59:00+03:00'];
const RAIN = 'Heavy rain: Tanga, Dar es Salaam, Pwani, Morogoro.';
const RAIN_NEXT = 'Heavy rain: Arusha, Kilimanjaro, Manyara, Tanga, Unguja, Pemba.';
const WAVES = 'Large waves of 2 m along the coast.';
const MVUA = 'Mvua kubwa: Tanga, Dar es Salaam, Pwani, Morogoro.';
const MVUA_NEXT = 'Mvua kubwa: Arusha, Kilimanjaro, Manyara, Tanga, Unguja, Pemba.';
const MAWIMBI = 'Mawimbi makubwa ya mita 2 katika pwani.';
const FIRST = 'issued on 24 October';

const OCTOBER: Doc[] = [
  doc('en', '2025.10.24.12.25.54', '2025-10-24T15:25:54', 'Alert', [], RUNNING, `Rain ${FIRST}`),
  doc('en', '2025.10.24.12.32.33', '2025-10-24T15:32:33', 'Alert', [], RUNNING, `Waves ${FIRST}`),
  doc('en', '2025.10.27.11.22.55', '2025-10-27T14:22:55', 'Update', ['2025.10.24.12.32.33'], RUNNING, WAVES),
  doc('en', '2025.10.27.11.27.28', '2025-10-27T14:27:28', 'Update', ['2025.10.24.12.25.54'], RUNNING, RAIN),
  doc('en', '2025.10.28.10.50.18', '2025-10-28T13:50:18', 'Update', ['2025.10.27.11.27.28', '2025.10.24.12.25.54'], NEXT, RAIN_NEXT),
  doc('en', '2025.10.28.10.51.42', '2025-10-28T13:51:42', 'Cancel', ['2025.10.27.11.22.55', '2025.10.24.12.32.33'], RUNNING, 'Cancelled.'),
  doc('sw', '2025.10.24.12.40.0', '2025-10-24T15:40:00', 'Alert', [], RUNNING, `Mvua ${FIRST}`),
  doc('sw', '2025.10.24.12.48.8', '2025-10-24T15:48:08', 'Alert', [], RUNNING, `Mawimbi ${FIRST}`),
  doc('sw', '2025.10.27.11.32.26', '2025-10-27T14:32:26', 'Update', ['2025.10.24.12.48.8'], RUNNING, MAWIMBI),
  doc('sw', '2025.10.27.11.35.11', '2025-10-27T14:35:11', 'Update', ['2025.10.24.12.40.0'], RUNNING, MVUA),
  doc('sw', '2025.10.28.10.55.59', '2025-10-28T13:55:59', 'Update', ['2025.10.27.11.35.11', '2025.10.24.12.40.0'], NEXT, MVUA_NEXT),
  doc('sw', '2025.10.28.10.59.17', '2025-10-28T13:59:17', 'Cancel', ['2025.10.27.11.32.26', '2025.10.24.12.48.8'], RUNNING, 'Imefutwa.')
];

const WIND_1: Period = ['2026-08-13T21:00:00+03:00', '2026-08-15T20:59:00+03:00'];
const WIND_2: Period = ['2026-08-15T21:00:00+03:00', '2026-08-16T20:59:00+03:00'];
const EARLIER: Period = ['2026-08-14T21:00:00+03:00', '2026-08-15T20:59:00+03:00'];
const AUGUST: Doc[] = [
  doc('sw', '2026.8.11.13.17.40', '2026-08-11T16:17:40', 'Alert', [], EARLIER, 'Upepo, toleo la kwanza.'),
  doc('sw', '2026.8.12.12.15.36', '2026-08-12T15:15:36', 'Update', ['2026.8.11.13.17.40'], WIND_1, 'Upepo, tarehe 13 hadi 15.'),
  doc('sw', '2026.8.12.12.18.3', '2026-08-12T15:18:03', 'Update', ['2026.8.12.12.15.36', '2026.8.11.13.17.40'], WIND_2, 'Upepo, tarehe 15 hadi 16.'),
  doc('en', '2026.8.11.12.50.35', '2026-08-11T15:50:35', 'Alert', [], EARLIER, 'Wind, first version.'),
  doc('en', '2026.8.12.12.2.39', '2026-08-12T15:02:39', 'Update', ['2026.8.11.12.50.35'], WIND_1, 'Wind, 13 to 15 August.'),
  doc('en', '2026.8.12.12.8.56', '2026-08-12T15:08:56', 'Alert', [], WIND_2, 'Wind, 15 to 16 August.')
];

const BUCKET = 'https://cap-sources.s3.amazonaws.com';
const url = ({ feed, id }: Doc): string => `${BUCKET}/tz-tma-${feed}/${id}.xml`;

function xml({ feed, id, sent, type, names, period, text }: Doc, all: Doc[]): string {
  const references = names.map(name => {
    const named = all.find(other => other.id === name);
    if (!named) throw new Error(`no such message: ${name}`);
    return `${SENDER},${PREFIX}${name},${named.sent}`;
  });
  return (
    `<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2"><cap:identifier>${PREFIX}${id}</cap:identifier>` +
    `<cap:sender>${SENDER}</cap:sender><cap:sent>${sent}</cap:sent><cap:status>Actual</cap:status><cap:msgType>${type}</cap:msgType>` +
    (references.length > 0 ? `<cap:references>${references.join(' ')}</cap:references>` : '') +
    `<cap:info><cap:language>${feed}</cap:language><cap:event>Warning</cap:event><cap:severity>Moderate</cap:severity>` +
    `<cap:onset>${period[0]}</cap:onset><cap:expires>${period[1]}</cap:expires><cap:description>${text}</cap:description>` +
    '<cap:area><cap:areaDesc>Tanzania</cap:areaDesc></cap:area></cap:info></cap:alert>'
  );
}

/** The feeds as they stood at `now`, the newest message first. */
function serve(all: Doc[], now: string): void {
  const sent = all.filter(d => Date.parse(d.sent) <= Date.parse(now)).sort((a, b) => Date.parse(b.sent) - Date.parse(a.sent));
  const replies = new Map(sent.map(d => [url(d), xml(d, all)]));
  for (const feed of ['en', 'sw']) {
    const link = `${BUCKET}/tz-tma-${feed}/rss.xml`;
    const items = sent.filter(d => d.feed === feed).map(d => `<item><title>t</title><link>${url(d)}</link><guid>${d.id}</guid></item>`);
    replies.set(link, `<rss version="2.0"><channel><title>Latest alerts</title><link>${link}</link><language>en</language>${items.join('')}</channel></rss>`);
  }
  mockGet.mockImplementation(async address => {
    const data = replies.get(address);
    if (data === undefined) throw new Error(`not expected: ${address}`);
    return { status: 200, data };
  });
  vi.setSystemTime(new Date(now));
}

const store = { get: () => undefined, getAll: () => ({}) } as unknown as LocationStore;
/** A country that must never reach any other source. */
const none = {} as unknown;

async function alerts(all: Doc[], now: string): Promise<string> {
  serve(all, now);
  const result = await handleGetAlerts(
    { ...DAR_ES_SALAAM, detail: 'standard' },
    none as NOAAService, store, none as GeocodingService, none as MeteoAlarmService, undefined, nominatimAnswering('tz'), undefined,
    new NationalCapService({ now: () => new Date(), backoffJitter: () => 0.5 })
  );
  expect(result).not.toHaveProperty('isError');
  return result.content[0].text;
}

async function summary(all: Doc[], now: string, detail?: string): Promise<string> {
  serve(all, now);
  const result = await handleGetWeatherSummary(
    { ...DAR_ES_SALAAM, include: ['alerts'], ...(detail === undefined ? {} : { detail }) },
    none as NOAAService, none as OpenMeteoService, none as NCEIService, store, none as GeocodingService, none as MeteoAlarmService,
    undefined, nominatimAnswering('tz'), undefined,
    new NationalCapService({ now: () => new Date(), backoffJitter: () => 0.5 })
  );
  return result.content[0].text;
}

/** The descriptions of the listed warnings, sorted. */
const listed = (text: string): string[] =>
  [...text.matchAll(/\*\*Description:\*\*\n```\n([^\n]*)\n```/g)].map(([, description]) => description).sort();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  mockGet.mockReset();
  for (const method of ['info', 'warn'] as const) vi.spyOn(logger, method).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('get_alerts for Dar es Salaam', () => {
  it.each<[string, Doc[], string, string[]]>([
    ['28 October, 13:45, before the next period is announced (control)', OCTOBER, '2025-10-28T13:45:00+03:00', [RAIN, WAVES, MVUA, MAWIMBI]],
    ['28 October, 14:00: the running rain and the next one, and the waves are cancelled', OCTOBER, '2025-10-28T14:00:00+03:00', [RAIN, RAIN_NEXT, MVUA, MVUA_NEXT]],
    ['28 October, 21:30: the next one only', OCTOBER, '2025-10-28T21:30:00+03:00', [RAIN_NEXT, MVUA_NEXT]],
    [
      '14 August, 12:00: both periods, without the first version', AUGUST, '2026-08-14T12:00:00+03:00',
      ['Wind, 13 to 15 August.', 'Wind, 15 to 16 August.', 'Upepo, tarehe 13 hadi 15.', 'Upepo, tarehe 15 hadi 16.']
    ],
    ['15 August, 21:30: the second period only', AUGUST, '2026-08-15T21:30:00+03:00', ['Wind, 15 to 16 August.', 'Upepo, tarehe 15 hadi 16.']]
  ])('%s', async (_name, all, now, expected) => {
    const text = await alerts(all, now);
    expect(listed(text)).toEqual([...expected].sort());
    expect(text).not.toContain('✅');
    expect(text).not.toContain(FIRST);
  });

  it('a cancellation that is dated for the next period still ends the running waves', async () => {
    const moved = OCTOBER.map(d => (d.type === 'Cancel' ? { ...d, period: NEXT } : d));
    expect(listed(await alerts(moved, '2025-10-28T14:00:00+03:00'))).toEqual([RAIN, RAIN_NEXT, MVUA, MVUA_NEXT].sort());
  });
});

describe('get_weather_summary on 28 October, 14:00', () => {
  const now = '2025-10-28T14:00:00+03:00';

  it('counts both periods in both languages at its default detail', async () => {
    const text = await summary(OCTOBER, now);
    expect(text).toContain('Moderate: 4');
    expect(text).not.toContain('✅');
  });

  it('shows both at full detail', async () => {
    expect(listed(await summary(OCTOBER, now, 'full'))).toEqual([RAIN, RAIN_NEXT, MVUA, MVUA_NEXT].sort());
  });
});
