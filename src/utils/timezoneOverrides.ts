/**
 * Corrections of `tz-lookup`: override boxes, and small cells for border towns.
 *
 * Point-override boxes for places where `tz-lookup` is wrong: by a calendar day at the
 * date line, and by an hour or so at eight others. One of those is the Adak/Nome line at
 * Umnak, which `tz-lookup` draws on a meridian near −168.75 while the real line runs
 * diagonally through Samalga Pass, so Nikolski reads `America/Adak` instead of
 * `America/Nome`. The other seven are listed below.
 *
 * `tz-lookup` 6.1.25 (pinned in `package.json`) stores coarse polygons, and at the
 * date line coarse is not an hour off but a whole day: Tutuila resolves to
 * `Pacific/Apia` (UTC+13) instead of `Pacific/Pago_Pago` (UTC−11), Fakaofo to
 * `Pacific/Pago_Pago` instead of `Pacific/Fakaofo`, and Gambell to `Asia/Anadyr`
 * instead of `America/Nome`. `guessTimezoneFromCoords` (`./timezone.ts`) consults
 * {@link timezoneOverrideFor} first, then {@link zoneCellFor}, and falls through to
 * `tz-lookup` everywhere else, so a point outside every box and cell keeps
 * `tz-lookup`'s answer by construction.
 *
 * **The cells** (`../data/zoneCells.ts`) are generated from a list of towns, each one
 * checked against a second source. The boxes come first: the generator takes their
 * answer as given.
 *
 * **These boxes assert a rendered zone.** Every alert time, banner expiry and
 * fallback forecast day at a point inside one is rendered in the box's zone. They
 * were measured on 2026-11-27 (the first six) against `geo-tz` 8.1.10 (full-resolution
 * timezone-boundary-builder polygons) at 0.01°: every non-`Etc/` zone `geo-tz`
 * reports inside a box is that box's zone, and the neighbours that must stay out
 * (Apia, Upolu's east tip, Big Diomede, Swains, Atka and the Hawaii–Aleutian side of
 * Samalga Pass) do. Re-measure before editing an
 * edge — see the GOTCHAS entry for the sweep method.
 *
 * **They are owned by the zone question.** Never derive them from, or merge them
 * with, `isInNwsTerritory` or `isInUS` (`./geography.ts`): those are routing
 * predicates whose edges were drawn for a different question (where
 * api.weather.gov answers 400; which upstream to ask), and GOTCHAS G53 is what
 * happens when a routing edge starts deciding rendered output.
 *
 * **Why the Little Diomede west edge is −168.975.** The US–Russia line runs at
 * −168.978 between the two Diomedes; `geo-tz` reads `Asia/Anadyr` at −168.980 and
 * `America/Nome` at −168.975 across the whole box latitude.
 *
 * **Why the Umnak west edge is −169.34.** It is 0.01° east of the furthest-east
 * `America/Adak` point `geo-tz` holds in the area (−169.35), so no Adak point is inside
 * the box. The cost is an open-water wedge in Samalga Pass (lat 52.57–53.08, lon
 * −169.49 to −169.34; 462 points at 0.01°) that keeps `tz-lookup`'s Adak answer. A
 * west edge at −169.5 would put 504 Adak points inside the box.
 *
 * **The five boxes measured on 2026-12-24** against `geo-tz` 8.1.10. Saint-Pierre and
 * Miquelon reads Newfoundland's zone from `tz-lookup`, Danmarkshavn that of the rest of
 * Greenland, the north edge of Yuma California's, the east of Ceuta Morocco's. Cochrane
 * reads an Argentine zone, with the right rules now and others before 2025. Inside each
 * box every point is the box's zone, but for 39 points of open sea south of Newfoundland
 * in the Miquelon box (1,950 are right). Fortune (Newfoundland, −55.83) stays east of
 * that box, and Winterhaven (California, 32.739) north of the Yuma box. A Node with zone
 * data before `2025b` does not know `America/Coyhaique`; `zoneNameFromCoords` then asks
 * the library.
 *
 * **The two boxes beside Cuba, measured on 2026-12-25** against `geo-tz` 8.1.10. `tz-lookup`
 * reads `America/Havana` in north-west Haiti, in the west of Gonâve island and at Guantanamo
 * Bay, which matters since Cuba stayed on summer time in November 2026 (`./zoneRules.ts`). Cells
 * alone cure the towns and not the airfield or the country between them. The Haiti box
 * holds no Cuban point (at 0.01°: 11,817 of Haiti, 2,424 of open sea). The border of the
 * base runs diagonally in the north-west, so its box holds the whole base (19.870 to
 * 19.974, −75.232 to −75.087) and some of Cuba with it: 276 of 2,537 points at 0.0025°, no
 * town of the list among them. Those get the clock of the base, an hour behind Cuba in the
 * winter of 2026/27. What `tz-lookup` still wrongly gives to Cuba outside the boxes is sea
 * and small cays without a town: in the Gulf of Gonâve, the south of the Bahamas, at Cay
 * Sal Bank and south of the Florida Keys.
 *
 * Open sea inside a box gets the box's zone rather than a nautical `Etc/GMT±n`
 * zone, deliberately — a caller asking about the water off Tutuila wants Samoa
 * local time, which is also what Open-Meteo answers there.
 *
 * Pure and zero-I/O.
 */

