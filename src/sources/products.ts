import { CacheConfig } from '../config/cache.js';
import { AVALANCHE_REGIONS_MAX_RESPONSE_BYTES } from '../services/avalancheForecast.js';
import { LANDSLIDE_DOCUMENT_MAX_RESPONSE_BYTES } from '../services/landslideWarnings.js';
import { SWOB_REQUEST_TIMEOUT_MS } from '../services/ecccSwob.js';
import { NATIONAL_CAP_FEEDS, indexItemLimit } from '../services/nationalCap.js';
import { NEA_REQUEST_TIMEOUT_MS } from '../services/neaSingapore.js';
import { OPENMETEO_MAX_RESPONSE_BYTES } from '../services/openmeteo.js';
import { PEGEL_REQUEST_TIMEOUT_MS } from '../services/pegelonline.js';
import { AVALANCHE_ATTRIBUTION } from '../utils/avalancheForecast.js';
import { LANDSLIDE_ATTRIBUTION, LANDSLIDE_MAX_ITEMS } from '../utils/landslideWarnings.js';
import { MAX_DOCUMENT_BYTES } from '../utils/capParse.js';
import {
  PEGEL_MAX_AGE_MS,
  PEGEL_MAX_RESPONSE_BYTES,
  PEGEL_RADIUS_KM,
  PEGEL_STALE_MS,
} from '../utils/pegelGauges.js';
import { NEA_LICENCE_URL, NEA_MAX_AGE_MS, NEA_MAX_RESPONSE_BYTES, NEA_RADIUS_KM } from '../utils/singaporeReadings.js';
import {
  SWOB_LICENCE_URL,
  SWOB_MAX_AGE_MS,
  SWOB_MAX_RESPONSE_BYTES,
  SWOB_RADIUS_KM,
} from '../utils/swobReadings.js';
import { FEED_ADAPTER_ID, SOURCE_SCHEMA_VERSION } from './schema.js';
import type {
  AdapterId,
  CountryCode,
  ProducerId,
  SourceProduct,
  SourceProductId,
  SourceRegistry,
  UnmappedService,
} from './schema.js';

/**
 * The reviewed definitions. A bound or a feed fact is read from the module that uses it.
 * `rights.attribution` is the credit that the answer prints, and a test compares the two.
 */

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

const ECCC_SWOB: SourceProduct = {
  id: 'eccc-swob',
  aliases: [],
  title: 'ECCC hourly surface observations (SWOB)',
  producerId: 'eccc',
  lineage: [],
  channel: { distributorId: 'eccc', hosts: ['api.weather.gc.ca'], adapter: 'eccc-swob' },
  capability: 'observations',
  kind: 'observed',
  tool: 'get_current_conditions',
  role: 'supplement',
  onFailure: 'silent-omit',
  coverage: {
    area: ['CA'],
    predicate: 'canada-gauge-box',
    radiusKm: SWOB_RADIUS_KM,
    limit:
      `Only within ${SWOB_RADIUS_KM} km of one of ECCC's own hourly stations whose newest report is at most ` +
      `${SWOB_MAX_AGE_MS / MINUTE_MS} minutes old and has a quality-passed temperature.`,
  },
  units: ['°C', '%', 'km/h', '°', 'mm'],
  cadence: 'Hourly',
  freshness: { maxAgeMs: SWOB_MAX_AGE_MS, staleAfterMs: null },
  budget: {
    requestsPerAnswer: 1,
    timeoutMs: SWOB_REQUEST_TIMEOUT_MS,
    maxResponseBytes: SWOB_MAX_RESPONSE_BYTES,
    cacheTtl: 'swobReadings',
  },
  access: 'keyless',
  rights: {
    basis: 'licence',
    evidenceUrl: SWOB_LICENCE_URL,
    attribution:
      'Data Source: Environment and Climate Change Canada. Contains information licenced under the Data Server ' +
      `End-use Licence of Environment and Climate Change Canada. Licence: ${SWOB_LICENCE_URL}`,
    reviewedOn: '2026-12-14',
  },
  probe: { id: 'eccc-swob-station' },
  approval: {
    state: 'approved',
    reviewedOn: '2026-12-14',
    evidence: ['src/utils/swobReadings.ts', 'tests/unit/swob-readings.test.ts', SWOB_LICENCE_URL],
    note: null,
  },
};

