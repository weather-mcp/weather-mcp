/**
 * The runner of the measured station history sections of `get_historical_weather` for Germany, Austria,
 * Belgium, Czechia, Finland, Denmark with Greenland, Slovenia, Estonia, Canada and Japan: routing, the order of the requests and the bounded wait. Each country hands in two steps.
 * The Swiss section (`meteoSwissSection.ts`) has the same form and stays on its own code.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** `startStationHistory` never throws,
 * `finish` never rejects, and `''` means no section. Its absence asserts nothing, so no schema,
 * description or doc may say the tool "checks" these stations. No retry.
 *
 * **Two phases,** because a station is used only when its elevation is near the point's, and the main
 * answer carries that elevation. The first starts at once, beside the main lookup. The caller then calls
 * `finish` with the elevation, or `abandon` when the main lookup failed. A caller that does neither
 * leaves no timer and no unhandled rejection.
 *
 * **Routing, in this order** (each step ends with `''` when it fails):
 * 1. The provider's box, a supplied country code of another country, and a range with a day before
 *    today. No request, no lookup, no log. The box is a request filter, never a claim (G53). A part of the
 *    provider's area with no section (`except`, the Faroe Islands) ends here too, by its box; by its code in step 2.
 *    Estonia, Canada and Japan have no such provider and hand in an area of their own. Canada's boxes lie inside the country, off the
 *    border; a place that brings the code `ca` itself is tested against one wide box instead (`boxWithCode`).
 *    Japan's station list is in the code, so its last gate before the lookup is a station in reach
 *    (`isPossible`): a place with none, as Busan or Taipei, sends nothing. Near a Japanese station the lookup decides, as elsewhere.
 * 2. The country is the provider's own: a positive test (G99). The lookup is handed in, so that two
 *    sections of one answer share one (G401); it logs its own failure (G244). It comes before the station
 *    list, unlike in Switzerland, because these boxes hold large parts of other countries.
 * 3. The country's `prepare`: the lists and the stations in reach.
 * 4. `finish`: an elevation that is not a finite number stops everything. Then the country's `read`: the
 *    files and the text.
 *
 * **One request at a time.** Each `await` is deliberate. A country asks for its files through
 * `context.once`, which asks for a thing once in a section, whatever the service's cache does, and
 * remembers a failure too. It gives null for a failure and after a stop, so nothing is asked then.
 *
 * **The wait.** The clock decides, and the timer only wakes the wait (G293): a timer callback cannot run
 * during a synchronous parse. So `finish` records the `performance.now()` instant at which the wait ends
 * and arms one ref'd timer (G114) in the same run, and every read of the flag also tests the clock. The
 * result is tested once more after the race. The preparation has no timer: each request has its own cap,
 * and a slow main answer uses none of the limit. Once `finish` has started the wait, the preparation obeys
 * it too. The callback is bound to the scheduling context (G201). Expiry and `abandon` set one flag.
 * `markExpired` is the only writer of the expiry line, and writes it once; `abandon` writes none. The
 * request in flight finishes and is cached for the next call.
 *
 * **Clock.** Read once and used in both phases, so midnight cannot split a section.
 *
 * **Logs.** The services log and mark each request failure (`loggedFailure.ts`); this module warns only
 * for a failure nobody logged, with class and code only, and never after a stop. No coordinate, station
 * or URL in any log line.
 */

