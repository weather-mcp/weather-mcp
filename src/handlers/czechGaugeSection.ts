/**
 * The `## Measured River Gauges (Czechia)` section of `get_river_conditions`: routing, the requests and the bounded
 * wait, then the text.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** No function here rejects or throws; no section is
 * `''`. Its absence asserts nothing, so no schema, description or doc may say the tool "checks" Czech gauges. No retry.
 *
 * **Two steps, because the model answer can come later (G385).** `fetchCzechGaugeSection` runs beside the model request
 * and gives the station list and the files that were read, with no age in them. `czechGaugeSectionText` chooses again and
 * renders against the one clock that the handler reads after its last wait.
 *
 * **Routing, in this order** (Pattern 8; each step ends with no section when it fails):
 * 1. `isInChmiRiverBox`: a request filter only, never rendered (G53). Outside it: no timer, no request, no country
 *    lookup, no log.
 * 2. A known country that is not Czechia: the same.
 * 3. The national station list. It tells CHMI nothing about the place, so it comes before the country: with no station
 *    in reach there is no lookup.
 * 4. The country, a positive test: a failed lookup, no country or another one is no section (G99). It comes before the
 *    files, because a station number tells CHMI the area. The handler can hand in one lookup that the German section
 *    shares, so that one failure is one request and one warning, the resolver's own (G401).
 * 5. The files of the nearest station on each of the nearest rivers, all at the same time; then once more, only as many
 *    as had nothing to show. A file that failed, or has not come after `CHMI_RIVER_FIRST_ROUND_MS`, counts as one with
 *    nothing to show. When nothing at all has come or failed by then, the service is slow and not one file, so
 *    these files are waited for first, and the second round starts only in the time that is left. Never a third round.
 *
 * **The wait.** Steps 3 to 5 run under `runBoundedSection` with `CHMI_RIVER_SECTION_WAIT_MS`. After the limit no step
 * and no request begins and nothing is shown, also when the last file or the search in it ended just past it (G293).
 * The files end `CHMI_RIVER_FILES_RESERVE_MS` before that limit, and the section is made from the ones in hand. While
 * none of them has a reading, every file asked for is waited for, up to the limit. These two earlier ends work by timer
 * only and stop no step: only the limit does. No request is cancelled, so a late file still fills the cache.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`); this module warns only for a failure
 * nobody logged, with class and code only. No coordinate, station or river in any log line.
 */

import type { UnitPreferences } from '../config/units.js';
import type { ChmiRiversService } from '../services/chmiRivers.js';
import type { NominatimService } from '../services/nominatim.js';
import { runBoundedSection, SectionWaitExpiredError, withinSectionWait, type WaitState } from '../utils/boundedSection.js';
import {
  CHMI_RIVERS_SHOWN,
  CHMI_RIVERS_SHOWN_FULL,
  CHMI_RIVER_FILES_RESERVE_MS,
  CHMI_RIVER_FIRST_ROUND_MS,
  CHMI_RIVER_SECTION_WAIT_MS,
  formatChmiRiverSection,
  hasChmiReading,
  isInChmiRiverBox,
  nextStations,
  selectChmiGauges,
  type ChmiRiverFile,
  type ChmiRiverStation
} from '../utils/chmiRivers.js';
import { isKnownOtherCountry, resolveCountryCode, type CountryLookup } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

const CZECHIA = 'cz';

/** What the requests gave, before any clock is applied. */
export interface CzechGaugeParts {
  stations: ChmiRiverStation[];
  /** By station number, only those that were read. */
  files: ReadonlyMap<string, ChmiRiverFile>;
}

function riversShown(detail: string): number {
  return detail === 'full' ? CHMI_RIVERS_SHOWN_FULL : CHMI_RIVERS_SHOWN;
}

function warnOmitted(error: unknown): void {
  if (wasLogged(error)) return;
  const described = describeErrorForLogging(error);
  logger.warn('Czech river gauge section omitted', {
    service: 'ChmiRivers',
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {})
  });
}

/** Waits for `round` for at most `limitMs`: true when it ended, false when the wait did. The round goes on. */
async function endedWithin(limitMs: number, round: Promise<void>): Promise<boolean> {
  try {
    await withinSectionWait(Math.max(0, limitMs), () => round);
    return true;
  } catch (error) {
    if (error instanceof SectionWaitExpiredError) return false;
    throw error;
  }
}

