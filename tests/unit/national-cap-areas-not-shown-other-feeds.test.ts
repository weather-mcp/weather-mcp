/**
 * Mexico and Brazil with more warnings than an answer can show: no line names the areas of the rest. That
 * line is for the Dominican Republic alone (`nameAreasNotShown`). The whole answers are compared, and they
 * passed on the source before the setting existed.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { NationalCapWarning } from '../../src/types/cap.js';
import { logger } from '../../src/utils/logger.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';
import { withoutHazardCounts } from '../helpers/hazardCounts.js';

const COUNTRIES = [
  {
    code: 'mx',
    name: 'Mexico',
    point: { latitude: 19.43, longitude: -99.13 },
    credit: 'SMN (Servicio Meteorológico Nacional, CONAGUA), via its public CAP feed (CC BY 4.0)'
  },
  {
    code: 'br',
    name: 'Brazil',
    point: { latitude: -15.79, longitude: -47.88 },
    credit: 'INMET (Instituto Nacional de Meteorologia, Brazil), via its public CAP feed (reproduction permitted with the source cited)'
  }
];

const warnings = (code: string, { latitude: y, longitude: x }: { latitude: number; longitude: number }): NationalCapWarning[] =>
  Array.from({ length: 27 }, (_, n) => ({
    identifier: `w${n}`,
    references: [],
    polygons: [[[y - 1, x - 1], [y - 1, x + 1], [y + 1, x + 1], [y + 1, x - 1], [y - 1, x - 1]]],
    areaDesc: [`Area ${n}`],
    countryCode: code,
    event: 'Lluvia',
    severity: 'Moderate',
    onset: '2026-04-16T13:00:00-03:00',
    expires: '2026-04-20T13:00:00-03:00'
  }) as unknown as NationalCapWarning);

beforeEach(() => {
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function ask({ code, point }: (typeof COUNTRIES)[number], detail: string): Promise<string> {
  const cap = {
    getWarnings: async () => ({
      warnings: warnings(code, point),
      unavailableCount: 0,
      polygonUnavailableCount: 0,
      indexTrimmed: false,
      documentOutcomes: { loaded: 27, unusable: 0, refused: 0, unreachable: 0, unsettled: 0 }
    })
  } as unknown as NationalCapService;
  const result = await handleGetAlerts(
    { ...point, detail }, {} as unknown as NOAAService, { get: () => undefined } as unknown as LocationStore,
    {} as unknown as GeocodingService, undefined, undefined, nominatimAnswering(code), undefined, cap
  );
  return withoutHazardCounts(result.content[0].text);
}

const block = (n: number): string =>
  '🟡 **Lluvia**\n\n---\n**Severity:** Moderate | **Urgency:** Unknown | **Certainty:** Unknown\n' +
  `**Area:** Area ${n}\n**Issued:** not stated\n**Onset:** 2026-04-16 13:00 (-03:00)\n**Expires:** 2026-04-20 13:00 (-03:00)\n\n`;
const blocks = (n: number): string => Array.from({ length: n }, (_, index) => block(index)).join('');

const BODY: Record<string, string> = {
  summary:
    '**Matched to your location:** Moderate: 27\n\n' +
    '*Counts only at detail="summary". Use detail="standard" or detail="full" for the warnings themselves.*\n\n',
  standard:
    `${blocks(10)}*…and 17 more warnings, mostly Moderate. Use detail="full" to see more.*\n\n` +
    '*Showing standard detail. Use detail="full" for complete warning descriptions.*\n\n',
  full: `${blocks(25)}*…and 2 more warnings, mostly Moderate.*\n\n`
};

describe.each(COUNTRIES)('$name with 27 warnings', country => {
  it.each(['summary', 'standard', 'full'])('has the whole answer that it had before, at %s', async detail => {
    const { latitude, longitude } = country.point;
    expect(await ask(country, detail)).toBe(
      `# Weather Alerts — ${country.name}\n\n**Location:** ${latitude.toFixed(4)}, ${longitude.toFixed(4)}\n\n` +
      '⚠️ **27 active warnings matched to your location**\n\n' +
      `${BODY[detail]}---\n*Data source: ${country.credit}; alerts shown unmodified as issued, times as published.*\n`
    );
  });
});
