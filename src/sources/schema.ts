import type { CacheConfig } from '../config/cache.js';
import type { ToolName } from '../config/tools.js';

/**
 * The shape of one weather product definition, and the closed lists it draws on.
 *
 * A definition references the constant that the code uses, where one is exported, so a
 * bound cannot go stale here. It holds no "last seen working" field: approval is a
 * review decision, and health is a measurement.
 */

export const SOURCE_SCHEMA_VERSION = 1;

/** Stable and never reused. A renamed product keeps its former ID in `aliases`. */
export const SOURCE_PRODUCT_IDS = [
  'eccc-swob',
  'nea-wbgt',
  'nea-rain',
  'nea-air-temperature',
  'nea-humidity',
  'pegelonline',
  'open-meteo-forecast',
  'smn-argentina-cap',
  'tci-emergency-alerts-cap',
  'nve-avalanche',
  'nve-landslide',
] as const;
export type SourceProductId = (typeof SOURCE_PRODUCT_IDS)[number];

/** Organisations that make data, and the two channels that only distribute it. */
export const PRODUCER_IDS = [
  'eccc',
  'nea-singapore',
  'wsv-germany',
  'open-meteo',
  'smn-argentina',
  'tci-emergency-alerts',
  'data-gov-sg',
  'cap-sources-bucket',
  'nve',
] as const;
export type ProducerId = (typeof PRODUCER_IDS)[number];

/** One per service class and method. */
export const ADAPTER_IDS = [
  'eccc-swob',
  'nea-wbgt',
  'nea-rainfall',
  'nea-temperature',
  'nea-humidity',
  'pegelonline',
  'open-meteo-forecast',
  'national-cap',
  'nve-avalanche',
  'nve-landslide',
] as const;
export type AdapterId = (typeof ADAPTER_IDS)[number];

/** How a product's reader is built. A label for review and for rows 330 and 332; nothing at runtime reads it. */
export const ADAPTER_FAMILIES = ['garnish-json', 'national-cap'] as const;
export type AdapterFamily = (typeof ADAPTER_FAMILIES)[number];

/** The one adapter that serves many feeds, so its products must say which. */
export const FEED_ADAPTER_ID: AdapterId = 'national-cap';

/** Each names an exported function that filters requests. None is a claim of coverage. */
export const PREDICATE_IDS = ['canada-gauge-box', 'singapore-box', 'pegel-domain'] as const;
export type PredicateId = (typeof PREDICATE_IDS)[number];

/** Each has its code in `scripts/sources/probe/probes.ts`, which `npm run sources:check` runs. */
export const PROBE_IDS = [
  'eccc-swob-station',
  'nea-station-file',
  'pegelonline-gauge',
  'open-meteo-forecast',
  'national-cap-index',
  'nve-avalanche-regions',
  'nve-landslide-feed',
] as const;
export type ProbeId = (typeof PROBE_IDS)[number];

