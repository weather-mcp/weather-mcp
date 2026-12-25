/** Station reports with a part missing: METAR clouds and weather, a blank weather text, and an empty past row. */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { handleGetCurrentConditions } from '../../src/handlers/currentConditionsHandler.js';
import { handleGetHistoricalWeather } from '../../src/handlers/historicalWeatherHandler.js';
import { textOf } from '../helpers/toolResult.js';

const NOW = new Date('2026-12-23T18:00:00Z');
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: NOW }); });
afterEach(() => { vi.useRealTimers(); });

const NONE = {} as never;
const NCEI = { isAvailable: () => false } as never;
const SEATTLE = { latitude: 47.6062, longitude: -122.3321 };

async function metar(fields: Record<string, unknown>): Promise<string> {
  const now = new Date().toISOString();
  const report = {
    icaoId: 'KSEA', name: 'Seattle-Tacoma Intl', lat: 47.61, lon: -122.33, elev: 130,
    obsTime: Math.round(Date.now() / 1000) - 1200, reportTime: now, receiptTime: now, rawOb: 'METAR KSEA',
    metarType: 'METAR', temp: 20, dewp: 10, wdir: 190, wspd: 6, altim: 1015, visib: 10, clouds: [], ...fields
  };
  return textOf(await handleGetCurrentConditions(
    { ...SEATTLE, source: 'metar' }, NONE, NONE, NCEI, NONE, NONE, undefined,
    { getMetarsInBoundingBox: async () => [report] } as never
  ));
}
const line = (text: string, label: string): string | undefined => text.split('\n').find(l => l.startsWith(`**${label}:**`));

describe('a METAR cloud layer with no cover', () => {
  it.each([[null], [''], [' '], [undefined]])('cover %j: the base, and that no cover was given', async cover => {
    expect(line(await metar({ clouds: [{ cover, base: 700 }] }), 'Sky')).toBe('**Sky:** Cloud at 700ft (cover not given)');
  });

  it('beside a layer that can be read', async () => {
    const text = await metar({ clouds: [{ cover: null, base: 700 }, { cover: 'OVC', base: 2000 }, { cover: '', base: null }] });
    expect(line(text, 'Sky')).toBe('**Sky:** Cloud at 700ft (cover not given), Overcast at 2000ft');
  });

  it('with no base either, there is no sky line', async () => {
    expect(line(await metar({ clouds: [{ cover: null, base: null }, {}, null] }), 'Sky')).toBeUndefined();
  });
});

describe('METAR weather', () => {
  it.each([
    ['+FC', 'Tornado or waterspout'],
    ['+VCFC', 'Tornado or waterspout in the vicinity'],
    ['+FCRA', 'Tornado or waterspout with rain'],
    ['+FCTSRA BR', 'Tornado or waterspout with thunderstorm rain, mist'],
    ['-FC', 'Funnel cloud'],
    ['-FCRA', 'Funnel cloud rain'],
    ['FC', 'Funnel cloud'],
    ['VCFC', 'Funnel cloud in the vicinity'],
    ['+RA', 'Heavy rain'],
    ['-VCSH', 'Light showers in the vicinity'],
    ['+TSRA', 'Heavy thunderstorm rain']
  ])('%s', async (wxString, expected) => {
    expect(line(await metar({ wxString }), 'Weather')).toBe(`**Weather:** ${expected}`);
  });

  it.each([[' '], [''], [null], [undefined]])('%j has no line', async wxString => {
    expect(line(await metar({ wxString }), 'Weather')).toBeUndefined();
  });
});

describe('the weather text of a NOAA report', () => {
  const observed = async (textDescription: unknown): Promise<string> => {
    const station = {
      properties: { '@id': 'https://api.weather.gov/stations/KAAA', stationIdentifier: 'KAAA', name: 'Alpha', timeZone: 'America/Los_Angeles' }
    };
    const noaa = {
      getStations: vi.fn().mockResolvedValue({ features: [station] }),
      getLatestObservation: vi.fn().mockResolvedValue({
        properties: {
          station: 'https://api.weather.gov/stations/KAAA', timestamp: new Date().toISOString(), textDescription,
          temperature: { unitCode: 'wmoUnit:degC', value: 20 }
        }
      })
    };
    return textOf(await handleGetCurrentConditions({ ...SEATTLE, source: 'noaa' }, noaa as never, NONE, NCEI, NONE, NONE));
  };

  it('has a line', async () => {
    expect(line(await observed('Cloudy'), 'Conditions')).toBe('**Conditions:** Cloudy');
  });
  it.each([[' '], ['']])('%j has none', async text => {
    expect(line(await observed(text), 'Conditions')).toBeUndefined();
  });
});

describe('a past row with nothing to print', () => {
  const EMPTY = '- *This report gives no temperature, conditions, wind, humidity or pressure.*';
  const row = async (fields: Record<string, unknown>): Promise<{ lines: string[]; text: string }> => {
    const timestamp = new Date(Date.now() - 24 * 3_600_000).toISOString();
    const date = timestamp.slice(0, 10);
    const features = [
      { properties: { timestamp, ...fields } },
      { properties: { timestamp, temperature: { unitCode: 'wmoUnit:degC', value: 20 } } }
    ];
    const text = textOf(await handleGetHistoricalWeather(
      { ...SEATTLE, start_date: date, end_date: date },
      { getHistoricalObservations: async () => ({ features }) } as never, NONE, NONE, NONE
    ));
    return { text, lines: text.split('\n## ')[1]!.trimEnd().split('\n').slice(1) };
  };

  it.each<[string, Record<string, unknown>]>([
    ['no values', {}],
    ['null values', { temperature: { value: null }, textDescription: null }],
    ['only a visibility', { visibility: { unitCode: 'wmoUnit:m', value: 16000 } }],
    ['a weather text of one space', { textDescription: ' ' }]
  ])('%s: says so, and still counts', async (_name, fields) => {
    const { lines, text } = await row(fields);
    expect(lines).toEqual([EMPTY]);
    expect(text).toMatch(/^- \*\*Number of observations:\*\* 2$/m);
    expect(text.split(EMPTY)).toHaveLength(2);
  });

  it('one value is enough', async () => {
    expect((await row({ textDescription: 'Fog' })).lines).toEqual(['- **Conditions:** Fog']);
  });
});
