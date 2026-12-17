/**
 * The Costa Rica, Ecuador, Panama, Paraguay, Qatar, Bahrain, Tanzania and Libya national CAP feeds, the
 * shipped map entries, driven through the real NationalCapService behind the axios seam, then through
 * get_alerts and get_weather_summary. `reverseCountry` is stubbed to the codes that Nominatim was measured
 * to return, and the Google fake is built with a key: none of the eight may ever reach it, which every row
 * checks.
 *
 * The fixtures are trimmed by hand from live bodies. The language, the offsets, the area texts and the drawn
 * areas (every vertex) are the live ones. The long texts are shortened, and the signature block is left out.
 * `sender`, `contact`, the index `<author>` and Bahrain's `senderName` are placeholders. The index
 * `<description>` is the headline here, so that the words in `place` occur nowhere else in the fixture.
 *
 * Each clock sits inside the validity of that feed's active warning (G67), and Tanzania's early-expiry
 * message has its own clock.
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { inspect } from 'node:util';

// CacheConfig reads this at import.
const { mockGet, savedCacheEnabled } = vi.hoisted(() => {
  const saved = process.env.CACHE_ENABLED;
  process.env.CACHE_ENABLED = 'true';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'national-cap-next-group-test';
  return { mockGet: vi.fn(), savedCacheEnabled: saved };
});

afterAll(() => {
  if (savedCacheEnabled === undefined) delete process.env.CACHE_ENABLED;
  else process.env.CACHE_ENABLED = savedCacheEnabled;
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => ({
      get: (...args: unknown[]) => mockGet(...args) as Promise<unknown>,
      interceptors: { response: { use: vi.fn() } }
    }))
  }
}));

import { NationalCapService, NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { flattenCapAlert, parseCapDocument } from '../../src/utils/capParse.js';
import { pointInAnyRingAcrossAntimeridian } from '../../src/utils/pointInPolygon.js';
import { logger } from '../../src/utils/logger.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';

const BUCKET = 'https://cap-sources.s3.amazonaws.com';
const SENDER = 'forecaster@example.invalid';
const CONTACT = 'placeholder contact';

interface Point {
  latitude: number;
  longitude: number;
}

type Detail = 'summary' | 'standard' | 'full';

/** One CAP document. `references` is the raw element text. */
interface Doc {
  id: string;
  sent: string;
  expires: string;
  onset?: string;
  status?: string;
  msgType?: string;
  references?: string;
  headline?: string;
}

interface Feed {
  code: string;
  now: Date;
  /** This publisher's folder in the shared bucket. */
  folder: string;
  /** The same publisher's folder in its other language, which the map never reads. */
  otherLanguageFolder: string;
  channelTitle: string;
  senderName: string;
  country: string;
  publisher: string;
  attribution: string;
  language: string;
  event: string;
  headline: string;
  urgency: string;
  severity: string;
  certainty: string;
  responseType: string;
  eventCode: string;
  onset: string;
  description: string;
  /** Words of `description` that occur nowhere else in the fixture. */
  place: string;
  instruction: string;
  web: string;
  areaDesc: string;
  /** `areaDesc` as an answer prints it: on one line, with each run of white space as one space. */
  areaShown: string;
  ring: string;
  active: Doc;
  /** Same day, earlier than `active`. */
  earlier: { id: string; sent: string };
  expired: string;
  inside: Point;
  outside: Point;
}

const CR: Feed = {
  code: 'cr',
  now: new Date('2026-07-05T20:00:00Z'),
  folder: 'cr-imn-es',
  otherLanguageFolder: 'cr-imn-en',
  channelTitle: 'Últimas alertas de Instituto Meteorologico Nacional',
  senderName: 'Instituto Meteorológico Nacional',
  country: 'Costa Rica',
  publisher: 'IMN',
  attribution: 'IMN (Instituto Meteorológico Nacional, Costa Rica), via its public CAP feed (public domain)',
  language: 'es',
  event: 'Tormenta lluvia',
  headline: 'Lluvias y Tormentas en Costa Rica',
  urgency: 'Expected',
  severity: 'Severe',
  certainty: 'Likely',
  responseType: 'Prepare',
  eventCode: 'OET-159',
  onset: '2026-07-05T12:00:00-06:00',
  description:
    'Pronóstico: Se esperan lluvias en los sectores montañosos del país y aguaceros dispersos en las ' +
    'partes bajas del Valle Central, la Zona Norte y el Pacífico Norte, con acumulados de lluvia entre ' +
    '15 mm y 30 mm, y máximos de hasta 60 mm en la Cordillera Volcánica Central y la Cordillera de ' +
    'Guanacaste.\n' +
    '\n' +
    'Advertencia: Se recomienda especial atención en la cuenca del río Sarapiquí, Aguas Zarcas y ' +
    'Siquirres, donde las lluvias de los últimos días han dejado suelos saturados.',
  place: 'Sarapiquí',
  instruction:
    'Precaución en sectores propensos a inundaciones. Prevención ante tormenta eléctrica. Mantenerse ' +
    'informados a través de los canales oficiales.',
  web: 'https://www.imn.ac.cr/web/imn/avisos-meteorologicos',
  areaDesc: 'Costa Rica',
  areaShown: 'Costa Rica',
  ring:
    '9.7524,-84.4519 9.6224,-84.0454 9.4491,-83.7708 9.3624,-83.2214 9.8823,-83.2104 10.1852,-83.6389 ' +
    '10.4122,-83.9575 10.5526,-84.3805 10.7362,-84.8914 10.8980,-85.1550 10.8009,-85.4736 ' +
    '10.4446,-85.2649 10.0446,-84.7595 9.7524,-84.4519',
  active: {
    id: 'urn:oid:2.49.0.1.188.0.2026.7.5.17.39.28',
    sent: '2026-07-05T11:39:28-06:00',
    expires: '2026-07-06T00:00:00-06:00'
  },
  earlier: { id: 'urn:oid:2.49.0.1.188.0.2026.7.5.17.29.28', sent: '2026-07-05T11:29:28-06:00' },
  expired: '2026-07-05T13:00:00-06:00',
  // San José, the capital.
  inside: { latitude: 9.9281, longitude: -84.0907 },
  // Siquirres, which the warning names. The area text is the whole country, and the drawing leaves it out.
  outside: { latitude: 10.0975, longitude: -83.5077 }
};

