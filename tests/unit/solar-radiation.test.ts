import { describe, it, expect, afterEach } from 'vitest';
import { formatSolarSection, MJ_PER_KWH, SOLAR_SECTION_HEADING } from '../../src/utils/solarRadiation.js';
import type { OpenMeteoForecastDailyData } from '../../src/types/openmeteo.js';

// No series has a default here (G95): every call states all four.
function daily(
  time: string[],
  mj: (number | null)[] | undefined,
  sunshine: (number | null)[] | undefined,
  daylight: (number | null)[] | undefined
): OpenMeteoForecastDailyData {
  return {
    time,
    shortwave_radiation_sum: mj,
    sunshine_duration: sunshine,
    daylight_duration: daylight,
  } as OpenMeteoForecastDailyData;
}

const NOT_COVERED =
  '\n## Solar\n\nNo solar radiation forecast is available for this location. This is not a forecast of zero sun.\n';
const DISCLOSURE =
  '*Open-Meteo forecast of horizontal irradiation, before panel tilt, orientation, shading and system losses; not panel output.*';
const DATES = ['2026-12-03', '2026-12-04', '2026-12-05'];

describe('formatSolarSection', () => {
  it('pins the constants literally', () => {
    expect(MJ_PER_KWH).toBe(3.6);
    expect(SOLAR_SECTION_HEADING).toBe('## Solar');
  });

  it('renders three distinct days, whole section', () => {
    const out = formatSolarSection(
      daily(DATES, [11.4, 20.3, 7.7], [20812, 3600, 18000], [36360, 43200, 32400]),
      3
    );
    expect(out).toBe(
      '\n## Solar\n\n' +
        '- **Thu Dec 3:** 3.2 kWh/m² (3.2 peak sun hours) · sunshine 5.8 of 10.1 h\n' +
        '- **Fri Dec 4:** 5.6 kWh/m² (5.6 peak sun hours) · sunshine 1.0 of 12.0 h\n' +
        '- **Sat Dec 5:** 2.1 kWh/m² (2.1 peak sun hours) · sunshine 5.0 of 9.0 h\n' +
        '\n' +
        DISCLOSURE +
        '\n'
    );
  });

  it('renders a null irradiation day as unavailable, never 0.0', () => {
    const out = formatSolarSection(
      daily(DATES, [11.4, null, 7.7], [20812, 3600, 18000], [36360, 43200, 32400]),
      3
    );
    expect(out).toBe(
      '\n## Solar\n\n' +
        '- **Thu Dec 3:** 3.2 kWh/m² (3.2 peak sun hours) · sunshine 5.8 of 10.1 h\n' +
        '- **Fri Dec 4:** irradiation unavailable · sunshine 1.0 of 12.0 h\n' +
        '- **Sat Dec 5:** 2.1 kWh/m² (2.1 peak sun hours) · sunshine 5.0 of 9.0 h\n' +
        '\n' +
        DISCLOSURE +
        '\n'
    );
  });

  it('renders each sunshine-part case', () => {
    const out = formatSolarSection(
      daily(
        ['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'],
        [11.4, 11.4, 11.4, 11.4],
        [20812, null, 20812, null],
        [36360, 36360, null, null]
      ),
      4
    );
    expect(out).toBe(
      '\n## Solar\n\n' +
        '- **Thu Dec 3:** 3.2 kWh/m² (3.2 peak sun hours) · sunshine 5.8 of 10.1 h\n' +
        '- **Fri Dec 4:** 3.2 kWh/m² (3.2 peak sun hours) · daylight 10.1 h\n' +
        '- **Sat Dec 5:** 3.2 kWh/m² (3.2 peak sun hours) · sunshine 5.8 h\n' +
        '- **Sun Dec 6:** 3.2 kWh/m² (3.2 peak sun hours)\n' +
        '\n' +
        DISCLOSURE +
        '\n'
    );
  });

  it('treats a missing sunshine or daylight series as no part', () => {
    const out = formatSolarSection(daily(['2026-12-03'], [11.4], undefined, undefined), 1);
    expect(out).toBe(
      '\n## Solar\n\n- **Thu Dec 3:** 3.2 kWh/m² (3.2 peak sun hours)\n\n' + DISCLOSURE + '\n'
    );
  });

  it('renders a real zero as a reading', () => {
    const out = formatSolarSection(daily(['2026-12-21'], [0], [0], [0]), 1);
    expect(out).toBe(
      '\n## Solar\n\n- **Mon Dec 21:** 0.0 kWh/m² (0.0 peak sun hours) · sunshine 0.0 of 0.0 h\n\n' +
        DISCLOSURE +
        '\n'
    );
  });

  it('returns the not-covered text when every irradiation is null, with no disclosure', () => {
    const out = formatSolarSection(daily(DATES, [null, null, null], [100, 200, 300], [400, 500, 600]), 3);
    expect(out).toBe(NOT_COVERED);
    expect(out).not.toContain('Open-Meteo forecast');
    expect(out).not.toContain('- **');
  });

  it('treats NaN as null', () => {
    expect(formatSolarSection(daily(DATES, [NaN, NaN, NaN], [1, 2, 3], [4, 5, 6]), 3)).toBe(NOT_COVERED);
    const out = formatSolarSection(daily(['2026-12-03', '2026-12-04'], [NaN, 11.4], [0, 0], [0, 0]), 2);
    expect(out).toContain('- **Thu Dec 3:** irradiation unavailable · sunshine 0.0 of 0.0 h\n');
  });

  it('returns the not-covered text for undefined, null, missing series and empty time', () => {
    expect(formatSolarSection(undefined, 3)).toBe(NOT_COVERED);
    expect(formatSolarSection(null as unknown as undefined, 3)).toBe(NOT_COVERED);
    expect(formatSolarSection(daily([], [], [], []), 3)).toBe(NOT_COVERED);
    expect(formatSolarSection(daily(DATES, undefined, undefined, undefined), 3)).toBe(NOT_COVERED);
  });

  it('bounds rows by days against a longer array', () => {
    const out = formatSolarSection(
      daily(
        ['2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07'],
        [11.4, 20.3, 7.7, 7.7, 7.7],
        [20812, 3600, 18000, 18000, 18000],
        [36360, 43200, 32400, 32400, 32400]
      ),
      2
    );
    expect(out.match(/^- \*\*/gm)).toHaveLength(2);
    expect(out).toContain('Fri Dec 4');
    expect(out).not.toContain('Sat Dec 5');
  });

  it('bounds rows by the array against a larger days', () => {
    const out = formatSolarSection(
      daily(['2026-12-03', '2026-12-04'], [11.4, 20.3], [20812, 3600], [36360, 43200]),
      5
    );
    expect(out.match(/^- \*\*/gm)).toHaveLength(2);
  });

  describe('day label is independent of the process zone (G162)', () => {
    const original = process.env.TZ;
    afterEach(() => {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    });

    for (const zone of ['Pacific/Kiritimati', 'America/Adak']) {
      it(`renders Thu Dec 3 under ${zone}`, () => {
        process.env.TZ = zone;
        // Sentinel: the zone switch took effect, so the rows are not vacuous.
        expect(new Date('2026-12-03').getDate()).toBe(zone === 'America/Adak' ? 2 : 3);
        const out = formatSolarSection(daily(['2026-12-03'], [11.4], [20812], [36360]), 1);
        expect(out).toContain('- **Thu Dec 3:** 3.2 kWh/m²');
      });
    }
  });
});
