/**
 * A warning whose times were corrected (`issued` present, `NationalCapFeed.utcStampedAs`): the
 * render prints the corrected issue time, one line above the warnings says so, and the footer
 * states the change (CC BY 4.0).
 *
 * Drives the real `handleGetAlerts` under `ar` with plain fakes (G225). The warnings are given
 * already corrected, as the service hands them over. Every text is compared as a whole line (G96).
 *
 * See .devdocs/plan-argentina-warning-times-impl.md T2.
 */

import { describe, it, expect, vi } from 'vitest';

import { handleGetAlerts } from '../../src/handlers/alertsHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import type { NOAAService } from '../../src/services/noaa.js';
import type { OpenMeteoService } from '../../src/services/openmeteo.js';
import type { NCEIService } from '../../src/services/ncei.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import type { GeoMetService } from '../../src/services/geomet.js';
import type { GoogleWeatherService } from '../../src/services/googleWeather.js';
import type { NationalCapService } from '../../src/services/nationalCap.js';
import type { NationalCapWarning } from '../../src/types/cap.js';
import { nominatimAnswering } from '../helpers/nominatimFakes.js';

type Ring = Array<[number, number]>;

const BUENOS_AIRES = { latitude: -34.6037, longitude: -58.3816 };

/** A closed ring around Buenos Aires. */
const RING_AROUND: Ring = [
  [-35.5, -59.0],
  [-35.5, -57.5],
  [-34.0, -57.5],
  [-34.0, -59.0],
  [-35.5, -59.0]
];

/** A closed ring around Córdoba, far from Buenos Aires. */
const RING_ELSEWHERE: Ring = [
  [-32.0, -65.0],
  [-32.0, -63.5],
  [-31.0, -63.5],
  [-31.0, -65.0],
  [-32.0, -65.0]
];

const LINE_ALL =
  "*SMN Argentina's feed labels UTC times as Argentine time. The times below are corrected to Argentine time.*";
const LINE_TWO_OF_THREE =
  "*SMN Argentina's feed labels UTC times as Argentine time. The times of 2 of the 3 warnings below are corrected to Argentine time; the others are shown as published.*";

const ATTRIBUTION =
  'SMN Argentina (Servicio Meteorológico Nacional), via its public CAP feed (CC BY 4.0)';
const FOOTER_CORRECTED =
  `*Data source: ${ATTRIBUTION}; alert text shown unmodified as issued, times corrected as stated above.*`;
const FOOTER_PUBLISHED =
  `*Data source: ${ATTRIBUTION}; alerts shown unmodified as issued, times as published.*`;

/** A warning as published: no `issued` key. */
function published(overrides: Partial<NationalCapWarning> = {}): NationalCapWarning {
  return {
    identifier: 'AR-published',
    status: 'Actual',
    msgType: 'Alert',
    references: [],
    event: 'Tormentas',
    severity: 'Moderate',
    urgency: 'Expected',
    certainty: 'Likely',
    sent: '2026-12-22T13:01:00-03:00',
    expires: '2026-12-22T15:01:00-03:00',
    areaDesc: ['Buenos Aires'],
    polygons: [RING_AROUND],
    countryCode: 'ar',
    ...overrides
  };
}

/** The same warning as the service hands it over after a correction. */
function corrected(overrides: Partial<NationalCapWarning> = {}): NationalCapWarning {
  return published({
    identifier: 'AR-corrected',
    issued: '2026-12-22T10:01:00-03:00',
    expires: '2026-12-22T12:01:00-03:00',
    ...overrides
  });
}

function fakes(warnings: NationalCapWarning[]) {
  return {
    noaa: {
      getStations: vi.fn(async () => ({ features: [] })),
      getAlerts: vi.fn(async () => ({ features: [] }))
    } as unknown as NOAAService,
    store: { get: vi.fn(() => undefined) } as unknown as LocationStore,
    geocoding: { search: vi.fn(async () => []) } as unknown as GeocodingService,
    meteoAlarm: { getWarnings: vi.fn(async () => []) } as unknown as MeteoAlarmService,
    geoMet: { getAlerts: vi.fn(async () => []), getMarineZones: vi.fn(async () => []) } as unknown as GeoMetService,
    google: {
      isKeyAvailable: vi.fn(() => false),
      getPublicAlerts: vi.fn(async () => ({ alerts: [], covered: true }))
    } as unknown as GoogleWeatherService,
    national: {
      getWarnings: vi.fn(async () => ({
        warnings,
        unavailableCount: 0,
        polygonUnavailableCount: 0,
        indexTrimmed: false
      }))
    } as unknown as NationalCapService
  };
}

async function alertLines(warnings: NationalCapWarning[], detail: string): Promise<string[]> {
  const f = fakes(warnings);
  const out = await handleGetAlerts(
    { ...BUENOS_AIRES, detail },
    f.noaa,
    f.store,
    f.geocoding,
    f.meteoAlarm,
    f.geoMet,
    nominatimAnswering('ar'),
    f.google,
    f.national
  );
  return out.content[0].text.split('\n');
}

