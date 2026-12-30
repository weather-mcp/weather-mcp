/**
 * Air quality utility functions for AQI interpretation and health recommendations
 */

import { isInCanadaGaugeBox } from './geography.js';
import { isInWesternAleutians } from './nwsJurisdiction.js';

/**
 * US AQI health category information
 */
export interface AQICategory {
  level: string;
  description: string;
  healthImplications: string;
  cautionaryStatement: string;
  color: string;
}

/**
 * UV index category information
 */
export interface UVIndexCategory {
  level: string;
  description: string;
  recommendation: string;
}

/**
 * Get US AQI health category based on AQI value
 * US EPA AQI scale: https://www.airnow.gov/aqi/aqi-basics/
 */
export function getUSAQICategory(aqi: number): AQICategory {
  if (aqi <= 50) {
    return {
      level: 'Good',
      description: 'Air quality is satisfactory',
      healthImplications: 'Air quality is considered satisfactory, and air pollution poses little or no risk.',
      cautionaryStatement: 'None',
      color: 'Green'
    };
  } else if (aqi <= 100) {
    return {
      level: 'Moderate',
      description: 'Air quality is acceptable',
      healthImplications: 'Air quality is acceptable; however, unusually sensitive people may experience minor respiratory symptoms.',
      cautionaryStatement: 'Unusually sensitive people should consider reducing prolonged outdoor exertion.',
      color: 'Yellow'
    };
  } else if (aqi <= 150) {
    return {
      level: 'Unhealthy for Sensitive Groups',
      description: 'Sensitive groups may experience health effects',
      healthImplications: 'Members of sensitive groups may experience health effects. The general public is not likely to be affected.',
      cautionaryStatement: 'Children, elderly, and people with respiratory conditions should limit prolonged outdoor exertion.',
      color: 'Orange'
    };
  } else if (aqi <= 200) {
    return {
      level: 'Unhealthy',
      description: 'Everyone may begin to experience health effects',
      healthImplications: 'Everyone may begin to experience health effects; sensitive groups may experience more serious health effects.',
      cautionaryStatement: 'Everyone should limit prolonged outdoor exertion, especially sensitive groups.',
      color: 'Red'
    };
  } else if (aqi <= 300) {
    return {
      level: 'Very Unhealthy',
      description: 'Health alert: everyone may experience serious effects',
      healthImplications: 'Health alert: everyone may experience more serious health effects.',
      cautionaryStatement: 'Everyone should avoid prolonged outdoor exertion. Sensitive groups should remain indoors.',
      color: 'Purple'
    };
  } else {
    return {
      level: 'Hazardous',
      description: 'Health warnings of emergency conditions',
      healthImplications: 'Health warnings of emergency conditions. The entire population is more likely to be affected.',
      cautionaryStatement: 'Everyone should avoid all outdoor exertion. Sensitive groups should remain indoors with air filtration.',
      color: 'Maroon'
    };
  }
}

/**
 * Get European AQI health category based on EAQI value
 * European Environment Agency EAQI scale: 0-20 (good) to 100+ (extremely poor)
 */
export function getEuropeanAQICategory(aqi: number): AQICategory {
  if (aqi <= 20) {
    return {
      level: 'Good',
      description: 'Air quality is good',
      healthImplications: 'The air quality is good. Enjoy your usual outdoor activities.',
      cautionaryStatement: 'None',
      color: 'Blue'
    };
  } else if (aqi <= 40) {
    return {
      level: 'Fair',
      description: 'Air quality is fair',
      healthImplications: 'Enjoy your usual outdoor activities.',
      cautionaryStatement: 'None',
      color: 'Green'
    };
  } else if (aqi <= 60) {
    return {
      level: 'Moderate',
      description: 'Air quality is moderate',
      healthImplications: 'Consider reducing intense outdoor activities if you experience symptoms.',
      cautionaryStatement: 'Sensitive individuals should consider reducing intense activities.',
      color: 'Yellow'
    };
  } else if (aqi <= 80) {
    return {
      level: 'Poor',
      description: 'Air quality is poor',
      healthImplications: 'Consider reducing intense outdoor activities if you experience symptoms such as sore eyes, cough, or sore throat.',
      cautionaryStatement: 'Sensitive groups should reduce outdoor activities.',
      color: 'Orange'
    };
  } else if (aqi <= 100) {
    return {
      level: 'Very Poor',
      description: 'Air quality is very poor',
      healthImplications: 'Consider reducing physical activities, particularly outdoors, especially if you experience symptoms.',
      cautionaryStatement: 'Sensitive groups should avoid outdoor activities. General population should reduce outdoor activities.',
      color: 'Red'
    };
  } else {
    return {
      level: 'Extremely Poor',
      description: 'Air quality is extremely poor',
      healthImplications: 'Reduce physical activities outdoors. People with respiratory or heart conditions should remain indoors.',
      cautionaryStatement: 'Everyone should avoid outdoor activities. Sensitive groups should remain indoors.',
      color: 'Purple'
    };
  }
}