/** The four NEA products share a host, a file and every bound, and differ in what they measure. */
function neaReading(product: {
  id: SourceProductId;
  title: string;
  adapter: AdapterId;
  /** The quantity, as the coverage limit names it. */
  quantity: string;
  /** The dataset, as the printed credit names it. */
  dataset: string;
  unit: string;
  cadence: string;
}): SourceProduct {
  return {
    id: product.id,
    aliases: [],
    title: product.title,
    producerId: 'nea-singapore',
    lineage: [],
    channel: { distributorId: 'data-gov-sg', hosts: ['api-open.data.gov.sg'], adapter: product.adapter },
    capability: 'observations',
    kind: 'observed',
    tool: 'get_current_conditions',
    role: 'supplement',
    onFailure: 'silent-omit',
    coverage: {
      area: ['SG'],
      predicate: 'singapore-box',
      radiusKm: NEA_RADIUS_KM,
      limit:
        `Only within ${NEA_RADIUS_KM} km of a station with a ${product.quantity} value, from a file at most ` +
        `${NEA_MAX_AGE_MS / MINUTE_MS} minutes old.`,
    },
    units: [product.unit],
    cadence: product.cadence,
    freshness: { maxAgeMs: NEA_MAX_AGE_MS, staleAfterMs: null },
    budget: {
      requestsPerAnswer: 1,
      timeoutMs: NEA_REQUEST_TIMEOUT_MS,
      maxResponseBytes: NEA_MAX_RESPONSE_BYTES,
      cacheTtl: 'singaporeReadings',
    },
    access: 'keyless',
    rights: {
      basis: 'licence',
      evidenceUrl: NEA_LICENCE_URL,
      // The licence asks for the access date, so the answer fills in [access date].
      attribution:
        `Contains information from the National Environment Agency's ${product.dataset} readings, accessed on ` +
        '[access date] from data.gov.sg, which is made available under the terms of the Singapore Open Data ' +
        `Licence version 1.0 (${NEA_LICENCE_URL}).`,
      reviewedOn: '2026-12-12',
    },
    probe: { id: 'nea-station-file' },
    approval: {
      state: 'approved',
      reviewedOn: '2026-12-14',
      evidence: ['src/utils/singaporeReadings.ts', 'tests/unit/singapore-readings.test.ts', NEA_LICENCE_URL],
      note: null,
    },
  };
}

const NEA_PRODUCTS: readonly SourceProduct[] = [
  neaReading({
    id: 'nea-wbgt',
    title: 'NEA heat stress (WBGT)',
    adapter: 'nea-wbgt',
    quantity: 'WBGT',
    dataset: 'WBGT',
    // This file alone names no unit. Its values are degrees Celsius.
    unit: '°C',
    cadence: 'Every 15 minutes',
  }),
  neaReading({
    id: 'nea-rain',
    title: 'NEA 5-minute rainfall',
    adapter: 'nea-rainfall',
    quantity: 'rain',
    dataset: 'rainfall',
    unit: 'mm',
    cadence: 'Every 5 minutes',
  }),
  neaReading({
    id: 'nea-air-temperature',
    title: 'NEA air temperature',
    adapter: 'nea-temperature',
    quantity: 'temperature',
    dataset: 'air temperature',
    unit: 'deg C',
    cadence: 'About every minute',
  }),
  neaReading({
    id: 'nea-humidity',
    title: 'NEA relative humidity',
    adapter: 'nea-humidity',
    quantity: 'relative humidity',
    dataset: 'relative humidity',
    unit: 'percentage',
    cadence: 'About every minute',
  }),
];

const PEGEL_TERMS_URL = 'https://www.pegelonline.wsv.de/gast/nutzungsbedingungen';

