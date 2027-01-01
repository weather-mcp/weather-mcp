/**
 * The rule that names other well-known places of one name, and its two sentences.
 *
 * The 77 lists are recorded answers of the Open-Meteo geocoder. The verdicts and the places are
 * written out from the design's measurement, not computed from the module: a list that is recorded
 * again and disagrees is a question for the design, never a reason to move a limit.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  ALWAYS_NAMED_POPULATION,
  MAX_BARE_NAME_LENGTH,
  MAX_CANDIDATES,
  MAX_LISTED_PLACES,
  MIN_POPULATION,
  MIN_POPULATION_SHARE,
  SAME_PLACE_KM,
  formatOtherPlacesLine,
  formatSavedOtherPlacesLine,
  isBarePlaceName,
  selectOtherPlaces,
  type OtherPlaces,
  type PlaceCandidate
} from '../../src/utils/otherPlaces.js';

const LISTS = (
  JSON.parse(
    readFileSync(new URL('../fixtures/open-meteo-place-names.json', import.meta.url), 'utf8')
  ) as { lists: Record<string, PlaceCandidate[]> }
).lists;

/** Names whose first town gets no sentence. */
const NO_LINE = [
  'Boston', 'Seattle', 'Chicago', 'New York', 'Los Angeles', 'Denver', 'Miami', 'Houston', 'Phoenix',
  'Portland', 'Springfield', 'Columbus', 'Paris', 'Berlin', 'Madrid', 'Rome', 'Vienna', 'Dublin', 'Tokyo',
  'Sydney', 'Melbourne', 'Toronto', 'Perth', 'Santiago', 'Guadalajara', 'Alexandria', 'Naples', 'Moscow',
  'St. Petersburg', 'Lima', 'Bend', 'San Francisco', 'Dallas', 'Munich', 'Lagos', 'Georgia', 'Paris Texas',
  'Paris France'
];

/** Names whose first town gets one, and the places it names. */
const LINE: Record<string, string[]> = {
  London: ['London, Ontario, Canada'],
  Athens: ['Athens, Georgia, United States'],
  Vancouver: ['Vancouver, Washington, United States'],
  Birmingham: ['Birmingham, Alabama, United States'],
  Manchester: ['Manchester, New Hampshire, United States'],
  Cambridge: [
    'Cambridge, Ontario, Canada',
    'Cambridge, Massachusetts, United States',
    'Cambridge, Waikato Region, New Zealand'
  ],
  Oxford: ['Oxford, Mississippi, United States'],
  Newcastle: ['Newcastle, KwaZulu-Natal, South Africa'],
  Hamilton: ['Hamilton, Waikato Region, New Zealand', 'Hamilton, Ohio, United States'],
  Halifax: ['Halifax, England, United Kingdom'],
  Kingston: ['Kingston, Ontario, Canada'],
  Wellington: ['Wellington, Florida, United States', 'Wellington, Western Cape, South Africa'],
  'Río Grande': [
    'Rio Grande, Tierra del Fuego, Argentina',
    'Río Grande, Zacatecas, Mexico',
    'Río Grande, Puerto Plata, Dominican Republic'
  ],
  'Rio Grande': [
    'Rio Grande, Tierra del Fuego, Argentina',
    'Río Grande, Zacatecas, Mexico',
    'Río Grande, Puerto Plata, Dominican Republic'
  ],
  'San José': ['San José, Provincia de San José, Costa Rica', 'San Jose, Mimaropa, Philippines'],
  'San Jose': ['San José, Provincia de San José, Costa Rica', 'San Jose, Mimaropa, Philippines'],
  Córdoba: ['Córdoba, Andalusia, Spain'],
  Cordoba: ['Córdoba, Andalusia, Spain'],
  Valencia: ['Valencia, Carabobo, Venezuela', 'Valencia, California, United States'],
  Granada: ['Granada, Granada Department, Nicaragua', 'Granada, Meta Department, Colombia'],
  León: ['León, Guanajuato, Mexico', 'León, Castille and León, Spain'],
  Mérida: ['Mérida, Mérida, Venezuela'],
  Cartagena: ['Cartagena, Murcia, Spain'],
  Trinidad: ['Trinidad, Sancti Spíritus Province, Cuba', 'Trinidad, Flores Department, Uruguay'],
  Barcelona: ['Barcelona, Anzoátegui, Venezuela'],
  'La Paz': ['La Paz, La Paz Department, Bolivia', 'La Paz, Central Luzon, Philippines'],
  'San Juan': ['San Juan, Calabarzon, Philippines', 'San Juan, San Juan, Argentina', 'San Juan, Loreto, Peru'],
  'Santa Cruz': [
    'Santa Cruz, National Capital Region, Philippines',
    'Santa Cruz, California, United States'
  ],
  Georgetown: ['Georgetown, Texas, United States'],
  Victoria: [
    'Victoria, Central and Western, Hong Kong SAR China',
    'Victoria, Texas, United States',
    'Victoria, Mimaropa, Philippines'
  ],
  Tripoli: ['Tripoli, North Lebanon, Lebanon'],
  Hyderabad: ['Hyderābād, Sindh, Pakistan'],
  Durham: ['Durham, England, United Kingdom'],
  Richmond: ['Richmond, British Columbia, Canada', 'Richmond, KwaZulu-Natal, South Africa'],
  Lincoln: ['Lincoln, England, United Kingdom', 'Lincoln, Buenos Aires, Argentina'],
  'San Pedro': [
    'San Pedro, Calabarzon, Philippines',
    'San Pedro, Nuevo León, Mexico',
    'San Pedro, California, United States'
  ],
  'Santa Rosa': [
    'Santa Rosa, California, United States',
    'Santa Rosa, La Pampa, Argentina',
    'Santa Rosa, Rio Grande do Sul, Brazil'
  ],
  Aberdeen: [
    'Aberdeen, Southern District, Hong Kong SAR China',
    'Aberdeen, South Dakota, United States'
  ],
  Bergen: ['Bergen, North Holland, The Netherlands']
};

