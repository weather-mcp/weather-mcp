/**
 * The `## MET Malaysia district forecast` section of `get_forecast`: routing, the one national
 * forecast request, the one lazy geometry load and the bounded wait.
 *
 * **Garnish, and its failure posture lives here and nowhere else.** `buildMalaysiaForecastSection`
 * never rejects and returns `''` for no section. Its absence asserts nothing, so no schema,
 * description or doc may say the tool "checks" MET Malaysia. No retry.
 *
 * **Routing, in this order** (each step ends with `''` when it fails):
 * 1. `isInMalaysiaBox`: a request filter only, never rendered (G53). Outside it: the geometry is
 *    not loaded, and there is no timer, request, country lookup or log.
 * 2. Load and decode the geometry, then `pickMalaysiaDistrict`. No district: `''`, with the same
 *    silence.
 * 3. A supplied country code that is not `my`, in any casing: `''`, with no request. An empty or
 *    missing code goes on.
 * 4. `getDistrictForecasts`. A synchronous throw is caught like a rejection.
 * 5. `selectMalaysiaDays` against `Date.now()` read after the answer (a cached row carries no
 *    clock). Nothing to show: `''` and no country lookup.
 * 6. The country is `my`: a positive test, never `!== 'th'`. Steps 1 and 2 passed first, so a
 *    supplied code always carries the geography (G99). The resolver logs a failed lookup itself.
 * 7. `formatMalaysiaSection` with the file's own names.
 *
 * **The geometry load** is this module's one `import()` of the data file. The in-flight promise is
 * set synchronously (G17, G20). A failed or empty load is a fault, not "no district": it is not
 * memoised, it warns once and the section is `''`, and the next call tries again (G24).
 *
 * **The wait.** Steps 4-7 race one ref'd timer of `MALAYSIA_SECTION_WAIT_MS` armed after steps 1-2
 * (G114), cleared in a `finally`, its callback bound to the scheduling context (G201). On expiry:
 * one `info` and `''`. The work is not cancelled (a late answer is cached for the next call); its
 * rejection handler is attached before the race and its omission log is skipped once the wait has
 * expired, so a call writes one section line at most.
 *
 * **Logs.** The service logs and marks each request failure (`loggedFailure.ts`); this module
 * warns only for a failure nobody logged, with class and code only. No coordinate, district or
 * URL in any log line.
 */

import { AsyncResource } from 'node:async_hooks';
import type { UnitPreferences } from '../config/units.js';
import type { MetMalaysiaService } from '../services/metMalaysia.js';
import type { NominatimService } from '../services/nominatim.js';
import {
  MALAYSIA_SECTION_WAIT_MS,
  decodeMalaysiaDistricts,
  formatMalaysiaSection,
  isInMalaysiaBox,
  pickMalaysiaDistrict,
  selectMalaysiaDays,
  type DecodedMalaysiaDistrict
} from '../utils/malaysiaForecast.js';
import { resolveCountryCode } from '../utils/locationResolver.js';
import { logger, describeErrorForLogging } from '../utils/logger.js';
import { wasLogged } from '../utils/loggedFailure.js';

/** What `get_forecast` hands the section: the forecast reader and the country lookup. */
export interface MalaysiaForecastDeps {
  service: Pick<MetMalaysiaService, 'getDistrictForecasts'>;
  nominatimService: NominatimService;
}

/** The decoded geometry and the file's separate-district table, loaded together. */
interface MalaysiaGeometry {
  districts: readonly DecodedMalaysiaDistrict[];
  separate: Readonly<Record<string, ReadonlyArray<{ id: string; name: string }>>>;
}

/** Fixed fault text. It names no path and no module. */
class MalaysiaGeometryUnavailableError extends Error {
  constructor() {
    super('Malaysian district geometry is unavailable');
    this.name = 'MalaysiaGeometryUnavailableError';
  }
}

/** The in-flight or finished load. Cleared on failure so the next call retries (G24). */
let geometryLoad: Promise<MalaysiaGeometry> | undefined;