const PEGELONLINE: SourceProduct = {
  id: 'pegelonline',
  aliases: [],
  title: 'PEGELONLINE river gauges',
  producerId: 'wsv-germany',
  lineage: [],
  channel: { distributorId: 'wsv-germany', hosts: ['www.pegelonline.wsv.de'], adapter: 'pegelonline' },
  capability: 'rivers',
  kind: 'observed',
  tool: 'get_river_conditions',
  role: 'supplement',
  onFailure: 'silent-omit',
  coverage: {
    area: ['DE'],
    predicate: 'pegel-domain',
    radiusKm: PEGEL_RADIUS_KM,
    limit:
      `Federal waterways only, within ${PEGEL_RADIUS_KM} km of a gauge with a reading at most ` +
      `${PEGEL_MAX_AGE_MS / HOUR_MS} hours old.`,
  },
  units: ['cm', 'm+NN', 'm+PNP', 'm³/s', '°C'],
  cadence: 'Every 15 minutes',
  freshness: { maxAgeMs: PEGEL_MAX_AGE_MS, staleAfterMs: PEGEL_STALE_MS },
  budget: {
    requestsPerAnswer: 1,
    timeoutMs: PEGEL_REQUEST_TIMEOUT_MS,
    maxResponseBytes: PEGEL_MAX_RESPONSE_BYTES,
    cacheTtl: 'pegelGauges',
  },
  access: 'keyless',
  rights: {
    basis: 'licence',
    evidenceUrl: PEGEL_TERMS_URL,
    attribution:
      'Source: PEGELONLINE, German Federal Waterways and Shipping Administration (WSV), raw data not checked by ' +
      'WSV. Federal waterways only.',
    reviewedOn: '2026-12-14',
  },
  probe: { id: 'pegelonline-gauge' },
  approval: {
    state: 'approved',
    reviewedOn: '2026-12-14',
    evidence: ['src/utils/pegelGauges.ts', 'tests/unit/pegel-gauges.test.ts', PEGEL_TERMS_URL],
    note: null,
  },
};

const OPEN_METEO_LICENCE_URL = 'https://open-meteo.com/en/licence';

const OPEN_METEO_FORECAST: SourceProduct = {
  id: 'open-meteo-forecast',
  aliases: [],
  title: 'Open-Meteo daily and hourly forecast',
  producerId: 'open-meteo',
  lineage: ['Forecast models of national weather services, chosen by Open-Meteo'],
  channel: { distributorId: 'open-meteo', hosts: ['api.open-meteo.com'], adapter: 'open-meteo-forecast' },
  capability: 'forecasts',
  kind: 'modelled',
  tool: 'get_forecast',
  role: 'contract',
  onFailure: 'error',
  coverage: { area: 'global', predicate: null, radiusKm: null, limit: null },
  // Open-Meteo's own defaults. A request may ask it to convert temperature, wind and precipitation.
  units: ['°C', '%', 'mm', 'cm', 'h', 's', 'km/h', '°', 'hPa', 'm', 'wmo code'],
  cadence: 'Typically every few hours, as each model is released',
  freshness: { notApplicable: 'A forecast is for a time to come, and the answer carries no model run time.' },
  budget: {
    requestsPerAnswer: 1,
    timeoutMs: CacheConfig.apiTimeoutMs,
    maxResponseBytes: OPENMETEO_MAX_RESPONSE_BYTES,
    cacheTtl: 'forecast',
  },
  access: 'keyless',
  rights: {
    basis: 'licence',
    evidenceUrl: OPEN_METEO_LICENCE_URL,
    attribution: 'Data source: Open-Meteo (Global)',
    reviewedOn: '2026-12-14',
  },
  probe: { id: 'open-meteo-forecast' },
  approval: {
    state: 'approved',
    reviewedOn: '2026-12-14',
    evidence: ['src/services/openmeteo.ts', 'https://open-meteo.com/en/docs/model-updates', OPEN_METEO_LICENCE_URL],
    note: 'The request names no model, so Open-Meteo chooses it.',
  },
};

const NVE_TERMS_URL = 'https://api.nve.no/';