export const CAPABILITIES = [
  'observations',
  'rivers',
  'forecasts',
  'warnings',
  'historical-data',
  'marine',
  'winter',
  'fires',
  'nowcasts',
  'normals',
  'trends',
  'ensembles',
  'solar',
  'air-quality',
  'uv',
  'pollen',
  'agriculture',
  'aviation',
  'space-weather',
  'imagery',
  'location-data',
  'lightning',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/**
 * ISO 3166-1 alpha-2. A literal, because Intl.DisplayNames also accepts ZZ, UK and EU and
 * changes with the Node build.
 */
export const COUNTRY_CODES = [
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AQ', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX', 'AZ',
  'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR', 'BS',
  'BT', 'BV', 'BW', 'BY', 'BZ', 'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM', 'CN',
  'CO', 'CR', 'CU', 'CV', 'CW', 'CX', 'CY', 'CZ', 'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ', 'EC', 'EE',
  'EG', 'EH', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FK', 'FM', 'FO', 'FR', 'GA', 'GB', 'GD', 'GE', 'GF',
  'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT', 'GU', 'GW', 'GY', 'HK', 'HM',
  'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR', 'IS', 'IT', 'JE', 'JM',
  'JO', 'JP', 'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KP', 'KR', 'KW', 'KY', 'KZ', 'LA', 'LB', 'LC',
  'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MK',
  'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW', 'MX', 'MY', 'MZ', 'NA',
  'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR', 'NU', 'NZ', 'OM', 'PA', 'PE', 'PF', 'PG',
  'PH', 'PK', 'PL', 'PM', 'PN', 'PR', 'PS', 'PT', 'PW', 'PY', 'QA', 'RE', 'RO', 'RS', 'RU', 'RW',
  'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM', 'SN', 'SO', 'SR', 'SS',
  'ST', 'SV', 'SX', 'SY', 'SZ', 'TC', 'TD', 'TF', 'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO',
  'TR', 'TT', 'TV', 'TW', 'TZ', 'UA', 'UG', 'UM', 'US', 'UY', 'UZ', 'VA', 'VC', 'VE', 'VG', 'VI',
  'VN', 'VU', 'WF', 'WS', 'YE', 'YT', 'ZA', 'ZM', 'ZW',
] as const;
export type CountryCode = (typeof COUNTRY_CODES)[number];

export type CacheTtlName = keyof typeof CacheConfig.ttl;

export interface SourceProduct {
  readonly id: SourceProductId;
  /** Former IDs. Unique across every ID and alias. */
  readonly aliases: readonly string[];
  readonly title: string;
  /** Who makes the data. The distributor in `channel` may be someone else. */
  readonly producerId: ProducerId;
  /** Named inputs, such as a model. Empty when the data is the producer's own. */
  readonly lineage: readonly string[];
  readonly channel: {
    readonly distributorId: ProducerId;
    /** Every host that the product requests. */
    readonly hosts: readonly string[];
    readonly adapter: AdapterId;
    /** A NATIONAL_CAP_FEEDS key. Set exactly when the adapter is FEED_ADAPTER_ID. */
    readonly feedCode?: string;
  };
  readonly capability: Capability;
  readonly kind: 'observed' | 'modelled' | 'official';
  readonly tool: ToolName;
  readonly role: 'contract' | 'supplement' | 'fallback';
  readonly onFailure: 'error' | 'stated-line' | 'silent-omit';
  readonly coverage: {
    readonly area: 'global' | readonly CountryCode[];
    readonly predicate: PredicateId | null;
    readonly radiusKm: number | null;
    /** One sentence. Required when the product does not cover its whole area. */
    readonly limit: string | null;
  };
  /** As published upstream. Empty only for an official product: a warning has no unit. */
  readonly units: readonly string[];
  readonly cadence: string;
  readonly freshness:
    | { readonly maxAgeMs: number; readonly staleAfterMs: number | null }
    | { readonly notApplicable: string };
  readonly budget: {
    /** The most requests that one cold answer starts for this product, retries excluded. */
    readonly requestsPerAnswer: number;
    readonly timeoutMs: number;
    readonly maxResponseBytes: number;
    readonly cacheTtl: CacheTtlName;
  };
  readonly access: 'keyless' | 'optional-key';
  readonly rights: {
    readonly basis: 'licence' | 'public-domain' | 'terms-not-found';
    readonly evidenceUrl: string;
    readonly attribution: string;
    /** YYYY-MM-DD: the day someone read the evidence. */
    readonly reviewedOn: string;
  };
  readonly probe: { readonly id: ProbeId } | { readonly exempt: string };
  readonly approval: {
    readonly state: 'approved' | 'held' | 'retired';
    /** YYYY-MM-DD */
    readonly reviewedOn: string;
    /** https links, or repository paths under src/, tests/ or docs/. */
    readonly evidence: readonly string[];
    readonly note: string | null;
  };
}

/**
 * A service file that the definitions do not fully cover. `none`: no product defined.
 * `partial`: some products defined. `no-upstream`: the file sends no request.
 */
export interface UnmappedService {
  readonly file: string;
  readonly state: 'none' | 'partial' | 'no-upstream';
}

export interface SourceRegistry {
  readonly schemaVersion: typeof SOURCE_SCHEMA_VERSION;
  readonly products: readonly SourceProduct[];
  readonly unmappedServices: readonly UnmappedService[];
}

export interface AdapterReference {
  /** Basename under src/services/. */
  readonly file: string;
  readonly service: string;
  readonly method: string;
  /** Resolved by whoever builds the context, so the validator imports no service. */
  readonly methodExists: boolean;
  /** Absent when the adapter belongs to no family. */
  readonly family?: AdapterFamily;
}

/** Everything a definition may refer to. Table values that the validator ignores are `unknown`. */
export interface RegistryContext {
  readonly productIds: readonly string[];
  readonly producers: Readonly<Record<string, unknown>>;
  readonly adapters: Readonly<Record<string, AdapterReference>>;
  readonly predicates: Readonly<Record<string, unknown>>;
  readonly probes: Readonly<Record<string, unknown>>;
  /** Keyed by lower-case country code, as NATIONAL_CAP_FEEDS is. */
  readonly feeds: Readonly<Record<string, unknown>>;
  readonly tools: readonly string[];
  readonly ttlNames: readonly string[];
  /** Keyed by service file basename. */
  readonly hostsByFile: Readonly<Record<string, readonly string[]>>;
}
