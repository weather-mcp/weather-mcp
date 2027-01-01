/**
 * Where the area that NIFC covers ends: which foreign places a search circle reaches (pure, zero I/O, no request).
 *
 * NIFC lists no fire across the border and does not say so, so an empty list is an all-clear for the US part of a
 * circle only. The caller knows that the centre is in the area; the distance to this line then tells whether the circle
 * leaves it. A centre with no known country gets no all-clear at all (`formatCoverageGap` in the handler).
 *
 * **The line is a sketch, drawn by hand for this project.** It follows the US land and lake border by its parallels,
 * rivers and passes; across open sea it holds the nearest foreign coast instead, so sea alone is no reason for a note.
 * Only the cays along the Bahama Banks are joined up.
 * No data set was copied, so there is no licence to credit. `tz-lookup` was tried first and is too coarse: it puts the
 * border up to 72 km wrong in Minnesota, has no Rota, and gives wide sea to the Bahamas and Cuba.
 *
 * **Checked on 2027-01-01** against the polygons of geo-tz 8.1.10 at 0.02° and the towns of GeoNames: for each foreign
 * town, and each foreign point where land can be, the radius that just reaches it from any US point, up to 500 km. With
 * the margin below the line misses foreign territorial sea only. Round radii are no such check: they hid Cay Sal Bank.
 * The other way round, a circle that ends up to about 24 km short of the border can get the note. That side is the safe
 * one, so the text says "reaches or nearly reaches". Repeat the check before you move a point (GOTCHAS G53).
 *
 * Only the nearest foreign coast of each US area is here. A circle that reaches a farther country reaches one of
 * these first, so the names are examples and the text must not read as a full list.
 */

import { calculateDistance } from './distance.js';

/** Km added to the radius: more than the sketch is off anywhere on land. */
export const BORDER_MARGIN_KM = 10;

/** Degrees between two points of a line: under 6 km, so a point is never more than 3 km from the nearest one. */
const STEP_DEGREES = 0.05;

type Line = ReadonlyArray<readonly [latitude: number, longitude: number]>;