const NVE_AVALANCHE: SourceProduct = {
  id: 'nve-avalanche',
  aliases: [],
  title: 'NVE avalanche danger levels, Norway and Svalbard',
  producerId: 'nve',
  lineage: [],
  channel: { distributorId: 'nve', hosts: ['api01.nve.no'], adapter: 'nve-avalanche' },
  capability: 'warnings',
  kind: 'official',
  tool: 'get_alerts',
  role: 'supplement',
  onFailure: 'stated-line',
  coverage: {
    area: ['NO', 'SJ'],
    predicate: null,
    radiusKm: null,
    limit:
      '24 regions are rated daily in winter and 22 only at level 4 or 5. Jan Mayen, Bjørnøya, Hopen and the sea are in no region.',
  },
  units: [],
  cadence: 'Daily in winter, in the afternoon for the next day, with changes during the day',
  freshness: { notApplicable: 'Each level is for a named day, and a level for another day is never used.' },
  budget: {
    requestsPerAnswer: 2,
    timeoutMs: CacheConfig.apiTimeoutMs,
    // The larger of the two limits, for the list of regions.
    maxResponseBytes: AVALANCHE_REGIONS_MAX_RESPONSE_BYTES,
    cacheTtl: 'avalancheRegions',
  },
  access: 'keyless',
  rights: {
    basis: 'licence',
    evidenceUrl: NVE_TERMS_URL,
    attribution: AVALANCHE_ATTRIBUTION,
    reviewedOn: '2026-12-25',
  },
  probe: { id: 'nve-avalanche-regions' },
  approval: {
    state: 'approved',
    reviewedOn: '2026-12-25',
    evidence: ['src/utils/avalancheForecast.ts', 'tests/unit/avalanche-forecast.test.ts', NVE_TERMS_URL],
    note:
      'The version is part of the address, and NVE deletes an old one without notice. The check asks for the regions ' +
      'only, so it says nothing about the daily levels.',
  },
};

const NVE_LANDSLIDE: SourceProduct = {
  id: 'nve-landslide',
  aliases: [],
  title: 'NVE landslide warnings, mainland Norway',
  producerId: 'nve',
  lineage: [],
  channel: { distributorId: 'nve', hosts: ['api01.nve.no'], adapter: 'nve-landslide' },
  capability: 'warnings',
  kind: 'official',
  tool: 'get_alerts',
  role: 'supplement',
  onFailure: 'stated-line',
  coverage: {
    area: ['NO'],
    predicate: null,
    radiusKm: null,
    limit:
      'Mainland Norway only, from yellow level up, for today and the next two days. The same service gives the flood ' +
      "warnings, asked for only when MeteoAlarm's list for Norway failed.",
  },
  units: [],
  cadence: 'When there is a danger, with changes during the day',
  freshness: { notApplicable: 'Each warning has its own end, and an ended one is never shown.' },
  budget: {
    // The list, then one document for each warning.
    requestsPerAnswer: 1 + LANDSLIDE_MAX_ITEMS,
    timeoutMs: CacheConfig.apiTimeoutMs,
    // The larger of the two limits, for one document.
    maxResponseBytes: LANDSLIDE_DOCUMENT_MAX_RESPONSE_BYTES,
    cacheTtl: 'alerts',
  },
  access: 'keyless',
  rights: {
    basis: 'licence',
    evidenceUrl: NVE_TERMS_URL,
    attribution: LANDSLIDE_ATTRIBUTION,
    reviewedOn: '2026-12-26',
  },
  probe: { id: 'nve-landslide-feed' },
  approval: {
    state: 'approved',
    reviewedOn: '2026-12-26',
    evidence: ['src/utils/landslideWarnings.ts', 'tests/unit/landslide-warnings.test.ts', NVE_TERMS_URL],
    note:
      'The version is part of the address, and NVE deletes an old one without notice. The check reads the list only, ' +
      'so it says nothing about the documents of the warnings. When the flood warnings are asked for, an answer can ' +
      'cost as many requests again. The check does not read the flood list.',
  },
};

/**
 * The index URL, hosts, size limit and credit all come from the feed's own entry.
 *
 * An unknown feed code gives a record with those facts empty, not an exception: this runs while the
 * module loads, so a throw would hide every problem that the validator can name.
 */
