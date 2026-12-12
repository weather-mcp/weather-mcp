/**
 * EFFIS fire danger: the pure module (parse, class seams, dates, request params, section copy).
 * Fixtures in tests/fixtures/effis/ are live bodies captured 2026-12-12.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  EFFIS_DOMAIN_BOX,
  EFFIS_FORECAST_DAYS,
  EFFIS_MAX_RESPONSE_BYTES,
  EFFIS_NO_DATA,
  effisForecastDates,
  effisPoint,
  effisRequestParams,
  fireDangerClass,
  formatFireDangerSection,
  isInEffisDomain,
  parseEffisFireDanger,
  type EffisDay,
} from '../../src/utils/effisFireDanger.js';
import { CacheConfig } from '../../src/config/cache.js';

function body(name: string): string {
  return readFileSync(new URL(`../fixtures/effis/${name}.html`, import.meta.url), 'utf8');
}

function table(fwi: string, order: 'fwi-first' | 'fwi-last' = 'fwi-first'): string {
  const fwiRow = `<tr><td>Fire Weather Index (FWI)</td><td>${fwi}</td></tr>`;
  const other = '<tr><td>Initial Spread Index (ISI)</td><td>2.3</td></tr>\n<tr><td>Drought Code (DC)</td><td>457.6</td></tr>';
  const rows = order === 'fwi-first' ? `${fwiRow}\n${other}` : `${other}\n${fwiRow}`;
  return `<H2>Fire Danger</H2>\n<table id="main">\n${rows}\n</table>`;
}

const UNUSABLE = 'EFFIS returned an unusable response';

describe('constants (literals, G160)', () => {
  it('pins the settled values', () => {
    expect(EFFIS_MAX_RESPONSE_BYTES).toBe(65_536);
    expect(EFFIS_FORECAST_DAYS).toBe(3);
    expect(EFFIS_NO_DATA).toBe(-9999);
    expect(EFFIS_DOMAIN_BOX).toEqual({ minLatitude: 25, maxLatitude: 72, minLongitude: -25, maxLongitude: 50 });
    expect(CacheConfig.ttl.effisFireDanger).toBe(3 * 60 * 60 * 1000);
  });
});

describe('parseEffisFireDanger', () => {
  it('maps each captured body to its state', () => {
    expect(parseEffisFireDanger(body('seville'))).toEqual({ state: 'value', fwi: 4.8431101 });
    expect(parseEffisFireDanger(body('seville-aug'))).toEqual({ state: 'value', fwi: 46.888515 });
    expect(parseEffisFireDanger(body('riga-exponent'))).toEqual({ state: 'value', fwi: 4.8962727e-5 });
    expect(parseEffisFireDanger(body('sea'))).toEqual({ state: 'masked' });
    expect(parseEffisFireDanger(body('trondheim-masked'))).toEqual({ state: 'masked' });
    expect(parseEffisFireDanger(body('past'))).toEqual({ state: 'absent' });
  });

  it('throws on the unfilled template, a three-table range and a ServiceException', () => {
    for (const name of ['template', 'range', 'bad']) {
      expect(() => parseEffisFireDanger(body(name))).toThrow(UNUSABLE);
    }
  });

  it('reads rows by label, so order does not matter', () => {
    expect(parseEffisFireDanger(table('7.5', 'fwi-last'))).toEqual({ state: 'value', fwi: 7.5 });
    expect(parseEffisFireDanger(table('7.5', 'fwi-first'))).toEqual({ state: 'value', fwi: 7.5 });
  });

  it('treats empty and whitespace-only strings as absent', () => {
    expect(parseEffisFireDanger('')).toEqual({ state: 'absent' });
    expect(parseEffisFireDanger('  \n ')).toEqual({ state: 'absent' });
  });

  it('throws on a non-string body', () => {
    for (const v of [undefined, null, 5, {}, []]) {
      expect(() => parseEffisFireDanger(v)).toThrow(UNUSABLE);
    }
  });

  it('throws on a negative that is not the no-data number', () => {
    expect(() => parseEffisFireDanger(table('-1'))).toThrow(UNUSABLE);
    expect(() => parseEffisFireDanger(table('-9998'))).toThrow(UNUSABLE);
  });

  it('throws on a missing row and on cells that are not numbers', () => {
    expect(() => parseEffisFireDanger('<table><tr><td>Drought Code (DC)</td><td>1</td></tr></table>')).toThrow(UNUSABLE);
    for (const cell of ['[FWI]', '', ' ', 'NaN', 'Infinity', '1,5', '1.2.3', 'e5']) {
      expect(() => parseEffisFireDanger(table(cell))).toThrow(UNUSABLE);
    }
  });

  it('accepts signs, fractions and exponents, and zero', () => {
    expect(parseEffisFireDanger(table('0'))).toEqual({ state: 'value', fwi: 0 });
    expect(parseEffisFireDanger(table('+3.5'))).toEqual({ state: 'value', fwi: 3.5 });
    expect(parseEffisFireDanger(table('4.0267366e-08'))).toEqual({ state: 'value', fwi: 4.0267366e-8 });
    expect(parseEffisFireDanger(table('2E+1'))).toEqual({ state: 'value', fwi: 20 });
    expect(parseEffisFireDanger(table('-9999'))).toEqual({ state: 'masked' });
  });

  const FWI_ROW = '<tr><td>Fire Weather Index (FWI)</td><td>4.8431101</td></tr>';

  it('refuses a body whose only FWI row is commented out, and one with an unclosed comment', () => {
    expect(body('seville')).toContain(FWI_ROW);
    expect(() => parseEffisFireDanger(body('seville').replace(FWI_ROW, `<!-- ${FWI_ROW} -->`))).toThrow(UNUSABLE);
    expect(() => parseEffisFireDanger(`${body('seville')}<!--`)).toThrow(UNUSABLE);
  });

  it('reads the visible row beside a comment', () => {
    const commented = body('seville').replace(FWI_ROW, `<!-- ${FWI_ROW} -->${FWI_ROW}<!-- note -->`);
    expect(parseEffisFireDanger(commented)).toEqual({ state: 'value', fwi: 4.8431101 });
  });

  it('refuses two tables when an attribute hides one FWI row from the row pattern', () => {
    const hidden = body('seville').replace(FWI_ROW, FWI_ROW.replace('<tr>', '<tr class="d2">'));
    expect(() => parseEffisFireDanger(body('seville') + hidden)).toThrow(UNUSABLE);
  });
});

describe('fireDangerClass seams', () => {
  // Each cut at t - 0.1, t and t + 0.1. Expected words are literals.
  const rows: [number, string][] = [
    [11.1, 'Low'],
    [11.2, 'Moderate'],
    [11.3, 'Moderate'],
    [21.2, 'Moderate'],
    [21.3, 'High'],
    [21.4, 'High'],
    [37.9, 'High'],
    [38, 'Very High'],
    [38.1, 'Very High'],
    [49.9, 'Very High'],
    [50, 'Extreme'],
    [50.1, 'Extreme'],
    [69.9, 'Extreme'],
    [70, 'Extreme'],
    [70.1, 'Very Extreme'],
    [0, 'Low'],
  ];
  it.each(rows)('shown %s is %s', (shown, word) => {
    expect(fireDangerClass(shown)).toBe(word);
  });
});

describe('section class from the displayed number (S6 raw values)', () => {
  function line(fwi: number): string {
    const out = formatFireDangerSection([{ date: '2026-12-12', result: { state: 'value', fwi } }]);
    return out?.split('\n').find((l) => l.startsWith('- '))?.replace(/^- \*\*Sat Dec 12:\*\* /, '') ?? '';
  }
  it.each([
    [11.15, 'Moderate (FWI 11.2)'],
    [11.149, 'Low (FWI 11.1)'],
    [21.25, 'High (FWI 21.3)'],
    [21.24, 'Moderate (FWI 21.2)'],
    [37.95, 'Very High (FWI 38.0)'],
    [49.95, 'Extreme (FWI 50.0)'],
    [70.05, 'Extreme (FWI 70.0)'],
    [70.06, 'Very Extreme (FWI 70.1)'],
    [4.8962727e-5, 'Low (FWI 0.0)'],
  ])('raw %s renders %s', (raw, expected) => {
    expect(line(raw)).toBe(expected);
  });
});

describe('formatFireDangerSection', () => {
  const v = (date: string, fwi: number): EffisDay => ({ date, result: { state: 'value', fwi } });
  const other = (date: string, state: 'masked' | 'absent' | 'failed'): EffisDay => ({ date, result: { state } });

  it('pins the list form whole, other days reading not available', () => {
    const out = formatFireDangerSection([
      v('2026-12-12', 4.8431101),
      v('2026-12-13', 5.7208552),
      other('2026-12-14', 'failed'),
    ]);
    expect(out).toBe(
      [
        '## Fire Danger Forecast (EFFIS)',
        '',
        "*Fire Weather Index from the ECMWF forecast for the grid cell (about 8 km), with EFFIS's danger classes. It rates how readily a fire would start and spread in the forecast weather. It does not say whether a fire is burning, and EFFIS's answer carries no issue time.*",
        '',
        '- **Sat Dec 12:** Low (FWI 4.8)',
        '- **Sun Dec 13:** Low (FWI 5.7)',
        '- **Mon Dec 14:** not available',
        '',
        '*Source: European Forest Fire Information System (EFFIS), Copernicus Emergency Management Service, © European Union, CC BY 4.0. FWI rounded to one decimal.*',
      ].join('\n'),
    );
  });

  it('shows a masked day beside a value as not available', () => {
    const out = formatFireDangerSection([v('2026-12-12', 3), other('2026-12-13', 'masked'), other('2026-12-14', 'absent')]);
    expect(out).toContain('- **Sun Dec 13:** not available\n- **Mon Dec 14:** not available');
  });

  it('pins the masked form whole', () => {
    const out = formatFireDangerSection([
      other('2026-12-12', 'masked'),
      other('2026-12-13', 'masked'),
      other('2026-12-14', 'masked'),
    ]);
    expect(out).toBe(
      [
        '## Fire Danger Forecast (EFFIS)',
        '',
        'EFFIS publishes no fire danger value for this grid cell for today or the next two days. That is not a low-danger rating.',
        '',
        '*Source: European Forest Fire Information System (EFFIS), Copernicus Emergency Management Service, © European Union, CC BY 4.0.*',
      ].join('\n'),
    );
  });

  it('gives null for masked with an absent or failed day, all absent, all failed and no days', () => {
    expect(formatFireDangerSection([other('2026-12-12', 'masked'), other('2026-12-13', 'absent'), other('2026-12-14', 'masked')])).toBeNull();
    expect(formatFireDangerSection([other('2026-12-12', 'masked'), other('2026-12-13', 'failed'), other('2026-12-14', 'masked')])).toBeNull();
    expect(formatFireDangerSection(['2026-12-12', '2026-12-13', '2026-12-14'].map((d) => other(d, 'absent')))).toBeNull();
    expect(formatFireDangerSection(['2026-12-12', '2026-12-13', '2026-12-14'].map((d) => other(d, 'failed')))).toBeNull();
    expect(formatFireDangerSection([])).toBeNull();
  });

  it('says no cause for a masked cell', () => {
    const out = formatFireDangerSection(['2026-12-12', '2026-12-13', '2026-12-14'].map((d) => other(d, 'masked'))) ?? '';
    expect(out).not.toMatch(/\b(sea|desert|ice|snow)\b/i);
  });
});

describe('dates and labels under two process zones (G162)', () => {
  function withTz<T>(zone: string, fn: () => T): T {
    const saved = process.env.TZ;
    process.env.TZ = zone;
    try {
      return fn();
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  }

  it.each(['UTC', 'America/New_York'])('is stable under TZ=%s', (zone) => {
    withTz(zone, () => {
      if (zone === 'America/New_York') {
        // Sentinel: the switch took effect, so the rows below are not vacuous.
        expect(new Date('2024-03-05').getDate()).toBe(4);
      }
      expect(effisForecastDates(Date.UTC(2026, 11, 12, 12), 'UTC')).toEqual(['2026-12-12', '2026-12-13', '2026-12-14']);
      const out = formatFireDangerSection(
        ['2026-12-12', '2026-12-13', '2026-12-14'].map((date) => ({ date, result: { state: 'value' as const, fwi: 1 } })),
      );
      expect(out).toContain('- **Sat Dec 12:** Low (FWI 1.0)\n- **Sun Dec 13:** Low (FWI 1.0)\n- **Mon Dec 14:** Low (FWI 1.0)');
    });
  });

  it('uses the point zone either side of local midnight (Asia/Riyadh, UTC+3)', () => {
    // 20:59Z is 23:59 local on the 12th. 21:00Z is 00:00 local on the 13th.
    expect(effisForecastDates(Date.UTC(2026, 11, 12, 20, 59), 'Asia/Riyadh')[0]).toBe('2026-12-12');
    expect(effisForecastDates(Date.UTC(2026, 11, 12, 21, 0), 'Asia/Riyadh')[0]).toBe('2026-12-13');
  });

  it('uses the point zone at Atlantic/Reykjavik (UTC+0)', () => {
    expect(effisForecastDates(Date.UTC(2026, 11, 12, 23, 59), 'Atlantic/Reykjavik')[0]).toBe('2026-12-12');
    expect(effisForecastDates(Date.UTC(2026, 11, 13, 0, 0), 'Atlantic/Reykjavik')[0]).toBe('2026-12-13');
  });

  it('crosses a month end and a year end', () => {
    expect(effisForecastDates(Date.UTC(2026, 10, 29, 12), 'UTC')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01']);
    expect(effisForecastDates(Date.UTC(2026, 11, 30, 12), 'UTC')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01']);
    expect(effisForecastDates(Date.UTC(2028, 1, 28, 12), 'UTC')).toEqual(['2028-02-28', '2028-02-29', '2028-03-01']);
  });

  it('gives an empty list for an unreadable zone or clock', () => {
    expect(effisForecastDates(Date.UTC(2026, 11, 12), 'Not/AZone')).toEqual([]);
    expect(effisForecastDates(Number.NaN, 'UTC')).toEqual([]);
  });
});

describe('isInEffisDomain', () => {
  it('includes the four corners', () => {
    expect(isInEffisDomain(25, -25)).toBe(true);
    expect(isInEffisDomain(25, 50)).toBe(true);
    expect(isInEffisDomain(72, -25)).toBe(true);
    expect(isInEffisDomain(72, 50)).toBe(true);
  });
  it('excludes 0.01 outside on each side', () => {
    expect(isInEffisDomain(24.99, 0)).toBe(false);
    expect(isInEffisDomain(72.01, 0)).toBe(false);
    expect(isInEffisDomain(40, -25.01)).toBe(false);
    expect(isInEffisDomain(40, 50.01)).toBe(false);
  });
  it('refuses non-finite input', () => {
    expect(isInEffisDomain(Number.NaN, 0)).toBe(false);
    expect(isInEffisDomain(40, Number.POSITIVE_INFINITY)).toBe(false);
  });
});

describe('request parameters', () => {
  it('rounds to 2 dp and builds the exact parameter set', () => {
    const point = effisPoint(37.38861, -5.98233);
    expect(point).toEqual({ latitude: 37.39, longitude: -5.98 });
    expect(effisRequestParams(point, '2026-12-13')).toEqual({
      service: 'WMS',
      version: '1.1.1',
      request: 'GetFeatureInfo',
      layers: 'ecmwf.query',
      query_layers: 'ecmwf.query',
      styles: '',
      srs: 'EPSG:4326',
      bbox: '-6.03,37.34,-5.93,37.44',
      width: 101,
      height: 101,
      x: 50,
      y: 50,
      feature_count: 1,
      info_format: 'text/html',
      format: 'image/png',
      time: '2026-12-13',
    });
  });

  it('never lets -0 or float noise reach the point or the bbox', () => {
    const point = effisPoint(51.5, -0.001);
    expect(Object.is(point.longitude, 0)).toBe(true);
    const params = effisRequestParams(point, '2026-12-13');
    expect(params.bbox).toBe('-0.05,51.45,0.05,51.55');
    expect(String(params.bbox)).not.toMatch(/-0\.00|0000/);
    const zero = effisRequestParams(effisPoint(0.05, 0.05), '2026-12-13');
    expect(zero.bbox).toBe('0.00,0.00,0.10,0.10');
    const noisy = effisRequestParams(effisPoint(40.18, -0.18), '2026-12-13');
    expect(noisy.bbox).toBe('-0.23,40.13,-0.13,40.23');
  });
});