const EC: Feed = {
  code: 'ec',
  now: new Date('2026-12-05T12:00:00Z'),
  folder: 'ec-inamhi-es',
  otherLanguageFolder: 'ec-inamhi-en',
  channelTitle: 'Últimas alertas de Instituto Nacional de Meteorología e Hidrología',
  senderName: 'INAMHI',
  country: 'Ecuador',
  publisher: 'INAMHI',
  attribution:
    'INAMHI (Instituto Nacional de Meteorología e Hidrología, Ecuador), via its public CAP feed (public domain)',
  language: 'es',
  event: 'lluvia tormenta eléctrica',
  headline: 'LLUVIAS Y TORMENTAS ELÉCTRICAS',
  urgency: 'Expected',
  severity: 'Extreme',
  certainty: 'Likely',
  responseType: 'Monitor',
  eventCode: 'OET-159',
  onset: '2026-12-04T22:00:00-05:00',
  description:
    '• Región Litoral: Lluvias entre fuertes e intensas con tormenta y ráfagas en norte de Esmeraldas, ' +
    'Santo Domingo, Los Ríos, Guayas, Manabí, Santa Elena, El Oro y zonas de perfil costero.\n' +
    '• Región Interandina: Mayor intensidad en zonas occidentales de: Pichincha, Cotopaxi, Bolívar, ' +
    'Cañar, Azuay y Loja.\n' +
    '• Región Amazónica: Eventos entre ligeros y moderados en estribación de cordillera de: Sucumbíos, ' +
    'Napo, Pastaza, Morona Santiago y Zamora Chinchipe.',
  place: 'Morona Santiago',
  instruction: '•Es probable que se produzca acumulación de agua en hogares, negocios y caminos susceptibles.',
  web: 'https://www.inamhi.gob.ec/pronostico/advertencia.pdf',
  areaDesc: 'Ecuador',
  areaShown: 'Ecuador',
  ring:
    '1.242,-79.024 1.113,-79.076 1.088,-79.063 0.997,-78.947 0.946,-78.921 0.842,-78.908 ' +
    '0.765,-78.857 0.752,-78.805 0.726,-78.805 0.546,-78.624 0.52,-78.624 0.481,-78.547 0.481,-78.47 ' +
    '0.507,-78.418 0.533,-78.405 0.533,-78.379 0.584,-78.353 0.662,-78.392 0.804,-78.418 ' +
    '0.907,-78.379 1.036,-78.379 1.062,-78.431 1.194,-78.438 1.176,-78.456 1.198,-78.496 ' +
    '1.188,-78.516 1.213,-78.514 1.227,-78.548 1.244,-78.544 1.248,-78.618 1.277,-78.649 1.32,-78.661 ' +
    '1.33,-78.695 1.369,-78.72 1.391,-78.778 1.455,-78.848 1.457,-78.879 1.404,-78.887 1.242,-79.024',
  active: {
    id: 'urn:oid:2.49.0.1.218.0.2026.12.4.20.58.53',
    sent: '2026-12-04T15:58:53-05:00',
    expires: '2026-12-07T07:00:00-05:00'
  },
  earlier: { id: 'urn:oid:2.49.0.1.218.0.2026.12.4.20.48.53', sent: '2026-12-04T15:48:53-05:00' },
  expired: '2026-12-05T06:00:00-05:00',
  // San Lorenzo, in the far north of Esmeraldas.
  inside: { latitude: 1.2867, longitude: -78.8353 },
  // Quito, the capital, in Pichincha, which the warning names. The area text is the whole country, and the
  // drawing holds only its north-west corner.
  outside: { latitude: -0.1807, longitude: -78.4678 }
};

const PA: Feed = {
  code: 'pa',
  now: new Date('2026-12-01T12:00:00Z'),
  folder: 'pa-imhpa-es',
  otherLanguageFolder: 'pa-imhpa-en',
  channelTitle: 'Últimas alertas de Instituto de Meteorología e Hidrología de Panamá',
  senderName: 'IMHPA',
  country: 'Panama',
  publisher: 'IMHPA',
  attribution: 'IMHPA (Instituto de Meteorología e Hidrología de Panamá), via its public CAP feed (public domain)',
  language: 'es',
  event: 'LLUVIAS Y TORMENTAS',
  headline: 'LLUVIAS Y TORMENTAS',
  urgency: 'Expected',
  severity: 'Moderate',
  certainty: 'Likely',
  responseType: 'Monitor',
  eventCode: 'OET-159',
  onset: '2026-11-30T14:08:59-05:00',
  description:
    'Nuevo periodo con alto contenido de humedad, flujos de vientos y la vaguada monzónica generaran ' +
    'otros eventos de lluvias y tormentas con acumulados significativos específicamente en sectores de ' +
    'la vertiente del Caribe y sectores de la cordillera Central.\n' +
    'Se prevén para las próximas 72 horas acumulados de lluvias entre moderados y altos hacia el Caribe ' +
    'Occidental hasta costa Abajo de Colón; menores el resto del país.',
  place: 'Caribe Occidental',
  instruction: '* No intente cruzar ríos, arroyos o canales.',
  web: 'https://www.imhpa.gob.pa/es/aviso-vigilancia',
  areaDesc: 'Vertiente del Caribe, Cordillera Central, algunos sectores del Pacífico',
  areaShown: 'Vertiente del Caribe, Cordillera Central, algunos sectores del Pacífico',
  ring:
    '8.5810,-82.8149 8.5050,-82.0898 8.2876,-81.6724 8.0157,-81.6284 7.5694,-81.2219 8.0919,-80.9583 ' +
    '8.3746,-80.7715 8.5050,-80.5188 8.6679,-80.0793 8.7765,-79.8157 8.9936,-79.4531 8.8308,-78.7500 ' +
    '8.2767,-78.2446 7.7872,-78.4204 7.2644,-77.8821 7.8634,-77.3438 8.7331,-77.5415 9.2756,-78.0249 ' +
    '9.5791,-78.9697 9.6657,-79.6729 9.0370,-80.8154 8.9719,-81.8921 9.5574,-82.5952 9.4762,-82.9633 ' +
    '8.8199,-82.8754 8.5810,-82.8149',
  active: {
    id: 'urn:oid:2.49.0.1.591.0.2026.11.30.19.42.59',
    sent: '2026-11-30T14:42:59-05:00',
    expires: '2026-12-03T23:59:00-05:00'
  },
  earlier: { id: 'urn:oid:2.49.0.1.591.0.2026.11.30.19.32.59', sent: '2026-11-30T14:32:59-05:00' },
  expired: '2026-12-01T06:00:00-05:00',
  // Colón.
  inside: { latitude: 9.3592, longitude: -79.9014 },
  // Bocas del Toro, on the western Caribbean coast that the warning names. The drawing leaves it out.
  outside: { latitude: 9.3403, longitude: -82.242 }
};