/**
 * Get UV index category and recommendations
 * WHO UV Index scale: https://www.who.int/news-room/questions-and-answers/item/radiation-the-ultraviolet-(uv)-index
 */
export function getUVIndexCategory(uvIndex: number): UVIndexCategory {
  if (uvIndex < 3) {
    return {
      level: 'Low',
      description: 'Minimal protection required',
      recommendation: 'No protection required against the sun at this hour. This is about UV only, not about the air or the weather.'
    };
  } else if (uvIndex < 6) {
    return {
      level: 'Moderate',
      description: 'Protection recommended',
      recommendation: 'Wear sunscreen, hat, and sunglasses. Seek shade during midday hours.'
    };
  } else if (uvIndex < 8) {
    return {
      level: 'High',
      description: 'Protection essential',
      recommendation: 'Apply SPF 30+ sunscreen. Wear protective clothing, hat, and sunglasses. Reduce midday sun exposure.'
    };
  } else if (uvIndex < 11) {
    return {
      level: 'Very High',
      description: 'Extra protection required',
      recommendation: 'Minimize sun exposure 10am-4pm. Apply SPF 30+ sunscreen every 2 hours. Wear protective clothing and sunglasses.'
    };
  } else {
    return {
      level: 'Extreme',
      description: 'Maximum protection required',
      recommendation: 'Avoid sun exposure 10am-4pm. Stay in shade. Apply SPF 50+ sunscreen frequently. Wear full protective clothing.'
    };
  }
}

/**
 * Get pollutant description and health context
 */
export function getPollutantInfo(pollutant: string): { name: string; description: string; sources: string } {
  const pollutants: { [key: string]: { name: string; description: string; sources: string } } = {
    pm2_5: {
      name: 'PM2.5 (Fine Particulate Matter)',
      description: 'Particles less than 2.5 micrometers. Can penetrate deep into lungs and bloodstream.',
      sources: 'Vehicle emissions, industrial processes, wildfires, dust'
    },
    pm10: {
      name: 'PM10 (Coarse Particulate Matter)',
      description: 'Particles less than 10 micrometers. Can irritate airways and respiratory system.',
      sources: 'Dust, pollen, mold, vehicle emissions, construction'
    },
    ozone: {
      name: 'Ozone (O₃)',
      description: 'Ground-level ozone can cause respiratory problems and aggravate asthma.',
      sources: 'Formed by reactions between NOx and VOCs in sunlight'
    },
    nitrogen_dioxide: {
      name: 'Nitrogen Dioxide (NO₂)',
      description: 'Irritates airways and can worsen respiratory diseases.',
      sources: 'Vehicle emissions, power plants, industrial facilities'
    },
    sulphur_dioxide: {
      name: 'Sulfur Dioxide (SO₂)',
      description: 'Can cause breathing difficulties and aggravate respiratory conditions.',
      sources: 'Fossil fuel combustion, industrial processes, volcanoes'
    },
    carbon_monoxide: {
      name: 'Carbon Monoxide (CO)',
      description: 'Reduces oxygen delivery to body tissues. Dangerous in enclosed spaces.',
      sources: 'Vehicle emissions, incomplete combustion, industrial processes'
    },
    ammonia: {
      name: 'Ammonia (NH₃)',
      description: 'Can irritate eyes, nose, throat, and respiratory system.',
      sources: 'Agricultural activities, waste treatment, industrial processes'
    }
  };

  return pollutants[pollutant] || {
    name: pollutant.toUpperCase(),
    description: 'Air pollutant',
    sources: 'Various sources'
  };
}

/**
 * Format pollutant concentration with appropriate units and precision
 */
export function formatPollutantConcentration(value: number | undefined, units: string | undefined): string {
  if (value === undefined || value === null) {
    return 'N/A';
  }

  // Round to appropriate precision based on magnitude
  let formatted: string;
  if (value < 1) {
    formatted = value.toFixed(2);
  } else if (value < 10) {
    formatted = value.toFixed(1);
  } else {
    formatted = Math.round(value).toString();
  }

  return units ? `${formatted} ${units}` : formatted;
}

