/**
 * The avalanche warning services of Austria: which one, and which of its regions, holds a point (pure, no I/O, no clock
 * of its own).
 *
 * The outlines are a committed file, so this can never fail and never needs a request. It is a static import on
 * purpose: a lazy one could fail.
 */

import { AVALANCHE_REGIONS } from '../data/avalancheRegions.js';
import { isWithinKm, placeOf } from './metAlertsMatch.js';
import { KM_PER_DEGREE, type Ring } from './pointInPolygon.js';

export type AvalancheServiceId = 'AT-02' | 'AT-03' | 'AT-04' | 'AT-05' | 'AT-06' | 'AT-07' | 'AT-08';

export interface AvalancheService {
  id: AvalancheServiceId;
  /** Its name in a heading or a sentence: "Avalanche Warning Service Tyrol". */
  title: string;
  /** "Tyrol". */
  area: string;
  country: 'at';
  /** The page of its bulletin, for people. */
  link: string;
  /** The name that it asks for, word for word. Absent for a service that is not read. */
  credit?: string;
}

/** The credits are licence texts, as each service asks (read 2026-12-27). Do not reword. */
export const AVALANCHE_SERVICES: readonly AvalancheService[] = [
  {
    id: 'AT-02',
    title: 'Avalanche Warning Service Carinthia',
    area: 'Carinthia',
    country: 'at',
    link: 'https://avalanche.report',
    credit: 'Avalanche Warning Service Carinthia, Office of the Carinthian Provincial Government'
  },
  {
    id: 'AT-03',
    title: 'Avalanche Warning Service Lower Austria',
    area: 'Lower Austria',
    country: 'at',
    link: 'https://www.lawinenwarndienst-niederoesterreich.at',
    credit: 'Lawinenwarndienst Niederösterreich, Amt der NÖ Landesregierung'
  },
  {
    id: 'AT-04',
    title: 'Avalanche Warning Service Upper Austria',
    area: 'Upper Austria',
    country: 'at',
    link: 'https://oberoesterreich.avalanche-warnings.eu',
    credit: 'Lawinenwarndienst Oberösterreich, Amt der Oö. Landesregierung'
  },
  {
    id: 'AT-05',
    title: 'Avalanche Warning Service Salzburg',
    area: 'Salzburg',
    country: 'at',
    link: 'https://lawine.salzburg.at/en',
    credit: 'Land Salzburg, Lawinenwarndienst Salzburg, CC BY 4.0'
  },
  {
    id: 'AT-06',
    title: 'Avalanche Warning Service Styria',
    area: 'Styria',
    country: 'at',
    link: 'https://lawine-steiermark.at',
    credit:
      'Lawinenwarndienst Steiermark, Amt der Steiermärkischen Landesregierung. ' +
      'Datenquelle: CC-BY-4.0 Land Steiermark - data.steiermark.gv.at'
  },
  {
    id: 'AT-07',
    title: 'Avalanche Warning Service Tyrol',
    area: 'Tyrol',
    country: 'at',
    link: 'https://avalanche.report',
    credit: 'Avalanche Warning Service of the Province of Tyrol'
  },
  // No licence was found for its bulletin, so it is never asked. Its outlines are here so that the answer can say that.
  { id: 'AT-08', title: 'Avalanche Warning Service Vorarlberg', area: 'Vorarlberg', country: 'at', link: 'https://warnung.vorarlberg.at' }
];

/** Whether the bulletin of a service may be read, and is. */
export const isReadService = (service: AvalancheService): boolean => service.credit !== undefined;

/** Between two services the outlines leave narrow gaps. The widest one found needs 0.3 km. */
export const AVALANCHE_MARGIN_KM = 0.5;

export interface AvalancheRegion {
  id: string;
  name: string;
  service: AvalancheService;
}

/** The regions of a point, more than one on an edge or in a gap. Empty: outside all of them. */
export interface AvalanchePlace {
  regions: readonly AvalancheRegion[];
}

interface Outline extends AvalancheRegion {
  rings: readonly Ring[];
  box: { minLat: number; maxLat: number; minLon: number; maxLon: number };
}

/** The scale of the coding in `src/data/avalancheRegions.ts`. */
const COORD_SCALE = 10_000;

function decodeRing(coded: readonly number[]): Ring {
  const ring: Array<[number, number]> = [];
  let [lat, lon] = [0, 0];
  for (let i = 0; i < coded.length; i += 2) {
    lat += coded[i];
    lon += coded[i + 1];
    // From whole numbers, so that a corner is the very number that the source has.
    ring.push([lat / COORD_SCALE, lon / COORD_SCALE]);
  }
  return ring;
}

let decoded: readonly Outline[] | undefined;

/** All outlines, decoded at the first use and kept. */
function outlines(): readonly Outline[] {
  decoded ??= AVALANCHE_REGIONS.flatMap(({ id, name, rings: coded }) => {
    const service = AVALANCHE_SERVICES.find(one => id.startsWith(`${one.id}-`));
    if (service === undefined) {
      return [];
    }
    const rings = coded.map(decodeRing);
    const box = { minLat: Infinity, maxLat: -Infinity, minLon: Infinity, maxLon: -Infinity };
    for (const [lat, lon] of rings.flat()) {
      box.minLat = Math.min(box.minLat, lat);
      box.maxLat = Math.max(box.maxLat, lat);
      box.minLon = Math.min(box.minLon, lon);
      box.maxLon = Math.max(box.maxLon, lon);
    }
    return [{ id, name, service, rings, box }];
  });
  return decoded;
}

/**
 * The avalanche regions of a point, or `undefined` in a country that has none here. The country goes first, because the
 * outlines and the map behind the country do not agree to the metre on the border.
 *
 * An edge is inside, tested with the slack for rounding of `placeOf`. A point in no region gets those within
 * `AVALANCHE_MARGIN_KM`.
 */
export function avalanchePlaceAt(latitude: number, longitude: number, country: string | undefined): AvalanchePlace | undefined {
  if (country !== 'at') {
    return undefined;
  }
  // The box is wider by the margin, and a degree of longitude is shorter than one of latitude (G344).
  const latMargin = AVALANCHE_MARGIN_KM / KM_PER_DEGREE;
  const lonMargin = latMargin / Math.cos((latitude * Math.PI) / 180);
  const near = outlines().filter(
    ({ service, box }) =>
      service.country === country &&
      latitude >= box.minLat - latMargin && latitude <= box.maxLat + latMargin &&
      longitude >= box.minLon - lonMargin && longitude <= box.maxLon + lonMargin
  );
  const holding = near.filter(({ rings }) => placeOf({ rings, outlineComplete: true }, latitude, longitude) === 'over');
  const found = holding.length > 0 ? holding : near.filter(outline => isWithinKm(outline, latitude, longitude, AVALANCHE_MARGIN_KM));
  return { regions: found.map(({ id, name, service }) => ({ id, name, service })) };
}