import { AsyncResource } from 'node:async_hooks';
import type { UnitPreferences } from '../config/units.js';
import type { ArsoDailyService } from '../services/arsoDaily.js';
import type { ChmiDailyService } from '../services/chmiDaily.js';
import type { DmiDailyService } from '../services/dmiDaily.js';
import type { DwdDailyService } from '../services/dwdDaily.js';
import type { EcccDailyService } from '../services/ecccDaily.js';
import type { EstonianDailyService } from '../services/estonianDaily.js';
import type { FmiDailyService } from '../services/fmiDaily.js';
import type { GeosphereDailyService } from '../services/geosphereDaily.js';
import type { JmaDailyService } from '../services/jmaDaily.js';
import type { RmiDailyService } from '../services/rmiDaily.js';
import type { MeasuredProvider } from '../types/measuredStation.js';
import { expectedDates } from '../utils/acisObserved.js';
import {
  ARSO_DAILY_STATIONS_ASKED,
  arsoProduct,
  formatArsoHistory,
  limitArsoCandidates,
  listArsoCandidates,
  type ArsoDailyCandidate
} from '../utils/arsoDaily.js';
import {
  CHMI_DAILY_MAX_FILES,
  CHMI_DAILY_MAX_TRIES,
  CHMI_DAILY_OWN_PRECIP_MONTHS,
  chmiFirstPlanSize,
  chmiMonthFolder,
  otherChmiMonthFolder,
  chmiMonths,
  chmiProduct,
  formatChmiHistory,
  limitChmiCandidates,
  listChmiStations,
  needsChmiCsv,
  needsChmiMonthPage,
  type ChmiDailyCandidate,
  type ChmiDailyFile
} from '../utils/chmiDaily.js';
import {
  confirmedDmiDays,
  dmiProduct,
  formatDmiHistory,
  hasDmiCoverage,
  hasDmiProductCoverage,
  limitDmiCandidates,
  listDmiCandidates,
  type DmiDailyCandidate,
  type DmiDayValue,
  type DmiElement
} from '../utils/dmiDaily.js';
import {
  dwdProduct,
  formatDwdHistory,
  limitDwdCandidates,
  listDwdStations,
  needsDwdIndex,
  withDwdFiles,
  type DwdDailyCandidate,
  type DwdProduct,
  type DwdStationFiles
} from '../utils/dwdDaily.js';
import {
  ECCC_DAILY_AREA,
  ecccProduct,
  formatEcccHistory,
  limitEcccCandidates,
  listEcccCandidates,
  type EcccDailyCandidate,
  type EcccProduct
} from '../utils/ecccDaily.js';
import {
  ESTONIAN_AREA,
  ESTONIAN_DAILY_FIRST_DATE,
  estonianProduct,
  formatEstonianHistory,
  limitEstonianCandidates,
  listEstonianCandidates,
  type EstonianDailyCandidate
} from '../utils/estonianDaily.js';
import {
  fmiNationalDate,
  fmiPresentDate,
  formatFmiHistory,
  keepPresentFmiStations,
  limitFmiCandidates,
  listFmiCandidates,
  type FmiDailyCandidate
} from '../utils/fmiDaily.js';
import {
  formatGeosphereHistory,
  limitGeosphereCandidates,
  listGeosphereCandidates,
  type GeosphereDailyCandidate
} from '../utils/geosphereDaily.js';
import {
  JAPAN_AREA,
  JAPAN_UTC_OFFSET_HOURS,
  JMA_DAILY_MAX_PAGES,
  formatJmaHistory,
  jmaMonths,
  jmaProduct,
  limitJmaCandidates,
  listJmaCandidates,
  type JmaDailyCandidate,
  type JmaDay,
  type JmaProduct
} from '../utils/jmaDaily.js';
import type { CountryLookup } from '../utils/locationResolver.js';
import { describeErrorForLogging, logger } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';
import {
  FAROE_BOX,
  isCodeOfProvider,
  isInRequestBox,
  measuredProvidersAt,
  type RequestBox
} from '../utils/measuredNearby.js';
import {
  RMI_DAILY_FIRST_DATE,
  formatRmiHistory,
  limitRmiCandidates,
  listRmiCandidates,
  type RmiDailyCandidate
} from '../utils/rmiDaily.js';
import { stationHistoryTableDates, type StationHistoryDay, type StationHistoryProduct, type StationHistoryProductName } from '../utils/stationHistoryTable.js';

/** The whole section waits at most this long once the main answer is ready. */
export const STATION_HISTORY_WAIT_MS = 12_000;

/** What one call works on. */
export interface StationHistoryContext {
  readonly latitude: number;
  readonly longitude: number;
  readonly startDate: string;
  /** The earlier of the range's end and yesterday, UTC (`utcOffsetHours` moves it). Every read ends here, never at the raw end. */
  readonly lastDate: string;
  readonly tableDates: readonly string[];
  readonly requestedDays: number;
  readonly nowMs: number;
  readonly prefs: UnitPreferences;
  /** True once the section is stopped or its wait is over. Read before every request. */
  isStopped(): boolean;
  /** Asks for a thing once in this section. Null when it failed, or when the section had stopped before it was asked for. */
  once<T>(key: string, read: () => Promise<T>): Promise<T | null>;
}

/** Where a country is asked that has no provider in `measuredNearby.ts`. */
export interface StationHistoryArea {
  readonly boxes: readonly RequestBox[];
  /** Lower case. */
  readonly countryCodes: ReadonlySet<string>;
  /** Used in place of the boxes when the place itself brings one of the codes. It can hold land of other countries. */
  readonly boxWithCode?: RequestBox;
}

/** One country: where it is asked, and its two steps. */
export interface StationHistoryCountry<P> {
  /** Gives the box and the country codes. */
  readonly provider: MeasuredProvider | StationHistoryArea;
  /** A part of the provider's area that has no section: its country code, lower case, and its box. */
  readonly except?: { readonly code: string; readonly box: RequestBox };
  /**
   * Hours ahead of UTC, for a source whose days are those of its own clock. "Yesterday" is then a day there: in the
   * morning in Japan it is still today in UTC. Default 0.
   */
  readonly utcOffsetHours?: number;
  /** The country's own test that needs no request, before the country lookup. False means no section. */
  isPossible?(context: StationHistoryContext): boolean;
  /** The `service` log field. */
  readonly service: string;
  /** The subject of the section's own log lines, e.g. `German station history section`. */
  readonly label: string;
  /** The lists and the stations in reach. Undefined means no section. A rejection ends the section. */
  prepare(context: StationHistoryContext): Promise<P | undefined>;
  /** The files and the text, `''` for none. */
  read(context: StationHistoryContext, prepared: P, elevationM: number): Promise<string>;
}

export interface StationHistoryPlace {
  latitude: number;
  longitude: number;
  /** The place's country code when the resolver already knows it, in any casing. Untrusted: a saved file can hold anything. */
  countryCode: unknown;
}

/** A section whose preparation is running. */
export interface StationHistoryHandle {
  /**
   * The section's text without a leading or trailing newline, or `''` for none. Never rejects. Only the
   * first call can give text; a later one, or one after `abandon`, gives `''`.
   *
   * @param elevationM The point's elevation in metres from the main answer. Anything that is not a finite
   *   number means no section.
   */
  finish(elevationM: unknown): Promise<string>;
  /** Stops the section: no further request, lookup or log line of its own. */
  abandon(): void;
}