const PY: Feed = {
  code: 'py',
  now: new Date('2026-11-16T22:00:00Z'),
  folder: 'py-dmh-es',
  otherLanguageFolder: 'py-dmh-en',
  channelTitle: 'Últimas alertas de Dirección de Meteorología e Hidrología',
  senderName: 'DMH-DINAC',
  country: 'Paraguay',
  publisher: 'DMH-DINAC',
  attribution: 'DMH-DINAC (Dirección de Meteorología e Hidrología, Paraguay), via its public CAP feed (public domain)',
  language: 'es',
  event: 'Lluvia, granizo y tormentas electricas',
  headline: 'Sistemas de tormentas',
  urgency: 'Expected',
  severity: 'Severe',
  certainty: 'Likely',
  responseType: 'Prepare',
  eventCode: '',
  onset: '2026-11-16T15:00:00-03:00',
  description:
    '• Lluvias: Acumulados de entre 40 y 60 mm y puntualmente superiores.\n' +
    '• Vientos: rafagas en torno a los 90 km/h y puntualmente superiores.\n' +
    '• Tormentas electricas: con alta frecuencia sobre el area.\n' +
    '• Granizos: Alta probabilidad de forma puntual',
  place: 'Alta probabilidad',
  instruction: '- Disponible en https://www.sen.gov.py/.',
  web: 'http://www.meteorologia.gov.py',
  areaDesc: 'Mapa 1 - Naranja',
  areaShown: 'Mapa 1 - Naranja',
  ring:
    '-23.4737,-58.0509 -24.9853,-58.1295 -25.3238,-57.5423 -25.6724,-57.7440 -26.4336,-58.1311 ' +
    '-26.7954,-58.4077 -27.2720,-58.6720 -27.3221,-57.9145 -27.5054,-57.1798 -27.5367,-56.3685 ' +
    '-27.3603,-56.0718 -27.4345,-55.7338 -27.1658,-55.4600 -26.8587,-54.9471 -26.0268,-54.5614 ' +
    '-24.9813,-54.3591 -23.9501,-54.2805 -23.7764,-54.7247 -23.9260,-55.3425 -23.1186,-55.4116 ' +
    '-22.7503,-55.5931 -22.3592,-55.3599 -22.3811,-55.6021 -22.0213,-56.3607 -22.2656,-57.0665 ' +
    '-21.9487,-57.9449 -23.4737,-58.0509',
  active: {
    id: 'urn:oid:2.49.0.1.600.0.2026.11.16.18.24.20',
    sent: '2026-11-16T15:24:20-03:00',
    expires: '2026-11-17T23:00:00-03:00'
  },
  earlier: { id: 'urn:oid:2.49.0.1.600.0.2026.11.16.18.14.20', sent: '2026-11-16T15:14:20-03:00' },
  expired: '2026-11-16T18:00:00-03:00',
  // Asunción, the capital.
  inside: { latitude: -25.2637, longitude: -57.5759 },
  // Filadelfia, in the Chaco. No text of this warning says whether it is meant.
  outside: { latitude: -22.35, longitude: -60.03 }
};

const QA: Feed = {
  code: 'qa',
  now: new Date('2026-12-14T23:00:00Z'),
  folder: 'qa-caa-en',
  otherLanguageFolder: 'qa-caa-ar',
  channelTitle: 'Latest alerts from Civil Aviation Authority',
  senderName: 'QMD',
  country: 'Qatar',
  publisher: 'Qatar Civil Aviation Authority',
  attribution: 'Qatar Civil Aviation Authority, via its public CAP feed (public domain)',
  language: 'en',
  event: 'fog',
  headline: 'Dense Fog Warning',
  urgency: 'Expected',
  severity: 'Severe',
  certainty: 'Possible',
  responseType: 'Monitor',
  eventCode: 'OET-082',
  onset: '2026-12-15T00:50:06+03:00',
  description:
    'Dense fog is expected over some areas of the country, causing a significant reduction in horizontal ' +
    'visibility',
  place: 'horizontal visibility',
  instruction: 'It is advised to exercise caution and follow the latest weather updates from official sources',
  web: 'https://www.caa.gov.qa/ar-qa/Pages/Metrogical.aspx',
  areaDesc: 'Qatar',
  areaShown: 'Qatar',
  ring:
    '24.70736,50.83194 24.48537,50.92959 24.41592,51.32022 24.80435,51.51553 25.11699,51.66507 ' +
    '25.45639,51.67727 25.83055,51.69864 26.18710,51.45450 26.30479,51.12185 25.94586,50.96316 ' +
    '25.59133,50.80752 25.13081,50.78006 24.70736,50.83194',
  active: {
    id: 'urn:oid:2.49.0.1.634.0.2026.12.14.20.50.50',
    sent: '2026-12-15T00:50:50+04:00',
    expires: '2026-12-15T06:50:06+03:00'
  },
  earlier: { id: 'urn:oid:2.49.0.1.634.0.2026.12.14.20.40.50', sent: '2026-12-15T00:40:50+04:00' },
  expired: '2026-12-15T01:00:00+03:00',
  // Doha, the capital.
  inside: { latitude: 25.2854, longitude: 51.531 },
  // Dukhan, on the west coast. The area text is the whole country, and the drawing leaves it out.
  outside: { latitude: 25.43, longitude: 50.78 }
};

const BH: Feed = {
  code: 'bh',
  now: new Date('2026-12-09T08:00:00Z'),
  folder: 'bh-meteo-en',
  otherLanguageFolder: 'bh-meteo-ar',
  channelTitle: 'Latest alerts from Meteorological Directorate',
  // The live field is a user account in address form.
  senderName: SENDER,
  country: 'Bahrain',
  publisher: 'Bahrain Meteorological Directorate',
  attribution: 'Bahrain Meteorological Directorate, via its public CAP feed (public domain)',
  language: 'en',
  event: 'Strong winds and high seas',
  headline: 'Strong winds and high seas',
  urgency: 'Expected',
  severity: 'Moderate',
  certainty: 'Likely',
  responseType: 'Prepare',
  eventCode: 'OET-218',
  onset: '2026-12-09T00:00:00+03:00',
  description: 'Strong NW\'ly winds reaching 27kt at times and seas rising up to 7ft offshore.',
  place: '7ft offshore',
  instruction:
    'The Meteorological Directorate of the Ministry of Transportation and Telecommunications advises the ' +
    'public to be cautious and follow up on updates of weather forecasts through official channels.',
  web: 'http://www.bahrainweather.gov.bh/',
  areaDesc: 'The Kingdom of Bahrain and Nearby Areas',
  areaShown: 'The Kingdom of Bahrain and Nearby Areas',
  ring:
    '26.68182,50.59753 26.62782,50.43823 26.32296,50.30640 26.08145,50.28442 26.00249,50.30090 ' +
    '25.97286,50.30090 25.79495,50.34485 25.71579,50.39429 25.66133,50.49866 25.57218,50.57007 ' +
    '25.58704,50.71838 25.70589,50.83374 26.13571,50.89417 26.37711,50.98755 26.62782,51.04248 ' +
    '26.72599,50.98206 26.70145,50.75134 26.68182,50.59753',
  active: {
    id: 'urn:oid:2.49.0.1.48.0.2026.12.8.15.42.53',
    sent: '2026-12-08T18:42:53+03:00',
    expires: '2026-12-12T22:00:00+03:00'
  },
  earlier: { id: 'urn:oid:2.49.0.1.48.0.2026.12.8.15.32.53', sent: '2026-12-08T18:32:53+03:00' },
  expired: '2026-12-09T10:00:00+03:00',
  // Manama, the capital.
  inside: { latitude: 26.2285, longitude: 50.586 },
  // The south of the Hawar Islands. The area text is the whole country, and the drawing leaves it out.
  outside: { latitude: 25.61, longitude: 50.76 }
};