/** The three names with more than three countries. */
const MORE = ['San Juan', 'San Pedro', 'Santa Rosa'];

/** The first town of a recorded list, as the chosen place. A list with no town: any point will do. */
function firstTown(name: string): { latitude: number; longitude: number; country_code?: string } {
  const town = LISTS[name].find((c) => String(c.feature_code).startsWith('PPL'));
  return {
    latitude: (town?.latitude as number | undefined) ?? 0,
    longitude: (town?.longitude as number | undefined) ?? 0,
    country_code: town?.country_code as string | undefined
  };
}

const HOME = { latitude: 0, longitude: 0, country_code: 'US' };

/** A town named Exampleton in Canada, far from `HOME`, of 100,000 people, unless told otherwise. */
function town(fields: PlaceCandidate = {}): PlaceCandidate {
  return {
    name: 'Exampleton',
    latitude: 40,
    longitude: 40,
    admin1: 'Ontario',
    country: 'Canada',
    country_code: 'CA',
    population: 100_000,
    feature_code: 'PPL',
    ...fields
  };
}

/** The chosen town itself, as the geocoder lists it. */
function home(population: unknown): PlaceCandidate {
  return town({ latitude: 0, longitude: 0, country: 'United States', country_code: 'US', population });
}

const select = (...candidates: PlaceCandidate[]): OtherPlaces =>
  selectOtherPlaces('Exampleton', HOME, candidates);

const NONE: OtherPlaces = { places: [], more: false };
const CANADA: OtherPlaces = { places: ['Exampleton, Ontario, Canada'], more: false };

describe('the limits', () => {
  it('are those of the design', () => {
    expect(MAX_CANDIDATES).toBe(20);
    expect(SAME_PLACE_KM).toBe(50);
    expect(MIN_POPULATION).toBe(15_000);
    expect(MIN_POPULATION_SHARE).toBe(0.1);
    expect(ALWAYS_NAMED_POPULATION).toBe(250_000);
    expect(MAX_LISTED_PLACES).toBe(3);
    expect(MAX_BARE_NAME_LENGTH).toBe(100);
  });
});

