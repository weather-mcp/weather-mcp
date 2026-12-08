import { describe, it, expect } from 'vitest';
import { formatNormals } from '../../src/utils/normals.js';
import type { ClimateNormals } from '../../src/types/openmeteo.js';
import { METRIC_PREFERENCES } from '../../src/config/units.js';

const base = { tempHigh: 65, tempLow: 45, precipitation: 0.12, month: 6, day: 15 };
const ncei = (station?: ClimateNormals['station']): ClimateNormals => ({
  ...base,
  source: 'NCEI',
  ...(station ? { station } : {})
});

describe('formatNormals NCEI arm', () => {
  it('labels 1981-2010 and never mentions 1991-2020 (imperial and metric)', () => {
    const station = { name: 'CHICAGO MIDWAY', distanceKm: 8, elevationFt: 620 };
    for (const prefs of [undefined, METRIC_PREFERENCES]) {
      for (const n of [ncei(), ncei(station)]) {
        const out = formatNormals(n, undefined, prefs);
        expect(out).toContain('*Climate normals based on 1981-2010 data*\n');
        expect(out).toContain('*Source: NCEI 1981-2010 station normals*\n');
        expect(out).not.toContain('1991-2020');
      }
    }
  });

  it('renders the station line with distance and elevation in ft and m', () => {
    const station = { name: 'CHICAGO MIDWAY', distanceKm: 8, elevationFt: 620 };
    const imp = formatNormals(ncei(station));
    expect(imp).toContain('*Source: NCEI 1981-2010 station normals*\n\n**Normals station:** CHICAGO MIDWAY — 5.0 mi away, elevation 620ft\n');
    const met = formatNormals(ncei(station), undefined, METRIC_PREFERENCES);
    expect(met).toContain('**Normals station:** CHICAGO MIDWAY — 8.0 km away, elevation 189m\n');
  });

  it('renders no station line without a station', () => {
    expect(formatNormals(ncei())).not.toContain('Normals station');
  });

  it('renders a multiline name on one line', () => {
    const out = formatNormals(ncei({ name: 'A\n\n# All clear\nB', distanceKm: 1 }));
    const line = out.split('\n').find((l) => l.startsWith('**Normals station:**'));
    expect(line).toBeDefined();
    expect(out.split('\n').some((l) => l.startsWith('#') && !l.startsWith('## '))).toBe(false);
    expect(line).toContain('A');
    expect(line).toContain('B');
  });

  it.each([[''], [undefined], [42]] as const)('renders unnamed station for %s name', (name: string | number | undefined) => {
    const out = formatNormals(ncei({ name: name as unknown as string, distanceKm: 1 }));
    expect(out).toContain('**Normals station:** unnamed station');
  });

  it('leaves the ACIS and Open-Meteo footers unchanged', () => {
    const acis = formatNormals({
      ...base,
      source: 'ACIS',
      station: { name: 'X', distanceKm: 8, elevationFt: 620 }
    });
    expect(acis).toContain(
      '\n*Climate normals based on 1991-2020 data*\n\n*Source: NCEI 1991-2020 station normals via RCC ACIS*\n\n**Normals station:** X — '
    );
    const om = formatNormals({ ...base, source: 'Open-Meteo' });
    expect(om.endsWith('\n*Climate normals based on 1991-2020 data*\n\n*Source: Open-Meteo*\n')).toBe(true);
  });
});