const TZ: Feed = {
  code: 'tz',
  now: new Date('2026-12-12T20:00:00Z'),
  folder: 'tz-tma-en',
  otherLanguageFolder: 'tz-tma-sw',
  channelTitle: 'Latest alerts from  Tanzania Meteorological Authority',
  senderName: 'Tanzania Meteorological Authority',
  country: 'Tanzania',
  publisher: 'Tanzania Meteorological Authority',
  attribution: 'Tanzania Meteorological Authority, via its public CAP feed (public domain)',
  language: 'en',
  event: 'HEAVY RAIN',
  headline: 'ADVISORY: HEAVY RAIN',
  urgency: 'Expected',
  severity: 'Moderate',
  certainty: 'Likely',
  responseType: 'Monitor',
  eventCode: '',
  onset: '2026-12-12T21:00:00+03:00',
  description:
    'ADVISORY  of heavy rain is issued over few areas of Singida, Mbeya, Iringa, Mwanza, Geita, Simiyu, ' +
    'Njombe, Songwe, Rukwa, Katavi, Tabora, Kigoma and Shinyanga regions.\n' +
    '\n' +
    'Likelihood: MEDIUM\n' +
    'Impact: MEDIUM\n' +
    ' \n' +
    'Impact expected: \n' +
    'Localized floods over few areas.  \n' +
    '\n' +
    'activities.\n' +
    '\n' +
    'Be prepared.',
  place: 'Simiyu',
  instruction: 'The Residents of high risk areas are advised TO TAKE preventive measures.',
  web: 'https://www.meteo.go.tz',
  areaDesc:
    'areas of Mbeya, Iringa,Singida, Mwanza, Geita, \n' +
    'Njombe, Songwe, Rukwa, Katavi, Tabora, Kigoma and Shinyanga regions.',
  areaShown:
    'areas of Mbeya, Iringa,Singida, Mwanza, Geita, Njombe, Songwe, Rukwa, Katavi, Tabora, Kigoma and ' +
    'Shinyanga regions.',
  ring:
    '-2.2406,33.7061 -2.2406,30.7617 -2.1089,31.2891 -2.1089,31.8604 -2.1089,32.3438 -2.1967,32.9590 ' +
    '-4.4779,29.4434 -5.1785,29.9268 -5.7034,29.7949 -6.4463,30.1465 -7.0573,30.4980 -7.7981,30.8496 ' +
    '-8.3202,31.3770 -8.7548,31.8604 -9.1021,32.3877 -9.1889,33.0029 -9.1889,33.5303 -9.4057,34.0137 ' +
    '-10.1419,34.4531 -10.0121,35.1563 -9.4924,35.3760 -8.6245,35.0244 -8.3637,34.8486 ' +
    '-7.9287,34.8047 -7.2317,34.3213 -6.7083,35.0244 -6.2279,35.2002 -5.5285,35.3320 -5.0472,35.2002 ' +
    '-4.3902,34.6729 -2.1967,34.8486 -2.1967,34.2773 -2.2406,33.7061',
  active: {
    id: 'urn:oid:2.49.0.1.834.0.2026.12.12.5.55.16',
    sent: '2026-12-12T08:55:16+03:00',
    expires: '2026-12-13T20:59:00+03:00'
  },
  earlier: { id: 'urn:oid:2.49.0.1.834.0.2026.12.12.5.45.16', sent: '2026-12-12T08:45:16+03:00' },
  expired: '2026-12-12T22:00:00+03:00',
  // Mwanza.
  inside: { latitude: -2.5164, longitude: 32.9175 },
  // Kigoma, which the warning names. The drawing leaves it out.
  outside: { latitude: -4.877, longitude: 29.627 }
};

const LY: Feed = {
  code: 'ly',
  now: new Date('2026-12-11T08:00:00Z'),
  folder: 'ly-nmc-ar',
  otherLanguageFolder: 'ly-nmc-en',
  channelTitle: 'أحدث التنبيهات من  المركز الوطني للأرصاد الجوية',
  senderName: 'المركز الوطني للأرصاد الجوية ليبيا Libyan National Meteorological Center',
  country: 'Libya',
  publisher: 'Libyan National Meteorological Center',
  attribution: 'Libyan National Meteorological Center, via its public CAP feed (public domain)',
  language: 'ar',
  event: 'أمطار',
  headline: 'امطار متفرقة على مناطق الشمال الشرقى',
  urgency: 'Expected',
  severity: 'Moderate',
  certainty: 'Likely',
  responseType: 'Prepare',
  eventCode: 'OET-159',
  onset: '2026-12-10T10:00:00+02:00',
  description:
    'فرصة سقوط أمطار من حين لاخر متوسطة الشدة إلى غزيرة أحياناً خلال هذا اليوم الخميس واليومين القادمين  ' +
    'على بعض مناطق الشمال الشرقى ( اجدابيا -سهل بنغازي - مناطق الجبل الأخضر – المنطقة الممتدة من المرج ' +
    'إلى درنة ) يصحبها خلايا رعدية، مما يتسبب في تجمع المياه في الأماكن المنخفضة، مع احتمال جريان بعض ' +
    'الأودية المحلية',
  place: 'الجبل الأخضر',
  instruction: 'عليه وجب أخذ الحيطة والحذر  والابتعاد عن مجاري الأودية وتجنب عبور الطرق المغمورة بالمياه',
  web: '',
  areaDesc: 'علي  بعض مناطق شمال شرق ليبيا',
  areaShown: 'علي بعض مناطق شمال شرق ليبيا',
  ring:
    '30.3255,19.6655 30.6474,20.1929 31.2786,20.4016 31.8496,20.2478 32.2500,20.6213 32.4727,21.2256 ' +
    '32.4727,22.7637 32.4727,22.9944 32.6671,23.1921 33.2295,22.3792 33.1468,21.0608 32.4078,19.6326 ' +
    '31.4005,19.0173 31.0906,18.9404 30.4866,19.0613 30.3255,19.6655',
  active: {
    id: 'urn:oid:2.49.0.1.434.0.2026.12.10.7.24.12',
    sent: '2026-12-10T09:24:12+02:00',
    expires: '2026-12-12T20:00:00+02:00'
  },
  earlier: { id: 'urn:oid:2.49.0.1.434.0.2026.12.10.7.14.12', sent: '2026-12-10T09:14:12+02:00' },
  expired: '2026-12-11T09:00:00+02:00',
  // Benghazi, which the warning names.
  inside: { latitude: 32.1167, longitude: 20.0667 },
  // Tripoli, the capital, in the west. The warning is for the north-east.
  outside: { latitude: 32.8872, longitude: 13.1913 }
};

