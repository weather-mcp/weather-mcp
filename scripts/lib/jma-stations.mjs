/**
 * The pure half of the Japanese station list generator (`scripts/generate-jma-stations.mjs`): reads JMA's station selection
 * pages and its two station history files, and joins them. No I/O, so the unit test runs it offline.
 *
 * - The **selection pages** alone hold the number by which a month page is asked for. One page for each area.
 * - The **history files** hold the romanised name and every place of a station with its dates and height: `smaster.index`
 *   for the main stations (fixed width, number = block number without its `47`) and `amdmaster.index4` for AMeDAS (CSV,
 *   other numbers, so it is joined by name and position).
 */

/** Main stations: precipitation of 1990 and before can cover other hours of the day, as JMA says. */
export const MAIN_FIRST_DATE = '1991-01-01';
/** AMeDAS: the last station changed on 16 October 2009 from 10-minute readings to the real extremes. */
export const AMEDAS_FIRST_DATE = '2010-01-01';

/** A selection page gives minutes with one decimal and the history file thousandths, so the two differ by about 0.1 km. */
const JOIN_KM = 0.35;
const OPEN_END = '9999-99-99';

const distanceKm = (a, b) =>
  Math.hypot((a.lat - b.lat) * 111.2, (a.lon - b.lon) * 111.2 * Math.cos((a.lat * Math.PI) / 180));
const round = (value, digits) => Number(value.toFixed(digits));
const isDate = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text);