import { ZONE_CELLS } from '../data/zoneCells.js';

/** Cells are in whole 1/80 degrees. */
const CELL_UNITS_PER_DEGREE = 80;

export interface TimezoneOverrideBox {
  /** For this docblock and test names only — never rendered. */
  readonly place: string;
  readonly minLat: number;
  readonly maxLat: number;
  readonly minLon: number;
  readonly maxLon: number;
  /** IANA zone identifier. */
  readonly zone: string;
  /** In use since 2026-11-27, before past weather asked the archive for its zone at a corrected place. */
  readonly settled: boolean;
}

function box(
  place: string,
  minLat: number,
  maxLat: number,
  minLon: number,
  maxLon: number,
  zone: string,
  settled = false
): TimezoneOverrideBox {
  return Object.freeze({ place, minLat, maxLat, minLon, maxLon, zone, settled });
}

/**
 * The override table. Bounds are inclusive on all four sides, and no two boxes
 * overlap, so lookup order never matters.
 *
 * No box crosses the antimeridian, which is why a plain `min <= x <= max` test is
 * correct. A box that must cross ±180 has to be split in two, not given
 * `minLon > maxLon`.
 */
export const TIMEZONE_OVERRIDE_BOXES: readonly TimezoneOverrideBox[] = Object.freeze([
  box('American Samoa — Tutuila, Aunu‘u, Manu‘a, Rose Atoll', -14.8, -14.0, -171.1, -167.9, 'Pacific/Pago_Pago', true),
  box('Tokelau', -9.7, -8.4, -172.7, -170.9, 'Pacific/Fakaofo', true),
  box('St Lawrence Island', 62.8, 64.0, -172.25, -168.4, 'America/Nome', true),
  box('Little Diomede and US waters north of it', 65.6, 66.0, -168.975, -168.7, 'America/Nome', true),
  box('Russian waters south of Big Diomede', 65.36, 65.64, -170.65, -168.98, 'Asia/Anadyr', true),
  box('Umnak, Samalga and Nikolski (Alaska time east of Samalga Pass)', 52.5, 53.5, -169.34, -168.7, 'America/Nome', true),
  box('Saint-Pierre and Miquelon', 46.7, 47.2, -56.5, -56.12, 'America/Miquelon'),
  box('Danmarkshavn (Greenland)', 76.6, 76.9, -19.2, -18.0, 'America/Danmarkshavn'),
  box('Yuma (Arizona)', 32.7, 32.727, -114.66, -114.58, 'America/Phoenix'),
  box('Ceuta', 35.88, 35.92, -5.36, -5.27, 'Africa/Ceuta'),
  box('Cochrane (Chile)', -47.4, -47.1, -72.8, -72.4, 'America/Coyhaique'),
  box('North-west Haiti and the west of Gonâve island', 18.7, 20.1, -73.6, -72.6, 'America/Port-au-Prince'),
  box('Guantanamo Bay naval base', 19.87, 19.975, -75.2325, -75.0865, 'America/New_York'),
]);

/**
 * The override zone for a coordinate, or `undefined` when no box contains it.
 * A non-finite coordinate matches no box (every comparison is false). `settledOnly` passes over the newer boxes.
 */
export function timezoneOverrideFor(latitude: number, longitude: number, settledOnly = false): string | undefined {
  for (const b of TIMEZONE_OVERRIDE_BOXES) {
    if (settledOnly && !b.settled) continue;
    if (latitude >= b.minLat && latitude <= b.maxLat && longitude >= b.minLon && longitude <= b.maxLon) {
      return b.zone;
    }
  }
  return undefined;
}

/**
 * The zone of the cell that holds a coordinate, or `undefined` when none does. The south and west edges of a
 * cell belong to it, the north and east edges do not. The caller checks that this Node knows the zone.
 * A non-finite coordinate matches no cell. `cells` is an argument for tests.
 */
export function zoneCellFor(latitude: number, longitude: number, cells = ZONE_CELLS): string | undefined {
  const a = latitude * CELL_UNITS_PER_DEGREE;
  const b = longitude * CELL_UNITS_PER_DEGREE;
  for (const [zone, squares] of Object.entries(cells)) {
    for (const [south, west, size] of squares) {
      if (a >= south && a < south + size && b >= west && b < west + size) return zone;
    }
  }
  return undefined;
}