const FEEDS: Array<[string, Feed]> = [
  ['cr', CR],
  ['ec', EC],
  ['pa', PA],
  ['py', PY],
  ['qa', QA],
  ['bh', BH],
  ['tz', TZ],
  ['ly', LY]
];

/** The live Tanzanian message of 2026-04-01: a new warning, sent with the dates of the week before. */
const EARLY_EXPIRY: Doc = {
  id: 'urn:oid:2.49.0.1.834.0.2026.4.1.12.38.16',
  sent: '2026-04-01T15:38:16+03:00',
  onset: '2026-03-25T21:00:00+03:00',
  expires: '2026-03-26T20:59:00+03:00'
};
/** 52 minutes, and 24 h 1 min, after that message was sent. */
const EARLY_INSIDE_LIMIT = new Date('2026-04-01T13:30:00Z');
const EARLY_AFTER_LIMIT = new Date('2026-04-02T12:39:30Z');

/** A sibling publisher in the same bucket. */
const OTHER_FOLDER = 'sb-met-en';

function docXml(feed: Feed, d: Doc): string {
  const eventCode =
    feed.eventCode === ''
      ? ''
      : '    <cap:eventCode>\n      <cap:valueName>OET:v1.2</cap:valueName>\n' +
        `      <cap:value>${feed.eventCode}</cap:value>\n    </cap:eventCode>\n`;
  const references = d.references === undefined ? '' : `  <cap:references>${d.references}</cap:references>\n`;
  const web = feed.web === '' ? '' : `    <cap:web>${feed.web}</cap:web>\n`;
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<?xml-stylesheet type="text/xsl" href="${BUCKET}/${feed.folder}/alert-style.xsl" ?>\n` +
    '<cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">\n' +
    `  <cap:identifier>${d.id}</cap:identifier>\n  <cap:sender>${SENDER}</cap:sender>\n` +
    `  <cap:sent>${d.sent}</cap:sent>\n  <cap:status>${d.status ?? 'Actual'}</cap:status>\n` +
    `  <cap:msgType>${d.msgType ?? 'Alert'}</cap:msgType>\n  <cap:scope>Public</cap:scope>\n${references}` +
    `  <cap:info>\n    <cap:language>${feed.language}</cap:language>\n    <cap:category>Met</cap:category>\n` +
    `    <cap:event>${feed.event}</cap:event>\n    <cap:responseType>${feed.responseType}</cap:responseType>\n` +
    `    <cap:urgency>${feed.urgency}</cap:urgency>\n    <cap:severity>${feed.severity}</cap:severity>\n` +
    `    <cap:certainty>${feed.certainty}</cap:certainty>\n${eventCode}` +
    `    <cap:onset>${d.onset ?? feed.onset}</cap:onset>\n    <cap:expires>${d.expires}</cap:expires>\n` +
    `    <cap:senderName>${feed.senderName}</cap:senderName>\n` +
    `    <cap:headline>${d.headline ?? feed.headline}</cap:headline>\n` +
    `    <cap:description>${feed.description}</cap:description>\n` +
    `    <cap:instruction>${feed.instruction}</cap:instruction>\n${web}` +
    `    <cap:contact>${CONTACT}</cap:contact>\n    <cap:area>\n` +
    `      <cap:areaDesc>${feed.areaDesc}</cap:areaDesc>\n      <cap:polygon>${feed.ring}</cap:polygon>\n` +
    '    </cap:area>\n  </cap:info>\n</cap:alert>\n'
  );
}

/** The reference that names one message: its full `sender,identifier,sent` triple. */
function tripleOf(d: { id: string; sent: string }): string {
  return `${SENDER},${d.id},${d.sent}`;
}

const indexUrl = (feed: Feed): string => `${BUCKET}/${feed.folder}/rss.xml`;
const channelTitle = (feed: Feed): string => `    <title>${feed.channelTitle}</title>\n    <link>`;

/** The live channel head. `link` is the text channel link; the `atom:link` and image links stay live. */
function channelHead(feed: Feed, link = indexUrl(feed)): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    `<?xml-stylesheet type="text/xsl" href="${BUCKET}/${feed.folder}/rss-style.xsl"?>\n` +
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">\n  <channel>\n' +
    '    <atom:link rel="hub" href="//alert-hub.appspot.com" />\n' +
    `    <atom:link rel="self" href="${indexUrl(feed)}" type="application/rss+xml" />\n` +
    `${channelTitle(feed)}${link}</link>\n` +
    `    <description>${feed.channelTitle}</description>\n    <language>en</language>\n` +
    '    <copyright>public domain</copyright>\n    <pubDate>Wed, 16 Dec 2026 13:50:35 +0000</pubDate>\n' +
    '    <lastBuildDate>Wed, 16 Dec 2026 13:50:35 +0000</lastBuildDate>\n' +
    '    <docs>http://blogs.law.harvard.edu/tech/rss</docs>\n    <image>\n' +
    `      <title>${feed.channelTitle}</title>\n` +
    `      <url>https://alert-hub.s3.amazonaws.com/images/${feed.folder}.png</url>\n` +
    `      <link>${indexUrl(feed)}</link>\n    </image>\n`
  );
}

function item(feed: Feed, guid: string, link: string): string {
  return (
    `    <item>\n      <title>${feed.headline}</title>\n      <link>${link}</link>\n` +
    `      <description>${feed.headline}</description>\n` +
    `      <author>${SENDER} (${feed.senderName})</author>\n      <category>Met</category>\n` +
    `      <guid>${guid}</guid>\n      <pubDate>Wed, 16 Dec 2026 13:50:28 +0000</pubDate>\n    </item>\n`
  );
}

const channel = (head: string, items = ''): string => `${head}${items}  </channel>\n</rss>\n`;
const docUrl = (feed: Feed, n: number): string => `${BUCKET}/${feed.folder}/doc-${n}.xml`;

type Reply = string | { response: { status: number } } | { code: string; message: string };

/** Serve exact URLs. A string is a 200 body; an object is an axios-style rejection; no route is a 404. */
function serve(routes: Record<string, Reply>): void {
  mockGet.mockImplementation((url: string) => {
    const reply = Object.hasOwn(routes, url) ? routes[url] : { response: { status: 404 } };
    return typeof reply === 'string' ? Promise.resolve({ data: reply, status: 200 }) : Promise.reject(reply);
  });
}

/** An index that lists these documents, newest first, each served from the publisher's own folder. */
function serveDocs(feed: Feed, docs: Doc[], head = channelHead(feed)): void {
  const routes: Record<string, Reply> = {
    [indexUrl(feed)]: channel(head, docs.map((d, n) => item(feed, d.id, docUrl(feed, n))).join(''))
  };
  docs.forEach((d, n) => {
    routes[docUrl(feed, n)] = docXml(feed, d);
  });
  serve(routes);
}

