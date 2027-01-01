/**
 * The garnish-feed single-flight joins moved onto `sharedPull` (plan `shared-pull-budget`, T2).
 *
 * Per site: (1) parity — a caller whose budget is spent at entry gets exactly what the site gives
 * today when its request times out (class, text, logged mark, logger calls), with no request; (2)
 * expired wait — a caller whose budget ends while a shared pull is in flight gets the parity error,
 * and a joiner with time left gets the pull's later answer from the one request.
 *
 * Fake timers (G133): each service is built before `vi.useFakeTimers()`, time moves only through
 * `advanceTimersByTimeAsync`, and the budget clock is the faked `Date` (G155).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const { mockGet } = vi.hoisted(() => ({ mockGet: vi.fn() }));

vi.mock('axios', () => ({
  default: { create: () => ({ get: (...args: unknown[]) => mockGet(...args) }) }
}));

import { AvalancheForecastService } from '../../src/services/avalancheForecast.js';
import { EaRainfallService } from '../../src/services/eaRainfall.js';
import { CpcService } from '../../src/services/cpc.js';
import { EcccSwobService } from '../../src/services/ecccSwob.js';
import { EcccCityForecastService } from '../../src/services/ecccCityForecast.js';
import { DmiObservationsService } from '../../src/services/dmiObservations.js';
import { GeosphereDailyService } from '../../src/services/geosphereDaily.js';
import { GeosphereObservationsService } from '../../src/services/geosphereObservations.js';
import { FmiDailyService } from '../../src/services/fmiDaily.js';
import { FmiObservationsService } from '../../src/services/fmiObservations.js';
import { MetAlertsService } from '../../src/services/metAlerts.js';
import { MetnoNowcastService } from '../../src/services/metnoNowcast.js';
import { ArsoDailyService } from '../../src/services/arsoDaily.js';
import { EstonianDailyService } from '../../src/services/estonianDaily.js';
import { JmaDailyService } from '../../src/services/jmaDaily.js';
import { DmiDailyService } from '../../src/services/dmiDaily.js';
import { EcccDailyService } from '../../src/services/ecccDaily.js';
import { MetMalaysiaService } from '../../src/services/metMalaysia.js';
import { MetMalaysiaWarningsService } from '../../src/services/metMalaysiaWarnings.js';
import { NdbcService } from '../../src/services/ndbc.js';
import { NeaSingaporeService } from '../../src/services/neaSingapore.js';
import { NeaTwoHourForecastService } from '../../src/services/neaTwoHourForecast.js';
import { NhcService } from '../../src/services/nhc.js';
import { ShomService } from '../../src/services/shom.js';
import { SlfBulletinService } from '../../src/services/slfBulletin.js';
import { RegionalAvalancheService } from '../../src/services/regionalAvalanche.js';
import { SmhiService } from '../../src/services/smhi.js';
import { ArsoObservationsService } from '../../src/services/arsoObservations.js';
import { ChmiDailyService } from '../../src/services/chmiDaily.js';
import { ChmiObservationsService } from '../../src/services/chmiObservations.js';
import { ChmiRiversService } from '../../src/services/chmiRivers.js';
import { LvgmcObservationsService } from '../../src/services/lvgmcObservations.js';
import { SouthTyrolObservationsService } from '../../src/services/southTyrolObservations.js';
import { TrentinoObservationsService } from '../../src/services/trentinoObservations.js';
import { LvgmcRiversService } from '../../src/services/lvgmcRivers.js';
import { RmiDailyService } from '../../src/services/rmiDaily.js';
import { RmiObservationsService } from '../../src/services/rmiObservations.js';
import { Wis2ObservationsService } from '../../src/services/wis2Observations.js';
import { MeteoGateObservationsService } from '../../src/services/meteoGateObservations.js';
import { HUB_NETHERLANDS, HUB_NORWAY } from '../../src/utils/meteoGateObservations.js';
import { DwdDailyService } from '../../src/services/dwdDaily.js';
import { DwdObservationsService } from '../../src/services/dwdObservations.js';
import { SmhiCurrentService } from '../../src/services/smhiCurrent.js';
import { SmhiHydroService } from '../../src/services/smhiHydro.js';
import { MeteoSwissService } from '../../src/services/meteoSwiss.js';
import { MeteoSwissCurrentService } from '../../src/services/meteoSwissCurrent.js';
import { CpcDroughtOutlookService } from '../../src/services/cpcDroughtOutlook.js';
import { SmokeForecastService } from '../../src/services/smokeForecast.js';
import { LandslideWarningsService } from '../../src/services/landslideWarnings.js';
import { SnotelService } from '../../src/services/snotel.js';
import { SpcService } from '../../src/services/spc.js';
import { SwpcService } from '../../src/services/swpc.js';
import { UsdmService } from '../../src/services/usdm.js';
import { logger } from '../../src/utils/logger.js';
import { recordedNve } from '../helpers/avalancheFixture.js';
import { recordedMalaysia } from '../helpers/malaysiaWarningsFixture.js';
import { recordedSlf } from '../helpers/slfFixture.js';
import { recordedCaaml } from '../helpers/regionalAvalancheFixture.js';
import { ID, landslideXml } from '../helpers/landslideFixture.js';
import { wasLogged } from '../../src/utils/loggedFailure.js';
import { runWithToolBudget } from '../../src/utils/toolBudget.js';
import { dwdIndexPage, dwdStationList, recordedZip } from '../helpers/dwdDailyFixture.js';
import { helsinkiDecember, nationalDay } from '../helpers/fmiDailyFixture.js';
import { recordedEntries, stationListOf } from '../helpers/geosphereDailyFixture.js';
import { ecccDays, ecccStationList } from '../helpers/ecccDailyFixture.js';
import { chmiPlaces, libusCsv, libusMonth, monthPage, precipitationPage, temperaturePage } from '../helpers/chmiDailyFixture.js';
import { rmiDecember, rmiStationList } from '../helpers/rmiDailyFixture.js';

const clock = { now: () => Date.now() };
const fixturePath = (n: string): string => new URL(`../fixtures/${n}`, import.meta.url).pathname;
const text = (n: string): string => readFileSync(fixturePath(n), 'utf8');
const LJUBLJANA_STATION = { stationId: 'LJUBL-ANA_BEZIGRAD_', name: 'Ljubljana', latitude: 46.0655, longitude: 14.5124 };
/** When the Belgian fixtures were recorded. */
const RMI_RECORDED = Date.UTC(2026, 11, 28, 19, 3);
const BLINDERN = { stationId: '0-20000-0-01492', name: 'OSLO - BLINDERN', latitude: 59.9423, longitude: 10.72 };
const json = (n: string): unknown => JSON.parse(text(n));
const bytes = (n: string): Buffer => readFileSync(fixturePath(n));

