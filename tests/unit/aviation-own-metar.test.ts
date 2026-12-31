/** get_aviation_weather: a station that sends METAR and has no TAF shows its own report beside the nearest airport's TAF. */
import { it, expect, vi } from 'vitest';
import { handleGetAviationWeather } from '../../src/handlers/aviationWeatherHandler.js';
import type { AviationWeatherService } from '../../src/services/aviationWeather.js';
import { textOf } from '../helpers/toolResult.js';

const NONE = {} as never;
const NOW = Date.parse('2026-11-28T18:00:00Z');
const report = (id: string, minutesOld = 9) => ({ icaoId: id, obsTime: NOW / 1000 - minutesOld * 60, rawOb: `METAR ${id} 27015KT 10SM` });
const taf = (id: string, lat: number, lon: number) => ({
  icaoId: id, name: 'Dulles', lat, lon, rawTAF: `TAF ${id} 18010KT`, validTimeFrom: NOW / 1000, validTimeTo: NOW / 1000 + 86_400, fcsts: []
});

type Answer = object | null | Error;
async function ask(metars: Record<string, Answer>, { tafs = [taf('KIAD', 38.94, -77.46)] as object[] | Error, own = null as object | null, ...more } = {} as { tafs?: object[] | Error; own?: object | null; siteType?: string[] | null }) {
  // An absent `siteType` is the usual one; a given `undefined` stays a record without it.
  const siteType = 'siteType' in more ? more.siteType : ['METAR'];
  const settle = (value: unknown) => (value instanceof Error ? Promise.reject(value) : Promise.resolve(value));
  const getMetarByStation = vi.fn((id: string) => settle(metars[id] ?? null));
  const service = {
    getStationInfo: () => settle({ icaoId: 'KGAI', site: 'Gaithersburg', lat: 39.17, lon: -77.17, siteType }),
    getTafByStation: () => settle(own), getTafsInBoundingBox: () => settle(tafs), getMetarByStation,
    getPirepsInBoundingBox: () => settle([]), getSigmets: () => settle([]), getGAirmets: () => settle([])
  } as unknown as AviationWeatherService;
  const text = textOf(await handleGetAviationWeather({ station: 'KGAI' }, service, NONE, NONE, () => new Date(NOW)));
  return { text, headings: text.split('\n').filter(line => /^## (TAF|Latest)/.test(line)), asked: getMetarByStation.mock.calls.map(call => call[0]) };
}

it('shows both reports, each under its own station, and says whose TAF it is', async () => {
  const { text, headings, asked } = await ask({ KGAI: report('KGAI', 180), KIAD: report('KIAD') });
  expect(headings).toEqual(['## TAF — Dulles (KIAD)', '## Latest METAR — KGAI (3 hours ago)', '## Latest METAR — KIAD']);
  expect(text).toContain('No current TAF is published for KGAI. The nearest TAF airport is KIAD, ');
  expect(text).toContain('## Latest METAR — KGAI (3 hours ago)\n\n```\nMETAR KGAI 27015KT 10SM\n```\n\n## Latest METAR — KIAD\n\n```\nMETAR KIAD ');
  expect(asked).toEqual(['KGAI', 'KIAD']);
});

it('shows its own report when no TAF airport is near', async () => {
  expect((await ask({ KGAI: report('KGAI') }, { tafs: [] })).headings).toEqual(['## TAF', '## Latest METAR — KGAI']);
});

it('says that its own report could not be retrieved', async () => {
  const { text } = await ask({ KGAI: new Error('boom'), KIAD: report('KIAD') });
  expect(text).toContain('## Latest METAR — KGAI\n\nMETAR for KGAI could not be retrieved.\n\n## Latest METAR — KIAD\n\n```');
});

it('is as before for a station with neither', async () => {
  const before = ['## TAF — Dulles (KIAD)', '## Latest METAR — KIAD'];
  expect((await ask({ KIAD: report('KIAD') })).headings).toEqual(before);
});

it.each(['', '   ', '\n\t', '\u0000\u200b'])('a report with nothing to read in it (%j) is none', async (rawOb) => {
  const empty = await ask({ KGAI: { ...report('KGAI'), rawOb }, KIAD: report('KIAD') });
  expect(empty.headings).toEqual(['## TAF — Dulles (KIAD)', '## Latest METAR — KIAD']);
  expect((await ask({ KIAD: { ...report('KIAD'), rawOb } })).text).toContain('## Latest METAR — KIAD\n\nNo current METAR for KIAD.');
});

it.each<[string, string[] | null | undefined]>([['null', null], ['missing', undefined], ['empty', []], ['without METAR', ['SYNOP']]])(
  'asks for its own report also when the list in its record is %s', async (_name, siteType) => {
    const { headings, asked } = await ask({ KGAI: report('KGAI'), KIAD: report('KIAD') }, { siteType });
    expect(headings).toEqual(['## TAF — Dulles (KIAD)', '## Latest METAR — KGAI', '## Latest METAR — KIAD']);
    expect(asked).toEqual(['KGAI', 'KIAD']);
    expect((await ask({ KIAD: report('KIAD') }, { siteType })).headings).toEqual(['## TAF — Dulles (KIAD)', '## Latest METAR — KIAD']);
  });

it('a TAF whose code has spaces around it is the own one, and its report is asked for once', async () => {
  const { text, headings, asked } = await ask({ KGAI: report('KGAI') }, { tafs: [taf(' KGAI ', 39.17, -77.17)] });
  expect(asked).toEqual(['KGAI']);
  expect(headings).toEqual(['## TAF — Dulles (KGAI)', '## Latest METAR — KGAI']);
  expect(text).not.toContain('No current TAF is published');
});

it('asks once for a station with a TAF, and not at all when the TAF lookup failed', async () => {
  const own = await ask({ KGAI: report('KGAI') }, { siteType: ['METAR', 'TAF'], own: taf('KGAI', 39.17, -77.17) });
  expect(own.asked).toEqual(['KGAI']);
  expect(own.headings).toEqual(['## TAF — Dulles (KGAI)', '## Latest METAR — KGAI']);
  expect((await ask({ KGAI: report('KGAI') }, { tafs: new Error('boom') })).asked).toEqual([]);
});