/**
 * Determine which AQI to prioritize based on location
 * US locations show the US AQI first, others the European AQI.
 *
 * The boxes hold the real extent of each place the docs name (G53). They are not `isInUS` and
 * `isInNwsTerritory`: those answer whether NOAA serves a point, and their edges were measured
 * against NOAA's API; the first also has a 49.4° N edge that would put Vancouver in the lookup band.
 * All edges are inclusive.
 */
export function shouldUseUSAQI(latitude: number, longitude: number): boolean {
  // Continental US: 24°N to 49°N, 125°W to 66°W
  const isContiguousUS = latitude >= 24 && latitude <= 49 && longitude >= -125 && longitude <= -66;
  // The Northwest Angle of Minnesota, north of 49°N on Lake of the Woods. Its own small box:
  // a 49.4°N edge for the whole border would put Vancouver in the country-lookup band.
  const isNorthwestAngle = latitude >= 49.15 && latitude <= 49.39 && longitude >= -95.16 && longitude <= -94.8;
  // Chukotka is Russian: St Lawrence Island ends at 63.8°N and Little Diomede lies at 168.93°W.
  const isChukotka = latitude > 64.2 && longitude < -169;
  // Alaska to its northern coast (Point Barrow is at 71.39°N), east of the 180° line
  const isAlaska = latitude >= 51 && latitude <= 71.4 && longitude >= -180 && longitude <= -130 && !isChukotka;
  // The Aleutians west of 180° (Attu, Shemya)
  const isWesternAleutians = isInWesternAleutians(latitude, longitude);
  // Hawaii out to Midway
  const isHawaii = latitude >= 18 && latitude <= 28.5 && longitude >= -178.4 && longitude <= -154;
  // Puerto Rico with Punta Agujereada, Mona Island and Monito (67.952°W)
  const isPuertoRico = latitude >= 17.5 && latitude <= 18.55 && longitude >= -67.96 && longitude <= -65.5;
  const isUSVirginIslands = latitude >= 17.5 && latitude <= 18.5 && longitude >= -65.5 && longitude <= -64.5;
  // Guam and the Northern Mariana Islands up to Farallon de Pajaros
  const isGuamAndMarianas = latitude >= 13 && latitude <= 20.6 && longitude >= 144 && longitude <= 146.2;
  // American Samoa, and Swains Island apart from it
  const isAmericanSamoa = latitude >= -14.65 && latitude <= -14.05 && longitude >= -171 && longitude <= -168.05;
  const isSwains = latitude >= -11.2 && latitude <= -10.95 && longitude >= -171.2 && longitude <= -170.95;

  return (
    isContiguousUS ||
    isNorthwestAngle ||
    isAlaska ||
    isWesternAleutians ||
    isHawaii ||
    isPuertoRico ||
    isUSVirginIslands ||
    isGuamAndMarianas ||
    isAmericanSamoa ||
    isSwains
  );
}

/**
 * Longest wait, in milliseconds, for the country lookup that picks the primary scale
 * inside the US-Canada overlap. On expiry the box's answer (US AQI) stands.
 */
export const AQI_SCALE_LOOKUP_WAIT_MS = 6_000;

/**
 * True where the US box and the Canada box overlap, so only a country can pick the primary scale.
 * The Northwest Angle of Minnesota is in the band.
 * Routing only: it decides whether a country is needed and is never rendered as a claim (G53).
 * A supplied country code is consulted only inside this band, never alone outside it (G99).
 */
export function aqiScaleNeedsCountry(latitude: number, longitude: number): boolean {
  return shouldUseUSAQI(latitude, longitude) && isInCanadaGaugeBox(latitude, longitude);
}

/**
 * Primary scale for a point inside the overlap: a positive `ca` test gives the EAQI (false);
 * any other code, null or undefined keeps the box's answer, the US AQI (true).
 */
export function primaryAqiIsUsForCountry(countryCode: string | null | undefined): boolean {
  return countryCode?.toLowerCase() !== 'ca';
}

/**
 * True for a point where Open-Meteo may have values of the CAMS model for Europe: the model's grid (30.05 to
 * 71.95° N, 24.95° W to 44.95° E) plus half a degree, because the nearest cell can answer for a point just outside.
 * Edges are inclusive. A request filter only, never a claim in a text (G53): a point inside can have no value.
 */
export function isInCamsEuropeBox(latitude: number, longitude: number): boolean {
  return latitude >= 29.5 && latitude <= 72.5 && longitude >= -25.5 && longitude <= 45.5;
}
