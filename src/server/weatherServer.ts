/**
 * Weather MCP Server — server factory.
 *
 * Owns everything needed to answer MCP requests: the sixteen upstream service
 * singletons, the shared schema fragments, TOOL_DEFINITIONS, and the two
 * request handlers (tools/list and tools/call). createWeatherServer() builds a
 * Server with both handlers registered and returns it **unconnected** — the
 * caller chooses the transport.
 *
 * What this module deliberately does NOT do: it does not load `.env` (only the
 * entries do, through src/config/envFile.ts, and never from the caller's cwd),
 * it constructs no transport, and it registers no process signal handler and
 * calls no process.exit. Importing it is therefore inert, with two exceptions:
 * src/config/locale.ts sets Luxon's default language for the process, and
 * `withAnalytics` pulls in the analytics singleton that reads the analytics
 * environment at module load (via loadAnalyticsConfig). A test that imports
 * this module pins ANALYTICS_ENABLED and ANALYTICS_SALT for that reason and no
 * other.
 *
 * The services are module-scope singletons on purpose: two createWeatherServer()
 * calls in one process share one set of upstream caches, which is what a
 * per-session transport wants. src/index.ts (stdio) and src/server/httpApp.ts
 * (HTTP, one Server per request) are the consumers; the factory is not a
 * published API.
 */

// First: it sets the language of every date and time that the modules below print.
import '../config/locale.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  CallToolRequestSchema,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListToolsRequestSchema,
  McpError,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';
import { PROMPT_NAMES, getPrompt, listPrompts, promptArgNames, serverInstructions } from './prompts.js';
import { NOAAService } from '../services/noaa.js';
import { OpenMeteoService } from '../services/openmeteo.js';
import type { ArchiveTableStore } from '../services/archiveTableStore.js';
import { NominatimService, NOMINATIM_MIN_INTERVAL_MS } from '../services/nominatim.js';
import { NCEIService } from '../services/ncei.js';
import { AcisService } from '../services/acis.js';
import { AviationWeatherService } from '../services/aviationWeather.js';
import { MeteoAlarmService } from '../services/meteoalarm.js';
import { GeoMetService } from '../services/geomet.js';
import { NIFCService } from '../services/nifc.js';
import { FIRMSService } from '../services/firms.js';
import { EffisService } from '../services/effis.js';
import { GooglePollenService } from '../services/googlePollen.js';
import { GoogleWeatherService } from '../services/googleWeather.js';
import { NationalCapService } from '../services/nationalCap.js';
import { JmaService } from '../services/jma.js';
import { SmhiService } from '../services/smhi.js';
import { ArsoObservationsService } from '../services/arsoObservations.js';
import { ChmiDailyService } from '../services/chmiDaily.js';
import { ChmiObservationsService } from '../services/chmiObservations.js';
import { ChmiRiversService } from '../services/chmiRivers.js';
import { FoenRiversService } from '../services/foenRivers.js';
import { LvgmcRiversService } from '../services/lvgmcRivers.js';
import { LvgmcObservationsService } from '../services/lvgmcObservations.js';
import { SouthTyrolObservationsService } from '../services/southTyrolObservations.js';
import { TrentinoObservationsService } from '../services/trentinoObservations.js';
import { MeteoGateObservationsService } from '../services/meteoGateObservations.js';
import { RmiDailyService } from '../services/rmiDaily.js';
import { RmiObservationsService } from '../services/rmiObservations.js';
import { Wis2ObservationsService } from '../services/wis2Observations.js';
import { DwdDailyService } from '../services/dwdDaily.js';
import { DwdObservationsService } from '../services/dwdObservations.js';
import { SmhiCurrentService } from '../services/smhiCurrent.js';
import { MeteoSwissService } from '../services/meteoSwiss.js';
import { MeteoSwissCurrentService } from '../services/meteoSwissCurrent.js';
import { EaRainfallService } from '../services/eaRainfall.js';
import { SpcService } from '../services/spc.js';
import { CpcService } from '../services/cpc.js';
import { CpcOutlookService } from '../services/cpcOutlook.js';
import { CoopsService } from '../services/coops.js';
import { NdbcService } from '../services/ndbc.js';
import { ImosService } from '../services/imos.js';
import { ShomService } from '../services/shom.js';
import { UsdmService } from '../services/usdm.js';
import { CpcDroughtOutlookService } from '../services/cpcDroughtOutlook.js';
import { SnotelService } from '../services/snotel.js';
import { NeaSingaporeService } from '../services/neaSingapore.js';
import { NeaTwoHourForecastService } from '../services/neaTwoHourForecast.js';
import { EcccSwobService } from '../services/ecccSwob.js';
import { FmiDailyService } from '../services/fmiDaily.js';
import { DmiDailyService } from '../services/dmiDaily.js';
import { ArsoDailyService } from '../services/arsoDaily.js';
import { EcccDailyService } from '../services/ecccDaily.js';
import { JmaDailyService } from '../services/jmaDaily.js';
import { EstonianDailyService } from '../services/estonianDaily.js';
import { FmiObservationsService } from '../services/fmiObservations.js';
import { DmiObservationsService } from '../services/dmiObservations.js';
import { GeosphereDailyService } from '../services/geosphereDaily.js';
import { GeosphereObservationsService } from '../services/geosphereObservations.js';
import { SmokeForecastService } from '../services/smokeForecast.js';
import { MetMalaysiaService } from '../services/metMalaysia.js';
import { MetMalaysiaWarningsService } from '../services/metMalaysiaWarnings.js';
import { EcccCityForecastService } from '../services/ecccCityForecast.js';
import { SwpcService } from '../services/swpc.js';
import { MetnoService } from '../services/metno.js';
import { MetnoNowcastService } from '../services/metnoNowcast.js';
import { AvalancheForecastService } from '../services/avalancheForecast.js';
import { SlfBulletinService } from '../services/slfBulletin.js';
import { RegionalAvalancheService } from '../services/regionalAvalanche.js';
import { LandslideWarningsService } from '../services/landslideWarnings.js';
import { MetAlertsService } from '../services/metAlerts.js';
import { EnvironmentAgencyService } from '../services/environmentAgency.js';
import { EcccHydrometricService } from '../services/ecccHydrometric.js';
import { EcccAqhiService } from '../services/ecccAqhi.js';
import { PegelonlineService } from '../services/pegelonline.js';
import { HubeauService } from '../services/hubeau.js';
import { SmhiHydroService } from '../services/smhiHydro.js';
import { GeocodingService } from '../services/geocoding.js';
import type { LocationStore } from '../services/locationStore.js';
import { RequestSpacer } from '../utils/requestSpacer.js';
import { HUB_NETHERLANDS, HUB_NORWAY } from '../utils/meteoGateObservations.js';
import { runWithToolBudget, toolBudgetMs } from '../utils/toolBudget.js';
import { runWithCallerAudience } from '../utils/callerAudience.js';
import { CacheConfig } from '../config/cache.js';
import { toolConfig, TOOL_METADATA, TOOL_NAMES, type ToolName } from '../config/tools.js';
import { getDefaultLocation } from '../config/defaultLocation.js';
import { logger, describeErrorForLogging, isPiiLoggingEnabled } from '../utils/logger.js';
import { CallerInputError, formatErrorForUser } from '../errors/ApiError.js';
import { criticalAlertBannerFromError } from '../handlers/criticalAlertBanner.js';
import { handleGetForecast } from '../handlers/forecastHandler.js';
import { handleGetCurrentConditions } from '../handlers/currentConditionsHandler.js';
import { handleGetAlerts } from '../handlers/alertsHandler.js';
import { handleGetHistoricalWeather } from '../handlers/historicalWeatherHandler.js';
import { handleCheckServiceStatus } from '../handlers/statusHandler.js';
import { handleSearchLocation } from '../handlers/locationHandler.js';
import { handleGetAirQuality } from '../handlers/airQualityHandler.js';
import { handleGetMarineConditions } from '../handlers/marineConditionsHandler.js';
import { handleGetWeatherImagery } from '../handlers/weatherImageryHandler.js';
import { handleGetLightningActivity } from '../handlers/lightningHandler.js';
import { handleGetRiverConditions } from '../handlers/riverConditionsHandler.js';
import { handleGetWildfireInfo } from '../handlers/wildfireHandler.js';
import { handleGetAviationWeather } from '../handlers/aviationWeatherHandler.js';
import { handleGetSpaceWeather } from '../handlers/spaceWeatherHandler.js';
import { handleGetAgriculturalWeather } from '../handlers/agriculturalWeatherHandler.js';
import { handleGetClimateTrend } from '../handlers/climateTrendHandler.js';
import { handleGetWeatherSummary } from '../handlers/weatherSummaryHandler.js';
import {
  handleSaveLocation,
  handleListSavedLocations,
  handleGetSavedLocation,
  handleRemoveSavedLocation
} from '../handlers/savedLocationsHandler.js';
import { withAnalytics } from '../analytics/index.js';
import { separateLines, separateResultLines } from '../utils/answerLines.js';
import { VERSION } from '../utils/version.js';
import {
  FORECAST_SOURCES,
  CURRENT_CONDITIONS_SOURCES,
  SUMMARY_SOURCES,
  RIVER_SOURCES,
  WILDFIRE_SOURCES,
  quoteCallerValue
} from '../utils/validation.js';
import { assertPlaceArgumentsDeclared } from '../utils/locationResolver.js';
import { withoutToolsThatAreOff } from '../utils/toolMention.js';

