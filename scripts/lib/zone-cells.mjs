/**
 * The builder behind scripts/generate-zone-cells.mjs (pure, I/O-free: no file, no clock).
 *
 * It takes towns with the zone that GeoNames gives them, and finds small squares in which the zone that the
 * server gives today is wrong. A square is taken only when it makes no town worse, else it is cut in four.
 *
 * TWO SOURCES. A town counts as wrong only when the polygons (`zonesAt`) accept the GeoNames zone there too, so
 * no square rests on one source. In the West Bank and beside it they must also reject the zone of today
 * (`needsBothSources`).
 *
 * UNITS. A square is `[lat, lon, size]` in whole 1/80 degrees. Its south and west edges belong to it, the north
 * and east edges do not. `zoneCellFor` in src/utils/timezoneOverrides.ts reads it with the same arithmetic.
 */

/** Units in a degree. */
export const UNITS_PER_DEGREE = 80;

/** The sizes of a square, in units: 0.1, 0.05, 0.025 and 0.0125 degrees. */
export const LARGEST_CELL = 8;

/** The most sample points, of 25, that a square may make worse. */
export const MAX_WORSE_POINTS = 2;

const SAMPLES = 5;

/**
 * Whether a town is left out: two clocks are in use in Xinjiang, so a point there keeps the zone that it has.
 * That is every pair with `Asia/Urumqi`.
 */
export function isLeftOut(townZone, base) {
  return townZone === 'Asia/Urumqi' || base === 'Asia/Urumqi';
}

/**
 * Whether the polygons must also reject the zone of today, and not only accept the zone of GeoNames. In much of the
 * West Bank they accept two clocks, so there "accepts the other zone" does not say that ours is wrong. That is every
 * town of `Asia/Hebron`, and every pair of `Asia/Jerusalem` with `Asia/Hebron` or `Asia/Gaza`.
 *
 * It is true for `Asia/Hebron` with itself: ask it only for two zones with different rules.
 */
export function needsBothSources(townZone, base) {
  const either = (zone) => townZone === zone || base === zone;
  return townZone === 'Asia/Hebron' || (either('Asia/Jerusalem') && (either('Asia/Hebron') || either('Asia/Gaza')));
}

/** The instants at which two zones are compared: noon UTC of every day of these years. A clock change can move a few days only. */
function everyNoon(firstYear, lastYear) {
  const instants = [];
  for (let ms = Date.UTC(firstYear, 0, 1, 12); ms < Date.UTC(lastYear + 1, 0, 1); ms += 86_400_000) instants.push(ms);
  return instants;
}

/**
 * The `rulesOf` of the generator: the offsets of a zone on every day, by the rules that the server itself uses.
 *
 * `presentZone` is the function of `src/utils/zoneRules.ts`, so a rule that Node's zone data does not have (Cuba,
 * winter 2026/27) counts here as it does in an answer. Without it a town beside Cuba looks right and is an hour off.
 *
 * @param offsetAt the offset in minutes of a zone name or a fixed offset (`-04:00`) at an instant, `NaN` for no zone
 */
export function rulesReader({ presentZone, zoneData, offsetAt, firstYear, lastYear }) {
  const instants = everyNoon(firstYear, lastYear);
  const known = new Map();
  return (zone) => {
    let rules = known.get(zone);
    if (rules === undefined) {
      const offsets = instants.map((ms) => offsetAt(presentZone(zone, ms, zoneData), ms));
      rules = offsets.some(Number.isNaN) ? `unknown ${zone}` : offsets.join();
      known.set(zone, rules);
    }
    return rules;
  };
}

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * @param towns `{ latitude, longitude, zone, population }`, the zone as GeoNames gives it
 * @param baseZone the zone that the server gives today, without the squares
 * @param zonesAt the zones of the polygons at a point
 * @param rulesOf a text that is equal for two zones with the same rules
 */
