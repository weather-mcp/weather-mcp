/**
 * The contract between the readers of measured station values (FMI in Finland, DMI in Denmark, Greenland and
 * the Faroe Islands, GeoSphere Austria, SMHI in Sweden, MeteoSwiss, DWD in Germany, ARSO in Slovenia,
 * CHMI in Czechia, LVĢMC in Latvia, RMI in Belgium, KNMI in the Netherlands, MET Norway, and the provinces of South
 * Tyrol and Trento in Italy) and the one section that shows them.
 *
 * A reader turns its provider's answer into `StationReading[]`: one reading for each station, its newest
 * row with a temperature. Everything after that is shared (`src/utils/measuredNearby.ts`). No reading
 * holds an age, a distance or a choice: those are made for each call.
 */

export type MeasuredProvider =
  | 'fmi'
  | 'dmi'
  | 'geosphere'
  | 'smhi'
  | 'meteoswiss'
  | 'dwd'
  | 'arso'
  | 'chmi'
  | 'lvgmc'
  | 'rmi'
  | 'knmi'
  | 'metno'
  | 'southtyrol'
  | 'trentino';

/** An amount of precipitation with the period it covers. */
export interface StationPrecipitation {
  /** Millimetres of water. 0 is a reading. */
  mm: number;
  periodMinutes: 10 | 60;
  /** The instant the period ended, milliseconds since the epoch. */
  endMs: number;
  /** The station itself says that precipitation fell in the period. Absent when it says "none" or nothing. */
  detected?: true;
}

/** One station's newest row with a temperature. */
export interface StationReading {
  stationId: string;
  name: string;
  latitude: number;
  longitude: number;
  /** Metres. Absent when the provider gives none that is plausible; such a station is never chosen. */
  elevationM?: number;
  /** Set when `elevationM` is the ground height of a terrain model. Absent: a height that the provider states. */
  elevationSource?: 'terrain';
  /** The instant of the row, milliseconds since the epoch. */
  observedAtMs: number;
  temperatureC: number;
  humidityPct?: number;
  /** Set only by the reader of WIS2 reports, and only when there is no humidity. */
  dewPointC?: number;
  /** The mean wind, km/h: of the 10 minutes before the row, or of `windPeriodMinutes`. */
  windKmh?: number;
  /** Set when the mean is of the hour that ends at `observedAtMs`. Absent: a 10-minute mean. */
  windPeriodMinutes?: 60;
  windDirectionDeg?: number;
  /** km/h. */
  gustKmh?: number;
  precipitation?: StationPrecipitation;
}

/** One station of a provider's list: metadata only, never a reading. */
export interface StationInfo {
  stationId: string;
  name: string;
  latitude: number;
  longitude: number;
  elevationM?: number;
  /** Set when `elevationM` is the ground height of a terrain model. Absent: a height that the provider states. */
  elevationSource?: 'terrain';
  /** The instant from which the entry holds, milliseconds since the epoch, when the list gives one. */
  validFromMs?: number;
}

/** What the section asks of a reader. */
export interface MeasuredReadingsSource {
  /**
   * @param isOver True once the section has stopped waiting. A reader that sends one request after another
   *   asks it before each later one, sends nothing more when it is true, and answers with `[]`.
   * @param elevation The elevation of the main answer once that is there, unchecked, for a reader that must
   *   choose a station before it asks for readings. A reader must not depend on it settling.
   * @param fits Whether a temperature in °C is near enough to the main answer's, for a reader that reads one station
   *   after another. Ask it only after `elevation` has settled. A reading that does not fit brings in the next station and
   *   stays in the answer before it.
   */
  getReadingsNear(
    latitude: number,
    longitude: number,
    isOver?: () => boolean,
    elevation?: Promise<unknown>,
    fits?: (temperatureC: number) => boolean
  ): Promise<StationReading[]>;
}