const CONE_FILE = 'AL092024_016Aadv_CONE.kmz';
const CONE_URL = `https://www.nhc.noaa.gov/storm_graphics/api/${CONE_FILE}`;
const TRIPLET = '415:CO:SNTL';
const NOW = Date.UTC(2026, 10, 29, 12);
const USDM_NOW = Date.UTC(2026, 10, 30, 12);

function coneBytes(): ArrayBuffer {
  const buf = readFileSync(fixturePath('nhc-cone-al092024-016Aadv.kmz'));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

const AVALANCHE_TIMED_OUT =
  "NVE's avalanche forecast could not be read (timed out), so a warning may be in force. This is not an all-clear. " +
  'Look here: https://www.varsom.no/en/avalanches/avalanche-warnings/';

const LANDSLIDE_TIMED_OUT =
  "NVE's landslide warnings could not be read (timed out), so a warning may be in force. This is not an all-clear. " +
  'Look here: https://www.varsom.no/en/flood-and-landslide-warning-service/';

const SLF_TIMED_OUT =
  "SLF's avalanche bulletin could not be read (timed out), so a warning may be in force. This is not an all-clear. " +
  'Look here: https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/';

const MALAYSIA_TIMED_OUT =
  "MET Malaysia's warnings could not be read (timed out), so a warning may be in force. This is not an all-clear. " +
  'Look here: https://www.met.gov.my';

const REGIONAL_AVALANCHE_TIMED_OUT =
  'The avalanche bulletin of the Avalanche Warning Service Tyrol could not be read (timed out), so a warning may be in force. ' +
  'This is not an all-clear. Look here: https://avalanche.report';

interface Site {
  name: string;
  /** The fixed timeout text the site gives today. */
  message: string;
  make: () => unknown;
  call: (service: unknown) => Promise<unknown>;
  body: () => unknown;
  /** The clock at receipt, for a body that is usable only near its own date. */
  receivedAt?: number;
}

const SITES: Site[] = [
  {
    name: 'cpc getEnsoDiscussionPage',
    message: 'CPC ENSO page request timed out',
    make: () => new CpcService(),
    call: s => (s as CpcService).getEnsoDiscussionPage(),
    body: () => '<html><body>ENSO Alert System Status: Not Active</body></html>'
  },
  {
    name: 'ndbc getLatestObservations',
    message: 'NDBC request timed out',
    make: () => new NdbcService(),
    call: s => (s as NdbcService).getLatestObservations(),
    body: () => text('ndbc-latest-obs.txt')
  },
  {
    name: 'nea getWbgt',
    message: 'NEA Singapore request timed out',
    make: () => new NeaSingaporeService(),
    call: s => (s as NeaSingaporeService).getWbgt(),
    body: () => json('nea-singapore/wbgt.json')
  },
  {
    name: 'nea getPsi',
    message: 'NEA Singapore request timed out',
    make: () => new NeaSingaporeService(),
    call: s => (s as NeaSingaporeService).getPsi(),
    body: () => json('nea-singapore/psi.json')
  },
  {
    name: 'nea getPm25',
    message: 'NEA Singapore request timed out',
    make: () => new NeaSingaporeService(),
    call: s => (s as NeaSingaporeService).getPm25(),
    body: () => json('nea-singapore/pm25.json')
  },
  {
    name: 'nea two-hour forecast',
    message: 'NEA two-hour forecast request timed out',
    make: () => new NeaTwoHourForecastService(),
    call: s => (s as NeaTwoHourForecastService).getForecast(),
    body: () => json('nea-singapore/two-hour-forecast.json')
  },
  {
    name: 'nhc getActiveStorms',
    message: 'NHC storm feed request timed out',
    make: () => new NhcService(),
    call: s => (s as NhcService).getActiveStorms(),
    body: () => json('nhc-current-storms-empty.json')
  },
  {
    name: 'nhc getCone',
    message: 'NHC forecast cone request timed out',
    make: () => new NhcService(),
    call: s => (s as NhcService).getCone(CONE_URL),
    body: () => coneBytes()
  },
  {
    name: 'shom getGauges',
    message: 'Shom tide gauge request timed out',
    make: () => new ShomService(),
    call: s => (s as ShomService).getGauges(),
    body: () => json('shom/tidegauges.json')
  },
  {
    name: 'shom getReadings',
    message: 'Shom tide gauge request timed out',
    make: () => new ShomService(),
    call: s => (s as ShomService).getReadings('3'),
    body: () => text('shom/brest.txt'),
    receivedAt: Date.UTC(2027, 0, 1, 7, 33)
  },
  {
    name: 'smhi-hydro getLatestFlow',
    message: 'SMHI river flow request timed out',
    make: () => new SmhiHydroService(),
    call: s => (s as SmhiHydroService).getLatestFlow(),
    body: () => json('smhi-flow/latest-hour-cut.json')
  },
  {
    name: 'snotel getStations',
    message: 'SNOTEL request timed out',
    make: () => new SnotelService(),
    call: s => (s as SnotelService).getStations(),
    body: () => json('snotel-stations-20261129.json')
  },
  {
    name: 'snotel getSiteData',
    message: 'SNOTEL request timed out',
    make: () => new SnotelService(),
    call: s => (s as SnotelService).getSiteData(TRIPLET, NOW),
    body: () => json('snotel-data-415-CO-20261129.json')
  },
  {
    name: 'spc getDayOutlook',
    message: 'SPC outlook request timed out',
    make: () => new SpcService(),
    call: s => (s as SpcService).getDayOutlook(1),
    body: () => ({ type: 'FeatureCollection', features: [] })
  },
  {
    name: 'spc getStormReports',
    message: 'SPC storm reports request timed out',
    make: () => new SpcService(),
    call: s => (s as SpcService).getStormReports('2025-04-02'),
    body: () => text('spc-reports-250402-filtered.csv')
  },
  {
    name: 'swpc aurora grid',
    message: 'SWPC aurora grid request timed out',
    make: () => new SwpcService(),
    call: s => (s as SwpcService).getAuroraGrid(),
    body: () => json('swpc-ovation-20261130-trimmed.json')
  },
  {
    name: 'swpc Kp index',
    message: 'SWPC Kp index request timed out',
    make: () => new SwpcService(),
    call: s => (s as SwpcService).getKpRows(),
    body: () => json('swpc-kp-20261130.json')
  },
  {
    name: 'swpc scales',
    message: 'SWPC space weather scales request timed out',
    make: () => new SwpcService(),
    call: s => (s as SwpcService).getScales(),
    body: () => json('swpc-scales-20261130.json')
  },
  {
    name: 'swpc watches and warnings',
    message: 'SWPC watches and warnings request timed out',
    make: () => new SwpcService(),
    call: s => (s as SwpcService).getAlerts(),
    body: () => json('swpc-alerts-20261205.json')
  },
  {
    name: 'usdm getCountyFips',
    message: 'Census county lookup request timed out',
    make: () => new UsdmService(),
    call: s => (s as UsdmService).getCountyFips(41.8781234, -87.6298765),
    body: () => text('census-geographies-chicago.json')
  },
  {
    name: 'usdm getCountyRows',
    message: 'US Drought Monitor request timed out',
    make: () => new UsdmService(),
    call: s => (s as UsdmService).getCountyRows('17031', USDM_NOW),
    body: () => text('usdm-county-17031.json')
  },
  {
    name: 'eccc-swob getReadingsNear',
    message: 'ECCC station readings request timed out',
    make: () => new EcccSwobService(),
    call: s => (s as EcccSwobService).getReadingsNear(51.18, -115.57),
    body: () => json('eccc-swob/banff.json')
  },
  {
    name: 'fmi getReadingsNear',
    message: 'Finnish station readings request timed out',
    make: () => new FmiObservationsService(),
    call: s => (s as FmiObservationsService).getReadingsNear(69.05, 20.79),
    body: () => text('fmi-observations/enontekio.xml')
  },
  {
    name: 'dmi getRowsNear',
    message: 'Danish station readings request timed out',
    make: () => new DmiObservationsService(),
    call: s => (s as DmiObservationsService).getRowsNear(64.18, -51.69),
    body: () => json('dmi-observations/nuuk.json')
  },
  {
    name: 'dmi getStations',
    message: 'Danish station list request timed out',
    make: () => new DmiObservationsService(),
    call: s => (s as DmiObservationsService).getStations(),
    body: () => json('dmi-observations/stations.json')
  },
  {
    name: 'geosphere getRows',
    message: 'Austrian station readings request timed out',
    make: () => new GeosphereObservationsService(),
    call: s => (s as GeosphereObservationsService).getRows(['11200', '8989035']),
    body: () => json('geosphere-observations/readings.json')
  },
  {
    name: 'geosphere getStations',
    message: 'Austrian station list request timed out',
    make: () => new GeosphereObservationsService(),
    call: s => (s as GeosphereObservationsService).getStations(),
    body: () => json('geosphere-observations/stations.json')
  },
  {
    name: 'geosphere getDays',
    message: 'Austrian daily station values request timed out',
    make: () => new GeosphereDailyService(),
    call: s => (s as GeosphereDailyService).getDays(['105', '5904', '5925', '5963'], '2025-01-01', '2025-01-10'),
    body: () => json('geosphere-daily/vienna-2025-01.json')
  },
  {
    name: 'geosphere daily getStations',
    message: 'Austrian daily station list request timed out',
    make: () => new GeosphereDailyService(),
    call: s => (s as GeosphereDailyService).getStations(),
    body: () => stationListOf(recordedEntries())
  },
  {
    name: 'dwd daily getStations',
    message: 'German daily station list request timed out',
    make: () => new DwdDailyService(),
    call: s => (s as DwdDailyService).getStations(),
    body: () => dwdStationList()
  },
  {
    name: 'dwd daily getIndex',
    message: 'German daily file index request timed out',
    make: () => new DwdDailyService(),
    call: s => (s as DwdDailyService).getIndex(),
    body: () => dwdIndexPage()
  },
  {
    name: 'dwd daily getRecent',
    message: 'German daily station file (recent) request timed out',
    make: () => new DwdDailyService(),
    call: s => (s as DwdDailyService).getRecent('00433'),
    body: () => recordedZip('recent-00433')
  },
  {
    name: 'dwd daily getHistorical',
    message: 'German daily station file (historical) request timed out',
    make: () => new DwdDailyService(),
    call: s => (s as DwdDailyService).getHistorical({ stationId: '00433', firstDay: -8036, lastDay: 20_453 }),
    body: () => recordedZip('historical-00433')
  },
  {
    name: 'fmi daily getStations',
    message: 'Finnish daily station list request timed out',
    make: () => new FmiDailyService(),
    call: s => (s as FmiDailyService).getStations('2026-12-26'),
    body: () => nationalDay()
  },
  {
    name: 'fmi daily getDays',
    message: 'Finnish daily station values request timed out',
    make: () => new FmiDailyService(),
    call: s => (s as FmiDailyService).getDays(['100968', '100971', '100996', '101004', '105392', '852678', '874863'], '2026-12-19', '2026-12-28'),
    body: () => helsinkiDecember()
  },
  {
    name: 'dmi daily getStations',
    message: 'Danish daily station list request timed out',
    make: () => new DmiDailyService(),
    call: s => (s as DmiDailyService).getStations('2026-12-20', '2026-12-29'),
    body: () => json('dmi-daily/stations-2026-12.json')
  },
  {
    name: 'dmi daily getHours',
    message: 'Danish hourly station values request timed out',
    make: () => new DmiDailyService(),
    call: s => (s as DmiDailyService).getHours({ stationId: '06186', country: 'DNK', element: 'high', startDate: '2026-12-20', endDate: '2026-12-29' }),
    body: () => json('dmi-daily/hourly-high.json')
  },
  {
    name: 'dmi daily getDays',
    message: 'Danish daily station values request timed out',
    make: () => new DmiDailyService(),
    call: s => (s as DmiDailyService).getDays({ stationId: '06186', country: 'DNK', element: 'high', startDate: '2026-12-20', endDate: '2026-12-29' }),
    body: () => json('dmi-daily/daily-high.json')
  },
  {
    name: 'arso daily getStations',
    message: 'Slovenian daily station list request timed out',
    make: () => new ArsoDailyService(),
    call: s => (s as ArsoDailyService).getStations('2026-12-28', '2026-12-29'),
    body: () => text('arso-daily/stations-2026-12.xml')
  },
  {
    name: 'arso daily getDays',
    message: 'Slovenian daily station values request timed out',
    make: () => new ArsoDailyService(),
    call: s => (s as ArsoDailyService).getDays(['1895'], '2025-12-30', '2026-01-03'),
    body: () => text('arso-daily/new-year-2026.xml')
  },
  {
    name: 'eccc daily getStations',
    message: 'Canadian daily station list request timed out',
    make: () => new EcccDailyService(),
    call: s => (s as EcccDailyService).getStations(),
    body: () => ecccStationList()
  },
  {
    name: 'eccc daily getDays',
    message: 'Canadian daily station values request timed out',
    make: () => new EcccDailyService(),
    call: s => (s as EcccDailyService).getDays({ stationId: '8202200', startDate: '1960-01-01', endDate: '1960-01-31' }),
    body: () => ecccDays('halifax-1960-01')
  },
  {
    name: 'jma daily getMonth',
    message: 'Japanese daily station values request timed out',
    make: () => new JmaDailyService({ minIntervalMs: 0 }),
    call: s => (s as JmaDailyService).getMonth({ stationId: '47772', area: '62', month: '2026-12' }),
    body: () => text('jma-daily/osaka-2026-12.html')
  },
  {
    name: 'estonian daily getStations',
    message: 'Estonian daily station list request timed out',
    make: () => new EstonianDailyService(),
    call: s => (s as EstonianDailyService).getStations(),
    body: () => json('estonian-daily/stations.json')
  },
  {
    name: 'estonian daily getDays',
    message: 'Estonian daily station values request timed out',
    make: () => new EstonianDailyService(),
    call: s => (s as EstonianDailyService).getDays({ stationId: 'AJVORU01', product: 'precip', startDate: '2026-11-01', endDate: '2026-12-29' }),
    body: () => json('estonian-daily/voru-precip-2026-11-to-12.json')
  },
  {
    name: 'rmi daily getStations',
    message: 'Belgian daily station list request timed out',
    make: () => new RmiDailyService(),
    call: s => (s as RmiDailyService).getStations(),
    body: () => rmiStationList(),
    receivedAt: RMI_RECORDED
  },
  {
    name: 'rmi daily getDays',
    message: 'Belgian daily station values request timed out',
    make: () => new RmiDailyService(),
    call: s => (s as RmiDailyService).getDays('2026-12-22', '2026-12-27'),
    body: () => rmiDecember(),
    receivedAt: RMI_RECORDED
  },
  {
    name: 'metalerts getWarnings',
    message:
      "MET Norway's warning list could not be read (timed out). This is not an all-clear. Official warnings: https://www.yr.no/en/weather-warnings",
    make: () => new MetAlertsService(),
    call: s => (s as MetAlertsService).getWarnings(),
    body: () => ({ features: [] })
  },
  {
    name: 'metno-nowcast getNowcast',
    message: 'MET Norway radar nowcast request timed out',
    make: () => new MetnoNowcastService(),
    call: s => (s as MetnoNowcastService).getNowcast(59.9139, 10.7522),
    body: () => json('metno-nowcast/oslo-dry.json')
  },
  {
    name: 'met-malaysia getDistrictForecasts',
    message: 'MET Malaysia request timed out',
    make: () => new MetMalaysiaService(),
    call: s => (s as MetMalaysiaService).getDistrictForecasts(),
    body: () => json('met-malaysia/forecast.json')
  },
  {
    name: 'smhi getStations',
    message: 'SMHI request timed out',
    make: () => new SmhiService(),
    call: s => (s as SmhiService).getStations('high'),
    body: () => json('smhi/stations-high.json')
  },
  {
    name: 'smhi getFile',
    message: 'SMHI request timed out',
    make: () => new SmhiService(),
    call: s => (s as SmhiService).getFile('high', 98230, 'latest-months'),
    body: () => text('smhi/recent-high-98230.csv')
  },
  {
    name: 'meteoswiss getStations',
    message: 'MeteoSwiss request timed out',
    make: () => new MeteoSwissService(),
    call: s => (s as MeteoSwissService).getStations(),
    body: () => bytes('meteoswiss/stations.csv')
  },
  {
    name: 'meteoswiss getFile',
    message: 'MeteoSwiss request timed out',
    make: () => new MeteoSwissService(),
    call: s => (s as MeteoSwissService).getFile('BER', 'recent'),
    body: () => bytes('meteoswiss/ber-recent.csv')
  },
  {
    name: 'dwd getStations',
    message: 'German station list request timed out',
    make: () => new DwdObservationsService(),
    call: s => (s as DwdObservationsService).getStations(),
    body: () => bytes('dwd-observations/stations.txt'),
    // The list keeps stations by their end date, and the fixture was recorded at this instant.
    receivedAt: Date.UTC(2026, 11, 27, 17, 44)
  },
  {
    name: 'dwd getFile temperature',
    message: 'German station temperatures request timed out',
    make: () => new DwdObservationsService(),
    call: s => (s as DwdObservationsService).getFile('temperature', '00433'),
    body: () => bytes('dwd-observations/tu_00433.zip')
  },
  {
    name: 'dwd getFile wind',
    message: 'German station winds request timed out',
    make: () => new DwdObservationsService(),
    call: s => (s as DwdObservationsService).getFile('wind', '00433'),
    body: () => bytes('dwd-observations/ff_00433.zip')
  },
  {
    name: 'dwd getFile precipitation',
    message: 'German station precipitation request timed out',
    make: () => new DwdObservationsService(),
    call: s => (s as DwdObservationsService).getFile('precipitation', '00433'),
    body: () => bytes('dwd-observations/rr_00433.zip')
  },
  {
    name: 'arso getStations',
    message: 'Slovenian station list request timed out',
    make: () => new ArsoObservationsService(),
    call: s => (s as ArsoObservationsService).getStations(),
    body: () => text('arso-observations/list.xml')
  },
  {
    name: 'arso getValues',
    message: 'Slovenian station readings request timed out',
    make: () => new ArsoObservationsService(),
    call: s => (s as ArsoObservationsService).getValues(LJUBLJANA_STATION),
    body: () => text('arso-observations/ljubljana.xml')
  },
  {
    name: 'chmi daily getPlaces',
    message: 'Czech daily station places request timed out',
    make: () => new ChmiDailyService(),
    call: s => (s as ChmiDailyService).getPlaces(),
    body: () => chmiPlaces()
  },
  {
    name: 'chmi daily getTemperatureStations',
    message: 'Czech daily temperature file list request timed out',
    make: () => new ChmiDailyService(),
    call: s => (s as ChmiDailyService).getTemperatureStations(),
    body: () => temperaturePage()
  },
  {
    name: 'chmi daily getPrecipitationStations',
    message: 'Czech daily precipitation file list request timed out',
    make: () => new ChmiDailyService(),
    call: s => (s as ChmiDailyService).getPrecipitationStations(),
    body: () => precipitationPage()
  },
  {
    name: 'chmi daily getMonthFiles',
    message: 'Czech daily month file list request timed out',
    make: () => new ChmiDailyService(),
    call: s => (s as ChmiDailyService).getMonthFiles(),
    body: () => monthPage()
  },
  {
    name: 'chmi daily getHistory',
    message: 'Czech daily history file request timed out',
    make: () => new ChmiDailyService(),
    call: s => (s as ChmiDailyService).getHistory('0-20000-0-11520', 'SRA'),
    body: () => libusCsv('SRA')
  },
  {
    name: 'chmi daily getMonth',
    message: 'Czech daily month file request timed out',
    make: () => new ChmiDailyService(),
    call: s => (s as ChmiDailyService).getMonth('0-20000-0-11520', '202612', ''),
    body: () => libusMonth()
  },
  {
    name: 'chmi getStations',
    message: 'Czech station list request timed out',
    make: () => new ChmiObservationsService(),
    call: s => (s as ChmiObservationsService).getStations(),
    body: () => json('chmi-observations/stations.json')
  },
  {
    name: 'chmi getQuantities',
    message: 'Czech station quantities request timed out',
    make: () => new ChmiObservationsService(),
    call: s => (s as ChmiObservationsService).getQuantities(),
    body: () => json('chmi-observations/quantities.json')
  },
  {
    name: 'chmi getValues',
    message: 'Czech station readings request timed out',
    make: () => new ChmiObservationsService(),
    call: s => (s as ChmiObservationsService).getValues('0-20000-0-11520'),
    body: () => json('chmi-observations/libus-20261227.json')
  },
  {
    name: 'chmi rivers getStations',
    message: 'Czech river station list request timed out',
    make: () => new ChmiRiversService(),
    call: s => (s as ChmiRiversService).getStations(),
    body: () => json('chmi-rivers/stations-cut.json')
  },
  {
    name: 'chmi rivers getReadings',
    message: 'Czech river readings request timed out',
    make: () => new ChmiRiversService(),
    call: s => (s as ChmiRiversService).getReadings('0-203-1-200600'),
    body: () => json('chmi-rivers/200600.json')
  },
  {
    name: 'lvgmc getRows',
    message: 'Latvian station readings request timed out',
    make: () => new LvgmcObservationsService(),
    call: s => (s as LvgmcObservationsService).getRows(),
    body: () => json('lvgmc-observations/readings.json')
  },
  {
    name: 'lvgmc getStations',
    message: 'Latvian station list request timed out',
    make: () => new LvgmcObservationsService(),
    call: s => (s as LvgmcObservationsService).getStations(),
    body: () => json('lvgmc-observations/stations.json'),
    // The list keeps stations by their dates, and the fixture was recorded at this instant.
    receivedAt: Date.UTC(2026, 11, 28, 0, 38)
  },
  {
    name: 'lvgmcRivers getStations',
    message: 'Latvian river station list request timed out',
    make: () => new LvgmcRiversService(),
    call: s => (s as LvgmcRiversService).getStations(),
    body: () => json('lvgmc-rivers/stations.json'),
    // The list keeps stations by their dates.
    receivedAt: Date.UTC(2026, 11, 28, 23, 14)
  },
  {
    name: 'lvgmcRivers getReadings',
    message: 'Latvian river readings request timed out',
    make: () => new LvgmcRiversService(),
    call: s => (s as LvgmcRiversService).getReadings(),
    body: () => json('lvgmc-rivers/readings.json')
  },
  {
    name: 'south tyrol getRows',
    message: 'South Tyrolean station readings request timed out',
    make: () => new SouthTyrolObservationsService(),
    call: s => (s as SouthTyrolObservationsService).getRows(),
    body: () => json('south-tyrol-observations/sensors.json')
  },
  {
    name: 'south tyrol getStations',
    message: 'South Tyrolean station list request timed out',
    make: () => new SouthTyrolObservationsService(),
    call: s => (s as SouthTyrolObservationsService).getStations(),
    body: () => json('south-tyrol-observations/stations.json')
  },
  {
    name: 'trentino getStations',
    message: 'Trentino station list request timed out',
    make: () => new TrentinoObservationsService(),
    call: s => (s as TrentinoObservationsService).getStations(),
    body: () => text('trentino-observations/stations.xml')
  },
  {
    name: 'trentino getValues',
    message: 'Trentino station readings request timed out',
    make: () => new TrentinoObservationsService(),
    call: s => (s as TrentinoObservationsService).getValues('T0129'),
    body: () => text('trentino-observations/trento-laste.xml')
  },
  {
    name: 'rmi getRows',
    message: 'Belgian station readings request timed out',
    make: () => new RmiObservationsService(),
    call: s => (s as RmiObservationsService).getRows(),
    body: () => json('rmi-observations/readings.json'),
    receivedAt: RMI_RECORDED
  },
  {
    name: 'rmi getStations',
    message: 'Belgian station list request timed out',
    make: () => new RmiObservationsService(),
    call: s => (s as RmiObservationsService).getStations(),
    body: () => json('rmi-observations/stations.json'),
    // The list keeps stations by their dates.
    receivedAt: RMI_RECORDED
  },
  {
    name: 'wis2 getReadingsNear',
    message: 'WIS2 station reports request timed out',
    make: () => new Wis2ObservationsService(),
    call: s => (s as Wis2ObservationsService).getReadingsNear(-28.42, 21.26),
    body: () => json('wis2/south-africa.json')
  },
  {
    name: 'meteogate getStations',
    message: 'Dutch station list request timed out',
    make: () => new MeteoGateObservationsService(HUB_NETHERLANDS),
    call: s => (s as MeteoGateObservationsService).getStations(),
    body: () => json('meteogate-observations/netherlands.json')
  },
  {
    name: 'meteogate getHeights',
    message: 'Norwegian station heights request timed out',
    make: () => new MeteoGateObservationsService(HUB_NORWAY),
    call: s => (s as MeteoGateObservationsService).getHeights([BLINDERN]),
    body: () => ({ elevation: [90] })
  },
  {
    name: 'meteogate getValues',
    message: 'Norwegian station readings request timed out',
    make: () => new MeteoGateObservationsService(HUB_NORWAY),
    call: s => (s as MeteoGateObservationsService).getValues(BLINDERN),
    body: () => json('meteogate-observations/blindern.json')
  },
  {
    name: 'smhi-current getValues temperature',
    message: 'Swedish station temperatures request timed out',
    make: () => new SmhiCurrentService(),
    call: s => (s as SmhiCurrentService).getValues('temperature'),
    body: () => json('smhi-current/1.json')
  },
  {
    name: 'smhi-current getValues wind',
    message: 'Swedish station winds request timed out',
    make: () => new SmhiCurrentService(),
    call: s => (s as SmhiCurrentService).getValues('wind'),
    body: () => json('smhi-current/4.json')
  },
  {
    name: 'smhi-current getValues direction',
    message: 'Swedish station wind directions request timed out',
    make: () => new SmhiCurrentService(),
    call: s => (s as SmhiCurrentService).getValues('direction'),
    body: () => json('smhi-current/3.json')
  },
  {
    name: 'smhi-current getValues humidity',
    message: 'Swedish station humidities request timed out',
    make: () => new SmhiCurrentService(),
    call: s => (s as SmhiCurrentService).getValues('humidity'),
    body: () => json('smhi-current/6.json')
  },
  {
    name: 'smhi-current getValues precipitation',
    message: 'Swedish station precipitation request timed out',
    make: () => new SmhiCurrentService(),
    call: s => (s as SmhiCurrentService).getValues('precipitation'),
    body: () => json('smhi-current/7.json')
  },
  {
    name: 'meteoswiss-current getRows',
    message: 'Swiss station readings request timed out',
    make: () => new MeteoSwissCurrentService(new MeteoSwissService()),
    call: s => (s as MeteoSwissCurrentService).getRows(),
    body: () => bytes('meteoswiss-current/vqha80.csv')
  },
  {
    name: 'eccc-city-forecast getForecastsNear',
    message: 'ECCC city forecast request timed out',
    make: () => new EcccCityForecastService(),
    call: s => (s as EcccCityForecastService).getForecastsNear(45.42, -75.7),
    body: () => json('eccc-city-forecast/ottawa.json')
  },
  {
    name: 'nws-smoke getForecast',
    message: 'NWS smoke forecast request timed out',
    make: () => new SmokeForecastService(),
    call: s => (s as SmokeForecastService).getForecast(29.78, -93.78, 'conus'),
    body: () => json('nws-smoke/sabine-pass.json')
  },
  {
    name: 'nve avalanche getRegions',
    message: AVALANCHE_TIMED_OUT,
    make: () => new AvalancheForecastService(),
    call: s => (s as AvalancheForecastService).getRegions(),
    body: () => recordedNve().regions
  },
  {
    name: 'nve avalanche getRegionDays',
    message: AVALANCHE_TIMED_OUT,
    make: () => new AvalancheForecastService(),
    call: s => (s as AvalancheForecastService).getRegionDays(3003, ['2026-12-26', '2026-12-27', '2026-12-28']),
    body: () => recordedNve().nordenskioldLand
  },
  {
    name: 'slf getBulletin',
    message: SLF_TIMED_OUT,
    make: () => new SlfBulletinService(),
    call: s => (s as SlfBulletinService).getBulletin(),
    body: () => recordedSlf()
  },
  {
    name: 'met malaysia getWarnings',
    message: MALAYSIA_TIMED_OUT,
    make: () => new MetMalaysiaWarningsService(),
    call: s => (s as MetMalaysiaWarningsService).getWarnings(),
    body: () => recordedMalaysia('2026-12-29T08:40Z')
  },
  {
    name: 'regional avalanche getBulletin',
    message: REGIONAL_AVALANCHE_TIMED_OUT,
    make: () => new RegionalAvalancheService(),
    call: s => (s as RegionalAvalancheService).getBulletin('AT-07'),
    body: () => recordedCaaml()
  },
  {
    name: 'nve landslide getFeed',
    message: LANDSLIDE_TIMED_OUT,
    make: () => new LandslideWarningsService(),
    call: s => (s as LandslideWarningsService).getFeed({ from: '2025-10-23', to: '2025-10-26' }),
    body: () => landslideXml('feed-october')
  },
  {
    name: 'nve landslide getDocument',
    message: LANDSLIDE_TIMED_OUT,
    make: () => new LandslideWarningsService(),
    call: s => (s as LandslideWarningsService).getDocument({ identifier: ID.orange }),
    body: () => landslideXml('584701')
  },
  {
    name: 'cpc-drought-outlook getMonthly',
    message: 'NOAA monthly drought outlook request timed out',
    make: () => new CpcDroughtOutlookService(),
    call: s => (s as CpcDroughtOutlookService).getMonthly(39.74, -104.99),
    body: () => ({ features: [{ attributes: { outlook: 'Persistence', fcst_date: '11/30/2026', target: 'Dec 2026' } }] })
  },
  {
    name: 'cpc-drought-outlook getSeasonal',
    message: 'NOAA seasonal drought outlook request timed out',
    make: () => new CpcDroughtOutlookService(),
    call: s => (s as CpcDroughtOutlookService).getSeasonal(39.74, -104.99),
    body: () => ({ features: [{ attributes: { outlook: 'Improvement', fcst_date: '12/17/2026', target: 'March 31' } }] })
  },
  {
    name: 'ea-rain getStations',
    message: 'Environment Agency rainfall request timed out',
    make: () => new EaRainfallService(),
    call: s => (s as EaRainfallService).getStations(),
    body: () => json('ea-rainfall/stations.json')
  },
  {
    name: 'ea-rain getReadings',
    message: 'Environment Agency rainfall request timed out',
    make: () => new EaRainfallService(),
    call: s =>
      (s as EaRainfallService).getReadings({
        ref: '592860',
        measureId: 'http://environment.data.gov.uk/flood-monitoring/id/measures/592860-rainfall-tipping_bucket_raingauge-t-15_min-mm'
      }),
    body: () => json('ea-rainfall/readings-592860.json')
  }
];

/** What the site gives today when its request times out: no budget, an axios-like rejection. */
function timeoutRejection(): Error {
  return Object.assign(new Error('timeout of 30000ms exceeded'), {
    code: 'ECONNABORTED',
    isAxiosError: true
  });
}

interface Outcome {
  ctor: unknown;
  message: string;
  logged: boolean;
  warn: unknown[][];
  error: unknown[][];
}

async function captureFailure(run: () => Promise<unknown>): Promise<Outcome> {
  vi.mocked(logger.warn).mockClear();
  vi.mocked(logger.error).mockClear();
  const caught = await run().then(
    () => undefined,
    (e: unknown) => e
  );
  expect(caught).toBeInstanceOf(Error);
  const err = caught as Error;
  return {
    ctor: err.constructor,
    message: err.message,
    logged: wasLogged(err),
    warn: vi.mocked(logger.warn).mock.calls.map(c => [...c]),
    error: vi.mocked(logger.error).mock.calls.map(c => [...c])
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  mockGet.mockReset();
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(SITES)('$name', site => {
  it('(1) parity: a spent budget answers as the request timeout does, with no request', async () => {
    mockGet.mockRejectedValue(timeoutRejection());
    const reference = await captureFailure(() => site.call(site.make()));
    expect(reference.message).toBe(site.message);
    expect(reference.warn.length + reference.error.length).toBeGreaterThan(0);
    expect(mockGet).toHaveBeenCalledTimes(1);

    mockGet.mockClear();
    const subject = await captureFailure(() =>
      runWithToolBudget(0, () => site.call(site.make()))
    );
    expect(subject.ctor).toBe(reference.ctor);
    expect(subject.message).toBe(reference.message);
    expect(subject.logged).toBe(reference.logged);
    expect(subject.warn).toEqual(reference.warn);
    expect(subject.error).toEqual(reference.error);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('(2) expired wait: the caller times out, a joiner with time left gets the answer', async () => {
    mockGet.mockRejectedValue(timeoutRejection());
    const reference = await captureFailure(() => site.call(site.make()));

    mockGet.mockReset();
    mockGet.mockResolvedValue({ status: 200, data: site.body() });
    if (site.receivedAt !== undefined) vi.spyOn(Date, 'now').mockReturnValue(site.receivedAt);
    const expected = await site.call(site.make());
    if (site.receivedAt !== undefined) vi.mocked(Date.now).mockRestore();

    mockGet.mockReset();
    const upstream = deferred<{ status: number; data: unknown }>();
    mockGet.mockReturnValue(upstream.promise);
    const service = site.make(); // before fake timers (G133)
    vi.useFakeTimers(site.receivedAt === undefined ? {} : { now: site.receivedAt });

    const first = runWithToolBudget(1_000, () => site.call(service), clock).then(
      v => ({ v }),
      (e: unknown) => ({ e })
    );
    const second = runWithToolBudget(55_000, () => site.call(service), clock);
    const secondSettled = vi.fn();
    void second.then(secondSettled, secondSettled);

    vi.mocked(logger.warn).mockClear();
    vi.mocked(logger.error).mockClear();
    await vi.advanceTimersByTimeAsync(1_000);
    const firstResult = await first;
    expect('e' in firstResult).toBe(true);
    const err = (firstResult as { e: Error }).e;
    expect(err.constructor).toBe(reference.ctor);
    expect(err.message).toBe(reference.message);
    expect(wasLogged(err)).toBe(reference.logged);
    expect(vi.mocked(logger.warn).mock.calls.map(c => [...c])).toEqual(reference.warn);
    expect(vi.mocked(logger.error).mock.calls.map(c => [...c])).toEqual(reference.error);
    expect(secondSettled).not.toHaveBeenCalled();

    upstream.resolve({ status: 200, data: site.body() });
    await expect(second).resolves.toEqual(expected);
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});

describe('snotel getSiteData post-processing', () => {
  it('maps a null (no data) answer to undefined for the joiner as for the originator', async () => {
    const upstream = deferred<{ data: unknown }>();
    mockGet.mockReturnValue(upstream.promise);
    const service = new SnotelService();
    const a = service.getSiteData(TRIPLET, NOW);
    const b = runWithToolBudget(55_000, () => service.getSiteData(TRIPLET, NOW));
    upstream.resolve({ data: [] });
    await expect(a).resolves.toBeUndefined();
    await expect(b).resolves.toBeUndefined();
    expect(mockGet).toHaveBeenCalledTimes(1);
  });
});