async function summaryLines(warnings: NationalCapWarning[], args: Record<string, unknown>): Promise<string[]> {
  const f = fakes(warnings);
  const out = await handleGetWeatherSummary(
    { ...BUENOS_AIRES, include: ['alerts'], ...args },
    f.noaa,
    {} as unknown as OpenMeteoService,
    {} as unknown as NCEIService,
    f.store,
    f.geocoding,
    f.meteoAlarm,
    f.geoMet,
    nominatimAnswering('ar'),
    f.google,
    f.national
  );
  return out.content[0].text.split('\n');
}

/** The lines about corrected times, however many of each form. */
function noteLines(lines: string[]): string[] {
  return lines.filter(line => line.includes('labels UTC times'));
}

function footerLines(lines: string[]): string[] {
  return lines.filter(line => line.startsWith('*Data source:'));
}

describe('corrected warning times', () => {
  it.each(['standard', 'full'])('detail=%s: the line, the corrected issue time and the footer', async detail => {
    const lines = await alertLines([corrected()], detail);

    expect(noteLines(lines)).toEqual([LINE_ALL]);
    const at = lines.indexOf(LINE_ALL);
    // A paragraph of its own, directly before the block (G233).
    expect(lines[at + 1]).toBe('');
    expect(lines[at + 2]).toBe('🟡 **Tormentas**');
    expect(lines).toContain('**Issued:** 2026-12-22 10:01 (-03:00)');
    expect(lines.join('\n')).not.toContain('13:01');
    expect(footerLines(lines)).toEqual([FOOTER_CORRECTED]);
    expect(lines.join('\n').split(ATTRIBUTION)).toHaveLength(2);
  });

  it('two corrected and one not: the line counts them', async () => {
    const lines = await alertLines(
      [corrected(), corrected({ identifier: 'AR-corrected-2' }), published()],
      'standard'
    );

    expect(noteLines(lines)).toEqual([LINE_TWO_OF_THREE]);
    expect(lines).toContain('**Issued:** 2026-12-22 13:01 (-03:00)');
    expect(footerLines(lines)).toEqual([FOOTER_CORRECTED]);
  });

  it('none corrected: no line and the old footer', async () => {
    const lines = await alertLines([published()], 'standard');

    expect(noteLines(lines)).toEqual([]);
    expect(lines).toContain('**Issued:** 2026-12-22 13:01 (-03:00)');
    expect(footerLines(lines)).toEqual([FOOTER_PUBLISHED]);
  });

  it('only a country-level warning is corrected: the line is there, above it', async () => {
    const lines = await alertLines([corrected({ polygons: [] })], 'standard');

    expect(noteLines(lines)).toEqual([LINE_ALL]);
    expect(lines.indexOf(LINE_ALL)).toBeLessThan(lines.indexOf('🟡 **Tormentas**'));
    expect(footerLines(lines)).toEqual([FOOTER_CORRECTED]);
  });

  it('a corrected warning in the remainder only: no line and the old footer', async () => {
    const severe = Array.from({ length: 10 }, (_, i) =>
      published({ identifier: `AR-severe-${i}`, severity: 'Severe' })
    );
    const lines = await alertLines([corrected(), ...severe], 'standard');

    expect(lines).toContain('*…and 1 more warning, mostly Moderate. Use detail="full" to see more.*');
    expect(noteLines(lines)).toEqual([]);
    expect(footerLines(lines)).toEqual([FOOTER_PUBLISHED]);
  });

  it('detail=summary prints no time, so no line and the old footer', async () => {
    const lines = await alertLines([corrected()], 'summary');

    expect(lines).toContain('**Matched to your location:** Moderate: 1');
    expect(noteLines(lines)).toEqual([]);
    expect(footerLines(lines)).toEqual([FOOTER_PUBLISHED]);
  });

  it('a corrected warning elsewhere: the all-clear for the point, no line, old footer', async () => {
    const lines = await alertLines([corrected({ polygons: [RING_ELSEWHERE] })], 'standard');

    expect(lines).toContain('✅ **No active weather alerts for your location in Argentina.**');
    expect(noteLines(lines)).toEqual([]);
    expect(footerLines(lines)).toEqual([FOOTER_PUBLISHED]);
  });
});

describe('corrected warning times through get_weather_summary (G19)', () => {
  it('detail=standard carries the line and the corrected issue time', async () => {
    const lines = await summaryLines([corrected()], { detail: 'standard' });

    expect(noteLines(lines)).toEqual([LINE_ALL]);
    expect(lines).toContain('**Issued:** 2026-12-22 10:01 (-03:00)');
    expect(footerLines(lines)).toEqual([FOOTER_CORRECTED]);
  });

  it('with no detail it gives counts: no line, no issue time, the old footer', async () => {
    const lines = await summaryLines([corrected()], {});

    expect(lines).toContain('**Matched to your location:** Moderate: 1');
    expect(noteLines(lines)).toEqual([]);
    expect(lines.filter(line => line.startsWith('**Issued:**'))).toEqual([]);
    expect(footerLines(lines)).toEqual([FOOTER_PUBLISHED]);
  });
});
