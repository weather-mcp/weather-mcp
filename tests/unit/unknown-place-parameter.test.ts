/**
 * The rule for a place sent under a name that the tool does not declare. Pure. The word list and
 * the declared names are written out here on purpose, never imported.
 */
import { describe, expect, it } from 'vitest';
import { CallerInputError, formatErrorForUser } from '../../src/errors/ApiError.js';
import { runWithCallerAudience } from '../../src/utils/callerAudience.js';
import { assertPlaceArgumentsDeclared } from '../../src/utils/locationResolver.js';

const ALERTS = ['latitude', 'longitude', 'location_name', 'city_name', 'active_only', 'detail'];
const AVIATION = ['station', 'latitude', 'longitude', 'location_name', 'city_name'];
const SAVE = ['alias', 'location_query', 'latitude', 'longitude', 'name', 'activities', 'description', 'alternateNames', 'notes'];

const COMMON = 'Send the place as city_name (a place name), location_name (a saved alias), or latitude and longitude.';

/** The refusal, or undefined when the call goes on. */
function refusal(tool: string, declared: string[], args: Record<string, unknown> | undefined): string | undefined {
  try {
    assertPlaceArgumentsDeclared(tool, args, declared);
    return undefined;
  } catch (error) {
    expect(error).toBeInstanceOf(CallerInputError);
    return (error as Error).message;
  }
}
const alerts = (args: Record<string, unknown> | undefined): string | undefined => refusal('get_alerts', ALERTS, args);
const named = (name: string): string => `get_alerts has no parameter "${name}". ${COMMON}`;

describe('a place word that the tool does not declare', () => {
  it.each([
    'location', 'location_query', 'place', 'place_name', 'city', 'town', 'address', 'alias', 'name', 'query',
    'lat', 'lon', 'lng', 'long', 'coordinates', 'coords', 'latlon', 'latlng',
    'zip', 'zip_code', 'postal_code', 'postcode', 'country', 'country_code', 'state', 'province', 'region', 'county',
    'station', 'icao', 'airport'
  ])('%s alone is refused', word => {
    expect(alerts({ [word]: 'x' })).toBe(named(word));
  });

  it.each([
    'cityName', 'City', 'CITY', 'city-name', 'city name', 'City_Name', 'Latitude', 'LONGITUDE', 'locationName', 'postalCode', 'ZIP Code'
  ])('the spelling %s is refused too', word => {
    expect(alerts({ [word]: 'x' })).toBe(named(word));
  });

  it.each(['location_name', 'city_name', 'longitude'])('%s is refused by a tool that does not declare it', word => {
    expect(refusal('some_tool', ['latitude'], { [word]: 1 })).toBe(`some_tool has no parameter "${word}". ${COMMON}`);
  });

  it('names the first one of the call', () => {
    expect(alerts({ foo: 1, lon: 2.35, lat: 48.85 })).toBe(named('lon'));
  });

  it('gives the way to send the place that the tool has', () => {
    expect(refusal('get_aviation_weather', AVIATION, { icao: 'KJFK' })).toBe(
      'get_aviation_weather has no parameter "icao". Send the place as city_name (a place name), ' +
      'location_name (a saved alias), or latitude and longitude, or send station (an ICAO code).'
    );
    expect(refusal('save_location', SAVE, { alias: 'cabin', city_name: 'Denver' })).toBe(
      'save_location has no parameter "city_name". Send the place as location_query, or as latitude, longitude and name. Nothing was saved.'
    );
  });
});