/**
 * Server information
 *
 * SERVER_VERSION comes from src/utils/version.ts, which reads package.json by
 * the one relative path that resolves from every build output. A private read
 * of `../package.json` from this directory would resolve to dist/package.json,
 * which does not exist.
 */
export const SERVER_NAME = 'weather-mcp';
export const SERVER_VERSION = VERSION;

/**
 * Initialize the NOAA service
 */
const noaaService = new NOAAService({
  userAgent: `weather-mcp/${SERVER_VERSION} (https://github.com/weather-mcp/weather-mcp)`
});

/**
 * Initialize the Open-Meteo service for historical data
 * No API key required - free for non-commercial use
 */
const openMeteoService = new OpenMeteoService();

/**
 * Give the Open-Meteo service its on-disk archive table store. Called by the entries only
 * (when caching and the disk cache are both enabled); the factory never attaches one.
 */
export function attachArchiveTableStore(store: ArchiveTableStore): void {
  openMeteoService.useArchiveTableStore(store);
}

// Both Nominatim clients — reverse lookup and geocoding — draw on this one budget.
// The budget is per process; see nominatim.ts.
const nominatimSpacer = new RequestSpacer(NOMINATIM_MIN_INTERVAL_MS);

/**
 * Initialize the Nominatim service for geocoding
 * No API key required - uses OpenStreetMap data
 * Better coverage for small towns and villages than GeoNames
 * Rate limited to 1 request/second as per OSM usage policy, shared with the geocoder
 */
const nominatimService = new NominatimService({ spacer: nominatimSpacer });

/**
 * Initialize the Environment Agency service for Great Britain river gauges
 * No API key required - Open Government Licence v3, keyless
 */
const environmentAgencyService = new EnvironmentAgencyService();

/**
 * Initialize the ECCC hydrometric service for Canada river gauges
 * No API key required - Data Server End-use Licence, keyless
 */
const ecccHydrometricService = new EcccHydrometricService();
const ecccAqhiService = new EcccAqhiService();

/**
 * Initialize the WSV PEGELONLINE service for the German river gauges in get_river_conditions.
 * No API key required - Data licence Germany Zero 2.0 (DL-DE Zero 2.0), keyless
 */
const pegelonlineService = new PegelonlineService();

/**
 * Initialize the Hub'Eau service for the French river gauges in get_river_conditions.
 * No API key required - Licence Ouverte (Etalab), keyless
 */
const hubeauService = new HubeauService();

/**
 * Initialize the SMHI hydrology service for the measured river flow in Sweden in get_river_conditions.
 * No API key required - CC BY 4.0, keyless
 */
const smhiHydroService = new SmhiHydroService();

/**
 * Initialize the CHMI river gauge service for the measured river gauges in Czechia in get_river_conditions.
 * No API key required - CC BY 4.0, keyless. No coordinate is sent, only station numbers
 */
const chmiRiversService = new ChmiRiversService();

/**
 * Initialize the FOEN and LVĢMC services for the measured gauges in Switzerland and Latvia in get_river_conditions.
 * No API key required, keyless. No coordinate is sent; FOEN gets station numbers
 */
const nationalGaugeSources = [new FoenRiversService(), new LvgmcRiversService()];

/**
 * Initialize the NCEI service for climate normals (optional)
 * Requires free API token from https://www.ncdc.noaa.gov/cdo-web/token
 * Falls back to Open-Meteo computed normals if not configured
 */
const nceiService = new NCEIService();

/**
 * Initialize the ACIS service for US daily temperature records (optional)
 * Keyless (no signup) — appends a record high/low line to the include_normals
 * output of get_forecast and get_current_conditions for US locations.
 */
const acisService = new AcisService();

/**
 * Initialize the Aviation Weather service (aviationweather.gov, the AWC data API)
 * Keyless (no signup) — one instance backs source="metar" on get_current_conditions,
 * which returns real station instrument readings at airports worldwide, the
 * airport section below a model answer there (never in the summary), and every
 * request of get_aviation_weather (station info, TAF, METAR, SIGMET, G-AIRMET, PIREP).
 */
const aviationWeatherService = new AviationWeatherService();

/**
 * Initialize the MeteoAlarm service for European weather warnings
 * Keyless — per-country CAP JSON feeds aggregating the official warnings of
 * the European national meteorological services (EUMETNET MeteoAlarm).
 */
const meteoAlarmService = new MeteoAlarmService();

/**
 * Initialize the MSC GeoMet service for Canadian weather alerts
 * Keyless — Environment and Climate Change Canada's OGC API Features
 * weather-alerts collection.
 */
const geoMetService = new GeoMetService();

/**
 * Initialize the NIFC service for wildfire data
 * No API key required - uses public ArcGIS REST API
 */
const nifcService = new NIFCService();

/**
 * Initialize the NASA FIRMS service for global satellite fire detections.
 * No API key required — keyless regional flat files serve 24 h data
 * globally; an optional FIRMS_MAP_KEY upgrades to targeted Area-API bbox
 * queries with day_range up to 5.
 */
const firmsService = new FIRMSService();

/**
 * Initialize the Copernicus EFFIS service for the fire danger forecast in get_wildfire_info.
 * Keyless; asked only below a FIRMS answer, for points in its box.
 */
const effisService = new EffisService();

/**
 * Initialize the Google Pollen API service for global pollen data fallback.
 * Optional keyed global pollen fallback; without GOOGLE_POLLEN_API_KEY the
 * service is never called and European pollen via CAMS continues to work unchanged.
 */
const googlePollenService = new GooglePollenService();

/**
 * Initialize the national CAP alert services for India (NDMA SACHET), the
 * Philippines (PAGASA), Indonesia (BMKG), Mexico (SMN-CONAGUA), Colombia (IDEAM),
 * Saudi Arabia (NCM), New Zealand (MetService), Brazil (INMET), Argentina (SMN), Thailand (TMD),
 * the Solomon Islands (Solomon Islands Meteorological Service), the Turks and Caicos Islands
 * (TCI Emergency Alerts), Botswana (Department of Meteorological Services), Belize (National
 * Meteorological Service), Madagascar (Météo Madagascar), Nigeria (NiMet), Costa Rica (IMN),
 * Ecuador (INAMHI), Panama (IMHPA), Paraguay (DMH-DINAC), Libya (National Meteorological
 * Center), Qatar (Civil Aviation Authority), Bahrain (Meteorological Directorate), Tanzania
 * (Meteorological Authority), Cameroon (National Meteorology Department), Egypt
 * (Meteorological Authority), the Dominican Republic (INDOMET) and Algeria (Office National de la Météorologie). Keyless jurisdictional authorities, so they sit ahead of
 * the Google branch in get_alerts routing exactly as NOAA/ECCC/MeteoAlarm do; no API key required.
 */
const nationalCapService = new NationalCapService();

/**
 * Initialize the JMA (Japan Meteorological Agency) warning service.
 *
 * Japan is a keyless jurisdictional authority like NOAA, ECCC, MeteoAlarm and
 * the national CAP feeds, so it sits ahead of the Google branch in get_alerts
 * routing; no API key required. Warnings are matched to the requested point
 * through a committed class10 area geometry artifact (src/data/jmaAreas.ts).
 */
const jmaService = new JmaService();

/**
 * Initialize the MET Norway Locationforecast service.
 *
 * Not a source any caller can ask for: it answers only when Open-Meteo fails
 * transiently on an `auto`-routed non-US `get_forecast`, so the tool schema is
 * unchanged and no `source` value names it. Keyless, and passed to **both**
 * public paths through the forecast handler — `get_forecast` and
 * `get_weather_summary`. Passing it to only the first would leave the fallback
 * dead on the path a default install actually exercises.
 */
const metnoService = new MetnoService();
/**
 * MET Norway's radar nowcast (keyless, CC BY 4.0): asked first by `get_forecast` with `granularity: "minutely"` in
 * Norway, Sweden, Finland, Åland and Denmark on `source: "auto"`. Passed to `get_forecast` only: the summary has no
 * minutely view.
 */
const metnoNowcastService = new MetnoNowcastService();
/** MET Norway's own warnings for Norway, Svalbard and Jan Mayen: passed to get_alerts and to the summary (G19). */
const metAlertsService = new MetAlertsService();
/** NVE's avalanche danger for Norway and Svalbard: passed to get_alerts and to the summary (G19). */
const avalancheForecastService = new AvalancheForecastService();
/** SLF's avalanche danger for Switzerland: passed to get_alerts and to the summary (G19). */
const slfBulletinService = new SlfBulletinService();
/** The avalanche danger of the warning services of Austria, South Tyrol and Trentino: passed to get_alerts and to the summary (G19). */
const regionalAvalancheService = new RegionalAvalancheService();

/** NVE's landslide warnings for mainland Norway: passed to get_alerts and to the summary (G19). */
const landslideWarningsService = new LandslideWarningsService();
/** NVE's flood warnings there, asked only when MeteoAlarm's list failed: passed to both in the same way (G19). */
const floodWarningsService = new LandslideWarningsService({ hazard: 'flood' });
// The SPC day files and storm-report files: passed to get_forecast (outlook line) and
// get_historical_weather (storm-report section) only, never to the summary.
const spcService = new SpcService();
// The CPC ENSO discussion page: passed to get_forecast only (the seasonal ENSO line),
// never to the summary, which does not forward granularity.
const cpcService = new CpcService();
const cpcOutlookService = new CpcOutlookService();
// MET Malaysia district forecasts (data.gov.my, keyless, CC BY 4.0): passed to get_forecast
// only (the MET Malaysia district forecast section), never to the summary. No coordinate is sent.
const metMalaysiaService = new MetMalaysiaService();