export function warningFeed(product: {
  id: SourceProductId;
  title: string;
  producerId: ProducerId;
  distributorId: ProducerId;
  feedCode: string;
  country: CountryCode;
  basis: SourceProduct['rights']['basis'];
  evidence: readonly string[];
  note: string | null;
}): SourceProduct {
  const feed = Object.prototype.hasOwnProperty.call(NATIONAL_CAP_FEEDS, product.feedCode)
    ? NATIONAL_CAP_FEEDS[product.feedCode]
    : undefined;
  return {
    id: product.id,
    aliases: [],
    title: product.title,
    producerId: product.producerId,
    lineage: [],
    channel: {
      distributorId: product.distributorId,
      hosts: feed?.allowedHosts ?? [],
      adapter: FEED_ADAPTER_ID,
      feedCode: product.feedCode,
    },
    capability: 'warnings',
    kind: 'official',
    tool: 'get_alerts',
    role: 'contract',
    onFailure: 'error',
    coverage: { area: [product.country], predicate: null, radiusKm: null, limit: null },
    units: [],
    cadence: 'When the service issues a warning',
    freshness: { notApplicable: 'A warning ends at its own expiry time, not at an age.' },
    budget: {
      // The index, then at most one document for each entry kept from it. Each further language
      // edition reads an index and documents of its own.
      requestsPerAnswer: (1 + (feed?.languageFeeds?.length ?? 0)) * (1 + indexItemLimit(feed)),
      timeoutMs: CacheConfig.apiTimeoutMs,
      maxResponseBytes: feed?.maxLargeOutlineBytes ?? feed?.maxDocumentBytes ?? MAX_DOCUMENT_BYTES,
      cacheTtl: 'alerts',
    },
    access: 'keyless',
    rights: {
      basis: product.basis,
      evidenceUrl: feed?.indexUrl ?? '',
      attribution: feed?.attribution ?? '',
      reviewedOn: '2026-12-14',
    },
    probe: { id: 'national-cap-index' },
    approval: {
      state: 'approved',
      reviewedOn: '2026-12-14',
      evidence: ['src/services/nationalCap.ts', ...product.evidence],
      note: product.note,
    },
  };
}

const WARNING_FEEDS: readonly SourceProduct[] = [
  warningFeed({
    id: 'smn-argentina-cap',
    title: 'SMN Argentina weather warnings',
    producerId: 'smn-argentina',
    distributorId: 'smn-argentina',
    feedCode: 'ar',
    country: 'AR',
    basis: 'licence',
    evidence: ['tests/unit/national-cap-argentina-feed.test.ts'],
    note: 'A warning with no usable drawn area is listed for the whole country.',
  }),
  warningFeed({
    id: 'tci-emergency-alerts-cap',
    title: 'TCI Emergency Alerts warnings',
    producerId: 'tci-emergency-alerts',
    distributorId: 'cap-sources-bucket',
    feedCode: 'tc',
    country: 'TC',
    basis: 'public-domain',
    evidence: ['tests/unit/national-cap-sb-tc-feeds.test.ts'],
    note:
      'Many publishers share the host, so the feed code names the publisher and the host does not. No drawn area ' +
      'is read, so every warning is listed for the whole territory.',
  }),
];

/**
 * The service files that the definitions do not fully cover. A `partial` file has at least one
 * product above and others with no definition.
 */
