import { CacheConfig } from '../config/cache.js';
import { TOOL_NAMES } from '../config/tools.js';
import { AvalancheForecastService } from '../services/avalancheForecast.js';
import { EcccSwobService } from '../services/ecccSwob.js';
import { LandslideWarningsService } from '../services/landslideWarnings.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../services/nationalCap.js';
import { NeaSingaporeService } from '../services/neaSingapore.js';
import { OpenMeteoService } from '../services/openmeteo.js';
import { PegelonlineService } from '../services/pegelonline.js';
import { isInCanadaGaugeBox } from '../utils/geography.js';
import { isInPegelDomain } from '../utils/pegelGauges.js';
import { STATUS_NOT_CHECKED, STATUS_PROBED_HOSTS, STATUS_PROBED_SOURCES } from '../utils/serviceStatusCoverage.js';
import { isInSingaporeBox } from '../utils/singaporeReadings.js';
import { SOURCE_PRODUCT_IDS } from './schema.js';
import type { AdapterFamily, AdapterId, AdapterReference, PredicateId, ProbeId, ProducerId, RegistryContext } from './schema.js';

/**
 * What each ID in a definition points to. Importing a service class opens no connection, and
 * nothing here constructs one.
 */

export const PRODUCERS: Readonly<Record<ProducerId, string>> = {
  eccc: 'Environment and Climate Change Canada',
  'nea-singapore': 'National Environment Agency, Singapore',
  'wsv-germany': 'German Federal Waterways and Shipping Administration (WSV)',
  'open-meteo': 'Open-Meteo',
  'smn-argentina': 'Servicio Meteorológico Nacional, Argentina',
  'tci-emergency-alerts': 'TCI Emergency Alerts, Turks and Caicos Islands',
  'data-gov-sg': 'data.gov.sg',
  'cap-sources-bucket': 'The cap-sources storage bucket, which many alert publishers share',
  nve: 'Norwegian Water Resources and Energy Directorate (NVE)',
};

/** `method` is a public key of the class, so a renamed method fails the build. */
function adapter<S extends object>(
  file: string,
  service: { readonly name: string; readonly prototype: S },
  method: NoInfer<keyof S & string>,
  family?: AdapterFamily
): AdapterReference {
  const reference = { file, service: service.name, method, methodExists: typeof service.prototype[method] === 'function' };
  return family === undefined ? reference : { ...reference, family };
}

export const ADAPTERS: Readonly<Record<AdapterId, AdapterReference>> = {
  'eccc-swob': adapter('ecccSwob.ts', EcccSwobService, 'getReadingsNear', 'garnish-json'),
  'nea-wbgt': adapter('neaSingapore.ts', NeaSingaporeService, 'getWbgt'),
  'nea-rainfall': adapter('neaSingapore.ts', NeaSingaporeService, 'getRainfall'),
  'nea-temperature': adapter('neaSingapore.ts', NeaSingaporeService, 'getTemperature'),
  'nea-humidity': adapter('neaSingapore.ts', NeaSingaporeService, 'getHumidity'),
  pegelonline: adapter('pegelonline.ts', PegelonlineService, 'getStationsNear', 'garnish-json'),
  'open-meteo-forecast': adapter('openmeteo.ts', OpenMeteoService, 'getForecast'),
  'national-cap': adapter('nationalCap.ts', NationalCapService, 'getWarnings', 'national-cap'),
  'nve-avalanche': adapter('avalancheForecast.ts', AvalancheForecastService, 'getForecastAt'),
  'nve-landslide': adapter('landslideWarnings.ts', LandslideWarningsService, 'getWarnings'),
};

/** Request filters. Each box holds places outside the country, so none may back a coverage claim. */
export const PREDICATES: Readonly<Record<PredicateId, (latitude: number, longitude: number) => boolean>> = {
  'canada-gauge-box': isInCanadaGaugeBox,
  'singapore-box': isInSingaporeBox,
  'pegel-domain': isInPegelDomain,
};

/** What each probe asks. The code is in `scripts/sources/probe/probes.ts`, and the server never runs it. */
export const PROBES: Readonly<Record<ProbeId, string>> = {
  'eccc-swob-station': 'Asks for the hourly rows near one ECCC station.',
  'nea-station-file': "Asks for one of NEA's national station files.",
  'pegelonline-gauge': 'Asks for the gauges near one point on a federal waterway.',
  'open-meteo-forecast': 'Asks for a one-day forecast at one point.',
  'national-cap-index': 'Asks for the index of one national warning feed.',
  'nve-avalanche-regions': "Asks for NVE's list of avalanche regions, and for no forecast.",
  'nve-landslide-feed': "Asks for NVE's list of landslide warnings, and opens none of them.",
};

/**
 * The hosts that the status lists name for each service file.
 *
 * A probed file gets every probed host, because that list does not say which file uses which
 * host. So for a probed file this is wider than the truth.
 */
function statusHostsByFile(): Readonly<Record<string, readonly string[]>> {
  const hosts = new Map<string, Set<string>>();
  const add = (file: string, names: readonly string[]): void => {
    hosts.set(file, new Set([...(hosts.get(file) ?? []), ...names]));
  };
  for (const entry of STATUS_NOT_CHECKED) {
    entry.sources.forEach(file => add(file, entry.hosts));
  }
  STATUS_PROBED_SOURCES.forEach(file => add(file, STATUS_PROBED_HOSTS));
  return Object.fromEntries([...hosts].map(([file, names]) => [file, [...names]]));
}

export const REGISTRY_CONTEXT: RegistryContext = {
  productIds: SOURCE_PRODUCT_IDS,
  producers: PRODUCERS,
  adapters: ADAPTERS,
  predicates: PREDICATES,
  probes: PROBES,
  feeds: NATIONAL_CAP_FEEDS,
  tools: TOOL_NAMES,
  ttlNames: Object.keys(CacheConfig.ttl),
  hostsByFile: statusHostsByFile(),
};
