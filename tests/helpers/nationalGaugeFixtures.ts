/**
 * Gauges of the Swiss and the Latvian service with the numbers recorded on 2026-12-28 between 23:14Z and 23:17Z: the
 * parsed form, for the tests of the shared module and section. The parsers have fixtures of their own.
 */

import type {
  NationalGauge,
  NationalGaugeCountry,
  NationalReadings,
  NationalSeries,
  NationalStation
} from '../../src/utils/nationalGauges.js';

/** The clock of every test on the Swiss gauges (G67, G408). The newest rows are 86 minutes old. */
export const SWISS_NOW = Date.parse('2026-12-28T23:16:00Z');
/** The same for the Latvian ones: the newest hour ended 74 minutes ago. */
export const LATVIAN_NOW = Date.parse('2026-12-28T23:14:00Z');

export const BERN = [46.948, 7.4474] as const;
export const ZURICH = [47.3769, 8.5417] as const;
export const GENEVA = [46.2044, 6.1432] as const;
export const BUERGLEN = [46.8752, 8.6656] as const;
/** In Germany, with six Swiss stations in reach. */
export const KONSTANZ = [47.6603, 9.1758] as const;
/** In France, close to Geneva. */
export const ANNEMASSE = [46.1934, 6.2341] as const;
/** In Switzerland, with no station in reach. */
export const ZERMATT = [46.0207, 7.7491] as const;
export const DAUGAVPILS = [55.8747, 26.5362] as const;
export const RIGA = [56.9496, 24.1052] as const;
/** In Latvia, with no station in reach. */
export const TUKUMS = [56.967, 23.1525] as const;

const SWISS_START = Date.parse('2026-12-28T20:50:00Z');
const LATVIAN_START = Date.parse('2026-12-28T20:00:00Z');

/** One value for each step, the oldest first. */
function series(start: number, stepMinutes: number, values: readonly number[]): NationalSeries {
  return { rows: values.map((value, i) => ({ atMs: start + i * stepMinutes * 60_000, value })), timeUnreadable: false };
}