// MET Malaysia's weather warnings (data.gov.my, keyless, CC BY 4.0): passed to get_alerts and
// get_weather_summary. One national list, nothing about the place sent.
const malaysiaWarningsService = new MetMalaysiaWarningsService();
// NOAA CO-OPS tides and water levels, and NDBC buoy observations: passed to
// get_marine_conditions only (its observed-water section), never to the summary.
const coopsService = new CoopsService();
const ndbcService = new NdbcService();
// Australian wave buoys (IMOS/AODN, keyless, CC BY 4.0): passed to get_marine_conditions
// only (its observed-water section), never to the summary. No coordinate is sent.
const imosService = new ImosService();
// French tide gauges (Shom REFMAR, keyless, Licence Ouverte 2.0): passed to get_marine_conditions
// only (its observed-water section), never to the summary. No coordinate is sent.
const shomService = new ShomService();
// The US Drought Monitor and its Census county lookup: passed to
// get_current_conditions only (the include_fire_weather drought line), never to
// the summary, which never asks for fire weather.
const usdmService = new UsdmService();
// NOAA CPC drought outlook maps (NWS map services, keyless, public domain): passed to
// get_current_conditions only (the include_fire_weather drought outlook line), never to the summary.
// The request sends the 2 dp point, and only after the Census has named a US county.
const cpcDroughtOutlookService = new CpcDroughtOutlookService();
// USDA NRCS SNOTEL (AWDB): passed to get_current_conditions only (the Mountain
// Snowpack section), never to the summary, which does not reach it.
const snotelService = new SnotelService();
// NEA Singapore readings (data.gov.sg, keyless, Singapore Open Data Licence 1.0): passed to
// get_current_conditions (the Measured in Singapore section) and get_air_quality (the PSI and PM2.5
// section), never to the summary. No coordinate is sent.
const neaSingaporeService = new NeaSingaporeService();
// NEA's two-hour forecast for Singapore (the v1 address of data.gov.sg, keyless, Singapore Open Data
// Licence 1.0): passed to get_forecast only (the NEA two-hour forecast section), never to the summary.
// No coordinate is sent.
const neaTwoHourForecastService = new NeaTwoHourForecastService();
// ECCC hourly station readings (SWOB on MSC GeoMet, keyless, ECCC Data Server End-use Licence):
// passed to get_current_conditions only (the Measured nearby section), never to the summary.
// The request sends a box around the 2 dp point.
const ecccSwobService = new EcccSwobService();

// NOAA's smoke forecast (NWS image service, keyless, public domain): passed to get_air_quality only,
// never to the summary. The request sends the 2 dp point.
const smokeForecastService = new SmokeForecastService();
// Environment Canada's city forecasts (MSC GeoMet, keyless, ECCC Data Server End-use Licence):
// passed to get_forecast only (the Environment Canada forecast section), never to the summary.
// The request sends a box around the 2 dp point.
const ecccCityForecastService = new EcccCityForecastService();
// SMHI daily station values for Sweden (opendata-download-metobs.smhi.se, keyless, CC BY 4.0):
// passed to get_historical_weather only (the Measured by SMHI stations section), never to the
// summary, which does not reach that tool. No coordinate is sent, only a station number.
const smhiService = new SmhiService();
// MeteoSwiss daily station values for Switzerland (data.geo.admin.ch, keyless, CC BY 4.0):
// passed to get_historical_weather (the Measured by MeteoSwiss stations section), never to the
// summary. Its two station lists also serve the current values below. No coordinate is sent, only
// a station code.
const meteoSwissService = new MeteoSwissService();
// GeoSphere Austria daily station values (dataset.api.hub.geosphere.at, keyless, CC BY 4.0): passed to
// get_historical_weather only (the Measured by GeoSphere Austria stations section), never to the summary.
// No coordinate is sent, only station numbers and dates.
const geosphereDailyService = new GeosphereDailyService();
// DWD daily station values for Germany (opendata.dwd.de, keyless, CC BY 4.0): passed to
// get_historical_weather only (the Measured by DWD stations section), never to the summary.
// No coordinate is sent, only a station number and the days in a file's name.
const dwdDailyService = new DwdDailyService();
// RMI daily station values for Belgium (opendata.meteo.be, keyless, RMI's own terms: free reuse with RMI named):
// passed to get_historical_weather only (the Measured by RMI stations section), never to the summary.
// No coordinate and no station is sent, only two dates.
const rmiDailyService = new RmiDailyService();
// CHMI daily station values for Czechia (opendata.chmi.cz, keyless, CC BY 4.0): passed to
// get_historical_weather only (the Measured by CHMI stations section), never to the summary.
// No coordinate is sent, only station numbers and months.
const chmiDailyService = new ChmiDailyService();
// FMI daily station values for Finland (opendata.fmi.fi, keyless, CC BY 4.0): passed to
// get_historical_weather only (the Measured by FMI stations section), never to the summary.
// No coordinate of a place is sent, only station numbers, dates and one fixed box around the country.
const fmiDailyService = new FmiDailyService();
// DMI daily station values for Denmark and Greenland (opendataapi.dmi.dk, keyless, CC BY 4.0): passed to
// get_historical_weather only (the Measured by DMI stations section), never to the summary.
// No coordinate is sent, only station numbers and dates.
const dmiDailyService = new DmiDailyService();
// ARSO daily station values for Slovenia (meteo.arso.gov.si, keyless, ARSO's own terms: free reuse with ARSO named):
// passed to get_historical_weather only (the Measured by ARSO stations section), never to the summary.
// No coordinate is sent, only station numbers and dates.
const arsoDailyService = new ArsoDailyService();
// ECCC daily station values for Canada (MSC GeoMet, keyless, ECCC Data Server End-use Licence): passed to
// get_historical_weather only (the Measured at climate stations section), never to the summary.
// No coordinate is sent, only a station number and dates.
const ecccDailyService = new EcccDailyService();
// JMA daily station values for Japan (month pages of its past weather search, keyless, Public Data License 1.0): passed to
// get_historical_weather only (the Measured by JMA stations section), never to the summary.
// No coordinate is sent, only the numbers of a station and its area, a year and a month.
const jmaDailyService = new JmaDailyService();
// Daily station values of the Estonian Environment Agency (keskkonnaandmed.envir.ee, keyless, CC BY 4.0): passed to
// get_historical_weather only (the Measured by Estonian Environment Agency stations section), never to the summary.
// No coordinate is sent, only a station code, years and months.
const estonianDailyService = new EstonianDailyService();
// Measured station readings of twelve national services and of the provinces of South Tyrol and Trento (keyless; CC BY 4.0, but ARSO and RMI under their own terms
// and LVĢMC and South Tyrol under CC0 1.0): passed to get_current_conditions only (the Measured nearby section, on the Open-Meteo
// path), one provider for each place. SMHI, MeteoSwiss, DWD, ARSO, CHMI, LVĢMC, RMI, South Tyrol, Trentino and
// EUMETNET's MeteoGate hub (KNMI, MET Norway) get no coordinate; DWD, ARSO, CHMI, Trentino and the hub get a station number, and
// Open-Meteo gets the places of the hub's stations, for their terrain heights.
const measuredSources = {
  fmi: new FmiObservationsService(),
  dmi: new DmiObservationsService(),
  geosphere: new GeosphereObservationsService(),
  smhi: new SmhiCurrentService(),
  meteoswiss: new MeteoSwissCurrentService(meteoSwissService),
  dwd: new DwdObservationsService(),
  arso: new ArsoObservationsService(),
  chmi: new ChmiObservationsService(),
  lvgmc: new LvgmcObservationsService(),
  rmi: new RmiObservationsService(),
  knmi: new MeteoGateObservationsService(HUB_NETHERLANDS),
  metno: new MeteoGateObservationsService(HUB_NORWAY),
  southtyrol: new SouthTyrolObservationsService(),
  trentino: new TrentinoObservationsService()
};
// Station reports for 50 countries through WIS2, from ECCC's Global Replay (wis2-grep.weather.gc.ca, keyless;
// WMO core data, free with no conditions): passed to get_current_conditions only, on the Open-Meteo path, never to the
// summary. The request carries a box of 26 km around the 2 dp point.
const wis2Service = new Wis2ObservationsService();
// Environment Agency rain gauges in England (environment.data.gov.uk, keyless, OGL v3): passed to
// get_historical_weather only (the Measured rain nearby section), never to the summary. No coordinate
// is sent, only a gauge number.
const eaRainfallService = new EaRainfallService();
// NOAA SWPC (OVATION aurora grid, planetary Kp, NOAA scales): passed to get_space_weather
// only, never to the summary or a prompt. Keyless; no coordinate is sent.
const swpcService = new SwpcService();