async function czechGaugeWork(
  service: ChmiRiversService,
  latitude: number,
  longitude: number,
  max: number,
  lookupCountry: CountryLookup,
  state: WaitState
): Promise<CzechGaugeParts | null> {
  const filesEndAtMs = performance.now() + CHMI_RIVER_SECTION_WAIT_MS - CHMI_RIVER_FILES_RESERVE_MS;
  const leftMs = (): number => filesEndAtMs - performance.now();
  // 3. The list, then at least one station in reach.
  const stations = await service.getStations();
  const firstRound = nextStations(stations, latitude, longitude, max, new Set());
  if (firstRound.length === 0 || state.isOver()) return null;

  // 4. The country, a positive test. A known code short-circuits the lookup.
  const { countryCode } = await lookupCountry();
  if (countryCode?.toLowerCase() !== CZECHIA || state.isOver()) return null;

  // 5. The files, at most two rounds.
  const files = new Map<string, ChmiRiverFile>();
  let failure: unknown;
  const readFiles = async (round: readonly ChmiRiverStation[]): Promise<void> => {
    await Promise.all(
      round.map(async ({ id }) => {
        // Also after the synchronous search that chose this round.
        if (state.isOver()) return;
        try {
          files.set(id, await service.getReadings(id));
        } catch (error) {
          failure ??= error;
        }
      })
    );
  };
  const first = readFiles(firstRound);
  let second: Promise<void> | undefined;
  const cut = !(await endedWithin(Math.min(CHMI_RIVER_FIRST_ROUND_MS, leftMs()), first));
  if (state.isOver()) return null;
  // Waits to the end of the files. When the first wait used that time up, not for one tick more.
  const waitOn = async (round: Promise<void>): Promise<void> => {
    if (!cut || leftMs() > 0) await endedWithin(leftMs(), round);
  };
  const slow = files.size === 0 && failure === undefined;
  if (slow) {
    // Nothing came and nothing failed: the service is slow, so no more requests while these are on their way.
    await waitOn(first);
  }
  if (!slow || leftMs() > 0) {
    const nowMs = Date.now();
    const asked = new Set(firstRound.map(({ id }) => id));
    const empty = new Set(
      [...asked].filter((id) => {
        const file = files.get(id);
        return file === undefined || !hasChmiReading(file, nowMs);
      })
    );
    if (empty.size > 0) {
      second = readFiles(nextStations(stations, latitude, longitude, max, empty).filter(({ id }) => !asked.has(id)));
      await waitOn(second);
    }
  }
  // Still nothing to show: a file on its way can bring it, and the section's own limit ends this wait.
  const readAtMs = Date.now();
  if (![...files.values()].some((file) => hasChmiReading(file, readAtMs))) await Promise.all([first, second]);
  if (state.isOver()) return null;
  if (files.size === 0) throw failure;
  // A copy: a file still on its way must not change what is rendered.
  return { stations, files: new Map(files) };
}

/**
 * The stations and files for a point, or `null` when there is no section, anything fails or the wait expires. Never
 * rejects.
 *
 * @param resolvedCountryCode The place's country code when the caller already knows it, in any casing.
 * @param lookupCountry The handler's one lookup for this answer. Without it the section asks for itself.
 */
export async function fetchCzechGaugeSection(
  service: ChmiRiversService,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  detail: string,
  lookupCountry?: CountryLookup
): Promise<CzechGaugeParts | null> {
  // 1. Box pre-gate: routing only, never a rendered claim (G53). Before the timer.
  if (!isInChmiRiverBox(latitude, longitude)) return null;
  // 2. A known country that is not Czechia sends nothing.
  if (isKnownOtherCountry(resolvedCountryCode, CZECHIA)) return null;
  // A saved file can hold an empty code or no text: both are no code.
  const known = typeof resolvedCountryCode === 'string' && resolvedCountryCode !== '' ? resolvedCountryCode : undefined;
  const lookup = lookupCountry ?? (() => resolveCountryCode(known, latitude, longitude, nominatimService));

  let parts: CzechGaugeParts | null = null;
  // The helper races texts, so parts in hand are a word that is never shown.
  const outcome = await runBoundedSection(
    CHMI_RIVER_SECTION_WAIT_MS,
    async (state) => {
      parts = await czechGaugeWork(service, latitude, longitude, riversShown(detail), lookup, state);
      return parts === null ? '' : 'in hand';
    },
    warnOmitted,
    () => logger.info('Czech river gauge section omitted: wait expired', { service: 'ChmiRivers' })
  );
  return outcome === '' ? null : parts;
}

/**
 * The section's text, without a leading or trailing newline, or `''` for none. Never throws and asks for nothing.
 *
 * @param nowMs The clock after the handler's last wait.
 */
export function czechGaugeSectionText(
  parts: CzechGaugeParts | null,
  latitude: number,
  longitude: number,
  prefs: UnitPreferences,
  detail: string,
  nowMs: number
): string {
  if (parts === null) return '';
  try {
    const gauges = selectChmiGauges(parts.stations, parts.files, latitude, longitude, riversShown(detail), nowMs);
    return formatChmiRiverSection(gauges, prefs, detail);
  } catch (error) {
    warnOmitted(error);
    return '';
  }
}

/** Both steps in a row, for a caller that waits for nothing else. Never rejects; `''` for no section. */
export async function buildCzechGaugeSection(
  service: ChmiRiversService,
  nominatimService: NominatimService | undefined,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  prefs: UnitPreferences,
  detail: string
): Promise<string> {
  const parts = await fetchCzechGaugeSection(service, nominatimService, latitude, longitude, resolvedCountryCode, detail);
  return czechGaugeSectionText(parts, latitude, longitude, prefs, detail, Date.now());
}
