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
});