/**
 * Initialize the Google Weather API service for global alerts fallback.
 * Optional keyed alerts fallback for the "elsewhere" branch of get_alerts; without
 * GOOGLE_WEATHER_API_KEY the keyless authorities are entirely unaffected — NOAA,
 * ECCC, MeteoAlarm, the national CAP feeds of India, the Philippines,
 * Indonesia, Mexico, Colombia, Saudi Arabia, New Zealand, Brazil, Argentina, Thailand, the
 * Solomon Islands, the Turks and Caicos Islands, Botswana, Belize, Madagascar, Nigeria,
 * Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon, Egypt, Algeria and the
 * Dominican Republic (where a key adds Google's list below the feed's), JMA
 * in Japan and MET Malaysia in Malaysia — and the elsewhere branch returns the not-covered message unchanged.
 */
const googleWeatherService = new GoogleWeatherService();

/**
 * Initialize the Geocoding service with multi-provider support
 * No API key required - uses Census.gov, Nominatim, and Open-Meteo
 * Automatic fallback strategy for maximum reliability
 * Rate limited via shared Nominatim budget with reverse lookup
 */
const geocodingService = new GeocodingService({ nominatimSpacer });

/**
 * Shared unit / localization parameters. Spread into weather tools so the AI can
 * request output units per call. Omitting them falls back to the server default
 * (WEATHER_UNITS env, default imperial).
 */
const UNIT_SCHEMA_PROPERTIES = {
  units: {
    type: 'string' as const,
    description: 'Unit system for output. Defaults to the server setting; individual *_unit overrides take precedence.',
    enum: ['imperial', 'metric']
  },
  temperature_unit: {
    type: 'string' as const,
    description: 'Override the temperature unit.',
    enum: ['F', 'C']
  },
  wind_speed_unit: {
    type: 'string' as const,
    description: 'Override the wind speed unit ("kn" is knots).',
    enum: ['mph', 'kmh', 'ms', 'kn']
  },
  precipitation_unit: {
    type: 'string' as const,
    description: 'Override the precipitation unit.',
    enum: ['inch', 'mm']
  },
  pressure_unit: {
    type: 'string' as const,
    description: 'Override the pressure unit.',
    enum: ['inHg', 'hPa']
  },
  distance_unit: {
    type: 'string' as const,
    description: 'Override the distance, visibility and elevation unit.',
    enum: ['mi', 'km']
  },
  time_format: {
    type: 'string' as const,
    description: 'Clock format for times.',
    enum: ['12h', '24h']
  }
};

/**
 * Shared location parameters. Spread into every location-based weather tool so
 * the AI can provide a location in ONE of three consistent ways: coordinates,
 * a saved location name, or a free-text city name (geocoded on demand). Tools
 * using this fragment must declare `required: []` — resolveLocationAsync enforces
 * that at least one usable form is present at call time (falling back to
 * WEATHER_DEFAULT_LOCATION when the operator has configured one; the hint below
 * is only added to the schema in that case, so models don't omit locations on
 * servers with no default).
 */
const DEFAULT_LOCATION_HINT = getDefaultLocation()
  ? ` If the user does not specify a location, omit all location parameters — the server's configured default location ("${getDefaultLocation()}") is used.`
  : '';

/**
 * The same hint for a remote caller (`remoteCallers: true`), without the configured value:
 * the operator's string may be a street address, and a remote caller needs only to know
 * that a default exists. Set only when the local hint is set.
 */
const REMOTE_DEFAULT_LOCATION_HINT = getDefaultLocation()
  ? ` If the user does not specify a location, omit all location parameters — the server's configured default location is used.`
  : '';

const LATITUDE_DESCRIPTION = 'Latitude (-90 to 90). Not required if location_name or city_name is provided.';

const LOCATION_SCHEMA_PROPERTIES = {
  latitude: {
    type: 'number' as const,
    description: `${LATITUDE_DESCRIPTION}${DEFAULT_LOCATION_HINT}`,
    minimum: -90,
    maximum: 90
  },
  longitude: {
    type: 'number' as const,
    description: 'Longitude (-180 to 180). Not required if location_name or city_name is provided.',
    minimum: -180,
    maximum: 180
  },
  location_name: {
    type: 'string' as const,
    description: 'A saved location alias, e.g. "home". List them with list_saved_locations.'
  },
  city_name: {
    type: 'string' as const,
    description: 'A place name to geocode, e.g. "Paris, France". Include state or country to disambiguate.'
  }
};

/**
 * Shared output-verbosity parameter for high-volume tools.
 */
const DETAIL_SCHEMA_PROPERTY = {
  detail: {
    type: 'string' as const,
    description: 'Output verbosity: "summary" (shortest), "standard" (default, balanced), or "full" (everything the source provides).',
    enum: ['summary', 'standard', 'full']
  }
};

/**
 * Tool definitions - each tool defined separately for conditional registration
 */