type SwissRow = [id: string, name: string, water: string, lat: number, lon: number, level: number[], flow: number[]];
const SWISS: SwissRow[] = [
  ['2135', 'Bern, Schönau', 'Aare', 46.933056, 7.448153,
    [501.967, 501.966, 501.966, 501.967, 501.967, 501.967, 501.967], [74.734, 74.806, 74.782, 74.711, 74.711, 74.734, 74.806]],
  ['2500', 'Ittigen', 'Worble', 46.97333, 7.478004,
    [517.834, 517.835, 517.835, 517.834, 517.834, 517.835, 517.834], [0.551, 0.555, 0.553, 0.551, 0.551, 0.554, 0.551]],
  ['2159', 'Belp, Mülimatt', 'Gürbe', 46.885212, 7.501793,
    [519.151, 519.151, 519.151, 519.151, 519.151, 519.152, 519.151], [1.569, 1.569, 1.569, 1.569, 1.569, 1.576, 1.569]],
  ['2179', 'Thörishaus, Sensematt', 'Sense', 46.88846, 7.351236,
    [550.747, 550.747, 550.747, 550.747, 550.747, 550.747, 550.746], [4.14, 4.14, 4.14, 4.14, 4.14, 4.131, 4.127]],
  ['2467', 'Gümmenen', 'Saane', 46.943655, 7.242997,
    [470.273, 470.273, 470.273, 470.272, 470.272, 470.272, 470.272], [10.124, 10.148, 10.148, 10.148, 10.148, 10.132, 10.124]],
  ['2215', 'Laupen', 'Saane', 46.909251, 7.234578,
    [480.407, 480.408, 480.408, 480.408, 480.408, 480.408, 480.407], [10.124, 10.148, 10.148, 10.148, 10.148, 10.132, 10.124]],
  ['2070', 'Emmenmatt, nur Hauptstation', 'Emme', 46.954497, 7.748876,
    [638.413, 638.414, 638.414, 638.413, 638.412, 638.412, 638.411], [4.478, 4.502, 4.494, 4.47, 4.445, 4.437, 4.389]],
  ['2029', 'Brügg, Aegerten', 'Aare', 47.122044, 7.283365,
    [426.331, 426.332, 426.333, 426.332, 426.332, 426.331, 426.331], [147.283, 148.82, 147.745, 147.224, 147.889, 148.293, 148.547]],
  ['2085', 'Hagneck', 'Aare', 47.055591, 7.184279,
    [437.769, 437.768, 437.767, 437.766, 437.765, 437.766, 437.765], [68.299, 68.439, 68.371, 67.84, 67.623, 67.785, 67.675]],
  ['2030', 'Thun', 'Aare', 46.764561, 7.61189,
    [547.88, 547.88, 547.879, 547.88, 547.879, 547.877, 547.877], [58.329, 58.312, 58.294, 58.312, 58.259, 58.137, 58.119]],
  ['2155', 'Wiler, Limpachmündung, nur Hauptstation', 'Emme', 47.160058, 7.547135,
    [455.685, 455.686, 455.686, 455.685, 455.685, 455.685, 455.685], [1.867, 1.875, 1.879, 1.867, 1.863, 1.863, 1.863]],
  ['2176', 'Zürich, Sihlhölzli', 'Sihl', 47.367742, 8.526061,
    [412.316, 412.315, 412.314, 412.314, 412.314, 412.313, 412.313], [4.307, 4.283, 4.251, 4.243, 4.243, 4.219, 4.203]],
  ['2099', 'Zürich, Unterhard', 'Limmat', 47.390586, 8.52548,
    [400.072, 400.072, 400.074, 400.071, 400.067, 400.066, 400.066], [65.098, 65.073, 65.246, 64.999, 64.629, 64.506, 64.457]],
  ['2209', 'Zürich', 'Zürichsee', 47.354582, 8.550611,
    [405.852, 405.852, 405.85, 405.85, 405.851, 405.853, 405.851], []],
  ['2606', 'Genève, Halle de l\'Ile', 'Rhône', 46.204641, 6.141561,
    [], [181.351, 141.069, 130.705, 128.021, 103.17, 100.47, 106.84]],
  ['2028', 'Genève, Sécheron', 'Lac Léman', 46.218665, 6.15236,
    [372.129, 372.132, 372.136, 372.142, 372.141, 372.135, 372.124], []],
  ['2170', 'Genève, Bout du Monde', 'Arve', 46.180309, 6.159264,
    [379.178, 379.17, 379.165, 379.161, 379.159, 379.159, 379.162], [41.336, 40.794, 40.445, 40.183, 40.027, 40.027, 40.253]],
  ['2174', 'Chancy, Aux Ripes', 'Rhône', 46.15293, 5.970783,
    [334.154, 334.151, 334.153, 334.14, 334.078, 333.966, 333.851], [227.974, 227.406, 227.922, 225.302, 212.598, 190.624, 169.26]],
  ['2492', 'Bürglen, EW Altdorf', 'Dorfbachableitung', 46.877017, 8.664104,
    [], [0.753, 0.753, 0.753, 0.752, 0.752, 0.752, 0.752]],
  ['2649', 'Bürglen, KW Schächen', 'Ableitung EWA', 46.877017, 8.664104,
    [], [1.134, 1.057, 0.999, 0.908, 0.799, 0.767, 0.833]],
  ['2491', 'Bürglen, Galgenwäldli, nur Hauptstation', 'Schächen', 46.870913, 8.651817,
    [485.475, 485.475, 485.475, 485.475, 485.475, 485.475, 485.475], [0.688, 0.688, 0.688, 0.688, 0.688, 0.688, 0.688]],
  ['0491', 'Bürglen, Galgenwäldli', 'Schächen', 46.870896, 8.651699,
    [], [2.576, 2.498, 2.44, 2.348, 2.24, 2.207, 2.273]],
  ['2384', 'Simplonpass, Rotelsee', 'Bisse Kalte Wasser', 46.24588, 8.03618,
    [-0.065, -0.065, -0.065, -0.065, -0.065, -0.064, -0.065], []],
  ['2447', 'Sugiez', 'Canal de la Broye', 46.963665, 7.114566,
    [429.073, 429.071, 429.077, 429.075, 429.077, 429.073, 429.072], [-9.571, -10.761, -11.98, -9.974, -8.384, -8.373, -9.567]],
  ['2043', 'Berlingen', 'Bodensee (Untersee)', 47.675446, 9.017672,
    [394.654, 394.655, 394.655, 394.654, 394.653, 394.653, 394.654], []],
  ['2181', 'Halden', 'Thur', 47.505838, 9.211525,
    [455.847, 455.844, 455.842, 455.843, 455.845, 455.845, 455.845], [29.266, 28.952, 28.847, 28.931, 29.057, 29.099, 29.078]],
  ['2312', 'Salmsach, Hungerbühl', 'Aach', 47.55045, 9.357191,
    [406.163, 406.164, 406.165, 406.165, 406.163, 406.162, 406.161], [0.62, 0.622, 0.626, 0.626, 0.62, 0.615, 0.613]],
  ['2032', 'Romanshorn', 'Bodensee (Obersee)', 47.564421, 9.380996,
    [394.977, 394.977, 394.976, 394.975, 394.974, 394.974, 394.974], []],
  ['2386', 'Frauenfeld', 'Murg', 47.568685, 8.894382,
    [390.181, 390.181, 390.181, 390.181, 390.183, 390.183, 390.183], [2.564, 2.564, 2.564, 2.569, 2.595, 2.595, 2.6]],
  ['2126', 'Wängi', 'Murg', 47.496403, 8.952902,
    [465.822, 465.822, 465.822, 465.822, 465.822, 465.821, 465.821], [1.177, 1.177, 1.18, 1.18, 1.177, 1.169, 1.166]]
];