function loadGeometry(): Promise<MalaysiaGeometry> {
  // Assigned synchronously, before any await (G17, G20).
  if (geometryLoad === undefined) {
    const load: Promise<MalaysiaGeometry> = import('../data/malaysiaDistricts.js').then(
      (loaded) => {
        const records: unknown = loaded.MALAYSIA_DISTRICTS;
        if (!Array.isArray(records) || records.length === 0) {
          throw new MalaysiaGeometryUnavailableError();
        }
        return {
          districts: decodeMalaysiaDistricts(loaded.MALAYSIA_DISTRICTS),
          separate: loaded.MALAYSIA_SEPARATE_DISTRICTS
        };
      }
    );
    geometryLoad = load;
    // Only this load's own failure clears the slot.
    load.catch(() => {
      if (geometryLoad === load) geometryLoad = undefined;
    });
  }
  return geometryLoad;
}

/** Shared between the race and the work: once true, the work writes no omission log. */
interface WaitState {
  expired: boolean;
}

function warnOmitted(error: unknown): void {
  const described = describeErrorForLogging(error);
  logger.warn('Malaysian forecast section omitted', {
    service: 'MetMalaysia',
    reason: 'section',
    errorClass: described.name,
    ...(described.code !== undefined ? { code: described.code } : {})
  });
}

async function malaysiaWork(
  deps: MalaysiaForecastDeps,
  geometry: MalaysiaGeometry,
  district: { id: string; name: string },
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  days: number,
  prefs: UnitPreferences
): Promise<string> {
  // 4. The async frame turns a synchronous throw into a rejection.
  const rows = await deps.service.getDistrictForecasts();

  // 5. Selection against the clock as it is now, after the answer. None: no country lookup.
  const shown = selectMalaysiaDays(rows, district.id, days, Date.now());
  if (shown.length === 0) return '';

  // 6. Country is `my`, a positive test. The resolver warns on a failed lookup itself.
  const { countryCode } = await resolveCountryCode(
    resolvedCountryCode,
    latitude,
    longitude,
    deps.nominatimService
  );
  if (countryCode?.toLowerCase() !== 'my') return '';

  // 7. Render, with the names from the geometry file.
  const separateNames = (geometry.separate[district.id] ?? []).map((entry) => entry.name);
  return formatMalaysiaSection(district.name, separateNames, shown, prefs);
}

/**
 * The Malaysian district forecast section for a point, without a leading or trailing newline, or
 * `''` when there is none, anything fails or the wait expires. Never rejects.
 *
 * @param resolvedCountryCode The place's country code when the resolver already knows it (saved
 *   or geocoded location), in any casing.
 */
export async function buildMalaysiaForecastSection(
  deps: MalaysiaForecastDeps,
  latitude: number,
  longitude: number,
  resolvedCountryCode: string | undefined,
  days: number,
  prefs: UnitPreferences
): Promise<string> {
  // 1. Box pre-gate: routing only, never a rendered claim (G53). Before the load and the timer.
  if (!isInMalaysiaBox(latitude, longitude)) return '';

  // 2. Geometry and district. A failed load is a fault: one warn, no section.
  let geometry: MalaysiaGeometry;
  try {
    geometry = await loadGeometry();
  } catch (error: unknown) {
    warnOmitted(error);
    return '';
  }
  const district = pickMalaysiaDistrict(latitude, longitude, geometry.districts);
  if (district === undefined) return '';

  // 3. A known country that is not Malaysia sends nothing. An empty code is no code, and so is
  // anything that is not a string: this step is outside the catch below, so it must not throw.
  if (typeof resolvedCountryCode === 'string' && resolvedCountryCode !== '' && resolvedCountryCode.toLowerCase() !== 'my') {
    return '';
  }

  const state: WaitState = { expired: false };
  const EXPIRED = Symbol('expired');
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Ref'd on purpose (G114): it is the bound on this section, and it is cleared below.
  const expiry = new Promise<typeof EXPIRED>((resolve) => {
    timer = setTimeout(AsyncResource.bind(() => resolve(EXPIRED)), MALAYSIA_SECTION_WAIT_MS);
  });

  // The rejection handler is attached before the race, so a late failure is never unhandled.
  const work = malaysiaWork(deps, geometry, district, latitude, longitude, resolvedCountryCode, days, prefs).catch(
    (error: unknown) => {
      if (!state.expired && !wasLogged(error)) warnOmitted(error);
      return '';
    }
  );

  try {
    const result = await Promise.race([work, expiry]);
    if (result === EXPIRED) {
      state.expired = true;
      logger.info('Malaysian forecast section omitted: wait expired', { service: 'MetMalaysia' });
      return '';
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}