export const TOOL_DEFINITIONS = {
  get_forecast: {
    name: 'get_forecast' as const,
    ...TOOL_METADATA.get_forecast,
    description: 'Get future weather forecast for a location. Use this for upcoming weather predictions (e.g., "tomorrow", "this week", "next 7 days", "hourly forecast"). Auto uses NOAA in the US, Open-Meteo elsewhere and MET Norway radar first for Nordic minutely forecasts. For current weather, use get_current_conditions. For past weather, use get_historical_weather.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES,
        days: {
          type: 'integer' as const,
          description: 'Number of days to include in forecast (1-16 for global, 1-7 for US NOAA, default: 7)',
          minimum: 1,
          maximum: 16,
          default: 7
        },
        granularity: {
          type: 'string' as const,
          description: '"daily" (default) for day/night periods, "hourly" for hour-by-hour, "minutely" for a 2-hour precipitation nowcast in 15-minute steps (contiguous US, Central Europe) or 5-minute radar steps (Norway, Sweden, Finland, Denmark), or "seasonal" for monthly temperature and precipitation anomalies over the next months (ECMWF SEAS5, global; not with other forecast options)',
          enum: ['daily', 'hourly', 'minutely', 'seasonal'],
          default: 'daily'
        },
        include_precipitation_probability: {
          type: 'boolean' as const,
          description: 'Include precipitation probability when available (default true, omitted for radar)',
          default: true
        },
        include_severe_weather: {
          type: 'boolean' as const,
          description: 'Include NWS chances for the next 48 hours: thunderstorms, lightning activity and, only when NWS publishes them, wind gusts and tropical storm/hurricane winds (default: false, US/NOAA only)',
          default: false
        },
        include_normals: {
          type: 'boolean' as const,
          description: 'Include climate normals (30-year averages) for comparison with forecasted temperatures, plus US daily records (default: false, daily forecasts only).',
          default: false
        },
        include_astronomy: {
          type: 'boolean' as const,
          description: 'Include astronomy details for each forecast day (default: false, daily forecasts only). Use when asked about the moon phase, a full moon or new moon, moonrise/moonset, golden hour, twilight, sunrise or sunset in the US, or "when does it get dark".',
          default: false
        },
        include_discussion: {
          type: 'boolean' as const,
          description: 'Append the latest Area Forecast Discussion and Hazardous Weather Outlook from the local National Weather Service office, verbatim (default: false; US NWS offices only).',
          default: false
        },
        include_solar: {
          type: 'boolean' as const,
          description: 'Append daily solar radiation (kWh/m², equal to peak sun hours) and sunshine hours for each forecast day (default: false; not with granularity "minutely", compare_models or ensemble_spread).',
          default: false
        },
        source: {
          type: 'string' as const,
          description: '"auto" (default), "noaa" (US only; daily or hourly) or "openmeteo" (global, skips radar)',
          enum: [...FORECAST_SOURCES],
          default: 'auto'
        },
        compare_models: {
          type: 'boolean' as const,
          default: false,
          description: 'Compare 5 global weather models (GFS, ECMWF, ICON, GEM, UKMO) and summarize their agreement/divergence instead of a single forecast. Use when asked how confident or certain a forecast is, or whether models agree. Daily granularity only; always Open-Meteo (default: false).'
        },
        ensemble_spread: {
          type: 'boolean' as const,
          description: 'Show one model\'s ensemble spread (ECMWF ENS, 50 members) instead of a single forecast — how confident the model itself is, day by day. Use when asked how certain/uncertain the forecast is. Daily only, not with compare_models; always Open-Meteo (default: false).',
          default: false
        },
        ...DETAIL_SCHEMA_PROPERTY,
        ...UNIT_SCHEMA_PROPERTIES
      },
      required: []
    }
  },

  get_current_conditions: {
    name: 'get_current_conditions' as const,
    ...TOOL_METADATA.get_current_conditions,
    description: 'Get the most recent weather observation for a location. Use this for current weather or when asking about "today\'s weather", "right now", or recent conditions without a specific historical date range. Returns NOAA station observations for US locations and Open-Meteo model data for international locations. Automatically includes frostbite-risk and heat-stress (WBGT) context when conditions are extreme. For specific past dates or date ranges, use get_historical_weather instead.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES,
        include_fire_weather: {
          type: 'boolean' as const,
          description: 'US: NOAA fire-weather indices (Haines, grassland, red-flag); elsewhere, and on source metar, a computed Fosberg index. Dryness context is model-path only. Can add drought lines for a US county.',
          default: false
        },
        include_normals: {
          type: 'boolean' as const,
          description: 'Include climate normals (30-year averages) for comparison with current conditions, plus US daily records (default: false).',
          default: false
        },
        source: {
          type: 'string' as const,
          description: 'Data source: "auto" (default, selects NOAA for US or Open-Meteo for international), "noaa" (US only), "openmeteo" (global), or "metar" (global airport station observations). Choose "metar" when the user wants an ACTUAL or REAL observation rather than a model estimate — "what is the station actually reporting?", "measured", "observed conditions", "METAR", "airport weather", "flight category", "raw observation". It returns real instrument readings outside the US, at airports worldwide. It reports from the nearest airport, which may be tens of kilometers from the requested point, and always states the station, its distance, and the age of the observation.',
          enum: [...CURRENT_CONDITIONS_SOURCES],
          default: 'auto'
        },
        ...UNIT_SCHEMA_PROPERTIES
      },
      required: []
    }
  },

  get_alerts: {
    name: 'get_alerts' as const,
    ...TOOL_METADATA.get_alerts,
    description: 'Get active weather alerts, watches, warnings, and advisories for a location. Coverage: the United States (NOAA), Canada (Environment and Climate Change Canada), European MeteoAlarm member countries, Japan (JMA), Malaysia (MET Malaysia), and the official national CAP feeds of India (NDMA SACHET), the Philippines (PAGASA), Indonesia (BMKG), Mexico (SMN-CONAGUA), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), Brazil (INMET), Argentina (SMN) and Thailand (TMD). At country level, like the Philippines: Algeria, Bahrain, Belize, Botswana, Cameroon, Costa Rica, Ecuador, Egypt, Libya, Madagascar, Nigeria, Panama, Paraguay, Qatar, Tanzania, the Dominican Republic, the Solomon Islands and the Turks and Caicos Islands. For points in England, also returns Environment Agency flood warnings. All of the above are keyless. With an optional `GOOGLE_WEATHER_API_KEY`, official alerts also cover ~45+ more territories (Australia and others). Use this for safety-critical weather information when asked about "any alerts?", "weather warnings?", "is it safe?", "dangerous weather?", or "weather watches?". For forecast data, use get_forecast instead.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES,
        active_only: {
          type: 'boolean' as const,
          description: 'Whether to show only active alerts (default: true)',
          default: true
        },
        ...DETAIL_SCHEMA_PROPERTY
      },
      required: []
    }
  },

  get_historical_weather: {
    name: 'get_historical_weather' as const,
    ...TOOL_METADATA.get_historical_weather,
    description: 'Get historical weather data for a specific date range in the past. Use this when the user asks about weather on specific past dates (e.g., "yesterday", "last week", "November 4, 2024", "30 years ago"). Automatically uses NOAA API for recent dates (last 7 days, US only) or Open-Meteo API for older dates (worldwide, back to 1940). Do NOT use for current conditions - use get_current_conditions instead. Dates are calendar days at the location.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES,
        start_date: {
          type: 'string' as const,
          description: 'Start date (YYYY-MM-DD), 1940-01-01 or later',
        },
        end_date: {
          type: 'string' as const,
          description: 'End date (YYYY-MM-DD); the range is at most 366 days, both dates included',
        },
        limit: {
          type: 'integer' as const,
          description: 'Maximum number of rows to return (default: 168, max: 744 = 31 days of hourly rows; at most 500 for recent US dates, often several an hour). Daily summaries ignore this limit.',
          minimum: 1,
          maximum: 744,
          default: 168
        },
        ...UNIT_SCHEMA_PROPERTIES
      },
      required: ['start_date', 'end_date']
    }
  },

  get_weather_summary: {
    name: 'get_weather_summary' as const,
    ...TOOL_METADATA.get_weather_summary,
    description: 'Get a combined weather overview for a location in a SINGLE call — current conditions, forecast and alerts, optionally air quality and lightning. Best for broad questions like "What\'s the weather like in Seattle?", "Is it safe to hike today?", or "Give me a weather rundown". For a single specific data product (just the forecast, just alerts, etc.), call that specialized tool directly. Sections that are unavailable for a location (e.g. alerts in a country not yet covered) are noted rather than failing the whole summary.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES,
        include: {
          type: 'array' as const,
          description: 'Which sections to include (default: ["current", "forecast", "alerts"]). Add "air_quality" and/or "lightning" for a fuller picture.',
          items: {
            type: 'string' as const,
            enum: ['current', 'forecast', 'alerts', 'air_quality', 'lightning']
          }
        },
        days: {
          type: 'integer' as const,
          description: 'Number of forecast days to include when the forecast section is requested (1-16 for global, 1-7 for US NOAA, default: 7)',
          minimum: 1,
          maximum: 16,
          default: 7
        },
        source: {
          type: 'string' as const,
          description: 'Source for the current and forecast sections: "auto" (default: NOAA in the US, Open-Meteo elsewhere), "noaa" or "openmeteo".',
          enum: [...SUMMARY_SOURCES],
          default: 'auto'
        },
        detail: {
          ...DETAIL_SCHEMA_PROPERTY.detail,
          // Its own default: the handler reads an absent `detail` as "summary" here, not as "standard".
          description: 'Output verbosity: "summary" (default, shortest), "standard", or "full" (everything the source provides).'
        },
        ...UNIT_SCHEMA_PROPERTIES
      },
      required: []
    }
  },

  check_service_status: {
    name: 'check_service_status' as const,
    ...TOOL_METADATA.check_service_status,
    description: 'Check whether the upstream weather APIs (NOAA, Open-Meteo) are reachable. Call this after any weather tool returns an error, or before a batch of requests. Returns per-service status and links to the official status pages.',
    inputSchema: {
      type: 'object' as const,
      properties: {},
      required: []
    }
  },

  search_location: {
    name: 'search_location' as const,
    ...TOOL_METADATA.search_location,
    description: 'Search for locations by name and get their coordinates. Covers cities, towns, villages and hamlets worldwide (US Census, Nominatim, Open-Meteo). The weather tools geocode city_name themselves, so use this to disambiguate an ambiguous place name or to show the candidate matches (e.g., "Springfield", "San Francisco, CA", "Small Village, County") — not as a required first step before a weather call.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        query: {
          type: 'string' as const,
          description: 'Location name to search for (e.g., "Paris", "New York, NY", "Tokyo")'
        },
        limit: {
          type: 'integer' as const,
          description: 'Maximum number of results to return (1-50, default: 5)',
          minimum: 1,
          maximum: 50,
          default: 5
        }
      },
      required: ['query']
    }
  },

  get_air_quality: {
    name: 'get_air_quality' as const,
    ...TOOL_METADATA.get_air_quality,
    description: 'Get air quality data including AQI (Air Quality Index), pollutant concentrations, and UV index for a location, worldwide. Use this when asked about "air quality", "pollution", "AQI", "UV index", "safe to exercise outside", "pollen count", "allergy day", or health-related environmental conditions. Shows the appropriate AQI scale (US AQI for US locations, European EAQI elsewhere) with health recommendations. In Europe, pollen is included automatically in grains/m³ with no API key; elsewhere a grass/tree/weed Universal Pollen Index (0–5) is included only when an optional GOOGLE_POLLEN_API_KEY is configured. Near a Canadian AQHI community, Canada\'s official Air Quality Health Index (observed and forecast) is added. In Singapore, NEA\'s official 24-hour PSI and measured PM2.5 are added. In the US, NOAA\'s model forecast of smoke near the ground is added when it reaches a displayed amount; its absence does not mean clean air.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES,
        forecast: {
          type: 'boolean' as const,
          description: 'Include hourly air quality forecast grouped by day (default: false, shows current only). Number of days controlled by forecast_days.',
          default: false
        },
        forecast_days: {
          type: 'integer' as const,
          description: 'Number of forecast days when forecast=true (1-7, default: 5). 7 days is the maximum the air quality model provides (168 hours).',
          minimum: 1,
          maximum: 7,
          default: 5
        }
      },
      required: []
    }
  },

  get_marine_conditions: {
    name: 'get_marine_conditions' as const,
    ...TOOL_METADATA.get_marine_conditions,
    description: 'Get marine conditions including wave height, swell, ocean currents and sea state for any ocean or coastal point worldwide. Use this when asked about "ocean conditions", "wave height", "surf conditions", "boating conditions", "marine forecast", "swell", or "sea state". Gives one line of advice, judged on wave height only, not on wind, currents or storms. Near US coasts and the Great Lakes it also shows observed tide times, the current water level and the nearest buoy reading (NOAA). Worldwide it also shows modelled tide times and sea surface temperature (Open-Meteo Marine). NOTE: Data has limited accuracy in coastal areas and is NOT suitable for coastal navigation - always consult official marine forecasts.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES,
        forecast: {
          type: 'boolean' as const,
          description: 'Include daily marine forecast (default: false, shows current only); NOAA answers (Great Lakes, some US bays) have none. Number of days controlled by forecast_days.',
          default: false
        },
        forecast_days: {
          type: 'integer' as const,
          description: 'Number of forecast days when forecast=true (1-16, default: 5). The marine model typically provides ~10 days of data; trailing days without data are omitted with a note.',
          minimum: 1,
          maximum: 16,
          default: 5
        }
      },
      required: []
    }
  },

  get_weather_imagery: {
    name: 'get_weather_imagery' as const,
    ...TOOL_METADATA.get_weather_imagery,
    description: 'Get weather imagery including radar, satellite and precipitation maps for a location. Use this when asked about "show radar", "satellite image", "precipitation map", "weather map", "animated radar", or "what does radar show". Radar (RainViewer) has gaps: blank can mean no radar. Satellite is GOES GeoColor (Americas, eastern Pacific) or Himawari-9 infrared (East Asia, Australia, western Pacific) via NASA GIBS. For numerical forecast data, use get_forecast instead.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES,
        type: {
          type: 'string' as const,
          description: 'Type of imagery: "radar" or "precipitation" (RainViewer) or "satellite" (GOES GeoColor in the Americas and eastern Pacific, Himawari-9 infrared in East Asia, Australia and the western Pacific; NASA GIBS). Default: "precipitation"',
          enum: ['radar', 'satellite', 'precipitation'],
          default: 'precipitation'
        },
        animated: {
          type: 'boolean' as const,
          description: 'Animated radar frames (default: false); satellite is always one image',
          default: false
        },
        composite: {
          type: 'boolean' as const,
          description: 'Return a finished map with a location marker as an MCP image block beside the text: radar over a base map, or the latest geostationary satellite scan (Americas, eastern Pacific, East Asia, Australia, western Pacific). Latest frame only; animation stays URL-based. You always receive the image and can describe it; whether it displays inline depends on the client. Default: false',
          default: false
        },
        ...DETAIL_SCHEMA_PROPERTY
      },
      required: []
    }
  },

  get_lightning_activity: {
    name: 'get_lightning_activity' as const,
    ...TOOL_METADATA.get_lightning_activity,
    description: 'Get real-time lightning strike activity and a safety assessment for a location, worldwide. Use this when asked about "lightning nearby", "lightning strikes", "thunderstorm activity", "is it safe from lightning", or "lightning danger". Rates safety by proximity (safe/elevated/high/extreme), or unknown when the live feed is down or silent or the server has only just begun to watch. SAFETY-CRITICAL tool for outdoor activities.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES,
        radius: {
          type: 'number' as const,
          description: 'Search radius in kilometers (1-500, default: 100)',
          minimum: 1,
          maximum: 500,
          default: 100
        },
        timeWindow: {
          type: 'number' as const,
          description: 'Minutes to look back (5-120, default: 60); only since the server began watching the area',
          minimum: 5,
          maximum: 120,
          default: 60
        },
        ...DETAIL_SCHEMA_PROPERTY
      },
      required: []
    }
  },

  get_river_conditions: {
    name: 'get_river_conditions' as const,
    ...TOOL_METADATA.get_river_conditions,
    description: 'Monitor river levels and flood status for a location, worldwide. Use this when asked about "river flooding", "river level", "flood stage", "streamflow", "safe to kayak", or "river conditions". US locations return NOAA NWPS gauge observations within the search radius, with official flood categories and forecasts. Great Britain returns Environment Agency gauge observations (England and near its border), and Canada returns Environment and Climate Change Canada hydrometric station observations (level and discharge), both with no forecast and no flood categories. Everywhere else returns Open-Meteo Flood (GloFAS v4) modeled river discharge in m³/s, snapped to the nearest modeled river channel; no official flood-stage thresholds exist for model data. Nearby measured gauges can be added in Germany, France, Sweden, Czechia, Switzerland and Latvia. SAFETY-CRITICAL tool for flood-prone areas and water recreation.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES,
        radius: {
          type: 'number' as const,
          description: 'Gauge search radius in kilometers (1-500). The default depends on the path: 50 on the US gauge path, 25 on the Great Britain gauge path, 25 on the Canada hydrometric station path. Ignored on the global model path',
          minimum: 1,
          maximum: 500
        },
        source: {
          type: 'string' as const,
          description: 'Data source: "auto" (default, by country as in the tool description), "noaa" (US only), "ea" (Environment Agency river gauges, Great Britain), "eccc" (hydrometric stations, Canada), or "openmeteo" (global)',
          enum: [...RIVER_SOURCES],
          default: 'auto'
        },
        forecast_days: {
          type: 'integer' as const,
          description: 'Number of discharge forecast days (1-210, default: 7); global model path only',
          minimum: 1,
          maximum: 210,
          default: 7
        },
        ...DETAIL_SCHEMA_PROPERTY
      },
      required: []
    }
  },

  get_wildfire_info: {
    name: 'get_wildfire_info' as const,
    ...TOOL_METADATA.get_wildfire_info,
    description: 'Monitor active wildfires and fire activity for a location, worldwide. Use this when asked about "wildfires nearby", "fire danger", "active fires", "fire perimeters", or "evacuation risk". Two data modes routed by country: US locations return NIFC named incidents; locations outside the US return NASA FIRMS satellite heat detections (VIIRS, near real-time), clustered by proximity — no fire names or containment exist in satellite data, and detections can include industrial heat sources or agricultural burns. For smoke, use get_air_quality. SAFETY-CRITICAL tool for wildfire-prone areas.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES,
        radius: {
          type: 'number' as const,
          description: 'Search radius in kilometers (1-500, default: 100)',
          minimum: 1,
          maximum: 500,
          default: 100
        },
        source: {
          type: 'string' as const,
          description: 'Data source: "auto" (default, routes by country — NIFC named incidents for the US, NASA FIRMS satellite detections elsewhere), "nifc" (US incidents only; finds nothing outside the US), or "firms" (satellite detections, works anywhere including the US — useful for fires not yet catalogued as incidents)',
          enum: [...WILDFIRE_SOURCES],
          default: 'auto'
        },
        day_range: {
          type: 'number' as const,
          description: 'Days of detection history (1-5, default: 1); FIRMS path only, and more than 1 day requires a configured FIRMS_MAP_KEY (keyless data covers the last 24 hours). The NIFC path ignores day_range.',
          minimum: 1,
          maximum: 5,
          default: 1
        },
        ...DETAIL_SCHEMA_PROPERTY
      },
      required: []
    }
  },

  get_aviation_weather: {
    name: 'get_aviation_weather' as const,
    ...TOOL_METADATA.get_aviation_weather,
    description: 'Get aviation weather for an airport or a point, worldwide: SIGMET and G-AIRMET hazards that contain the point, the TAF of the airport (or the nearest TAF airport), that airport METAR, and nearby pilot reports (PIREPs). Use this when asked about a "TAF", "SIGMET", "AIRMET", "PIREP", "turbulence or icing reports", or "flying conditions" at an airport. Pass station as a four-letter ICAO identifier (e.g. KJFK, EGLL), or a location, not both. Output is always in aviation units (knots, statute miles, feet) and UTC times, whatever the unit settings. G-AIRMETs cover the contiguous US only; international SIGMETs are as received by the Aviation Weather Center. Not an official flight briefing.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES,
        station: {
          type: 'string' as const,
          description: 'ICAO airport identifier, four characters (e.g. "KJFK", "EGLL"). Use instead of a location, not with one.',
          minLength: 4,
          maxLength: 4
        }
      },
      required: []
    }
  },

  get_space_weather: {
    name: 'get_space_weather' as const,
    ...TOOL_METADATA.get_space_weather,
    description: 'Get space weather from NOAA SWPC: the current planetary Kp index and NOAA geomagnetic storm, radio blackout and solar radiation storm scales, SWPC watches and warnings in effect, the 3-day Kp outlook, and the NOAA OVATION probability of aurora overhead at a location, with whether it is dark there now. Use this when asked about the aurora, northern or southern lights, a geomagnetic storm, or the Kp index. The probability is for aurora overhead, not a visibility forecast, and excludes cloud cover (cloud cover is in get_current_conditions).',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES
      },
      required: []
    }
  },

  get_agricultural_weather: {
    name: 'get_agricultural_weather' as const,
    ...TOOL_METADATA.get_agricultural_weather,
    description: 'Get agricultural weather for the next 7 days: daily growing degree days (GDD), reference evapotranspiration (ET0) and precipitation, with soil temperature at four depths and soil moisture in five layers. Use this for planting, crop development and irrigation questions. Pass start_date for a season-to-date GDD total. The data is modelled (DWD ICON via Open-Meteo) for the grid cell, not measured in the field.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES,
        units: UNIT_SCHEMA_PROPERTIES.units,
        temperature_unit: UNIT_SCHEMA_PROPERTIES.temperature_unit,
        precipitation_unit: UNIT_SCHEMA_PROPERTIES.precipitation_unit,
        crop: {
          type: 'string' as const,
          description: 'Crop for the GDD base and cap (project heuristic).',
          enum: ['corn', 'soybean', 'wheat', 'cotton']
        },
        base_temperature: {
          type: 'number' as const,
          description: 'Custom GDD base, in temperature_unit (send both); replaces the crop base and drops any cap.'
        },
        start_date: {
          type: 'string' as const,
          description: 'Planting date YYYY-MM-DD, up to 366 days back, for a season-to-date GDD total.'
        }
      },
      required: []
    }
  },

  get_climate_trend: {
    name: 'get_climate_trend' as const,
    ...TOOL_METADATA.get_climate_trend,
    description: 'Get the observed change per decade in annual mean temperature and annual precipitation at a point, from 1950 to the last complete year, with a 90 % range. Use this when asked whether it has got warmer or wetter here. The data is ERA5 reanalysis for the grid cell, not a station record, and never a projection.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        ...LOCATION_SCHEMA_PROPERTIES,
        units: UNIT_SCHEMA_PROPERTIES.units,
        temperature_unit: UNIT_SCHEMA_PROPERTIES.temperature_unit,
        precipitation_unit: UNIT_SCHEMA_PROPERTIES.precipitation_unit,
        start_year: {
          type: 'integer' as const,
          description: 'First year of the trend, 1950 to 29 years before the last complete year.',
          minimum: 1950,
          default: 1950
        }
      },
      required: []
    }
  },

  save_location: {
    name: 'save_location' as const,
    ...TOOL_METADATA.save_location,
    description: 'Save a location for easy reuse in weather queries. Use this when a user wants to save a frequently used location like "home", "work", "cabin", or "aunt lisa\'s house". Accepts either a location query (which will be geocoded automatically) or direct coordinates. Saved locations can then be used with any weather tool by providing location_name instead of coordinates. SMART UPDATES: If the alias already exists, any field you omit is preserved (including description, alternateNames, and notes) — provide only what you want to change (e.g. just name/activities, without location details, to update those while preserving coordinates and metadata). Pass an empty value ("" or []) to explicitly clear a field. (name cannot be cleared — an empty name keeps the current one.)',
    inputSchema: {
      type: 'object' as const,
      properties: {
        alias: {
          type: 'string' as const,
          description: 'Short name/alias for this location (e.g., "home", "work", "cabin"). Will be lowercased automatically. Max 50 characters.',
          maxLength: 50
        },
        location_query: {
          type: 'string' as const,
          description: 'Location to geocode and save (e.g., "Seattle, WA", "Paris, France", "Lake Tahoe, CA"). Looked up the same way as city_name; search_location with the same text shows where it will be saved. Not required if latitude/longitude provided.'
        },
        latitude: {
          type: 'number' as const,
          description: 'Latitude if providing coordinates directly. Not required if location_query provided.',
          minimum: -90,
          maximum: 90
        },
        longitude: {
          type: 'number' as const,
          description: 'Longitude if providing coordinates directly. Not required if location_query provided.',
          minimum: -180,
          maximum: 180
        },
        name: {
          type: 'string' as const,
          description: 'Display name for the location (required when using latitude/longitude). E.g., "My Home in Seattle"',
          maxLength: 500
        },
        description: {
          type: 'string' as const,
          description: 'Short description for natural language matching (e.g., "My sister\'s house", "The lake house"). Helps Claude understand contextual references.',
          maxLength: 500
        },
        alternateNames: {
          type: 'array' as const,
          description: 'Alternate names/aliases for this location (e.g., ["sister\'s place", "Jane\'s house"]). Enables more natural language queries.',
          items: {
            type: 'string' as const,
            maxLength: 100
          },
          maxItems: 20
        },
        notes: {
          type: 'string' as const,
          description: 'Freeform notes about this location for future reference',
          maxLength: 2000
        },
        activities: {
          type: 'array' as const,
          items: {
            type: 'string' as const,
            maxLength: 50
          },
          maxItems: 20,
          description: 'Optional activities you do at this location (e.g., ["boating", "fishing"], ["hiking", "camping"]). Helps AI provide relevant weather information. Each activity max 50 characters.'
        }
      },
      required: ['alias']
    }
  },

  list_saved_locations: {
    name: 'list_saved_locations' as const,
    ...TOOL_METADATA.list_saved_locations,
    description: 'List all saved locations. Use this when a user wants to see their saved locations or asks "what locations do I have saved?" or "show my saved places". Helpful for reminding users what location names they can use with weather tools.',
    inputSchema: {
      type: 'object' as const,
      properties: {},
      required: []
    }
  },

  get_saved_location: {
    name: 'get_saved_location' as const,
    ...TOOL_METADATA.get_saved_location,
    description: 'Get details for a specific saved location. Use this when a user wants to view information about a particular saved location, like "show me details for my home location" or "what are the coordinates for my cabin?".',
    inputSchema: {
      type: 'object' as const,
      properties: {
        alias: {
          type: 'string' as const,
          description: 'The alias/name of the saved location to retrieve (e.g., "home", "work")'
        }
      },
      required: ['alias']
    }
  },

  remove_saved_location: {
    name: 'remove_saved_location' as const,
    ...TOOL_METADATA.remove_saved_location,
    description: 'Remove a saved location. Use this when a user wants to delete a saved location, like "remove my work location" or "delete the cabin from saved locations".',
    inputSchema: {
      type: 'object' as const,
      properties: {
        alias: {
          type: 'string' as const,
          description: 'The alias/name of the saved location to remove (e.g., "home", "work")'
        }
      },
      required: ['alias']
    }
  }
};