export const UNMAPPED_SERVICES: readonly UnmappedService[] = [
  { file: 'acis.ts', state: 'none' },
  { file: 'archiveTableStore.ts', state: 'no-upstream' },
  { file: 'arsoDaily.ts', state: 'none' },
  { file: 'arsoObservations.ts', state: 'none' },
  { file: 'aviationWeather.ts', state: 'none' },
  { file: 'basemap.ts', state: 'none' },
  { file: 'blitzortung.ts', state: 'none' },
  { file: 'chmiDaily.ts', state: 'none' },
  { file: 'chmiObservations.ts', state: 'none' },
  { file: 'chmiRivers.ts', state: 'none' },
  { file: 'coops.ts', state: 'none' },
  { file: 'cpc.ts', state: 'none' },
  { file: 'cpcDroughtOutlook.ts', state: 'none' },
  { file: 'cpcOutlook.ts', state: 'none' },
  { file: 'dmiDaily.ts', state: 'none' },
  { file: 'dmiObservations.ts', state: 'none' },
  { file: 'dwdDaily.ts', state: 'none' },
  { file: 'dwdObservations.ts', state: 'none' },
  { file: 'eaRainfall.ts', state: 'none' },
  { file: 'ecccAqhi.ts', state: 'none' },
  { file: 'ecccCityForecast.ts', state: 'none' },
  { file: 'ecccDaily.ts', state: 'none' },
  { file: 'ecccHydrometric.ts', state: 'none' },
  { file: 'effis.ts', state: 'none' },
  { file: 'environmentAgency.ts', state: 'none' },
  { file: 'estonianDaily.ts', state: 'none' },
  { file: 'firms.ts', state: 'none' },
  { file: 'fmiDaily.ts', state: 'none' },
  { file: 'fmiObservations.ts', state: 'none' },
  { file: 'foenRivers.ts', state: 'none' },
  { file: 'geocoding.ts', state: 'none' },
  { file: 'geomet.ts', state: 'none' },
  { file: 'geosphereDaily.ts', state: 'none' },
  { file: 'geosphereObservations.ts', state: 'none' },
  // Builds tile URLs and sends no request itself.
  { file: 'gibs.ts', state: 'no-upstream' },
  { file: 'googlePollen.ts', state: 'none' },
  { file: 'googleWeather.ts', state: 'none' },
  { file: 'hubeau.ts', state: 'none' },
  { file: 'imos.ts', state: 'none' },
  { file: 'jma.ts', state: 'none' },
  { file: 'jmaDaily.ts', state: 'none' },
  // The flood warnings, which the same class reads from another path, have no definition.
  { file: 'landslideWarnings.ts', state: 'partial' },
  { file: 'locationStore.ts', state: 'no-upstream' },
  { file: 'lvgmcObservations.ts', state: 'none' },
  { file: 'lvgmcRivers.ts', state: 'none' },
  { file: 'metAlerts.ts', state: 'none' },
  { file: 'metMalaysia.ts', state: 'none' },
  { file: 'metMalaysiaWarnings.ts', state: 'none' },
  { file: 'meteoalarm.ts', state: 'none' },
  { file: 'meteoGateObservations.ts', state: 'none' },
  { file: 'meteoSwiss.ts', state: 'none' },
  { file: 'meteoSwissCurrent.ts', state: 'none' },
  { file: 'metno.ts', state: 'none' },
  { file: 'metnoNowcast.ts', state: 'none' },
  { file: 'nationalCap.ts', state: 'partial' },
  { file: 'ncei.ts', state: 'none' },
  { file: 'ndbc.ts', state: 'none' },
  // PSI and PM2.5 have no definition yet (row 328 increment 2).
  { file: 'neaSingapore.ts', state: 'partial' },
  { file: 'neaTwoHourForecast.ts', state: 'none' },
  { file: 'nhc.ts', state: 'none' },
  { file: 'nifc.ts', state: 'none' },
  { file: 'noaa.ts', state: 'none' },
  { file: 'nominatim.ts', state: 'none' },
  { file: 'openmeteo.ts', state: 'partial' },
  { file: 'rainviewer.ts', state: 'none' },
  { file: 'regionalAvalanche.ts', state: 'none' },
  { file: 'rmiDaily.ts', state: 'none' },
  { file: 'rmiObservations.ts', state: 'none' },
  { file: 'shom.ts', state: 'none' },
  // An hourly check would be load that SLF asks to avoid.
  { file: 'slfBulletin.ts', state: 'none' },
  { file: 'smhi.ts', state: 'none' },
  { file: 'smhiCurrent.ts', state: 'none' },
  { file: 'smhiHydro.ts', state: 'none' },
  { file: 'smokeForecast.ts', state: 'none' },
  { file: 'snotel.ts', state: 'none' },
  { file: 'southTyrolObservations.ts', state: 'none' },
  { file: 'spc.ts', state: 'none' },
  { file: 'swpc.ts', state: 'none' },
  { file: 'trentinoObservations.ts', state: 'none' },
  { file: 'usdm.ts', state: 'none' },
  { file: 'wis2Observations.ts', state: 'none' },
];

export const SOURCE_REGISTRY: SourceRegistry = {
  schemaVersion: SOURCE_SCHEMA_VERSION,
  products: [ECCC_SWOB, ...NEA_PRODUCTS, PEGELONLINE, OPEN_METEO_FORECAST, ...WARNING_FEEDS, NVE_AVALANCHE, NVE_LANDSLIDE],
  unmappedServices: UNMAPPED_SERVICES,
};