function isInArea(area: MeasuredProvider | StationHistoryArea, { latitude, longitude, countryCode }: StationHistoryPlace): boolean {
  if (typeof area === 'string') return measuredProvidersAt(latitude, longitude).includes(area);
  const boxes = area.boxWithCode && isCodeOfArea(countryCode, area) ? [area.boxWithCode] : area.boxes;
  return boxes.some((box) => isInRequestBox(box, latitude, longitude));
}

/** The positive test (G99). Never throws (G261). */
function isCodeOfArea(code: unknown, area: MeasuredProvider | StationHistoryArea): boolean {
  if (typeof area === 'string') return isCodeOfProvider(code, area);
  return typeof code === 'string' && area.countryCodes.has(code.toLowerCase());
}

/** True only for a code that names another country: an empty one is no code. */
function isCodeOutsideArea(code: unknown, area: MeasuredProvider | StationHistoryArea): boolean {
  return typeof code === 'string' && code !== '' && !isCodeOfArea(code, area);
}

const NO_SECTION: StationHistoryHandle = { finish: () => Promise.resolve(''), abandon: () => undefined };

/** The stop flag and the clock of one section, and its own two log lines. */
class SectionWait {
  private stopped = false;
  /** The `performance.now()` instant at which the wait ends. Absent until `finish` arms the timer. */
  private endsAtMs: number | undefined;

  constructor(
    private readonly service: string,
    private readonly label: string
  ) {}

  stop(): void {
    this.stopped = true;
  }

  isStopped(): boolean {
    if (!this.stopped && this.endsAtMs !== undefined && performance.now() >= this.endsAtMs) this.markExpired();
    return this.stopped;
  }

  /** Warns for a failure that no service logged, never after a stop. */
  warnOmitted(error: unknown): void {
    if (this.isStopped() || wasLogged(error)) return;
    const { name, code } = describeErrorForLogging(error);
    logger.warn(`${this.label} omitted`, {
      service: this.service,
      reason: 'section',
      errorClass: name,
      ...(code !== undefined ? { code } : {})
    });
  }

