/** The recordings of `tests/fixtures/eccc-daily/`, and made bodies in the same form. */
import { readFileSync } from 'node:fs';
import { expectedDates } from '../../src/utils/acisObserved.js';

export interface EcccFeature {
  id: string;
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: unknown[] } | null;
  properties: Record<string, unknown>;
}
export interface EcccBody {
  type: string;
  features: EcccFeature[];
  numberMatched?: unknown;
  numberReturned?: unknown;
  links?: unknown;
}

const read = (name: string): EcccBody => JSON.parse(readFileSync(new URL(`../fixtures/eccc-daily/${name}.json`, import.meta.url), 'utf8')) as EcccBody;

/** A whole answer with these features. */
export const wholeBody = (features: EcccFeature[]): EcccBody => ({
  type: 'FeatureCollection', features, numberMatched: features.length, numberReturned: features.length, links: [{ rel: 'self' }]
});

export const ecccDays = (name: 'toronto-2026-11' | 'midhurst-1985-07' | 'halifax-1960-01'): EcccBody => read(name);

/** One made station. */
export function madeStation(stationId: string, latitude: number, longitude: number, over: Record<string, unknown> = {}): EcccFeature {
  return {
    id: stationId, type: 'Feature', geometry: { type: 'Point', coordinates: [longitude, latitude] },
    properties: {
      STATION_NAME: `MADE ${stationId}`, CLIMATE_IDENTIFIER: stationId, STATION_TYPE: 'Climate-Auto', ELEVATION: '100.00',
      DLY_FIRST_DATE: '1990-01-01 00:00:00', DLY_LAST_DATE: '2026-12-28 00:00:00',
      HLY_FIRST_DATE: '1990-01-01 06:00:00', HLY_LAST_DATE: '2026-12-28 12:30:09', ...over
    }
  };
}

/** The recorded stations, or `real`, and as many made ones far in the north as a usable list needs. */
export function ecccStationList(real: EcccFeature[] = read('stations').features): EcccBody {
  const made = Array.from({ length: 5_000 }, (_, index) => madeStation(`X${String(index).padStart(6, '0')}`, 80, -100));
  return wholeBody([...real, ...made]);
}

/** One made answer. `fieldsOf` gives what differs from 5, 1 and 0 with no flags; `null` leaves the day out. */
export function madeDays(stationId: string, startDate: string, endDate: string, fieldsOf: (date: string) => Record<string, unknown> | null = () => ({})): EcccBody {
  return wholeBody(expectedDates(startDate, endDate).flatMap((date): EcccFeature[] => {
    const over = fieldsOf(date);
    return over === null ? [] : [{
      id: `${stationId}.${date}`, type: 'Feature', geometry: null,
      properties: {
        CLIMATE_IDENTIFIER: stationId, LOCAL_DATE: `${date} 00:00:00`, MAX_TEMPERATURE: 5, MAX_TEMPERATURE_FLAG: null,
        MIN_TEMPERATURE: 1, MIN_TEMPERATURE_FLAG: null, TOTAL_PRECIPITATION: 0, TOTAL_PRECIPITATION_FLAG: null, ...over
      }
    }];
  }));
}