/** `KITAMI-ESASHI` as `Kitami-Esashi`. */
export const titleCase = (name) => name.toLowerCase().replace(/(^|[^a-z'])([a-z])/g, (_, before, letter) => before + letter.toUpperCase());

/** The stations of one selection page. Each stands there twice, once for each kind of link. */
export function readSelectionPage(html, area) {
  const found = new Map();
  for (const [, list] of html.matchAll(/viewPoint\(('[^)]*')\)/g)) {
    const values = [...list.matchAll(/'([^']*)'/g)].map(([, value]) => value);
    if (values.length !== 23) throw new Error(`Area ${area}: a station has ${values.length} fields, expected 23`);
    const [kind, block, name, , latDegrees, latMinutes, lonDegrees, lonMinutes, height] = values;
    const isMain = kind === 's';
    if (!(isMain ? /^\d{5}$/ : /^\d{4}$/).test(block) || !['s', 'a'].includes(kind) || name === '') throw new Error(`Area ${area}: unknown station ${block}`);
    const [endYear, endMonth, endDay] = values.slice(15, 18);
    found.set(block, {
      area, block, isMain, name,
      lat: Number(latDegrees) + Number(latMinutes) / 60,
      lon: Number(lonDegrees) + Number(lonMinutes) / 60,
      elevationM: Number(height),
      to: endYear === '9999' ? OPEN_END : `${endYear}-${endMonth.padStart(2, '0')}-${endDay.padStart(2, '0')}`
    });
  }
  return [...found.values()];
}

/** The rows of `amdmaster.index4` by station number, in time order. */
export function readAmedasHistory(text) {
  const stations = new Map();
  for (const line of text.split(/\r?\n/).slice(2)) {
    if (line === '') continue;
    const cells = line.split(',').map((cell) => cell.replace(/^[\s\u3000]+|[\s\u3000]+$/g, ''));
    if (cells.length !== 33 || !/^\d{5}$/.test(cells[0]) || !isDate(cells[23]) || !isDate(cells[24])) throw new Error('amdmaster.index4: a row has another form');
    // A few stations measured snow alone, with no place for precipitation.
    if (cells[7] === '' || cells[8] === '') continue;
    const rows = stations.get(cells[0]) ?? [];
    stations.set(cells[0], rows);
    rows.push({
      name: cells[1], roman: cells[3], lat: Number(cells[7]), lon: Number(cells[8]), elevationM: Number(cells[9]),
      what: `${cells[18] === '1' ? 't' : ''}${cells[16] === '1' ? 'p' : ''}`, from: cells[23], to: cells[24]
    });
  }
  return stations;
}

/** The rows of `smaster.index` (bytes, fixed width) by block number, in time order. */
export function readMainHistory(bytes) {
  const stations = new Map();
  const dateOf = (text) => (text === '99999999' ? OPEN_END : `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6)}`);
  for (const line of bytes.toString('latin1').split(/\r?\n/)) {
    if (line === '') continue;
    const at = (start, length) => line.slice(start - 1, start - 1 + length).trim();
    const [number, lat, lon, height, from, to] = [at(1, 3), at(37, 6), at(43, 7), at(119, 5), at(65, 8), at(73, 8)];
    if (!/^\d{3}$/.test(number) || !/^\d{8}$/.test(from) || !/^\d{8}$/.test(to)) throw new Error('smaster.index: a row has another form');
    const degrees = (text, digits) => Number(text.slice(0, digits)) + Number(text.slice(digits)) / 6000;
    const rows = stations.get(`47${number}`) ?? [];
    stations.set(`47${number}`, rows);
    rows.push({ roman: at(25, 12), lat: degrees(lat, 2), lon: degrees(lon, 3), elevationM: Number(height) / 10, heightText: height, what: 'tp', from: dateOf(from), to: dateOf(to) });
  }
  return stations;
}

/** The history rows of one AMeDAS station: the number with the same name at the same place. Of two, the one that ends on the same day. */
function amedasRows(station, history) {
  const near = [...history.values()].filter((rows) => rows.at(-1).name === station.name && distanceKm(rows.at(-1), station) <= JOIN_KM);
  if (near.length === 1) return near[0];
  const sameEnd = near.filter((rows) => rows.at(-1).to === station.to);
  return sameEnd.length === 1 ? sameEnd[0] : undefined;
}

/**
 * The places from `firstDate` on, ascending, equal neighbours joined. The main stations have no height before 2002: such a
 * row takes that of the next one at the same place. A row at another place ends the list there.
 */
function placesOf(rows, firstDate) {
  const places = [];
  for (const row of [...rows].reverse()) {
    if (row.to < firstDate || row.what === '') continue;
    const next = places[0];
    const place = { lat: round(row.lat, 3), lon: round(row.lon, 3), elevationM: Math.round(row.elevationM), what: row.what, from: row.from < firstDate ? firstDate : row.from, to: row.to };
    if (row.heightText === '') {
      if (next === undefined || distanceKm(place, next) >= 0.5) break;
      place.elevationM = next.elevationM;
    }
    const isSame = next !== undefined && ['lat', 'lon', 'elevationM', 'what'].every((key) => next[key] === place[key]);
    if (isSame) next.from = place.from;
    else places.unshift(place);
  }
  return places;
}

/**
 * Joins the pages with the history. Throws when a station that still works has no history, or lies elsewhere there.
 *
 * @returns {{ stations: object[], leftOut: string[] }}
 */
export function buildJmaStations(listed, { amedas, main }) {
  const stations = [];
  const leftOut = [];
  const byBlock = new Map();
  for (const station of listed) {
    // Mount Fuji stands on the pages of both of its areas, and either one works.
    const twin = byBlock.get(station.block);
    if (twin !== undefined) {
      if (twin.name !== station.name || distanceKm(twin, station) > 0) throw new Error(`Two stations have the number ${station.block}`);
      continue;
    }
    byBlock.set(station.block, station);
    const firstDate = station.isMain ? MAIN_FIRST_DATE : AMEDAS_FIRST_DATE;
    if (station.to < firstDate) continue;
    const rows = station.isMain ? main.get(station.block) : amedasRows(station, amedas);
    if (rows === undefined || distanceKm(rows.at(-1), station) > JOIN_KM) {
      if (station.to === OPEN_END) throw new Error(`Station ${station.block} (${station.name}) has no matching history`);
      leftOut.push(`${station.block} ${station.name}`);
      continue;
    }
    const places = placesOf(rows, firstDate);
    if (places.length === 0) leftOut.push(`${station.block} ${station.name}`);
    else stations.push({ area: station.area, block: station.block, name: station.name, roman: titleCase(rows.at(-1).roman), places });
  }
  stations.sort((a, b) => (a.block < b.block ? -1 : 1));
  return { stations, leftOut };
}