/** Country, as the sentence names it, to its lines. No line crosses 180 degrees. */
const FOREIGN_EDGES: Readonly<Record<string, readonly Line[]>> = {
  Canada: [
    [
      [48.6, -124.75], [48.53, -124.42], [48.33, -123.72], [48.3, -123.53], [48.4, -123.35], [48.42, -123.22],
      [48.69, -123.27], [48.76, -123.01], [48.83, -123.01], [49, -123.1], [49, -95.15], [49.38, -95.15],
      [49.36, -94.96], [49.32, -94.82], [48.88, -94.69], [48.74, -94.6], [48.7, -94.3], [48.63, -93.84],
      [48.52, -93.65], [48.62, -93.4], [48.63, -92.95], [48.52, -92.95], [48.54, -92.63], [48.43, -92.5],
      [48.22, -92.37], [48.33, -92.28], [48.35, -92.05], [48.06, -91.5], [48.07, -91.2], [48.24, -90.85],
      [48.09, -90.75], [48.1, -90.1], [48, -89.6], [48, -89.3], [48.3, -88.37], [47.97, -87.5], [47.45, -86],
      [46.9, -84.86], [46.46, -84.55], [46.5, -84.12], [46.25, -84.1], [46.06, -83.95], [46.12, -83.6],
      [46, -83.48], [45.82, -83.5], [45.35, -82.52], [43.59, -82.12], [43, -82.42], [42.6, -82.52],
      [42.35, -82.9], [42.3, -83.08], [42.05, -83.15], [41.96, -83.1], [41.68, -82.68], [41.68, -82.4],
      [42.21, -81.25], [42.33, -80.08], [42.55, -79.7], [42.87, -78.91], [43.05, -79.01], [43.26, -79.06],
      [43.45, -79.2], [43.63, -78.69], [43.63, -76.8], [44.09, -76.44], [44.2, -76.31], [44.35, -75.98],
      [44.85, -75.3], [45, -74.72], [45.01, -71.5], [45.23, -71.4], [45.31, -71], [45.24, -70.85],
      [45.39, -70.8], [45.4, -70.63], [45.55, -70.7], [45.7, -70.4], [45.95, -70.3], [46.2, -70.25],
      [46.41, -70.05], [46.69, -70], [47.46, -69.22], [47.43, -69.04], [47.19, -68.9], [47.36, -68.33],
      [47.07, -67.79], [45.94, -67.78], [45.7, -67.8], [45.58, -67.43], [45.28, -67.45], [45.13, -67.15],
      [44.85, -66.97], [44.5, -66.95], [44.5, -67.1]
    ],
    [[44.25, -66.4], [43.75, -66.15], [43.41, -66.02], [43.39, -65.62]],
    [
      [69.65, -141], [60.31, -141], [60.22, -140.45], [60.31, -139.97], [60.18, -139.68], [60.35, -139.07],
      [60.09, -139.2], [59.9, -138.7], [59.77, -138.62], [59.24, -137.6], [58.9, -137.5], [59.17, -136.6],
      [59.46, -136.47], [59.6, -136.2], [59.8, -135.48], [59.62, -135.13], [59.28, -134.96], [58.86, -134.3],
      [58.43, -133.38], [57.84, -132.87], [57.09, -132.2], [56.6, -131.7], [56.38, -130.9], [56.12, -130.1],
      [55.9, -130.02], [55.72, -130.15], [55.3, -130], [54.75, -130.6], [54.67, -131.5], [54.66, -133.2]
    ]
  ],
  Mexico: [
    [
      [32.42, -117.26], [32.53, -117.13], [32.72, -114.72], [32.49, -114.81], [31.33, -111.07],
      [31.33, -108.21], [31.78, -108.21], [31.78, -106.53], [31.46, -106.2], [31.4, -106], [30.9, -105.5],
      [30.6, -104.95], [30.05, -104.7], [29.65, -104.52], [29.57, -104.4], [29.32, -104.05], [29.16, -103.6],
      [28.98, -103.25], [28.98, -103.12], [29.2, -102.9], [29.75, -102.6], [29.88, -102.32], [29.77, -101.5],
      [29.35, -100.93], [29.1, -100.67], [28.7, -100.5], [28.2, -100.2], [27.78, -99.85], [27.55, -99.52],
      [26.9, -99.4], [26.4, -99.05], [26.05, -98.2], [26.05, -97.6], [25.87, -97.4], [25.96, -97.15]
    ]
  ],
  'the Bahamas': [
    [
      [27.22, -78.3], [27.27, -78.4], [26.95, -79.12], [26.69, -79], [25.73, -79.3], [25.25, -79.17], [24.95, -79.15],
      [24.07, -79.87], [24, -80.43], [23.95, -80.47], [23.69, -80.42]
    ],
    [[24.07, -79.87], [23.5, -79.55]]
  ],
  Cuba: [
    [[23.1, -83], [23.19, -81.5], [23, -80.6]]
  ],
  Russia: [
    [[71.39, -175.6]],
    [[67.1, -173], [66.95, -171.7], [66.16, -169.8], [65.78, -169.05]],
    [[66.16, -169.8], [65.5, -171], [64.4, -172.3], [64.25, -173.2]],
    [[62.25, 179.1]],
    [[54.55, 168.1]]
  ],
  // Seen from Navassa, and from Palmyra, Kingman Reef, Jarvis and Baker: one point for each island in reach.
  Haiti: [[[18.34, -74.47]]],
  Kiribati: [[[4.68, -160.38]], [[3.86, -159.35]], [[1.87, -157.5]], [[-3.6, -174.12]]],
  'the Dominican Republic': [
    [[18.61, -68.32], [18.15, -68.6]]
  ],
  'the British Virgin Islands': [
    [[18.45, -64.85], [18.38, -64.72], [18.31, -64.63], [18.45, -64.4], [18.73, -64.33]]
  ],
  'the Northern Mariana Islands': [
    [[14.11, 145.15], [14.2, 145.29]]
  ]
};

interface EdgePoint {
  latitude: number;
  longitude: number;
  country: string;
}

/** The points of one line, `STEP_DEGREES` apart or closer. Straight in degrees, as a border on a parallel is. */
function pointsOfLine(line: Line, country: string): EdgePoint[] {
  return line.flatMap(([latitude, longitude], i) => {
    const [nextLat, nextLon] = line[i + 1] ?? [latitude, longitude];
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(nextLat - latitude), Math.abs(nextLon - longitude)) / STEP_DEGREES));
    return Array.from({ length: steps }, (_, k) => ({
      latitude: latitude + ((nextLat - latitude) * k) / steps,
      longitude: longitude + ((nextLon - longitude) * k) / steps,
      country
    }));
  });
}

const EDGE_POINTS: readonly EdgePoint[] = Object.entries(FOREIGN_EDGES)
  .flatMap(([country, lines]) => lines.flatMap((line) => pointsOfLine(line, country)));

/**
 * The foreign places that a circle around a point of the NIFC area reaches or nearly reaches, in the order of the
 * table. Empty when the circle stays inside. About 2,600 distances, well under a millisecond.
 */
export function foreignPlacesInCircle(latitude: number, longitude: number, radiusKm: number): string[] {
  const reached = new Set<string>();
  for (const point of EDGE_POINTS) {
    if (reached.has(point.country)) continue;
    if (calculateDistance(latitude, longitude, point.latitude, point.longitude) <= radiusKm + BORDER_MARGIN_KM) {
      reached.add(point.country);
    }
  }
  return [...reached];
}