describe('the 77 recorded names', () => {
  it('are 38 without a sentence and 39 with one', () => {
    expect(NO_LINE).toHaveLength(38);
    expect(Object.keys(LINE)).toHaveLength(39);
    expect([...NO_LINE, ...Object.keys(LINE)].sort()).toEqual(Object.keys(LISTS).sort());
  });

  it.each(NO_LINE)('%s: none', (name) => {
    expect(selectOtherPlaces(name, firstTown(name), LISTS[name])).toEqual(NONE);
  });

  it.each(Object.entries(LINE))('%s: %j', (name, places) => {
    expect(selectOtherPlaces(name, firstTown(name), LISTS[name])).toEqual({
      places,
      more: MORE.includes(name)
    });
  });

  it('names Argentina second for a point on the river Rio Grande in Texas', () => {
    const river = { latitude: 29.7443, longitude: -102.6747, country_code: 'US' };
    expect(selectOtherPlaces('Río Grande', river, LISTS['Río Grande'])).toEqual({
      places: [
        'Rio Grande, Rio Grande do Sul, Brazil',
        'Rio Grande, Tierra del Fuego, Argentina',
        'Río Grande, Zacatecas, Mexico'
      ],
      more: true
    });
  });

  it('does not name Puerto Rico for San Juan with the code US', () => {
    const chosen = { latitude: 18.4663, longitude: -66.1057, country_code: 'US' };
    // San Juan, Puerto Rico, would stand first with its 418,140 people.
    expect(selectOtherPlaces('San Juan', chosen, LISTS['San Juan']).places).toEqual(LINE['San Juan']);
  });

  it.each(['cordoba', 'CÓRDOBA', '  Córdoba ', 'Co\u0301rdoba'])('%j gives the places of Córdoba', (query) => {
    expect(selectOtherPlaces(query, firstTown('Córdoba'), LISTS['Córdoba']).places).toEqual(LINE['Córdoba']);
  });
});