export function buildZoneCells(towns, { baseZone, zonesAt, rulesOf }) {
  const counts = {
    towns: towns.length,
    wrong: 0,
    leftOut: 0,
    disputed: 0,
    repairable: 0,
    cured: 0,
    curedPeople: 0,
    unresolved: 0,
    unresolvedPeople: 0,
    betterPoints: 0,
    worsePoints: 0,
    points: 0,
  };
  const sameRules = (a, b) => rulesOf(a) === rulesOf(b);

  const squares = new Map();
  for (const town of towns) {
    const base = baseZone(town.latitude, town.longitude);
    const wrong = !sameRules(base, town.zone);
    // `keep`: this town must have the zone of today, whatever GeoNames says.
    let state = 'right';
    if (wrong) {
      counts.wrong += 1;
      const there = zonesAt(town.latitude, town.longitude);
      if (isLeftOut(town.zone, base) || (needsBothSources(town.zone, base) && there.some((zone) => sameRules(zone, base)))) {
        state = 'keep';
        counts.leftOut += 1;
      } else if (!there.some((zone) => sameRules(zone, town.zone))) {
        state = 'keep';
        counts.disputed += 1;
      } else {
        state = 'repair';
        counts.repairable += 1;
      }
    }
    const item = {
      a: town.latitude * UNITS_PER_DEGREE,
      b: town.longitude * UNITS_PER_DEGREE,
      zone: town.zone,
      population: town.population,
      base,
      state,
    };
    const a0 = Math.floor(item.a / LARGEST_CELL) * LARGEST_CELL;
    const b0 = Math.floor(item.b / LARGEST_CELL) * LARGEST_CELL;
    const key = `${a0},${b0}`;
    const square = squares.get(key);
    if (square) square.items.push(item);
    else squares.set(key, { a0, b0, items: [item] });
  }

  const cells = [];

  /** By name and not only by rules: El Paso and Ciudad Juárez have the same rules now and others before 2022. */
  const accepts = (item, zone) => {
    if (item.state === 'keep') return item.base === zone;
    if (item.state === 'repair') return item.zone === zone;
    return item.zone === zone || item.base === zone;
  };

  const visit = (a0, b0, size, items) => {
    const repair = items.filter((item) => item.state === 'repair');
    if (repair.length === 0) return;
    const zone = repair[0].zone;

    if (items.every((item) => accepts(item, zone))) {
      let better = 0;
      let worse = 0;
      for (let i = 0; i < SAMPLES; i += 1) {
        for (let j = 0; j < SAMPLES; j += 1) {
          const latitude = (a0 + ((i + 0.5) / SAMPLES) * size) / UNITS_PER_DEGREE;
          const longitude = (b0 + ((j + 0.5) / SAMPLES) * size) / UNITS_PER_DEGREE;
          const there = zonesAt(latitude, longitude);
          const newIsRight = there.some((z) => sameRules(z, zone));
          const base = baseZone(latitude, longitude);
          const oldIsRight = there.some((z) => sameRules(z, base));
          // Where two clocks are accepted beside the West Bank, open land and small places keep the one they have.
          const mustStay = !newIsRight || (!sameRules(zone, base) && needsBothSources(zone, base));
          if (newIsRight && !oldIsRight) better += 1;
          if (oldIsRight && mustStay) worse += 1;
        }
      }
      if (worse <= MAX_WORSE_POINTS) {
        cells.push({ zone, cell: [a0, b0, size] });
        counts.betterPoints += better;
        counts.worsePoints += worse;
        counts.points += SAMPLES * SAMPLES;
        counts.cured += repair.length;
        counts.curedPeople += repair.reduce((sum, item) => sum + item.population, 0);
        return;
      }
    }

    if (size === 1) {
      counts.unresolved += repair.length;
      counts.unresolvedPeople += repair.reduce((sum, item) => sum + item.population, 0);
      return;
    }
    const half = size / 2;
    for (const a of [a0, a0 + half]) {
      for (const b of [b0, b0 + half]) {
        visit(a, b, half, items.filter((item) => item.a >= a && item.a < a + half && item.b >= b && item.b < b + half));
      }
    }
  };

  for (const { a0, b0, items } of squares.values()) visit(a0, b0, LARGEST_CELL, items);

  const byZone = new Map();
  for (const { zone, cell } of cells) {
    const list = byZone.get(zone);
    if (list) list.push(cell);
    else byZone.set(zone, [cell]);
  }
  const zones = [...byZone]
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([zone, list]) => ({ zone, cells: list.sort((x, y) => x[0] - y[0] || x[1] - y[1]) }));

  return { zones, cells: cells.length, counts };
}