const requested = (): string[] => mockGet.mock.calls.map(call => call[0] as string);

const getPublicAlerts = vi.fn(async () => ({ alerts: [], covered: true }));

type Caller = (feed: Feed, point: Point, detail?: Detail) => Promise<string>;

function deps(feed: Feed) {
  return {
    noaa: {
      getStations: vi.fn(async () => ({ features: [] })),
      getAlerts: vi.fn(async () => ({ features: [] }))
    } as unknown as NOAAService,
    store: { get: vi.fn(() => undefined) } as unknown as LocationStore,
    geocoding: { search: vi.fn(async () => []) } as unknown as GeocodingService,
    meteoAlarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    geoMet: { getAlerts: vi.fn(async () => []) } as unknown as GeoMetService,
    nominatim: { reverseCountry: vi.fn(async () => feed.code) } as unknown as NominatimService,
    google: { isKeyAvailable: vi.fn(() => true), getPublicAlerts } as unknown as GoogleWeatherService,
    cap: new NationalCapService({ now: () => feed.now, backoffJitter: () => 0.5 })
  };
}

const alertsText: Caller = async (feed, point, detail = 'full') => {
  const d = deps(feed);
  const out = await handleGetAlerts(
    { ...point, detail }, d.noaa, d.store, d.geocoding, d.meteoAlarm, d.geoMet, d.nominatim, d.google, d.cap
  );
  return out.content[0].text;
};

const summaryText: Caller = async (feed, point, detail = 'full') => {
  const d = deps(feed);
  const out = await handleGetWeatherSummary(
    { ...point, include: ['alerts'], detail },
    d.noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    d.store,
    d.geocoding,
    d.meteoAlarm,
    d.geoMet,
    d.nominatim,
    d.google,
    d.cap
  );
  return out.content[0].text;
};

const CALLERS: Array<[string, Caller]> = [
  ['get_alerts', alertsText],
  ['get_weather_summary', summaryText]
];

const count = (text: string, needle: string): number => text.split(needle).length - 1;

/** The description as an answer prints it: verbatim, inside its own fence. */
const fencedDescription = (feed: Feed): string => `\n**Description:**\n\`\`\`\n${feed.description}\n\`\`\`\n`;

const CLOSING_LINE =
  '*Showing standard detail. Use detail="full" to list up to 25 warnings and to add any web link.*';

/** The one line that `detail: "summary"` prints for a single warning of this feed. */
const countLine = (feed: Feed): string => `**Country-level (no usable geometry):** ${feed.severity}: 1`;

/** The text without its coordinate lines (the summary prints two). */
function withoutLocation(text: string): string {
  return text.split('\n').filter(line => !line.startsWith('**Location:**')).join('\n');
}

const COUNTRY_LEVEL_LINE =
  '**Country-level warnings** — *matched at country level (no usable area geometry for these alerts) — they may not affect your exact location:*';

const notLoaded = (feed: Feed): string =>
  `1 alert in the ${feed.publisher} feed could not be loaded and is not shown — this is not an all-clear for those alerts.`;

/** The all-clear for a feed with no warning in force. */
function expectQuiet(feed: Feed, text: string): void {
  expect(text).toContain(`✅ **No active weather alerts for your location in ${feed.country}.**`);
  expect(text).toContain(`Checked against ${feed.publisher}'s public CAP feed — no active warnings nationwide.`);
  expect(text).not.toContain(COUNTRY_LEVEL_LINE);
}

/** The failed-index answer: an error from get_alerts, the unavailable section in the summary. */
async function expectFailure(call: Caller, feed: Feed, sentence: string): Promise<void> {
  if (call === alertsText) {
    await expect(call(feed, feed.outside)).rejects.toThrow(sentence);
    return;
  }
  const text = await call(feed, feed.outside);
  expect(text).toContain('## alerts (unavailable)');
  expect(text).toContain(`Could not retrieve alerts data for this location: ${sentence}`);
  expect(text).not.toContain('✅');
}

const shapeSentence = (feed: Feed): string => `${feed.publisher} alert feed index has an unexpected shape`;