/** The definitions of the enabled tools: the module's own objects, to be copied before any change. */
function enabledToolList(): Tool[] {
  return toolConfig.getEnabledTools()
    .map(toolName => TOOL_DEFINITIONS[toolName])
    .filter(Boolean); // Filter out any undefined tools
}

/**
 * The enabled tool definitions as a remote factory lists them: where a tool's `latitude` is
 * the shared `LOCATION_SCHEMA_PROPERTIES.latitude` object, a copy with the remote hint in
 * place of the local one. Every other definition is returned as it is.
 */
function remoteToolList(): Tool[] {
  const remoteLatitude = {
    ...LOCATION_SCHEMA_PROPERTIES.latitude,
    description: `${LATITUDE_DESCRIPTION}${REMOTE_DEFAULT_LOCATION_HINT}`
  };
  return enabledToolList()
    .map((def: Tool): Tool => {
      const props = def.inputSchema.properties;
      if (props === undefined || props.latitude !== LOCATION_SCHEMA_PROPERTIES.latitude) return def;
      return { ...def, inputSchema: { ...def.inputSchema, properties: { ...props, latitude: remoteLatitude } } };
    });
}

export interface WeatherServerOptions {
  /** The saved-location store every location-based tool resolves through. Required, not
   *  defaulted: a defaulted store resolves to ~/.weather-mcp/locations.json, and an
   *  in-process test that forgot to pass one would write the developer's real file. */
  locationStore: LocationStore;
  /** True only for a transport whose callers are not the machine's owner (the HTTP entry).
   *  Those callers get error text and saved-location output with no host path and no runtime
   *  error text (`src/utils/callerAudience.ts`). Absent or false: the text is unchanged. */
  remoteCallers?: boolean;
}

