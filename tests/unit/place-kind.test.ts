/** The kind of place in search_location: the word of OpenStreetMap, never a guessed administrative level. */
import { describe, it, expect } from 'vitest';
import { placeKind } from '../../src/utils/placeKind.js';
import { handleSearchLocation } from '../../src/handlers/locationHandler.js';
import { GeocodingService } from '../../src/services/geocoding.js';

describe('placeKind', () => {
  it.each([
    [{ class: 'boundary', type: 'administrative', addresstype: 'country' }, 'Country'],
    [{ class: 'boundary', type: 'administrative', addresstype: 'state' }, 'State'],
    [{ class: 'boundary', type: 'administrative', addresstype: 'city' }, 'City'],
    [{ class: 'boundary', type: 'administrative' }, 'Administrative area'],
    [{ class: 'boundary', type: 'administrative', addresstype: 'administrative' }, 'Administrative area'],
    [{ class: 'place', type: 'town', addresstype: 'town' }, 'Town'],
    [{ class: 'waterway', type: 'river', addresstype: 'river' }, 'River'],
    [{ class: 'highway', type: 'primary', addresstype: 'road' }, 'Road'],
    [{ class: 'highway', type: 'primary' }, undefined],
    [{ class: 'building', type: 'yes', addresstype: 'building' }, 'Building'],
    [{ class: 'place', type: 'isolated_dwelling' }, 'Isolated dwelling'],
    [{ type: 'yes' }, undefined],
    [{ type: 7, addresstype: null }, undefined],
    [{ type: '**x**' }, undefined],
    [{}, undefined]
  ])('%o is %s', (item, kind) => { expect(placeKind(item)).toBe(kind); });
});

describe('search_location', () => {
  const search = async (nominatim: unknown[], openmeteo: unknown[] = []): Promise<string> => {
    const service = new GeocodingService();
    const internals = service as unknown as Record<string, { client: { get: unknown } }>;
    internals.nominatim.client.get = () => Promise.resolve({ data: nominatim });
    internals.openmeteo.client.get = () => Promise.resolve({ data: { results: openmeteo } });
    return (await handleSearchLocation({ query: `Kind ${Math.random()}` }, service)).content[0].text;
  };

  it('a country and a city read as such', async () => {
    const row = (addresstype: string, name: string): unknown =>
      ({ lat: '46.6', lon: '1.9', class: 'boundary', type: 'administrative', addresstype, name, display_name: name, address: { country_code: 'fr' } });
    const text = await search([row('country', 'France'), row('city', 'Paris')]);
    expect(text.match(/\*\*Type:\*\* .*/g)).toEqual(['**Type:** Country', '**Type:** City']);
  });

  it('GeoNames codes of the other source have plain words', async () => {
    const row = (feature_code: string): unknown => ({ name: 'X', latitude: 1, longitude: 2, country_code: 'FR', feature_code });
    const text = await search([], [row('PCLI'), row('ADM1'), row('PPLC')]);
    expect(text.match(/\*\*Type:\*\* .*/g)).toEqual(['**Type:** Country', '**Type:** State, province or region', '**Type:** National capital']);
  });

  const GOOD = { lat: '48.85', lon: '2.35', name: 'Paris', display_name: 'Paris, France' };
  const FALLBACK = { name: 'Paris', latitude: 48.5, longitude: 2.5, country: 'France', country_code: 'fr', feature_code: 'PPLC' };

  it.each([
    ['no coordinates', { display_name: 'Paris' }], ['nothing', {}], ['null', null], ['a text', 'Paris'],
    ['no name', { lat: '1', lon: '2' }], ['a blank name', { ...GOOD, name: '', display_name: ' ' }],
    ['a latitude out of range', { ...GOOD, lat: '91' }], ['a longitude out of range', { ...GOOD, lon: '-181' }], ['no number', { ...GOOD, lat: 'x' }],
    ['a number with letters', { ...GOOD, lat: '12oops' }], ['a list as longitude', { ...GOOD, lon: [2, 3] }], ['a blank coordinate', { ...GOOD, lon: ' ' }]
  ])('a Nominatim row with %s: the next source is asked, and a good row beside it answers', async (_name, row) => {
    expect(await search([row], [FALLBACK])).toContain('48.5000°, 2.5000°');
    const beside = await search([row, GOOD], [FALLBACK]);
    expect(beside).toContain('48.8500°, 2.3500°');
    expect(beside).not.toContain('NaN');
    expect(beside).not.toContain('## 2.');
  });

  it.each([
    ['text', {}, '48.8500°, 2.3500°'], ['numbers', { lat: 48.85, lon: 2.35 }, '48.8500°, 2.3500°'],
    ['whole and signed text', { lat: '-33', lon: '+151.0' }, '-33.0000°, 151.0000°'], ['zero', { lat: '0', lon: '-0.0' }, '0.0000°, '],
    ['a power of ten', { lat: '5e-05', lon: '2.35' }, '0.0001°, 2.3500°'],
    ['an empty name', { name: '' }, '48.8500°, 2.3500°'], ['a blank name', { name: ' ' }, '48.8500°, 2.3500°'], ['no name', { name: undefined }, '48.8500°, 2.3500°']
  ])('a good Nominatim row is never lost: %s', async (_name, row, place) => {
    const text = await search([{ ...GOOD, ...row }], [FALLBACK]);
    expect(text).toContain(place);
    expect(text).toContain('**Full Name:** Paris, France');
  });

  it('a Nominatim row without a kind still answers, with no type line', async () => {
    const text = await search([GOOD], [FALLBACK]);
    expect(text).toContain('48.8500°, 2.3500°');
    expect(text).not.toContain('**Type:**');
  });

  it('the other two sources leave such rows out too, and a list of them is a failure, not "no match"', async () => {
    const service = new GeocodingService();
    const internals = service as unknown as Record<string, { client: { get: unknown } }>;
    const reply = (name: string, data: unknown): void => { internals[name].client.get = () => Promise.resolve({ data }); };
    const census = (...matches: unknown[]): void => reply('census', { result: { addressMatches: matches } });
    reply('nominatim', []);
    census({ coordinates: { x: -100, y: 40 } }, { matchedAddress: 'A' }, null, { matchedAddress: 'A', coordinates: { x: null, y: 40 } });
    reply('openmeteo', { results: [null, { name: 'Zed' }, { ...FALLBACK, latitude: 91 }] });
    await expect(service.geocode('Zed one')).rejects.toThrow(/Census\.gov is unavailable.*Open-Meteo is unavailable/s);
    reply('openmeteo', { results: [{ name: 'Zed' }, FALLBACK] });
    expect(await service.geocode('Zed two')).toMatchObject([{ latitude: 48.5 }]);
    census({ coordinates: { x: -100, y: 40 } }, { matchedAddress: 'B', coordinates: { x: -75, y: 40 } });
    expect(await service.geocode('Zed three')).toMatchObject([{ name: 'B', latitude: 40, longitude: -75, source: 'census' }]);
  });
});
