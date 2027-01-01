/**
 * What check_service_status probes, and every upstream it does not.
 *
 * The not-checked list renders into every verdict so a status call made after a
 * specialist tool's error cannot be read as an all-clear for that upstream.
 * tests/unit/status-handler.test.ts pins both lists against src/services/: a new
 * service file, and every host literal in src/services/, fails that test until
 * it is placed in one of them (or declared upstream-free/no-request there). The
 * `sources` basenames and the `hosts` hostnames both exist for that test only.
 */

export interface NotCheckedUpstream {
  readonly provider: string;
  readonly sources: readonly string[];
  readonly hosts: readonly string[];
}

export const STATUS_PROBED_SOURCES: readonly string[] = Object.freeze(['noaa.ts', 'openmeteo.ts']);

// The hosts the two probes' clients are built on (noaa.ts:51, openmeteo.ts:102).
export const STATUS_PROBED_HOSTS: readonly string[] = Object.freeze(['api.weather.gov', 'archive-api.open-meteo.com']);

const entry = (provider: string, sources: string[], hosts: string[]): NotCheckedUpstream =>
  Object.freeze({ provider, sources: Object.freeze(sources), hosts: Object.freeze(hosts) });

export const STATUS_NOT_CHECKED: readonly NotCheckedUpstream[] = Object.freeze([
  entry('NOAA river gauges (NWPS)', ['noaa.ts'], ['api.water.noaa.gov']),
  entry('NOAA NCEI', ['ncei.ts'], ['www.ncei.noaa.gov']),
  entry('Aviation Weather Center METAR', ['aviationWeather.ts'], ['aviationweather.gov']),
  entry(
    'Open-Meteo (forecast, air quality, marine, flood, ensemble, seasonal and geocoding hosts)',
    ['openmeteo.ts', 'geocoding.ts', 'meteoGateObservations.ts'],
    [
      'api.open-meteo.com',
      'air-quality-api.open-meteo.com',
      'marine-api.open-meteo.com',
      'flood-api.open-meteo.com',
      'ensemble-api.open-meteo.com',
      'seasonal-api.open-meteo.com',
      'geocoding-api.open-meteo.com',
    ]
  ),
  entry('Census.gov geocoder', ['geocoding.ts', 'usdm.ts'], ['geocoding.geo.census.gov']),
  entry('Nominatim (OpenStreetMap)', ['nominatim.ts', 'geocoding.ts'], ['nominatim.openstreetmap.org']),
  entry('MET Norway', ['metno.ts', 'metAlerts.ts', 'metnoNowcast.ts'], ['api.met.no']),
  entry('NVE avalanche, landslide and flood warnings', ['avalancheForecast.ts', 'landslideWarnings.ts'], ['api01.nve.no']),
  entry('SLF avalanche bulletin', ['slfBulletin.ts'], ['aws.slf.ch']),
  entry(
    'Avalanche bulletins of Austria and Italy (the Alps)',
    ['regionalAvalanche.ts'],
    [
      'avalanche.report',
      'static.at-03.lawinen-warnung.eu',
      'static.at-04.lawinen-warnung.eu',
      'static.at-05.lawinen-warnung.eu',
      'static.at-06.lawinen-warnung.eu',
      'bollettini.aineva.it',
    ]
  ),
  entry('MeteoAlarm', ['meteoalarm.ts'], ['feeds.meteoalarm.org']),
  entry('MSC GeoMet', ['geomet.ts', 'ecccHydrometric.ts', 'ecccAqhi.ts', 'ecccSwob.ts', 'ecccCityForecast.ts', 'ecccDaily.ts'], ['api.weather.gc.ca']),
  entry('JMA', ['jma.ts', 'jmaDaily.ts'], ['www.data.jma.go.jp']),
  entry(
    'NDMA SACHET, PAGASA, BMKG, SMN-CONAGUA, IDEAM, NCM, MetService, INMET, SMN Argentina, TMD, Solomon Islands Meteorological Service, TCI Emergency Alerts, Botswana Department of Meteorological Services, National Meteorological Service of Belize, Météo Madagascar, NiMet, IMN, INAMHI, IMHPA, DMH-DINAC, Libyan National Meteorological Center, Qatar Civil Aviation Authority, Bahrain Meteorological Directorate, Tanzania Meteorological Authority, Cameroon National Meteorology Department, Egyptian Meteorological Authority, INDOMET and Office National de la Météorologie (Algeria)',
    ['nationalCap.ts'],
    [
      'sachet.ndma.gov.in',
      'publicalert.pagasa.dost.gov.ph',
      'www.bmkg.go.id',
      'smn.conagua.gob.mx',
      'alertascap.ideam.gov.co',
      'www.ncm.gov.sa',
      'alerts.metservice.com',
      'apiprevmet3.inmet.gov.br',
      'ssl.smn.gob.ar',
      'www3.smn.gob.ar',
      'www.tmd.go.th',
      'cap-sources.s3.amazonaws.com',
      'ametvigilance.meteo.dz'
    ]
  ),
  entry('Google Weather', ['googleWeather.ts'], ['weather.googleapis.com']),
  entry('Google Pollen', ['googlePollen.ts'], ['pollen.googleapis.com']),
  entry('Environment Agency', ['environmentAgency.ts', 'eaRainfall.ts'], ['environment.data.gov.uk']),
  entry('NIFC', ['nifc.ts'], ['services3.arcgis.com']),
  entry('NASA FIRMS', ['firms.ts'], ['firms.modaps.eosdis.nasa.gov']),
  entry('NASA GIBS', ['basemap.ts'], ['gibs.earthdata.nasa.gov']),
  entry('RainViewer', ['rainviewer.ts'], ['api.rainviewer.com', 'tilecache.rainviewer.com']),
  entry('Blitzortung', ['blitzortung.ts'], ['blitzortung.ha.sed.pl']),
  entry('RCC ACIS', ['acis.ts'], ['data.rcc-acis.org']),
  entry('NOAA Storm Prediction Center', ['spc.ts'], ['www.spc.noaa.gov']),
  entry('NOAA CO-OPS (Tides & Currents)', ['coops.ts'], ['api.tidesandcurrents.noaa.gov']),
  entry('NOAA NDBC buoys', ['ndbc.ts'], ['www.ndbc.noaa.gov']),
  entry('NOAA National Hurricane Center', ['nhc.ts'], ['www.nhc.noaa.gov']),
  entry(
    'NOAA Climate Prediction Center and NWS map services',
    ['cpc.ts', 'cpcDroughtOutlook.ts', 'cpcOutlook.ts', 'smokeForecast.ts'],
    ['www.cpc.ncep.noaa.gov', 'mapservices.weather.noaa.gov']
  ),
  entry('US Drought Monitor', ['usdm.ts'], ['usdmdataservices.unl.edu']),
  entry('USDA NRCS SNOTEL', ['snotel.ts'], ['wcc.sc.egov.usda.gov']),
  entry('NOAA Space Weather Prediction Center', ['swpc.ts'], ['services.swpc.noaa.gov']),
  entry('Copernicus EFFIS', ['effis.ts'], ['maps.effis.emergency.copernicus.eu']),
  entry('WSV PEGELONLINE', ['pegelonline.ts'], ['www.pegelonline.wsv.de']),
  entry("Hub'Eau (France)", ['hubeau.ts'], ['hubeau.eaufrance.fr']),
  entry('SMHI river flow (Sweden)', ['smhiHydro.ts'], ['opendata-download-hydroobs.smhi.se']),
  entry('IMOS/AODN wave buoys', ['imos.ts'], ['geoserver-123.aodn.org.au']),
  entry('Shom tide gauges (France)', ['shom.ts'], ['services.data.shom.fr']),
  entry('NEA Singapore (data.gov.sg)', ['neaSingapore.ts', 'neaTwoHourForecast.ts'], ['api-open.data.gov.sg', 'api.data.gov.sg']),
  entry('MET Malaysia (data.gov.my)', ['metMalaysia.ts', 'metMalaysiaWarnings.ts'], ['api.data.gov.my']),
  entry('SMHI station history and readings', ['smhi.ts', 'smhiCurrent.ts'], ['opendata-download-metobs.smhi.se']),
  entry('MeteoSwiss station history and readings', ['meteoSwiss.ts', 'meteoSwissCurrent.ts'], ['data.geo.admin.ch']),
  entry('FMI station history and readings', ['fmiObservations.ts', 'fmiDaily.ts'], ['opendata.fmi.fi']),
  entry('DMI station history and readings', ['dmiObservations.ts', 'dmiDaily.ts'], ['opendataapi.dmi.dk']),
  entry('GeoSphere Austria station history and readings', ['geosphereObservations.ts', 'geosphereDaily.ts'], ['dataset.api.hub.geosphere.at']),
  entry('DWD station history and readings', ['dwdObservations.ts', 'dwdDaily.ts'], ['opendata.dwd.de']),
  entry('ARSO station history and readings (Slovenia)', ['arsoObservations.ts', 'arsoDaily.ts'], ['meteo.arso.gov.si']),
  entry('Estonian Environment Agency station history', ['estonianDaily.ts'], ['keskkonnaandmed.envir.ee']),
  entry('CHMI station history, readings and river gauges (Czechia)', ['chmiObservations.ts', 'chmiRivers.ts', 'chmiDaily.ts'], ['opendata.chmi.cz']),
  entry('LVĢMC station readings and river levels (Latvia, data.gov.lv)', ['lvgmcObservations.ts', 'lvgmcRivers.ts'], ['data.gov.lv']),
  entry('FOEN river and lake gauges (Switzerland)', ['foenRivers.ts'], ['data.bafu.admin.ch']),
  entry('RMI station history and readings (Belgium)', ['rmiObservations.ts', 'rmiDaily.ts'], ['opendata.meteo.be']),
  entry('WIS2 station reports (ECCC Global Replay)', ['wis2Observations.ts'], ['wis2-grep.weather.gc.ca']),
  entry('Station readings of the Province of Bolzano (South Tyrol, Italy)', ['southTyrolObservations.ts'], ['geoservices.buergernetz.bz.it']),
  entry('Meteotrentino station readings (Trentino, Italy)', ['trentinoObservations.ts'], ['dati.meteotrentino.it']),
  entry('EUMETNET MeteoGate station readings (Netherlands, Norway)', ['meteoGateObservations.ts'], ['api.meteogate.eu']),
]);

// Semicolons, not commas: several provider labels contain commas.
export function formatNotCheckedLine(): string {
  const providers = STATUS_NOT_CHECKED.map((e) => e.provider);
  return `**Not checked by this tool:** ${providers.join('; ')}. A failure in one of these is not diagnosable here.\n`;
}
