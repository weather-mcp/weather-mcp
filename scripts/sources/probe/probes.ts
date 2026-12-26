import { METRIC_PREFERENCES } from '../../../src/config/units.js';
import { AvalancheForecastService } from '../../../src/services/avalancheForecast.js';
import type { AvalancheForecastServiceConfig } from '../../../src/services/avalancheForecast.js';
import { EcccSwobService } from '../../../src/services/ecccSwob.js';
import type { EcccSwobServiceConfig } from '../../../src/services/ecccSwob.js';
import { LandslideWarningsService } from '../../../src/services/landslideWarnings.js';
import type { LandslideWarningsServiceConfig } from '../../../src/services/landslideWarnings.js';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../../src/services/nationalCap.js';
import type { NationalCapServiceConfig } from '../../../src/services/nationalCap.js';
import { NeaSingaporeService } from '../../../src/services/neaSingapore.js';
import type { NeaSingaporeServiceConfig } from '../../../src/services/neaSingapore.js';
import { OpenMeteoService } from '../../../src/services/openmeteo.js';
import type { OpenMeteoServiceConfig } from '../../../src/services/openmeteo.js';
import { PegelonlineService } from '../../../src/services/pegelonline.js';
import type { PegelonlineServiceConfig } from '../../../src/services/pegelonline.js';
import { ADAPTERS } from '../../../src/sources/references.js';
import type { ProbeId, SourceProduct } from '../../../src/sources/schema.js';
import { landslideDates } from '../../../src/utils/landslideWarnings.js';
import { judgeCapIndex, judgeLandslideFeed, judgeNea, judgeNveRegions, judgeOpenMeteo, judgePegel, judgeSwob } from './judge.js';
import type { Judgement, Place } from './judge.js';
import type { ProbeScope } from './report.js';

/**
 * One entry per probe ID: its fixed public input, and how it asks the server's own service.
 * Raise `version` when an input or a rule changes.
 */

const NEA_METHODS = ['getWbgt', 'getRainfall', 'getTemperature', 'getHumidity'] as const;

/** Each makes a new service. Its cache is empty, so a probe really asks. */
export interface ProbeServices {
  readonly swob: () => Pick<EcccSwobService, 'getReadingsNear'>;
  readonly nea: () => Pick<NeaSingaporeService, (typeof NEA_METHODS)[number]>;
  readonly pegel: () => Pick<PegelonlineService, 'getStationsNear'>;
  readonly openMeteo: () => Pick<OpenMeteoService, 'getForecast'>;
  readonly cap: () => Pick<NationalCapService, 'getIndex'>;
  readonly nve: () => Pick<AvalancheForecastService, 'getRegions'>;
  readonly landslide: () => Pick<LandslideWarningsService, 'getFeed'>;
}

/**
 * The settings here keep a probe at one question with no retry of the service. A caller cannot change them.
 * The HTTP seam can still send a request a second time, when the source had closed the reused connection.
 */
export const defaultServices = {
  swob: (config: EcccSwobServiceConfig = {}) => new EcccSwobService(config),
  nea: (config: NeaSingaporeServiceConfig = {}) => new NeaSingaporeService(config),
  pegel: (config: PegelonlineServiceConfig = {}) => new PegelonlineService(config),
  openMeteo: (config: OpenMeteoServiceConfig = {}) => new OpenMeteoService({ ...config, maxRetries: 0 }),
  // This service has no retry setting. A wait this long never fits the tool budget, so it gives up
  // at once. With no budget it would retry.
  cap: (config: NationalCapServiceConfig = {}) => new NationalCapService({ ...config, backoffJitter: () => 1e9 }),
  nve: (config: AvalancheForecastServiceConfig = {}) => new AvalancheForecastService(config),
  landslide: (config: LandslideWarningsServiceConfig = {}) => new LandslideWarningsService(config),
} satisfies ProbeServices;

/** One question to the source, at the clock of its start. The answer is judged later, at the clock of the caller. */
export type Ask = (startedAtMs: number) => Promise<(nowMs: number) => Judgement>;

export interface ProbeDefinition {
  readonly version: number;
  readonly scope: ProbeScope;
  /** The one host that the probe asks, known before it runs. */
  readonly host: (product: SourceProduct) => string;
  /** Makes one service for the product, and gives its questions in order. */
  readonly asks: (product: SourceProduct, services: ProbeServices) => readonly Ask[];
}