/**
 * The arguments of a failed call as the LOG_PII record holds them. A saved
 * location's `name` is a full address and is never logged, so save_location's
 * is left out; `argKeys` beside it still says that one was sent.
 */
function argsForPiiLog(tool: string, args: Record<string, unknown>): string {
  if (tool !== 'save_location') return JSON.stringify(args);
  const loggable = { ...args };
  delete loggable.name;
  return JSON.stringify(loggable);
}

/** The argument names in a tool's schema; none for a name that is not a tool, `constructor` included. */
function declaredArgNames(tool: string): string[] {
  const definition: Tool | undefined = Object.hasOwn(TOOL_DEFINITIONS, tool)
    ? TOOL_DEFINITIONS[tool as ToolName]
    : undefined;
  return Object.keys(definition?.inputSchema.properties ?? {});
}

/**
 * Build an MCP Server with the enabled tools registered.
 *
 * The returned Server is **unconnected** — the caller attaches the transport it
 * wants. No signal handler is registered and no process state is touched, so a
 * caller may build more than one.
 */
export function createWeatherServer(options: WeatherServerOptions): Server {
  const { locationStore } = options;
  const remoteCallers = options.remoteCallers === true;

  // Every request one tool call starts settles within this budget, so a tool that chains
  // requests answers before a 60 s client gives up (plan-tool-time-budget; toolBudget.ts).
  const toolBudget = toolBudgetMs(CacheConfig.apiTimeoutMs);

  /**
   * Create MCP server instance
   */
  const server = new Server(
    {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    {
      capabilities: {
        tools: {},
        prompts: {},
      },
      instructions: serverInstructions(toolConfig.getEnabledTools()),
    }
  );

  // The list that this server sends, built when a client first asks for it (the HTTP entry makes a
  // server per request, and most of them never list). The module objects are shared by every server and
  // are never written. A remote factory with a default set puts the remote hint (no configured value) in
  // place of the shared `latitude` first: that match is identity, so it comes before the cleaning copies.
  let listedTools: Tool[] | undefined;

  /**
   * Handler for listing available tools
   * Only returns tools that are enabled in the configuration, and their descriptions name no other tool
   */
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    listedTools ??= (remoteCallers && REMOTE_DEFAULT_LOCATION_HINT ? remoteToolList() : enabledToolList())
      // The shared latitude text quotes the configured place, which can read like a tool name.
      .map(def => withoutToolsThatAreOff(def, LOCATION_SCHEMA_PROPERTIES.latitude.description));
    return { tools: listedTools };
  });

  /**
   * Prompts: pure text templates (src/server/prompts.ts), listed only when the tools they
   * direct are enabled. They make no upstream request, so they run outside the tool budget.
   * The log carries the prompt name and declared argument keys, never a value.
   */
  server.setRequestHandler(ListPromptsRequestSchema, async () => {
    return { prompts: listPrompts(toolConfig.getEnabledTools()) };
  });

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const { name } = request.params;
    const args: Record<string, unknown> = request.params.arguments ?? {};
    const declared = promptArgNames(name);
    const present = Object.keys(args);
    const argKeys = present.filter((k) => declared.includes(k)).sort();
    const extraArgCount = present.length - argKeys.length;
    const prompt = PROMPT_NAMES.includes(name) ? name : 'unknown';
    try {
      const result = getPrompt(name, args, toolConfig.getEnabledTools());
      logger.info('Prompt served', { prompt, argKeys, extraArgCount });
      return result;
    } catch (error) {
      const data: unknown = error instanceof McpError ? error.data : undefined;
      const argument =
        typeof data === 'object' && data !== null && typeof (data as { argument?: unknown }).argument === 'string'
          ? (data as { argument: string }).argument
          : undefined;
      logger.info('Prompt refused', argument !== undefined ? { prompt, argKeys, extraArgCount, argument } : { prompt, argKeys, extraArgCount });
      throw error;
    }
  });

  /**
   * Handler for tool execution
   * Validates that tools are enabled before execution
   */
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name } = request.params;
    // The protocol lets a client leave `arguments` out; every handler then sees an empty object.
    const args: Record<string, unknown> = request.params.arguments ?? {};

    try {
      // Check if tool is enabled
      if (!toolConfig.isEnabled(name as ToolName)) {
        throw new CallerInputError(`Tool '${quoteCallerValue(name)}' is not enabled. Please check your ENABLED_TOOLS configuration.`);
      }
      // Before any handler: a place under an unknown name must not be answered for another place.
      assertPlaceArgumentsDeclared(name, args, declaredArgNames(name));

      const result = await runWithCallerAudience(remoteCallers, () => runWithToolBudget(toolBudget, async () => {
        switch (name) {
          case 'get_forecast':
            return await withAnalytics('get_forecast', async () =>
              handleGetForecast(args, noaaService, openMeteoService, locationStore, geocodingService, nceiService, acisService, true, metnoService, spcService, true, cpcService, true, cpcOutlookService, { service: metMalaysiaService, nominatimService }, { service: ecccCityForecastService, nominatimService }, undefined, { service: neaTwoHourForecastService, nominatimService }, { service: metnoNowcastService, nominatimService })
            );

          case 'get_current_conditions':
            return await withAnalytics('get_current_conditions', async () =>
              handleGetCurrentConditions(args, noaaService, openMeteoService, nceiService, locationStore, geocodingService, acisService, aviationWeatherService, true, usdmService, snotelService, neaSingaporeService, nominatimService, ecccSwobService, measuredSources, cpcDroughtOutlookService, wis2Service, aviationWeatherService)
            );

          case 'get_alerts':
            return await withAnalytics('get_alerts', async () =>
              handleGetAlerts(args, noaaService, locationStore, geocodingService, meteoAlarmService, geoMetService, nominatimService, googleWeatherService, nationalCapService, jmaService, undefined, environmentAgencyService, metAlertsService, avalancheForecastService, landslideWarningsService, floodWarningsService, slfBulletinService, regionalAvalancheService, malaysiaWarningsService)
            );

          case 'get_historical_weather':
            return await withAnalytics('get_historical_weather', async () =>
              handleGetHistoricalWeather(args, noaaService, openMeteoService, locationStore, geocodingService, spcService, acisService, smhiService, nominatimService, meteoSwissService, eaRainfallService, geosphereDailyService, dwdDailyService, rmiDailyService, chmiDailyService, fmiDailyService, dmiDailyService, arsoDailyService, estonianDailyService, ecccDailyService, jmaDailyService)
            );

          case 'get_weather_summary':
            return await withAnalytics('get_weather_summary', async () =>
              handleGetWeatherSummary(
                args, noaaService, openMeteoService, nceiService, locationStore, geocodingService,
                meteoAlarmService, geoMetService, nominatimService, googleWeatherService, nationalCapService,
                jmaService, true, metnoService, environmentAgencyService, metAlertsService, avalancheForecastService, landslideWarningsService, floodWarningsService, slfBulletinService, regionalAvalancheService, malaysiaWarningsService
              )
            );

          case 'check_service_status':
            return await withAnalytics('check_service_status', async () =>
              handleCheckServiceStatus(noaaService, openMeteoService, SERVER_VERSION)
            );

          case 'search_location':
            return await withAnalytics('search_location', async () =>
              handleSearchLocation(args, geocodingService)
            );

          case 'get_air_quality':
            return await withAnalytics('get_air_quality', async () =>
              // The empty slots are the summary's known country and clock: here the resolved location carries
              // the one, and the server's own setting is the other.
              handleGetAirQuality(args, openMeteoService, locationStore, geocodingService, googlePollenService, ecccAqhiService, nominatimService, undefined, neaSingaporeService, undefined, smokeForecastService)
            );

          case 'get_marine_conditions':
            return await withAnalytics('get_marine_conditions', async () =>
              handleGetMarineConditions(args, noaaService, openMeteoService, locationStore, geocodingService, coopsService, ndbcService, openMeteoService, coopsService, imosService, noaaService, shomService, nominatimService)
            );

          case 'get_weather_imagery':
            return await withAnalytics('get_weather_imagery', async () =>
              handleGetWeatherImagery(args, locationStore, geocodingService)
            );

          case 'get_lightning_activity':
            return await withAnalytics('get_lightning_activity', async () =>
              handleGetLightningActivity(args, locationStore, geocodingService)
            );

          case 'get_river_conditions':
            return await withAnalytics('get_river_conditions', async () =>
              handleGetRiverConditions(args, noaaService, locationStore, geocodingService, openMeteoService, nominatimService, environmentAgencyService, ecccHydrometricService, pegelonlineService, hubeauService, smhiHydroService, chmiRiversService, nationalGaugeSources)
            );

          case 'get_wildfire_info':
            return await withAnalytics('get_wildfire_info', async () =>
              handleGetWildfireInfo(
                args, nifcService, locationStore, geocodingService,
                firmsService, nominatimService, effisService
              )
            );

          case 'get_aviation_weather':
            return await withAnalytics('get_aviation_weather', async () =>
              handleGetAviationWeather(args, aviationWeatherService, locationStore, geocodingService)
            );

          case 'get_space_weather':
            return await withAnalytics('get_space_weather', async () =>
              handleGetSpaceWeather(args, swpcService, locationStore, geocodingService)
            );

          case 'get_agricultural_weather':
            return await withAnalytics('get_agricultural_weather', async () =>
              handleGetAgriculturalWeather(args, openMeteoService, locationStore, geocodingService)
            );

          case 'get_climate_trend':
            return await withAnalytics('get_climate_trend', async () =>
              handleGetClimateTrend(args, openMeteoService, locationStore, geocodingService)
            );

          case 'save_location':
            return await withAnalytics('save_location', async () =>
              handleSaveLocation(args, locationStore, geocodingService)
            );

          case 'list_saved_locations':
            return await withAnalytics('list_saved_locations', async () =>
              handleListSavedLocations(locationStore)
            );

          case 'get_saved_location':
            return await withAnalytics('get_saved_location', async () =>
              handleGetSavedLocation(args, locationStore)
            );

          case 'remove_saved_location':
            return await withAnalytics('remove_saved_location', async () =>
              handleRemoveSavedLocation(args, locationStore)
            );

          default:
            throw new Error(`Unknown tool: ${name}`);
        }
      }));

      // Handlers write label lines with single line breaks, which Markdown joins into one paragraph.
      // Once per answer, here and nowhere else: white space and list marks only, never inside a fence.
      return separateResultLines(result);
    } catch (error) {
      // What was called and how it failed — never what the user typed. Every
      // message reaching this catch can embed a place name, query or coordinate,
      // and a denylist of sensitive argument names is wrong the day a tool gains
      // a parameter. The user still gets the full message via formatErrorForUser.
      // A tool or argument name that the server does not have is the caller's own
      // text and can be a place too, so it is counted or called `unknown`.
      const declared = declaredArgNames(name);
      const present = Object.keys(args);
      const argKeys = present.filter(key => declared.includes(key));
      logger.error('Tool execution error', undefined, {
        tool: (TOOL_NAMES as readonly string[]).includes(name) ? name : 'unknown',
        ...describeErrorForLogging(error),
        argKeys,
        extraArgCount: present.length - argKeys.length,
        ...(isPiiLoggingEnabled() ? { args: argsForPiiLog(name, args) } : {}),
      });
      // Format error for user display (sanitized). The catch is outside the scope the try
      // opened, so the audience is set again here: a remote caller must not read a host path.
      const userMessage = runWithCallerAudience(remoteCallers, () => formatErrorForUser(error as Error));

      // A life-threatening alert banner resolved by get_forecast or
      // get_current_conditions before their weather request failed. The warning
      // outranks the failure, so it renders above the message rather than being
      // lost with the thrown error. Every other error carries nothing and this
      // is the empty string, leaving the existing output byte-identical. The banner's lines
      // are kept apart as on a forecast; the error message stays as it is.
      const banner = criticalAlertBannerFromError(error);

      return {
        content: [
          {
            type: 'text',
            text: separateLines(banner) + userMessage
          }
        ],
        isError: true
      };
    }
  });

  return server;
}

/**
 * Cache-reset seam for tests. No production code calls it; shutdown no longer does.
 *
 * It clears only the NOAA and Open-Meteo singletons (GOTCHAS G158). A test that
 * stubs any other service must isolate that service's cache itself. Exposed as
 * one named function rather than by exporting the two singletons, so callers
 * get a seam and not a mutable handle.
 */
export function clearServiceCaches(): void {
  noaaService.clearCache();
  openMeteoService.clearCache();
}