  /** The work's text, or `''` when the wait ends first. The work must not reject. */
  async race(start: () => Promise<string>): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The end instant is set in the same run as the timer, so the clock and the timer start together.
    this.endsAtMs = performance.now() + STATION_HISTORY_WAIT_MS;
    // Ref'd on purpose (G114): it is the bound on this section, and it is cleared below.
    const expiry = new Promise<string>((resolve) => {
      timer = setTimeout(
        AsyncResource.bind(() => {
          this.markExpired();
          resolve('');
        }),
        STATION_HISTORY_WAIT_MS
      );
    });
    try {
      const text = await Promise.race([start(), expiry]);
      // One test for every way the race can end: the last parse and the render can pass the limit.
      return this.isStopped() ? '' : text;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Stops the section for an expiry and writes the one expiry line. A stopped section writes nothing. */
  private markExpired(): void {
    if (this.stopped) return;
    this.stopped = true;
    logger.info(`${this.label} omitted: wait expired`, { service: this.service });
  }
}

function contextOf(
  wait: SectionWait,
  place: StationHistoryPlace,
  range: { startDate: string; endDate: string },
  prefs: UnitPreferences,
  utcOffsetHours: number
): StationHistoryContext | undefined {
  const { startDate, endDate } = range;
  const nowMs = Date.now();
  const tableDates = stationHistoryTableDates(startDate, endDate, nowMs + utcOffsetHours * 3_600_000);
  const lastDate = tableDates.at(-1);
  if (lastDate === undefined) return undefined;

  const asked = new Map<string, Promise<unknown>>();
  const ask = async <T>(read: () => Promise<T>): Promise<T | null> => {
    if (wait.isStopped()) return null;
    try {
      return await read();
    } catch (error) {
      wait.warnOmitted(error);
      return null;
    }
  };
  return {
    latitude: place.latitude,
    longitude: place.longitude,
    startDate,
    lastDate,
    tableDates,
    requestedDays: expectedDates(startDate, endDate).length,
    nowMs,
    prefs,
    isStopped: () => wait.isStopped(),
    once: <T>(key: string, read: () => Promise<T>): Promise<T | null> => {
      const answer = asked.get(key) ?? ask(read);
      asked.set(key, answer);
      return answer as Promise<T | null>;
    }
  };
}

/**
 * Starts one country's section for a point and a range, and returns at once. Never throws.
 *
 * @param range First and last day, `YYYY-MM-DD`, both inclusive.
 * @param lookupCountry The country of the point. With a supplied code it answers without a request.
 */
export function startStationHistory<P>(
  country: StationHistoryCountry<P>,
  place: StationHistoryPlace,
  range: { startDate: string; endDate: string },
  lookupCountry: CountryLookup,
  prefs: UnitPreferences
): StationHistoryHandle {
  const { provider, except } = country;
  const isExcepted = (code: unknown): boolean =>
    except !== undefined && typeof code === 'string' && code.toLowerCase() === except.code;
  // 1. The gates. None may throw: the code is tested by type (G261), and the dates have a catch.
  if (!isInArea(provider, place)) return NO_SECTION;
  if (isCodeOutsideArea(place.countryCode, provider)) return NO_SECTION;
  if (except !== undefined && isInRequestBox(except.box, place.latitude, place.longitude)) return NO_SECTION;
  const wait = new SectionWait(country.service, country.label);
  let context: StationHistoryContext;
  try {
    const made = contextOf(wait, place, range, prefs, country.utcOffsetHours ?? 0);
    if (made === undefined || country.isPossible?.(made) === false) return NO_SECTION;
    context = made;
  } catch (error) {
    wait.warnOmitted(error);
    return NO_SECTION;
  }

  // 2-3. The rejection handler is attached here, so a caller that never finishes leaves none unhandled.
  const prepare = async (): Promise<P | undefined> => {
    const { countryCode } = await lookupCountry();
    if (wait.isStopped() || !isCodeOfArea(countryCode, provider) || isExcepted(countryCode)) return undefined;
    return await country.prepare(context);
  };
  const preparation = prepare().catch((error: unknown) => {
    wait.warnOmitted(error);
    return undefined;
  });

  const work = async (elevationM: number): Promise<string> => {
    try {
      const prepared = await preparation;
      return prepared === undefined || wait.isStopped() ? '' : await country.read(context, prepared, elevationM);
    } catch (error) {
      wait.warnOmitted(error);
      return '';
    }
  };

  let finished = false;
  return {
    async finish(elevationM: unknown): Promise<string> {
      // Read and set in one synchronous run (G20).
      if (finished || wait.isStopped()) return '';
      finished = true;
      if (typeof elevationM !== 'number' || !Number.isFinite(elevationM)) {
        wait.stop();
        return '';
      }
      return await wait.race(() => work(elevationM));
    },
    abandon(): void {
      wait.stop();
    }
  };
}

// ---------------------------------------------------------------------------
// The countries
// ---------------------------------------------------------------------------

/** What the Austrian section needs of its service. */
export type AustrianHistorySource = Pick<GeosphereDailyService, 'getStations' | 'getDays'>;

/** Austria: the national list, then one request for up to four stations and both products. */
export function austrianStationHistory(source: AustrianHistorySource): StationHistoryCountry<GeosphereDailyCandidate[]> {
  return {
    provider: 'geosphere',
    service: 'GeoSphere',
    label: 'Austrian station history section',
    async prepare({ latitude, longitude, startDate, lastDate, once }) {
      const list = await once('stations', () => source.getStations());
      if (list === null) return undefined;
      const candidates = listGeosphereCandidates(list.stations, latitude, longitude, startDate, lastDate);
      return candidates.length > 0 ? candidates : undefined;
    },
    async read(context, candidates, elevationM) {
      const asked = limitGeosphereCandidates(candidates, elevationM);
      if (asked.length === 0) return '';
      const ids = asked.map(({ station }) => station.stationId);
      const days = await context.once('days', () => source.getDays(ids, context.startDate, context.lastDate));
      return days === null || context.isStopped() ? '' : formatGeosphereHistory(asked, days, context, context.prefs);
    }
  };
}

/** What the German section needs of its service. */
export type GermanHistorySource = Pick<DwdDailyService, 'getStations' | 'getIndex' | 'getRecent' | 'getHistorical'>;

/**
 * Germany: the national list and, for an older range, the index of the historical files. Then the files of up to three
 * stations for each product, one request at a time. A station whose file fails uses up its try, unlike in Switzerland,
 * because some listed stations have no file. So a section sends 8 requests at most.
 */
export function germanStationHistory(source: GermanHistorySource): StationHistoryCountry<DwdDailyCandidate[]> {
  /** All files of a station that hold days of the range, or null when one of them could not be read. */
  const filesOf = async ({ once }: StationHistoryContext, { station, files }: DwdDailyCandidate): Promise<DwdStationFiles | null> => {
    const { stationId } = station;
    const read: DwdStationFiles = {};
    const { historical } = files;
    if (historical !== undefined) {
      const file = await once(`historical-${stationId}`, () => source.getHistorical(historical));
      if (file === null) return null;
      read.historical = file;
    }
    if (files.recent) {
      const file = await once(`recent-${stationId}`, () => source.getRecent(stationId));
      if (file === null) return null;
      read.recent = file;
    }
    return read;
  };

  return {
    provider: 'dwd',
    service: 'DWD',
    label: 'German station history section',
    async prepare({ latitude, longitude, startDate, lastDate, nowMs, once }) {
      const list = await once('stations', () => source.getStations());
      if (list === null) return undefined;
      const listed = listDwdStations(list.stations, latitude, longitude, startDate, lastDate, nowMs);
      if (listed.length === 0) return undefined;
      const index = needsDwdIndex(startDate, nowMs) ? await once('index', () => source.getIndex()) : undefined;
      if (index === null) return undefined;
      const candidates = withDwdFiles(listed, index, startDate, lastDate, nowMs);
      return candidates.length > 0 ? candidates : undefined;
    },
    async read(context, candidates, elevationM) {
      const asked = limitDwdCandidates(candidates, elevationM);
      const nearestWith = async (product: StationHistoryProductName): Promise<DwdProduct | undefined> => {
        for (const candidate of asked) {
          const files = await filesOf(context, candidate);
          const found = files === null ? undefined : dwdProduct(product, files, context, elevationM);
          if (found !== undefined) return found;
        }
        return undefined;
      };
      const temperature = await nearestWith('temperature');
      const precip = await nearestWith('precip');
      return formatDwdHistory(temperature, precip, context, context.prefs);
    }
  };
}

/** What the Belgian section needs of its service. */
export type BelgianHistorySource = Pick<RmiDailyService, 'getStations' | 'getDays'>;

/** Belgium: the national list, then one request for the values of the whole country. */
export function belgianStationHistory(source: BelgianHistorySource): StationHistoryCountry<RmiDailyCandidate[]> {
  return {
    provider: 'rmi',
    service: 'RMI',
    label: 'Belgian station history section',
    async prepare({ latitude, longitude, lastDate, once }) {
      if (lastDate < RMI_DAILY_FIRST_DATE) return undefined;
      const stations = await once('stations', () => source.getStations());
      if (stations === null) return undefined;
      const candidates = listRmiCandidates(stations, latitude, longitude);
      return candidates.length > 0 ? candidates : undefined;
    },
    async read(context, candidates, elevationM) {
      const near = limitRmiCandidates(candidates, elevationM);
      if (near.length === 0) return '';
      const days = await context.once('days', () => source.getDays(context.startDate, context.lastDate));
      return days === null || context.isStopped() ? '' : formatRmiHistory(near, days, context, context.prefs);
    }
  };
}

/** What the Czech section needs of its service. */
export type CzechHistorySource = Pick<
  ChmiDailyService,
  'getPlaces' | 'getTemperatureStations' | 'getPrecipitationStations' | 'getMonthFiles' | 'getHistory' | 'getMonth'
>;

/** The stations in reach, and which of them have files. */
interface CzechPreparation {
  candidates: ChmiDailyCandidate[];
  temperaturePage: ReadonlySet<string>;
  precipPage: ReadonlySet<string>;
}

/** One station's try for one product. */
interface CzechTry {
  product?: StationHistoryProduct;
  candidate: ChmiDailyCandidate;
  /** How many month files hold its days. */
  months: number;
  /** Its files did not fit into the limit, so it was not begun or not ended. */
  tooMany?: true;
}

/**
 * Czechia: three national lists, then the files of at most two stations for each product, one request at a time. A
 * section asks for 8 files at most, a failed one included. When the plan for one station with both products needs more,
 * no file is asked for. With more than three months, precipitation comes from the station of high and low, so that no
 * month is read twice. The lists and the page of the month files do not count.
 */
export function czechStationHistory(source: CzechHistorySource): StationHistoryCountry<CzechPreparation> {
  return {
    provider: 'chmi',
    service: 'CHMI',
    label: 'Czech station history section',
    async prepare({ latitude, longitude, startDate, lastDate, once }) {
      const places = await once('places', () => source.getPlaces());
      if (places === null) return undefined;
      const candidates = listChmiStations(places, latitude, longitude, startDate, lastDate);
      if (candidates.length === 0) return undefined;
      const temperaturePage = await once('temperature-page', () => source.getTemperatureStations());
      if (temperaturePage === null) return undefined;
      const precipPage = await once('precipitation-page', () => source.getPrecipitationStations());
      return precipPage === null ? undefined : { candidates, temperaturePage, precipPage };
    },
    async read(context, { candidates, temperaturePage, precipPage }, elevationM) {
      const temperatureTries = limitChmiCandidates(candidates, temperaturePage, elevationM);
      const precipTries = limitChmiCandidates(candidates, precipPage, elevationM);
      const first = temperatureTries.at(0) ?? precipTries.at(0);
      if (first === undefined) return '';
      const has = { temperature: temperatureTries.length > 0, precip: precipPage.has(first.station.stationId) };
      if (chmiFirstPlanSize(context, first.station, has) > CHMI_DAILY_MAX_FILES) return '';

      const asked = new Set<string>();
      const fits = (keys: readonly string[]): boolean => new Set([...asked, ...keys]).size <= CHMI_DAILY_MAX_FILES;
      const askFile = (key: string, read: () => Promise<ChmiDailyFile>): Promise<ChmiDailyFile | null> => {
        if (!context.isStopped()) asked.add(key);
        return context.once(key, read);
      };

      /** The stations with a file asked for precipitation. One can turn out not to fit after its CSV file was read. */
      const askedForPrecip = new Set<string>();
      const attempt = async (name: StationHistoryProductName, candidate: ChmiDailyCandidate): Promise<CzechTry> => {
        const { stationId, places } = candidate.station;
        const askStationFile = (key: string, read: () => Promise<ChmiDailyFile>): Promise<ChmiDailyFile | null> => {
          if (name === 'precip') askedForPrecip.add(stationId);
          return askFile(key, read);
        };
        const monthKey = (month: string): string => `month-${stationId}-${month}`;
        const elements = name === 'precip' ? (['SRA'] as const) : (['TMA', 'TMI'] as const);
        const needed = needsChmiCsv(context) ? elements.map((element) => ({ element, key: `csv-${stationId}-${element}` })) : [];
        let months = chmiMonths(context, places);
        if (!fits([...needed.map(({ key }) => key), ...months.map(monthKey)])) return { candidate, months: months.length, tooMany: true };

        const csv: ChmiDailyFile[] = [];
        for (const { element, key } of needed) {
          const file = await askStationFile(key, () => source.getHistory(stationId, element));
          if (file === null) return { candidate, months: months.length };
          csv.push(file);
        }
        if (csv.length > 0) {
          // Only the files say where they end. The earlier end of high and low counts.
          months = chmiMonths(context, places, Math.min(...csv.map((file) => file.lastDay ?? 0)));
          if (!fits(months.map(monthKey))) return { candidate, months: months.length, tooMany: true };
        }
        const page = needsChmiMonthPage(months, context.nowMs) ? await context.once('month-page', () => source.getMonthFiles()) : undefined;
        const files: ChmiDailyFile[] = [];
        for (const month of months) {
          const folder = chmiMonthFolder(stationId, month, context.nowMs, page);
          let file = await askStationFile(monthKey(month), () => source.getMonth(stationId, month, folder));
          // CHMI can move the file after the page was read (or the page was not readable), so a file that is not where
          // the page says is asked for once in the other folder, if that fits into the limit.
          const otherFolder = otherChmiMonthFolder(month, context.nowMs, folder);
          const otherKey = `${monthKey(month)}-other`;
          if (file !== null && Object.keys(file.series).length === 0 && otherFolder !== undefined && fits([otherKey])) {
            file = await askStationFile(otherKey, () => source.getMonth(stationId, month, otherFolder));
          }
          if (file === null) return { candidate, months: months.length };
          files.push(file);
        }
        const product = chmiProduct(name, { csv, months: files }, candidate.station, context, elevationM);
        return { candidate, months: months.length, ...(product ? { product } : {}) };
      };

      let temperature: CzechTry | undefined;
      for (const candidate of temperatureTries) {
        temperature = await attempt('temperature', candidate);
        if (temperature.product) break;
      }
      const found = temperature?.product ? temperature : undefined;
      // Asked for precipitation only when it has a file of it.
      const shared = found && precipPage.has(found.candidate.station.stationId) ? found.candidate : undefined;
      const hasOwn = found === undefined || found.months <= CHMI_DAILY_OWN_PRECIP_MONTHS;
      let precip: StationHistoryProduct | undefined;
      let wasTooMany = !hasOwn;
      for (const candidate of hasOwn ? precipTries : []) {
        const tried = await attempt('precip', candidate);
        wasTooMany ||= tried.tooMany === true;
        precip = tried.product;
        if (precip) break;
      }
      const mayAskShared = shared && (askedForPrecip.has(shared.station.stationId) || askedForPrecip.size < CHMI_DAILY_MAX_TRIES);
      if (precip === undefined && wasTooMany && mayAskShared) precip = (await attempt('precip', shared)).product;
      return formatChmiHistory(found?.product, precip, context, context.prefs);
    }
  };
}

/** What the Finnish section needs of its service. */
export type FinnishHistorySource = Pick<FmiDailyService, 'getStations' | 'getDays'>;

/**
 * Finland: one day of the whole country as the station list, then one request for up to four stations of each product.
 * The day is the last due one of the range, so the places are those of that time. The text takes the place from the values.
 * The newest day is read too when it is another one: FMI refuses a request that names a closed station.
 */
export function finnishStationHistory(source: FinnishHistorySource): StationHistoryCountry<FmiDailyCandidate[]> {
  return {
    provider: 'fmi',
    service: 'FMI',
    label: 'Finnish station history section',
    async prepare({ latitude, longitude, lastDate, nowMs, once }) {
      const national = await once('stations', () => source.getStations(fmiNationalDate(lastDate, nowMs)));
      if (national === null) return undefined;
      let candidates = listFmiCandidates(national.stations, latitude, longitude);
      if (candidates.length > 0 && fmiPresentDate(nowMs) !== fmiNationalDate(lastDate, nowMs)) {
        const present = await once('present', () => source.getStations(fmiPresentDate(nowMs)));
        candidates = present === null ? [] : keepPresentFmiStations(candidates, present.stations);
      }
      return candidates.length > 0 ? candidates : undefined;
    },
    async read(context, candidates, elevationM) {
      const tries = limitFmiCandidates(candidates, elevationM);
      const ids = [...new Set([...tries.temperature, ...tries.precip])];
      if (ids.length === 0) return '';
      const days = await context.once('days', () => source.getDays(ids, context.startDate, context.lastDate));
      return days === null || context.isStopped() ? '' : formatFmiHistory(tries, days, context, elevationM, context.prefs);
    }
  };
}

/** Most requests of one Danish or Greenlandic section, the station list included. */
const DMI_DAILY_MAX_REQUESTS = 15;
/** The hourly values and the daily ones. */
const DMI_REQUESTS_PER_ELEMENT = 2;

/** What the Danish and Greenlandic section needs of its service. */
export type DanishHistorySource = Pick<DmiDailyService, 'getStations' | 'getDays' | 'getHours'>;

/**
 * Denmark and Greenland: the stations of the range, then up to three stations for each product, one request at a time. DMI
 * does not mark its estimates, so each element takes two requests: the station's hourly values, then the daily ones that
 * they must confirm. The hours come first, because a station without them needs no second request. A failed request uses
 * up the station's try. A station whose lows contradict too many of its highs gives way to the next one. Usually 7
 * requests in all and never more than 15: those that precipitation can need are kept for it, and a station for high and
 * low is begun only when all four of its requests are left. The Faroe Islands have no section: see `src/utils/dmiDaily.ts`.
 */
export function danishStationHistory(source: DanishHistorySource): StationHistoryCountry<DmiDailyCandidate[]> {
  return {
    provider: 'dmi',
    except: { code: 'fo', box: FAROE_BOX },
    service: 'DMI',
    label: 'Danish station history section',
    async prepare({ latitude, longitude, startDate, lastDate, once }) {
      const stations = await once('stations', () => source.getStations(startDate, lastDate));
      if (stations === null) return undefined;
      const candidates = listDmiCandidates(stations, latitude, longitude);
      return candidates.length > 0 ? candidates : undefined;
    },
    async read(context, candidates, elevationM) {
      const { startDate, lastDate, once } = context;
      /** Requests of this section so far. The first was the station list. */
      let sent = 1;
      /** The confirmed values of one element, or undefined when a request failed or, for a product, too few days are left. */
      const confirmed = async (
        { station: { stationId, country } }: DmiDailyCandidate,
        element: DmiElement,
        product?: StationHistoryProductName
      ): Promise<Map<string, DmiDayValue> | undefined> => {
        const request = { stationId, country, element, startDate, endDate: lastDate };
        sent++;
        const hours = await once(`hours-${stationId}-${element}`, () => source.getHours(request));
        if (hours === null || (product && !hasDmiCoverage(product, hours, context))) return undefined;
        sent++;
        const days = await once(`days-${stationId}-${element}`, () => source.getDays(request));
        if (days === null) return undefined;
        const values = confirmedDmiDays(days, hours);
        return product && !hasDmiCoverage(product, values, context) ? undefined : values;
      };
      const forPrecip = limitDmiCandidates(candidates, 'precip', elevationM);
      const forTemperature = DMI_DAILY_MAX_REQUESTS - forPrecip.length * DMI_REQUESTS_PER_ELEMENT;
      let temperature: StationHistoryProduct | undefined;
      for (const candidate of limitDmiCandidates(candidates, 'temperature', elevationM)) {
        if (sent + 2 * DMI_REQUESTS_PER_ELEMENT > forTemperature) break;
        const high = await confirmed(candidate, 'high', 'temperature');
        if (high === undefined) continue;
        const low = await confirmed(candidate, 'low');
        const found = dmiProduct(candidate, { high, ...(low && { low }) }, context);
        if (!hasDmiProductCoverage('temperature', found, context)) continue;
        temperature = found;
        break;
      }
      let precip: StationHistoryProduct | undefined;
      for (const candidate of forPrecip) {
        const amounts = await confirmed(candidate, 'precip', 'precip');
        if (amounts === undefined) continue;
        precip = dmiProduct(candidate, { precip: amounts }, context);
        break;
      }
      // All candidates are within 25 km of one point, so they are of one country.
      return formatDmiHistory(candidates[0]!.station.country, temperature, precip, context, context.prefs);
    }
  };
}

/** What the Slovenian section needs of its service. */
export type SlovenianHistorySource = Pick<ArsoDailyService, 'getStations' | 'getDays'>;

/**
 * Slovenia: the stations of the range, then up to four stations for each product. The archive answers for two stations at
 * most, with all three values, so the next untried station of the product goes along. A section sends 5 requests at most.
 */
export function slovenianStationHistory(source: SlovenianHistorySource): StationHistoryCountry<ArsoDailyCandidate[]> {
  return {
    provider: 'arso',
    service: 'ARSO',
    label: 'Slovenian station history section',
    async prepare({ latitude, longitude, startDate, lastDate, once }) {
      const stations = await once('stations', () => source.getStations(startDate, lastDate));
      if (stations === null) return undefined;
      const candidates = listArsoCandidates(stations, latitude, longitude);
      return candidates.length > 0 ? candidates : undefined;
    },
    async read(context, candidates, elevationM) {
      /** The days of each station that was asked for. No days when its request failed or the answer lacks it. */
      const read = new Map<string, readonly StationHistoryDay[]>();
      const nearestWith = async (product: StationHistoryProductName): Promise<StationHistoryProduct | undefined> => {
        const tries = limitArsoCandidates(candidates, product, elevationM);
        for (const [index, candidate] of tries.entries()) {
          const { stationId } = candidate.station;
          if (!read.has(stationId)) {
            const ids = tries
              .slice(index)
              .map(({ station }) => station.stationId)
              .filter((id) => !read.has(id))
              .slice(0, ARSO_DAILY_STATIONS_ASKED);
            const answer = await context.once(`days-${ids.join('-')}`, () => source.getDays(ids, context.startDate, context.lastDate));
            for (const id of ids) read.set(id, answer?.get(id) ?? []);
          }
          const found = arsoProduct(product, candidate, read.get(stationId) ?? [], context);
          if (found !== undefined) return found;
        }
        return undefined;
      };
      const temperature = await nearestWith('temperature');
      const precip = await nearestWith('precip');
      return formatArsoHistory(temperature, precip, context, context.prefs);
    }
  };
}

/** What the Canadian section needs of its service. */
export type CanadianHistorySource = Pick<EcccDailyService, 'getStations' | 'getDays'>;

/**
 * Canada: the national list, then up to four stations for each product, one request for each station with all three
 * values. A station that high and low have read is not asked for again. So a section reads 9 times
 * at most (the seam can repeat a read once on a connection that the server had closed).
 */
export function canadianStationHistory(source: CanadianHistorySource): StationHistoryCountry<EcccDailyCandidate[]> {
  return {
    provider: ECCC_DAILY_AREA,
    service: 'EcccDaily',
    label: 'Canadian station history section',
    async prepare(context) {
      const stations = await context.once('stations', () => source.getStations());
      if (stations === null) return undefined;
      const candidates = listEcccCandidates(stations, context.latitude, context.longitude, context);
      return candidates.length > 0 ? candidates : undefined;
    },
    async read(context, candidates, elevationM) {
      const { startDate, lastDate: endDate } = context;
      const nearestWith = async (product: StationHistoryProductName): Promise<EcccProduct | undefined> => {
        for (const candidate of limitEcccCandidates(candidates, product, elevationM)) {
          const { stationId } = candidate.station;
          const days = await context.once(`days-${stationId}`, () => source.getDays({ stationId, startDate, endDate }));
          const found = days === null ? undefined : ecccProduct(product, candidate, days, context);
          if (found !== undefined) return found;
        }
        return undefined;
      };
      const temperature = await nearestWith('temperature');
      const precip = await nearestWith('precip');
      return formatEcccHistory(temperature, precip, context, context.prefs);
    }
  };
}

/** What the Estonian section needs of its service. */
export type EstonianHistorySource = Pick<EstonianDailyService, 'getStations' | 'getDays'>;

/**
 * Estonia: the station list, then one request for each product and station, up to three stations for each product. So a
 * section reads 7 times at most (the seam can repeat a read once on a connection that the server had closed). A range that starts before May 2009 has none: precipitation covered other hours then.
 */
export function estonianStationHistory(source: EstonianHistorySource): StationHistoryCountry<EstonianDailyCandidate[]> {
  return {
    provider: ESTONIAN_AREA,
    service: 'Keskkonnaagentuur',
    label: 'Estonian station history section',
    async prepare({ latitude, longitude, startDate, lastDate, once }) {
      if (startDate < ESTONIAN_DAILY_FIRST_DATE) return undefined;
      const stations = await once('stations', () => source.getStations());
      if (stations === null) return undefined;
      const candidates = listEstonianCandidates(stations, latitude, longitude, startDate, lastDate);
      return candidates.length > 0 ? candidates : undefined;
    },
    async read(context, candidates, elevationM) {
      const near = limitEstonianCandidates(candidates, elevationM);
      const nearestWith = async (product: StationHistoryProductName): Promise<StationHistoryProduct | undefined> => {
        for (const candidate of near) {
          const { stationId } = candidate.station;
          const request = { stationId, product, startDate: context.startDate, endDate: context.lastDate };
          const days = await context.once(`${product}-${stationId}`, () => source.getDays(request));
          const found = days === null ? undefined : estonianProduct(product, candidate, days, context);
          if (found !== undefined) return found;
        }
        return undefined;
      };
      const temperature = await nearestWith('temperature');
      const precip = await nearestWith('precip');
      return formatEstonianHistory(temperature, precip, context, context.prefs);
    }
  };
}

/** What the Japanese section needs of its service. */
export type JapaneseHistorySource = Pick<JmaDailyService, 'getMonth'>;

/**
 * Japan: no list to ask for, it is in the code. Then the month pages of up to two stations for each product, one page
 * after the other; a page has all three values, so a station that high and low have read is not asked for again. A
 * section asks for 6 pages at most, and a station is begun only when all its months fit. A range over more than three
 * calendar months up to yesterday has none.
 */
export function japaneseStationHistory(source: JapaneseHistorySource): StationHistoryCountry<JmaDailyCandidate[]> {
  const candidatesOf = ({ latitude, longitude, startDate, lastDate }: StationHistoryContext): JmaDailyCandidate[] =>
    listJmaCandidates(latitude, longitude, startDate, lastDate);
  return {
    provider: JAPAN_AREA,
    utcOffsetHours: JAPAN_UTC_OFFSET_HOURS,
    service: 'JmaDaily',
    label: 'Japanese station history section',
    isPossible: (context) => candidatesOf(context).length > 0,
    prepare: (context) => Promise.resolve(candidatesOf(context)),
    async read(context, candidates, elevationM) {
      const months = jmaMonths(context.startDate, context.lastDate);
      /** The days of each station that was begun, or null when one of its pages failed. */
      const read = new Map<string, readonly JmaDay[] | null>();
      const daysOf = async ({ station: { stationId, area } }: JmaDailyCandidate): Promise<readonly JmaDay[] | null> => {
        const days: JmaDay[] = [];
        for (const month of months) {
          const page = await context.once(`${stationId}-${month}`, () => source.getMonth({ stationId, area, month }));
          if (page === null) return null;
          days.push(...page);
        }
        return days;
      };
      const nearestWith = async (product: StationHistoryProductName): Promise<JmaProduct | undefined> => {
        for (const candidate of limitJmaCandidates(candidates, product, elevationM)) {
          const { stationId } = candidate.station;
          if (!read.has(stationId)) {
            if ((read.size + 1) * months.length > JMA_DAILY_MAX_PAGES) continue;
            read.set(stationId, await daysOf(candidate));
          }
          const found = jmaProduct(product, candidate, read.get(stationId) ?? [], context);
          if (found !== undefined) return found;
        }
        return undefined;
      };
      const temperature = await nearestWith('temperature');
      const precip = await nearestWith('precip');
      return formatJmaHistory(temperature, precip, context, context.prefs);
    }
  };
}