const SAGUENAY: Place = { latitude: 48.43, longitude: -71.07 };
const TORONTO: Place = { latitude: 43.65, longitude: -79.38 };
const BANFF: Place = { latitude: 51.18, longitude: -115.57 };
const SINGAPORE: Place = { latitude: 1.2897, longitude: 103.8501 };
const COLOGNE: Place = { latitude: 50.94, longitude: 6.96 };
const BERLIN: Place = { latitude: 52.52, longitude: 13.41 };

function firstHost(product: SourceProduct): string {
  const host = product.channel.hosts[0];
  if (host === undefined) throw new Error(`${product.id} registers no host`);
  return host;
}

function feedCodeOf(product: SourceProduct): string {
  const { feedCode } = product.channel;
  if (feedCode === undefined) throw new Error(`${product.id} has no feed code`);
  return feedCode;
}

export const PROBE_DEFINITIONS: Readonly<Record<ProbeId, ProbeDefinition>> = {
  // Three places, because one station can be silent while the source is well.
  'eccc-swob-station': {
    version: 1,
    scope: 'sample',
    host: firstHost,
    asks: (_product, services) => {
      const service = services.swob();
      return [SAGUENAY, TORONTO, BANFF].map(place => async () => {
        const rows = await service.getReadingsNear(place.latitude, place.longitude);
        return nowMs => judgeSwob(rows, place, nowMs);
      });
    },
  },
  'nea-station-file': {
    version: 1,
    scope: 'file',
    host: firstHost,
    asks: (product, services) => {
      const method = NEA_METHODS.find(name => name === ADAPTERS[product.channel.adapter].method);
      if (method === undefined) throw new Error(`${product.id} does not name an NEA file`);
      const service = services.nea();
      return [
        async () => {
          const feed = await service[method]();
          return nowMs => judgeNea(feed, SINGAPORE, nowMs);
        },
      ];
    },
  },
  'pegelonline-gauge': {
    version: 1,
    scope: 'point',
    host: firstHost,
    asks: (_product, services) => {
      const service = services.pegel();
      return [
        async () => {
          const stations = await service.getStationsNear(COLOGNE.latitude, COLOGNE.longitude);
          return nowMs => judgePegel(stations, COLOGNE, nowMs);
        },
      ];
    },
  },
  'open-meteo-forecast': {
    version: 1,
    scope: 'point',
    host: firstHost,
    asks: (_product, services) => {
      const service = services.openMeteo();
      return [
        async () => {
          const forecast = await service.getForecast(BERLIN.latitude, BERLIN.longitude, 1, false, METRIC_PREFERENCES);
          return nowMs => judgeOpenMeteo(forecast, nowMs);
        },
      ];
    },
  },
  // Reads the list only. The adapter's own method would open every warning document.
  'national-cap-index': {
    version: 1,
    scope: 'index-only',
    // A feed can register more hosts for its documents, so the first one is not always the index's.
    host: product => new URL(NATIONAL_CAP_FEEDS[feedCodeOf(product)]?.indexUrl ?? '').hostname,
    asks: (product, services) => {
      const feedCode = feedCodeOf(product);
      const service = services.cap();
      return [
        async () => {
          const index = await service.getIndex(feedCode);
          return () => judgeCapIndex(index);
        },
      ];
    },
  },
  // The regions only: their address has the version that NVE can delete. No daily level is asked.
  'nve-avalanche-regions': {
    version: 1,
    scope: 'file',
    host: firstHost,
    asks: (_product, services) => {
      const service = services.nve();
      return [
        async () => {
          const list = await service.getRegions();
          return () => judgeNveRegions(list);
        },
      ];
    },
  },
  // The list for the dates of the clock, as an answer asks for it. No warning is opened.
  'nve-landslide-feed': {
    version: 1,
    scope: 'index-only',
    host: firstHost,
    asks: (_product, services) => {
      const service = services.landslide();
      return [
        async startedAtMs => {
          const feed = await service.getFeed(landslideDates(startedAtMs));
          return () => judgeLandslideFeed(feed);
        },
      ];
    },
  },
};
