import { describe, it, expect } from 'vitest';
import { formatNormals, composeClimateSection } from '../../src/utils/normals.js';
import type { ClimateNormals } from '../../src/types/openmeteo.js';
import { METRIC_PREFERENCES } from '../../src/config/units.js';

const base = { tempHigh: 48, tempLow: 22, precipitation: 0.02, month: 1, day: 15 };
const STATION = { name: 'BOULDER', distanceKm: 2.4, elevationFt: 5489 };
const HEAD_IMP =
  '\n## 📊 Climate Context\n\n' +
  '**Normal High:** 48°F\n' +
  '**Normal Low:** 22°F\n' +
  '**Normal Precipitation:** 0.02 in (for one day)\n';
const HEAD_MET =
  '\n## 📊 Climate Context\n\n' +
  '**Normal High:** 9°C\n' +
  '**Normal Low:** -6°C\n' +
  '**Normal Precipitation:** 0.5 mm (for one day)\n';

const ACIS_LINE = '*Source: NCEI 1991-2020 station normals via RCC ACIS*';
const NCEI_LINE = '*Source: NCEI 1981-2010 station normals*';

describe('formatNormals footer: one paragraph per line', () => {
  it('Open-Meteo, imperial and metric', () => {
    const n: ClimateNormals = { ...base, source: 'Open-Meteo' };
    expect(formatNormals(n)).toBe(
      `${HEAD_IMP}\n*Climate normals based on 1991-2020 data*\n\n*Source: Open-Meteo*\n`
    );
    expect(formatNormals(n, undefined, METRIC_PREFERENCES)).toBe(
      `${HEAD_MET}\n*Climate normals based on 1991-2020 data*\n\n*Source: Open-Meteo*\n`
    );
  });

  it('ACIS with a station, imperial and metric', () => {
    const n: ClimateNormals = { ...base, source: 'ACIS', station: STATION };
    expect(formatNormals(n)).toBe(
      `${HEAD_IMP}\n*Climate normals based on 1991-2020 data*\n\n${ACIS_LINE}\n\n` +
        '**Normals station:** BOULDER — 1.5 mi away, elevation 5489ft\n'
    );
    expect(formatNormals(n, undefined, METRIC_PREFERENCES)).toBe(
      `${HEAD_MET}\n*Climate normals based on 1991-2020 data*\n\n${ACIS_LINE}\n\n` +
        '**Normals station:** BOULDER — 2.4 km away, elevation 1673m\n'
    );
  });

  it('ACIS with no station ends on the source line', () => {
    const n: ClimateNormals = { ...base, source: 'ACIS' };
    expect(formatNormals(n)).toBe(
      `${HEAD_IMP}\n*Climate normals based on 1991-2020 data*\n\n${ACIS_LINE}\n`
    );
  });

  it('NCEI with a station, and with none', () => {
    const withStation: ClimateNormals = { ...base, source: 'NCEI', station: STATION };
    expect(formatNormals(withStation)).toBe(
      `${HEAD_IMP}\n*Climate normals based on 1981-2010 data*\n\n${NCEI_LINE}\n\n` +
        '**Normals station:** BOULDER — 1.5 mi away, elevation 5489ft\n'
    );
    const none: ClimateNormals = { ...base, source: 'NCEI' };
    expect(formatNormals(none)).toBe(
      `${HEAD_IMP}\n*Climate normals based on 1981-2010 data*\n\n${NCEI_LINE}\n`
    );
  });

  it('what follows the section still starts its own paragraph', () => {
    const section = formatNormals({ ...base, source: 'ACIS', station: STATION });
    const out = composeClimateSection(section, '**Records for Jan 15:** warmest 70°F');
    expect(
      out.endsWith(
        'elevation 5489ft\n\n**Records for Jan 15:** warmest 70°F\n'
      )
    ).toBe(true);
  });

  it('no footer line is directly followed by another non-empty line', () => {
    const sections = [
      formatNormals({ ...base, source: 'Open-Meteo' }),
      formatNormals({ ...base, source: 'ACIS', station: STATION }),
      formatNormals({ ...base, source: 'ACIS' }),
      formatNormals({ ...base, source: 'NCEI', station: STATION }),
      formatNormals({ ...base, source: 'NCEI' })
    ];
    for (const section of sections) {
      const lines = section.split('\n');
      lines.forEach((line, i) => {
        if (
          line.startsWith('*Climate normals') ||
          line.startsWith('*Source:') ||
          line.startsWith('**Normals station:**')
        ) {
          const next = lines[i + 1];
          expect(next === '' || next === undefined).toBe(true);
        }
      });
    }
  });
});