describe('Costa Rica, Ecuador, Panama, Paraguay, Qatar, Bahrain, Tanzania and Libya national CAP feeds (the shipped map entries)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockGet.mockReset();
    getPublicAlerts.mockClear();
    for (const method of ['debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(logger, method).mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    // Read before the restore, so that no reset can empty the record first.
    const googleCalls = getPublicAlerts.mock.calls.length;
    vi.useRealTimers();
    vi.restoreAllMocks();
    expect(googleCalls, 'Google must never be asked for these countries').toBe(0);
  });

  describe('map shape', () => {
    it.each<[string, string, string, string, string, string]>([
      ['cr', 'Costa Rica', 'cr-imn-es', 'es', 'IMN', 'IMN (Instituto Meteorológico Nacional, Costa Rica), via its public CAP feed (public domain)'],
      ['ec', 'Ecuador', 'ec-inamhi-es', 'es', 'INAMHI', 'INAMHI (Instituto Nacional de Meteorología e Hidrología, Ecuador), via its public CAP feed (public domain)'],
      ['pa', 'Panama', 'pa-imhpa-es', 'es', 'IMHPA', 'IMHPA (Instituto de Meteorología e Hidrología de Panamá), via its public CAP feed (public domain)'],
      ['py', 'Paraguay', 'py-dmh-es', 'es', 'DMH-DINAC', 'DMH-DINAC (Dirección de Meteorología e Hidrología, Paraguay), via its public CAP feed (public domain)'],
      ['qa', 'Qatar', 'qa-caa-en', 'en', 'Qatar Civil Aviation Authority', 'Qatar Civil Aviation Authority, via its public CAP feed (public domain)'],
      ['bh', 'Bahrain', 'bh-meteo-en', 'en', 'Bahrain Meteorological Directorate', 'Bahrain Meteorological Directorate, via its public CAP feed (public domain)'],
      ['tz', 'Tanzania', 'tz-tma-en', 'en', 'Tanzania Meteorological Authority', 'Tanzania Meteorological Authority, via its public CAP feed (public domain)'],
      ['ly', 'Libya', 'ly-nmc-ar', 'ar', 'Libyan National Meteorological Center', 'Libyan National Meteorological Center, via its public CAP feed (public domain)']
    ])('%s carries these values and sets no other option', (code, name, folder, preferLanguage, publisher, attribution) => {
      expect(NATIONAL_CAP_FEEDS[code]).toStrictEqual({
        name,
        indexUrl: `https://cap-sources.s3.amazonaws.com/${folder}/rss.xml`,
        indexKind: 'rss',
        polygonSource: 'none',
        preferLanguage,
        publisher,
        attribution,
        allowedHosts: ['cap-sources.s3.amazonaws.com'],
        allowedPathPrefixes: [`/${folder}/`],
        strictIndexShape: true,
        checkQuietLinkPath: true,
        descriptionAtStandard: true,
        // Bahrain alone puts a user account in `senderName`.
        ...(code === 'bh' ? { omitSenderName: true } : {}),
        // Tanzania alone has sent a warning that expired before it was sent.
        ...(code === 'tz' ? { discloseImpossibleExpiry: true } : {})
      });
    });

    it('every feed has its own publisher name', () => {
      const publishers = Object.values(NATIONAL_CAP_FEEDS).map(feed => feed.publisher);
      expect(new Set(publishers).size).toBe(publishers.length);
    });
  });

  describe.each(FEEDS)('%s', (_code, feed) => {
    beforeEach(() => {
      vi.setSystemTime(feed.now);
    });

    it('the two sample points really are inside and outside the drawn area', () => {
      const ring = feed.ring.split(' ').map(pair => pair.split(',').map(Number) as [number, number]);
      const inRing = (p: Point): boolean => pointInAnyRingAcrossAntimeridian(p.latitude, p.longitude, [ring]);
      expect(inRing(feed.inside)).toBe(true);
      expect(inRing(feed.outside)).toBe(false);
    });

    it('the fixture names the place in the description of the document and nowhere else', () => {
      expect(count(docXml(feed, feed.active), feed.place)).toBe(1);
      expect(count(channel(channelHead(feed), item(feed, feed.active.id, docUrl(feed, 0))), feed.place)).toBe(0);
    });

    describe.each(CALLERS)('through %s', (_name, call) => {
      it('lists an active warning at country level, the same inside and outside its area', async () => {
        serveDocs(feed, [feed.active]);
        const outside = await call(feed, feed.outside);

        expect(outside).toContain(`Weather Alerts — ${feed.country}`);
        expect(outside).toContain(COUNTRY_LEVEL_LINE);
        expect(outside).toContain(`**${feed.event}**`);
        expect(outside).toContain(`**Area:** ${feed.areaShown}\n`);
        if (feed.code !== 'bh') expect(outside).toContain(`**Sender:** ${feed.senderName}\n`);
        expect(count(outside, feed.attribution)).toBe(1);
        expect(outside).not.toContain('matched to your location');
        expect(outside).not.toContain('could not be loaded');
        expect(outside).not.toContain('✅');

        expect(withoutLocation(await call(feed, feed.inside))).toBe(withoutLocation(outside));
      });

      const target: Doc = { ...feed.earlier, expires: feed.active.expires, headline: 'Earlier message' };

      it.each<[string, Doc[]]>([
        [
          'a Cancel and its target',
          [{ ...feed.active, msgType: 'Cancel', references: tripleOf(target) }, target]
        ],
        ['an expired warning', [{ ...feed.active, expires: feed.expired }]],
        ['a Test message', [{ ...feed.active, status: 'Test' }]]
      ])('does not show %s, and reads the rest as quiet', async (_label, docs) => {
        serveDocs(feed, docs);
        const text = await call(feed, feed.inside);

        expectQuiet(feed, text);
        expect(text).not.toContain('could not be loaded');
        // Every document was read, so the answer comes from the lifecycle rules.
        expect(requested()).toEqual([indexUrl(feed), ...docs.map((_, n) => docUrl(feed, n))]);
      });

      it('shows the new half of an Update pair and not the old one', async () => {
        serveDocs(feed, [
          { ...feed.active, msgType: 'Update', references: tripleOf(target), headline: 'Later message' },
          target
        ]);
        const text = await call(feed, feed.outside);

        expect(text).toContain('**Headline:** Later message');
        expect(text).not.toContain('Earlier message');
        expect(count(text, '**Issued:**')).toBe(1);
      });

      it('reads the live channel with no items as quiet, requesting only the index', async () => {
        serve({ [indexUrl(feed)]: channel(channelHead(feed)) });
        expectQuiet(feed, await call(feed, feed.outside));
        expect(requested()).toEqual([indexUrl(feed)]);
      });

      it.each<[string, Reply, string]>([
        ['a 403', { response: { status: 403 } }, `${feed.publisher} alert feed returned status 403`],
        [
          'a timeout',
          { code: 'ECONNABORTED', message: 'timeout of 30000ms exceeded' },
          `${feed.publisher} alert feed request timed out`
        ],
        [
          'an HTML page',
          '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>Checking</body></html>',
          shapeSentence(feed)
        ],
        [
          // The image and the `atom:link` elements keep theirs, which must not stand in for the channel's own.
          'a channel with no items and no link',
          channel(channelHead(feed).replace(`    <link>${indexUrl(feed)}</link>\n    <description>`, '    <description>')),
          shapeSentence(feed)
        ],
        [
          "a channel with no items whose link names another publisher's folder",
          channel(channelHead(feed, `${BUCKET}/${OTHER_FOLDER}/rss.xml`)),
          shapeSentence(feed)
        ]
      ])('never gives an all-clear for %s', async (_label, reply, sentence) => {
        serve({ [indexUrl(feed)]: reply });
        await expectFailure(call, feed, sentence);
        expect(requested()).toEqual([indexUrl(feed)]);
      });

      it('counts a document that does not parse, and gives no all-clear', async () => {
        serve({
          [indexUrl(feed)]: channel(channelHead(feed), item(feed, feed.active.id, docUrl(feed, 0))),
          [docUrl(feed, 0)]: docXml(feed, feed.active).replace('</cap:info>', '')
        });
        const text = await call(feed, feed.outside);

        expect(text).toContain(notLoaded(feed));
        expect(text).toContain(`The ${feed.publisher} alert list could not be loaded for your location.`);
        expect(text).not.toContain('✅');
      });

      it.each([
        ["another publisher's folder", `${BUCKET}/${OTHER_FOLDER}/x.xml`],
        ["the same publisher's other language", `${BUCKET}/${feed.otherLanguageFolder}/x.xml`],
        [
          "another publisher's folder through encoded dot segments",
          `${BUCKET}/${feed.folder}/%2e%2e/${OTHER_FOLDER}/x.xml`
        ]
      ])('never requests a link to %s, counts it and discloses it', async (_label, link) => {
        // The link would answer with a warning in force, so a fetch would show in the text as well.
        serve({
          [indexUrl(feed)]: channel(channelHead(feed), item(feed, feed.active.id, link)),
          [link]: docXml(feed, feed.active)
        });
        const text = await call(feed, feed.outside);

        expect(requested()).toEqual([indexUrl(feed)]);
        expect(text).toContain(notLoaded(feed));
        expect(text).not.toContain(`**${feed.event}**`);
        expect(text).not.toContain('✅');
      });

      it('prints the description at standard as well as at full, and never at summary', async () => {
        serveDocs(feed, [feed.active]);

        const standard = await call(feed, feed.outside, 'standard');
        expect(count(standard, fencedDescription(feed))).toBe(1);
        expect(count(standard, feed.place)).toBe(1);
        expect(count(standard, CLOSING_LINE)).toBe(1);
        expect(standard).not.toContain('complete warning descriptions');
        // The closing line promises a web link at full, so none is printed here.
        expect(standard).not.toContain('**More info:**');

        const full = await call(feed, feed.outside, 'full');
        expect(count(full, fencedDescription(feed))).toBe(1);
        expect(count(full, feed.place)).toBe(1);
        expect(full).not.toContain('Showing standard detail');
        expect(count(full, '**More info:**')).toBe(feed.web === '' ? 0 : 1);

        const summary = await call(feed, feed.outside, 'summary');
        expect(summary).toContain(countLine(feed));
        expect(summary).not.toContain(feed.place);
        expect(summary).not.toContain('**Description:**');
      });

      describe.each<Detail>(['summary', 'standard', 'full'])('at detail %s', detail => {
        const loadedMarker = detail === 'summary' ? countLine(feed) : `**${feed.event}**`;

        it.each<[string, Reply, string]>([
          ['loaded', docXml(feed, feed.active), loadedMarker],
          ['unparseable', docXml(feed, feed.active).replace('</cap:info>', ''), notLoaded(feed)],
          ['refused', { response: { status: 403 } }, notLoaded(feed)]
        ])('puts no sender or contact in the text or in a log, with the document %s', async (_label, reply, marker) => {
          serve({
            [indexUrl(feed)]: channel(channelHead(feed), item(feed, feed.active.id, docUrl(feed, 0))),
            [docUrl(feed, 0)]: reply
          });
          const text = await call(feed, feed.outside, detail);
          const logged = inspect(
            (['debug', 'info', 'warn', 'error'] as const).map(method => vi.mocked(logger[method]).mock.calls),
            { depth: null, maxStringLength: null, maxArrayLength: null }
          );

          expect(text).toContain(marker);
          for (const placeholder of [SENDER, CONTACT]) {
            expect(text).not.toContain(placeholder);
            expect(logged).not.toContain(placeholder);
          }
        });
      });
    });
  });

  describe.each(CALLERS)('one country each, through %s', (_name, call) => {
    it('cr: a ring over the default limit loads, and leaves no count line and no geometry note', async () => {
      vi.setSystemTime(CR.now);
      // A circle around San José with as many points as the longest live ring.
      const points = 13169;
      const ring = Array.from({ length: points }, (_, n) => {
        const angle = (2 * Math.PI * (n % (points - 1))) / (points - 1);
        return `${(9.9281 + 0.3 * Math.sin(angle)).toFixed(5)},${(-84.0907 + 0.3 * Math.cos(angle)).toFixed(5)}`;
      }).join(' ');
      const large: Feed = { ...CR, ring };
      // Control: this ring really is too long for a feed that reads its rings.
      const inline = flattenCapAlert(
        parseCapDocument(docXml(large, large.active)), { ...NATIONAL_CAP_FEEDS.cr, polygonSource: 'inline' }, 'cr'
      );
      expect(inline?.polygonUnavailable).toBe(true);

      serveDocs(large, [large.active]);
      const text = await call(large, large.outside, 'standard');

      expect(text).toContain(COUNTRY_LEVEL_LINE);
      expect(text).toContain(`**${large.event}**`);
      expect(count(text, fencedDescription(large))).toBe(1);
      expect(text).not.toContain('could not be loaded');
      expect(text).not.toContain('Area geometry for');
      expect(text).not.toContain('✅');
    });

    it('ly: Arabic text renders, the prose unchanged and the area with each run of spaces as one', async () => {
      vi.setSystemTime(LY.now);
      serveDocs(LY, [LY.active]);
      const text = await call(LY, LY.outside, 'standard');

      expect(text).toContain('**أمطار**');
      expect(text).toContain('**Headline:** امطار متفرقة على مناطق الشمال الشرقى\n');
      expect(LY.areaDesc).toContain('علي  بعض');
      expect(text).toContain('**Area:** علي بعض مناطق شمال شرق ليبيا\n');
      // The prose keeps its own double spaces.
      expect(LY.description).toContain('القادمين  على');
      expect(count(text, fencedDescription(LY))).toBe(1);
      expect(LY.instruction).toContain('والحذر  والابتعاد');
      expect(count(text, `\n**Instructions:**\n\`\`\`\n${LY.instruction}\n\`\`\`\n`)).toBe(1);
    });

    it.each<Detail>(['summary', 'standard', 'full'])('bh: prints no sender line at detail %s', async detail => {
      vi.setSystemTime(BH.now);
      serveDocs(BH, [BH.active]);
      const text = await call(BH, BH.outside, detail);

      expect(text).toContain(detail === 'summary' ? countLine(BH) : `**${BH.event}**`);
      expect(text).not.toContain('**Sender:**');
      // The attribution line still names the service.
      expect(count(text, BH.attribution)).toBe(1);
    });

    it('control: the same document through qa has a sender line', async () => {
      const throughQa: Feed = { ...BH, code: 'qa', folder: QA.folder, country: QA.country, publisher: QA.publisher };
      vi.setSystemTime(throughQa.now);
      serveDocs(throughQa, [BH.active]);
      const text = await call(throughQa, throughQa.outside, 'standard');

      expect(text).toContain(`**${BH.event}**`);
      expect(count(text, `**Sender:** ${SENDER}\n`)).toBe(1);
    });
  });

  describe.each(CALLERS)('a new warning that expired before it was sent, through %s', (_name, call) => {
    const early: Feed = { ...TZ, now: EARLY_INSIDE_LIMIT };

    it('tz: gives no all-clear, and says that one alert could not be loaded', async () => {
      vi.setSystemTime(early.now);
      serveDocs(early, [EARLY_EXPIRY]);
      const text = await call(early, early.outside);

      expect(text).toContain(notLoaded(early));
      expect(text).toContain('**No alert in force among those that could be read.**');
      expect(text).not.toContain('✅');
      expect(requested()).toEqual([indexUrl(early), docUrl(early, 0)]);
    });

    it('tz: is only an expired warning after 24 hours', async () => {
      const later: Feed = { ...TZ, now: EARLY_AFTER_LIMIT };
      vi.setSystemTime(later.now);
      serveDocs(later, [EARLY_EXPIRY]);
      const text = await call(later, later.outside);

      expectQuiet(later, text);
      expect(text).not.toContain('could not be loaded');
    });

    it('control: qa, which does not set the option, reads the same message as expired', async () => {
      const throughQa: Feed = { ...QA, now: EARLY_INSIDE_LIMIT };
      vi.setSystemTime(throughQa.now);
      serveDocs(throughQa, [EARLY_EXPIRY]);
      const text = await call(throughQa, throughQa.outside);

      expectQuiet(throughQa, text);
      expect(text).not.toContain('could not be loaded');
      expect(requested()).toEqual([indexUrl(throughQa), docUrl(throughQa, 0)]);
    });
  });
});