describe('a call that goes on', () => {
  it.each([
    ['get_alerts', ALERTS, { latitude: 48.85 }],
    ['get_alerts', ALERTS, { longitude: 2.35 }],
    ['get_alerts', ALERTS, { location_name: 'home' }],
    ['get_alerts', ALERTS, { city_name: 'Paris' }],
    ['get_aviation_weather', AVIATION, { station: 'LFPG' }],
    ['save_location', SAVE, { location_query: 'Paris' }]
  ])('%s with a declared place beside a country: %j', (tool, declared, place) => {
    expect(refusal(tool, declared, { country: 'FR', ...place })).toBeUndefined();
  });

  it.each([['station', 'LFPG'], ['location_query', 'Paris']])('%s is no place for a tool that does not declare it', (name, value) => {
    expect(alerts({ [name]: value, country: 'FR' })).toBe(named(name));
  });

  it.each(['foo', 'units', 'days', 'notes', 'capacity', 'statement'])('%s is not a place word', name => {
    expect(alerts({ [name]: 'x' })).toBeUndefined();
  });

  it('alias and name are declared by save_location', () => {
    expect(refusal('save_location', SAVE, { alias: 'cabin', name: 'The cabin', notes: 'new', color: 'red' })).toBeUndefined();
  });

  it('a tool with no latitude is not checked', () => {
    expect(refusal('search_location', ['query', 'limit'], { location: 'Paris' })).toBeUndefined();
    expect(refusal('nope', [], { city: 'Paris' })).toBeUndefined();
  });

  it.each([[undefined], [{}]])('no arguments: %j', args => {
    expect(alerts(args)).toBeUndefined();
  });
});

describe('given or not', () => {
  it.each([[undefined], [null], ['']])('%j is not given, as the word and as the declared place', value => {
    expect(alerts({ city: value })).toBeUndefined();
    expect(alerts({ city_name: value, latitude: value, city: 'Paris' })).toBe(named('city'));
  });

  it.each([[0], [false], ['  '], [{}], [[]], [{ toString: null }]])('%j is given, as the word and as the declared place', value => {
    expect(alerts({ city: value })).toBe(named('city'));
    expect(alerts({ city_name: value, city: 'Paris' })).toBeUndefined();
  });

  it('a blank station names no place, because the tool reads it as omitted', () => {
    const aviation = (args: Record<string, unknown>): string | undefined => refusal('get_aviation_weather', AVIATION, args);
    expect(aviation({ station: '   ', icao: 'KJFK' })).toContain('no parameter "icao"');
    expect(aviation({ station: '   ' })).toBeUndefined();
    expect(aviation({ station: '   ', icao: 'KJFK', city_name: 'New York' })).toBeUndefined();
    expect(aviation({ station: 7, icao: 'KJFK' })).toBeUndefined();
    expect(aviation({ city_name: '   ', icao: 'KJFK' })).toBeUndefined();
    expect(alerts({ station: '   ' })).toBe(named('station'));
  });

  it('reads own arguments only', () => {
    expect(alerts({ constructor: 'x' })).toBeUndefined();
    expect(alerts(JSON.parse('{"__proto__":"x"}') as Record<string, unknown>)).toBeUndefined();
    expect(alerts(Object.create({ city: 'Paris' }) as Record<string, unknown>)).toBeUndefined();
    const inherited = Object.create({ city_name: 'Paris' }) as Record<string, unknown>;
    inherited.city = 'Paris';
    expect(alerts(inherited)).toBe(named('city'));
  });
});

describe('the text', () => {
  it('shortens a long name and shows a line break', () => {
    const long = 'city' + '_'.repeat(196);
    expect(alerts({ [long]: 'x' })).toBe(named('city' + '_'.repeat(60) + '\u2026'));
    expect(alerts({ 'ci\nty': 'x' })).toBe(named('ci\\nty'));
  });

  it('never has the value', () => {
    expect(alerts({ city: 'SECRET-PLACE' })).not.toContain('SECRET');
    expect(alerts({ city: { name: 'SECRET-PLACE' } })).not.toContain('SECRET');
  });

  it.each([false, true])('reads the same for the caller, remote: %s', remote => {
    for (const [tool, declared, args] of [
      ['get_alerts', ALERTS, { city: 'x' }], ['get_aviation_weather', AVIATION, { icao: 'x' }], ['save_location', SAVE, { city_name: 'x' }]
    ] as Array<[string, string[], Record<string, unknown>]>) {
      const message = refusal(tool, declared, args)!;
      expect(runWithCallerAudience(remote, () => formatErrorForUser(new CallerInputError(message)))).toBe(`Error: ${message}`);
    }
  });
});