type LatvianRow = [id: string, name: string, lat: number, lon: number, levels: number[]];
/** The hours that ended at 20:00Z, 21:00Z and 22:00Z; Alderi stopped at 18:00Z. */
const LATVIAN: LatvianRow[] = [
  ['HD073141', 'Daugavpils', 55.8614, 26.5211, [239, 240, 240]],
  ['HD073721', 'Lenderņa', 55.824167, 26.4975, [104, 104, 103]],
  ['HD073953', 'Spīdoles', 55.8833, 26.3667, [92, 92, 92]],
  ['HD073144', 'Vaikuļāni', 55.9953, 26.3747, [230, 230, 231]],
  ['HD073316', 'Višķi', 56.08, 26.7264, [115, 115, 115]],
  ['HD073808', 'Andrejosta', 56.9608, 24.0939, [156, 159, 156]],
  ['HD073809', 'Ķīšezers', 56.9983, 24.2247, [154, 153, 153]],
  ['HD073810', 'Rīga', 57.0325, 24.133889, [155, 155, 156]],
  ['HD073410', 'Alderi', 57.054518, 24.336918, [167, 167, 166]],
  ['HD073529', 'Lielveisi', 56.7722, 24.0572, [158, 158, 157]],
  ['HD073813', 'Carnikava', 57.1336, 24.2833, [179, 179, 179]],
  ['HD073803', 'Sloka', 56.9428, 23.6319, [26, 25, 25]]
];

/** The lakes among them, as the parser marks them. */
const LAKES = ['2209', '2028', '2043', '2032'];

export const SWISS_GAUGES: readonly NationalGauge[] = SWISS.map(([id, name, water, latitude, longitude, level, flow]) => ({
  id, name, water, latitude, longitude,
  ...(LAKES.includes(id) ? { isLake: true as const } : {}),
  ...(level.length > 0 ? { level: series(SWISS_START, 10, level) } : {}),
  ...(flow.length > 0 ? { flow: series(SWISS_START, 10, flow) } : {})
}));

export const LATVIAN_GAUGES: readonly NationalGauge[] = LATVIAN.map(([id, name, latitude, longitude, levels]) => ({
  id, name, water: null, latitude, longitude,
  level: series(LATVIAN_START - (id === 'HD073410' ? 4 * 3_600_000 : 0), 60, levels)
}));

/** The station of the recorded gauges with this number. */
export function gaugeOf(id: string): NationalGauge {
  const found = [...SWISS_GAUGES, ...LATVIAN_GAUGES].find(gauge => gauge.id === id);
  if (found === undefined) throw new Error(`no recorded gauge ${id}`);
  return found;
}

/** The gauges as a service gives them: a list, and the values by number. */
export function splitGauges(gauges: readonly NationalGauge[]): { stations: NationalStation[]; readings: NationalReadings } {
  return {
    stations: gauges.map(({ id, name, water, isLake, latitude, longitude }) => ({ id, name, water, ...(isLake && { isLake }), latitude, longitude })),
    readings: new Map(gauges.map(({ id, level, flow }) => [id, { ...(level && { level }), ...(flow && { flow }) }]))
  };
}

/** A gauge at Bern, a lake in Switzerland, with one level at `atMs`, changed by `over`. */
export function madeGauge(
  country: NationalGaugeCountry,
  over: Partial<NationalGauge> & { id: string },
  value: number,
  atMs: number
): NationalGauge {
  return {
    name: over.id,
    water: country === 'ch' ? `Water ${over.id}` : null,
    latitude: BERN[0],
    longitude: BERN[1],
    ...(country === 'ch' ? { isLake: true as const } : {}),
    level: { rows: [{ atMs, value }], timeUnreadable: false },
    ...over
  };
}