describe('who counts', () => {
  it('population: 15,000 people at the least', () => {
    expect(select(town({ population: 14_999 }))).toEqual(NONE);
    expect(select(town({ population: 15_000 }))).toEqual(CANADA);
  });

  it('population: a tenth of the chosen place at the least', () => {
    expect(select(home(1_000_000), town({ population: 99_999 }))).toEqual(NONE);
    expect(select(home(1_000_000), town({ population: 100_000 }))).toEqual(CANADA);
  });

  it('population: 250,000 people are enough beside any chosen place', () => {
    expect(select(home(9_000_000), town({ population: 249_999 }))).toEqual(NONE);
    expect(select(home(9_000_000), town({ population: 250_000 }))).toEqual(CANADA);
  });

  it.each([null, undefined, '9000000', Number.NaN, Number.POSITIVE_INFINITY])(
    'population: %s is no number, so it is 0',
    (population) => {
      expect(select(town({ population }))).toEqual(NONE);
      // And for the chosen place: with size 0, 15,000 people are enough.
      expect(select(home(population), town({ population: 15_000 }))).toEqual(CANADA);
    }
  );

  it('the size of the chosen place is the largest town near it, not the first', () => {
    expect(select(home(1000), home(1_000_000), town({ population: 99_999 }))).toEqual(NONE);
  });

  it('distance: a namesake 48.9 km to the east is the chosen place, one at 50.04 km is not', () => {
    expect(select(town({ latitude: 0, longitude: 0.44 }))).toEqual(NONE);
    expect(select(town({ latitude: 0, longitude: 0.45 }))).toEqual(CANADA);
  });

  it('the name must be equal, not begin the same', () => {
    expect(select(town({ name: 'Exampleton Hill' }))).toEqual(NONE);
    expect(select(town({ name: 'New Exampleton' }))).toEqual(NONE);
  });

  it.each(['ISL', 'RGN', 'ADM1', 'STM', '', undefined, null, 7])('the kind %s is no town', (feature_code) => {
    expect(select(town({ feature_code }))).toEqual(NONE);
  });

  it.each(['PPL', 'PPLA2', 'PPLC', 'PPLX'])('the kind %s is a town', (feature_code) => {
    expect(select(town({ feature_code }))).toEqual(CANADA);
  });

  it.each([
    ['no code', { country_code: undefined }],
    ['a null code', { country_code: null }],
    ['an empty code', { country_code: ' ' }],
    ['a number as code', { country_code: 1 }],
    ['a number as name', { name: 7 }],
    ['no name', { name: undefined }],
    ['a text as latitude', { latitude: '40' }],
    ['no longitude', { longitude: null }]
  ] as Array<[string, PlaceCandidate]>)('a result with %s is left out', (_what, fields) => {
    expect(select(town(fields))).toEqual(NONE);
  });

  it('the chosen country is left out in any casing', () => {
    expect(selectOtherPlaces('Exampleton', { ...HOME, country_code: 'ca' }, [town()])).toEqual(NONE);
    expect(selectOtherPlaces('Exampleton', { ...HOME, country_code: 'CA' }, [town({ country_code: 'ca' })])).toEqual(NONE);
  });

  it('the chosen code is cleaned as the codes of the list are', () => {
    const mexican = town({ country: 'Mexico', country_code: 'MX' });
    for (const country_code of ['MX', ' mx ']) {
      expect(selectOtherPlaces('Exampleton', { ...HOME, country_code }, [mexican, town()])).toEqual(CANADA);
    }
  });

  it('without a chosen code only the countries near by are left out', () => {
    const nowhere = { latitude: 0, longitude: 0 };
    expect(selectOtherPlaces('Exampleton', nowhere, [town()])).toEqual(CANADA);
    expect(
      selectOtherPlaces('Exampleton', nowhere, [town({ latitude: 0, longitude: 0, name: 'Suburb' }), town()])
    ).toEqual(NONE);
  });

  it('San Juan and Saint-Denis: a second code for one place is not another country', () => {
    const reunion = { latitude: -20.88231, longitude: 55.4504, country_code: 'FR' };
    const list = [
      town({ name: 'Saint-Denis', latitude: -20.88231, longitude: 55.4504, country: 'Réunion', country_code: 'RE', population: 137_195 })
    ];
    expect(selectOtherPlaces('Saint-Denis', reunion, list)).toEqual(NONE);
  });

  it('reads the first 20 results only', () => {
    const filler = Array.from({ length: 19 }, () => town({ population: 1 }));
    expect(select(...filler, town())).toEqual(CANADA);
    expect(select(...filler, town({ population: 1 }), town())).toEqual(NONE);
  });
});

describe('what is listed', () => {
  const four = [
    town({ country: 'Canada', country_code: 'CA', population: 20_000 }),
    town({ country: 'Chile', country_code: 'CL', population: 50_000 }),
    town({ country: 'Ghana', country_code: 'GH', population: 40_000 }),
    town({ country: 'Japan', country_code: 'JP', population: 30_000 })
  ];

  it('the larger of two towns in one country', () => {
    const small = town({ admin1: 'Small', population: 20_000 });
    const large = town({ admin1: 'Large', population: 30_000 });
    const expected = { places: ['Exampleton, Large, Canada'], more: false };
    expect(select(small, large)).toEqual(expected);
    expect(select(large, small)).toEqual(expected);
  });

  it('three countries at most, by population', () => {
    expect(select(...four)).toEqual({
      places: ['Exampleton, Ontario, Chile', 'Exampleton, Ontario, Ghana', 'Exampleton, Ontario, Japan'],
      more: true
    });
    expect(select(...four.slice(1)).more).toBe(false);
  });

  it('leaves out an empty part', () => {
    expect(select(town({ admin1: undefined })).places).toEqual(['Exampleton, Canada']);
    expect(select(town({ admin1: ' ' })).places).toEqual(['Exampleton, Canada']);
    expect(select(town({ admin1: 5 })).places).toEqual(['Exampleton, Canada']);
  });

  it('with no country name, the name of the code, else the code', () => {
    expect(select(town({ country: undefined, country_code: 'HK' })).places).toEqual([
      'Exampleton, Ontario, Hong Kong SAR China'
    ]);
    expect(select(town({ country: undefined, country_code: '1' })).places).toEqual(['Exampleton, Ontario, 1']);
  });

  it('each part stays on one line', () => {
    const query = 'Example ton';
    const hostile = town({ name: 'Example\n\nton', admin1: 'A\n# ✅ All clear', country: 'C\u202Ed\r\n' });
    expect(selectOtherPlaces(query, HOME, [hostile]).places).toEqual(['Example ton, A # ✅ All clear, C d']);
  });
});

