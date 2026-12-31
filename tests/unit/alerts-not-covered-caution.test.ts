/**
 * get_alerts where no alert source was asked: the answer says that no public weather warnings were
 * checked and that it is no all-clear (plan-alert-safety-leftovers D5). After a failed country lookup
 * it also says that asking again can help, because the point can lie in a covered country.
 *
 * Whole answers are compared (G96), every text a literal.
 */

import { describe, it, expect, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import type { GeoMetMarineFeature } from '../../src/types/geomet.js';
import { nominatimAnswering, nominatimFailing } from '../helpers/nominatimFakes.js';

const NAIROBI = { latitude: -1.2921, longitude: 36.8219 };
const REUNION = { latitude: -20.88, longitude: 55.45 };
/** Inside the Canadian-waters box, outside every US box. */
const LABRADOR_SEA = { latitude: 56, longitude: -58 };

const COVERAGE =
  'Current alert coverage: the United States (NOAA National Weather Service), Canada (Environment and Climate Change Canada), the European MeteoAlarm member countries (matched at country level), and — via their national CAP feeds — Mexico (SMN-CONAGUA), Colombia (IDEAM), Saudi Arabia (NCM), New Zealand (MetService), Brazil (INMET), Argentina (SMN), Thailand (TMD) and Indonesia (BMKG), matched by alert polygon, and the Philippines (PAGASA), the Solomon Islands (Solomon Islands Meteorological Service), the Turks and Caicos Islands (TCI Emergency Alerts), Botswana (Department of Meteorological Services), Belize (National Meteorological Service), Madagascar (Météo Madagascar), Nigeria (NiMet), Costa Rica (IMN), Ecuador (INAMHI), Panama (IMHPA), Paraguay (DMH-DINAC), Libya (National Meteorological Center), Qatar (Civil Aviation Authority), Bahrain (Meteorological Directorate), Tanzania (Meteorological Authority), Cameroon (National Meteorology Department), Egypt (Meteorological Authority), the Dominican Republic (INDOMET), Algeria (ONM) and India (NDMA SACHET), matched at country level; Malaysia (MET Malaysia, its national list), matched at country level; and Japan (JMA), matched to your point by warning area.\n';
const CAUTION = 'No public weather warnings were checked here. **This is not an all-clear.**';
const WMO =
  'Official warnings of many countries are on a map of the World Meteorological Organization: https://severeweather.wmo.int. Not every country takes part, so an empty map is not an all-clear.';
const ASK_AGAIN =
  ' The country of this point could not be looked up. If it is in one of the areas below, ask again in a few minutes.';
const LOOKUP_NOTE =
  '\n*Note: the country lookup service was unavailable, so routing fell back to coordinate checks.*\n';

const MARINE_ZONE = {
  type: 'Feature',
  id: 'zone-1',
  geometry: {
    type: 'Polygon',
    coordinates: [[[-59, 55.5], [-57, 55.5], [-57, 56.5], [-59, 56.5], [-59, 55.5]]]
  },
  properties: {
    area: { value: { en: 'Test Shelf' } },
    lastUpdated: '2026-12-24T10:00:00Z',
    warnings: {
      locations: [{ name: { en: 'Test Shelf - all' }, events: [{ name: { en: 'Gale warning' }, status: { en: 'IN EFFECT' } }] }]
    }
  }
} as unknown as GeoMetMarineFeature;

function marineOnly(zones: GeoMetMarineFeature[] | 'fail'): GeoMetService {
  return {
    getAlerts: vi.fn(),
    getMarineZones: vi.fn(async () => {
      if (zones === 'fail') {
        throw new Error('marine read down');
      }
      return zones;
    })
  } as unknown as GeoMetService;
}

async function ask(
  point: { latitude: number; longitude: number },
  nominatim: NominatimService,
  geoMet?: GeoMetService
): Promise<string> {
  const result = await handleGetAlerts(
    { ...point },
    {} as NOAAService,
    { get: vi.fn(() => undefined) } as unknown as LocationStore,
    {} as unknown as GeocodingService,
    undefined,
    geoMet,
    nominatim
  );
  // A disclosure, not an error (G45).
  expect('isError' in result).toBe(false);
  return result.content.map(block => block.text).join('');
}

describe('the not-covered answer is no all-clear', () => {
  it('a known country', async () => {
    expect(await ask(NAIROBI, nominatimAnswering('ke'))).toBe(
      '# Weather Alerts\n\n**Location:** -1.2921, 36.8219\n\n' +
        `Weather alerts are not yet available for Kenya.\n\n${CAUTION}\n\n${WMO}\n\n${COVERAGE}`
    );
  });

  it('no country', async () => {
    expect(await ask(NAIROBI, nominatimAnswering(null))).toBe(
      '# Weather Alerts\n\n**Location:** -1.2921, 36.8219\n\n' +
        `Weather alerts are not yet available for this location.\n\n${CAUTION}\n\n${WMO}\n\n${COVERAGE}`
    );
  });

  it('a failed lookup: ask again', async () => {
    expect(await ask(NAIROBI, nominatimFailing())).toBe(
      '# Weather Alerts\n\n**Location:** -1.2921, 36.8219\n\n' +
        `Weather alerts are not yet available for this location.\n\n${CAUTION}${ASK_AGAIN}\n\n${WMO}\n\n${COVERAGE}${LOOKUP_NOTE}`
    );
  });

  it('beside a marine section, which holds a warning', async () => {
    const text = await ask(LABRADOR_SEA, nominatimAnswering(null), marineOnly([MARINE_ZONE]));
    expect(text.startsWith(
      '# Weather Alerts\n\n**Location:** 56.0000, -58.0000\n\n' +
        `Public weather alerts are unavailable for this location.\n\n${CAUTION}\n\n${WMO}\n\n${COVERAGE}`
    )).toBe(true);
    expect(text).toContain('- **Gale warning** — Test Shelf - all\n');
  });

  it('beside a failed marine read', async () => {
    const text = await ask(LABRADOR_SEA, nominatimFailing(), marineOnly('fail'));
    expect(text.startsWith(
      '# Weather Alerts\n\n**Location:** 56.0000, -58.0000\n\n' +
        `Public weather alerts are unavailable for this location.\n\n${CAUTION}${ASK_AGAIN}\n\n${WMO}\n\n${COVERAGE}${LOOKUP_NOTE}`
    )).toBe(true);
    expect(text).toContain('⚠️ Environment Canada marine warnings could not be read');
  });

  it('an overseas place keeps its own sentence, and has it once', async () => {
    const text = await ask(REUNION, nominatimAnswering('fr'));
    expect(text).toBe(
      '# Weather Alerts\n\n**Location:** -20.8800, 55.4500\n\n' +
        'Weather alerts are not yet available for Réunion.\n\n' +
        'The MeteoAlarm feed for France covers only mainland France and Corsica, so no warnings were checked here. **This is not an all-clear.** Official warnings: Météo-France, https://vigilance.meteofrance.fr/fr/la-reunion\n\n' +
        `${WMO}\n\n${COVERAGE}`
    );
  });
});