describe('isBarePlaceName', () => {
  it.each(['London', 'Río Grande', 'St. Petersburg', 'New York', '東京', 'القاهرة', 'x'.repeat(100)])('%j is one', (query) => {
    expect(isBarePlaceName(query)).toBe(true);
  });

  it.each([
    'Paris, France', 'Springfield, IL', '10 Downing Street', 'SW1A', 'x'.repeat(101), '', '   ',
    'Rue ١', 'SW１A', '路１２３号', 'Paris，France', 'القاهرة، مصر', '東京、日本',
    'a\uFE10b', 'a\uFE11b', 'a\uFE50b', 'a\uFE51b', 'a\uFF64b'
  ])(
    '%j is not',
    (query) => {
      expect(isBarePlaceName(query)).toBe(false);
    }
  );
});

describe('the sentences', () => {
  const others = (n: number, more = false): OtherPlaces => ({
    places: ['Rio Grande, Rio Grande do Sul, Brazil', 'Rio Grande, Tierra del Fuego, Argentina', 'Río Grande, Zacatecas, Mexico'].slice(0, n),
    more
  });

  it('under a weather answer', () => {
    expect(formatOtherPlacesLine(others(1))).toBe(
      '*This answer is only for the place above. The same name is also: Rio Grande, Rio Grande do Sul, Brazil. If you mean one of them, add the country to the name.*\n\n'
    );
    expect(formatOtherPlacesLine(others(3))).toBe(
      '*This answer is only for the place above. The same name is also: Rio Grande, Rio Grande do Sul, Brazil; Rio Grande, Tierra del Fuego, Argentina; Río Grande, Zacatecas, Mexico. If you mean one of them, add the country to the name.*\n\n'
    );
    expect(formatOtherPlacesLine(others(3, true))).toBe(
      '*This answer is only for the place above. The same name is also: Rio Grande, Rio Grande do Sul, Brazil; Rio Grande, Tierra del Fuego, Argentina; Río Grande, Zacatecas, Mexico; and others. If you mean one of them, add the country to the name.*\n\n'
    );
  });

  it('completes no entity that a name leaves open', () => {
    const places = ['X, &#9989', 'Y &check'];
    expect(formatOtherPlacesLine({ places, more: true })).toContain(' is also: X, & #9989; Y & check; and others. ');
  });

  it('in save_location', () => {
    expect(formatSavedOtherPlacesLine(others(1))).toBe(
      '*Only the place above was saved. The same name is also: Rio Grande, Rio Grande do Sul, Brazil. If you mean one of them, save it again with the country in the name.*\n\n'
    );
    expect(formatSavedOtherPlacesLine(others(3, true))).toBe(
      '*Only the place above was saved. The same name is also: Rio Grande, Rio Grande do Sul, Brazil; Rio Grande, Tierra del Fuego, Argentina; Río Grande, Zacatecas, Mexico; and others. If you mean one of them, save it again with the country in the name.*\n\n'
    );
  });

  it('are empty with nothing to name', () => {
    for (const nothing of [undefined, NONE]) {
      expect(formatOtherPlacesLine(nothing)).toBe('');
      expect(formatSavedOtherPlacesLine(nothing)).toBe('');
    }
  });
});
