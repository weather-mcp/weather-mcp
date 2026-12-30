import { describe, it, expect, afterEach } from 'vitest';
import {
  formatSeasonalAnomalyRow,
  formatSeasonalSection,
  isSeasonalNotCovered,
  SEASONAL_MAX_MONTHS,
  SEASONAL_PRECIP_DECIMALS,
} from '../../src/utils/seasonalOutlook.js';
import { IMPERIAL_PREFERENCES, METRIC_PREFERENCES } from '../../src/config/units.js';
import type { OpenMeteoSeasonalResponse } from '../../src/types/openmeteo.js';

const imperial = IMPERIAL_PREFERENCES;
const metric = METRIC_PREFERENCES;

/** Seven distinct months; Chicago temperature anomalies (K) and distinct precipitation anomalies (mm), one negative. */
const chicago: OpenMeteoSeasonalResponse = {
  monthly: {
    time: ['2026-11-01', '2026-12-01', '2027-01-01', '2027-02-01', '2027-03-01', '2027-04-01', '2027-05-01'],
    temperature_2m_anomaly: [3.1, 1.8, 2.7, 1.1, 1.4, 1.5, 1.9],
    precipitation_anomaly: [12.7, -10, 4.3, -25.4, 0, 60.96, 0.2],
  },
};

const HEAD = '# Seasonal Outlook (Monthly)\n\n';
const MODEL =
  "**Model:** ECMWF SEAS5 via Open-Meteo. Monthly means compared with the model's own climatology.\n\n";
const DISCLOSURE =
  '*Seasonal outlooks show how a whole month may differ from normal, not daily weather. Their skill is modest, strongest in the tropics and during a strong El Niño or La Niña.*\n';

/** Every series is passed explicitly (G95). */
function one(
  temp: number | null | undefined,
  precip: number | null | undefined
): OpenMeteoSeasonalResponse {
  return {
    monthly: {
      time: ['2026-12-01'],
      temperature_2m_anomaly: [temp as number | null],
      precipitation_anomaly: [precip as number | null],
    },
  };
}

describe('constants', () => {
  it('pins the literals', () => {
    expect(SEASONAL_MAX_MONTHS).toBe(12);
    expect(SEASONAL_PRECIP_DECIMALS).toEqual({ in: 2, mm: 1 });
  });
});

describe('formatSeasonalSection, seven distinct months', () => {
  it('renders imperial whole', () => {
    expect(formatSeasonalSection(chicago, imperial)).toEqual({
      text:
        HEAD + MODEL +
        '- **Nov 2026:** temperature +5.6°F vs normal · precipitation +0.50 in vs normal\n' +
        '- **Dec 2026:** temperature +3.2°F vs normal · precipitation −0.39 in vs normal\n' +
        '- **Jan 2027:** temperature +4.9°F vs normal · precipitation +0.17 in vs normal\n' +
        '- **Feb 2027:** temperature +2.0°F vs normal · precipitation −1.00 in vs normal\n' +
        '- **Mar 2027:** temperature +2.5°F vs normal · precipitation near normal\n' +
        '- **Apr 2027:** temperature +2.7°F vs normal · precipitation +2.40 in vs normal\n' +
        '- **May 2027:** temperature +3.4°F vs normal · precipitation +0.01 in vs normal\n' +
        '\n' + DISCLOSURE,
      trimmed: false,
      length: 7,
    });
  });

  it('renders metric whole', () => {
    expect(formatSeasonalSection(chicago, metric)).toEqual({
      text:
        HEAD + MODEL +
        '- **Nov 2026:** temperature +3.1°C vs normal · precipitation +12.7 mm vs normal\n' +
        '- **Dec 2026:** temperature +1.8°C vs normal · precipitation −10.0 mm vs normal\n' +
        '- **Jan 2027:** temperature +2.7°C vs normal · precipitation +4.3 mm vs normal\n' +
        '- **Feb 2027:** temperature +1.1°C vs normal · precipitation −25.4 mm vs normal\n' +
        '- **Mar 2027:** temperature +1.4°C vs normal · precipitation near normal\n' +
        '- **Apr 2027:** temperature +1.5°C vs normal · precipitation +61.0 mm vs normal\n' +
        '- **May 2027:** temperature +1.9°C vs normal · precipitation +0.2 mm vs normal\n' +
        '\n' + DISCLOSURE,
      trimmed: false,
      length: 7,
    });
  });
});

describe('formatSeasonalAnomalyRow contract rows', () => {
  it('+1.0 K is +1.8°F, never +33.8°F', () => {
    expect(formatSeasonalAnomalyRow('2026-12-01', 1.0, 1, imperial)).toBe(
      '- **Dec 2026:** temperature +1.8°F vs normal · precipitation +0.04 in vs normal'
    );
  });

  it('-10 mm is −0.39 in', () => {
    expect(formatSeasonalAnomalyRow('2026-12-01', 1.0, -10, imperial)).toBe(
      '- **Dec 2026:** temperature +1.8°F vs normal · precipitation −0.39 in vs normal'
    );
  });

  it('0.04 K is near normal in °C and +0.1°F in °F (the display value decides)', () => {
    expect(formatSeasonalAnomalyRow('2026-12-01', 0.04, 5, metric)).toBe(
      '- **Dec 2026:** temperature near normal · precipitation +5.0 mm vs normal'
    );
    expect(formatSeasonalAnomalyRow('2026-12-01', 0.04, 5, imperial)).toBe(
      '- **Dec 2026:** temperature +0.1°F vs normal · precipitation +0.20 in vs normal'
    );
  });

  it('-0.04 K in °C is near normal, not −0.0°C', () => {
    expect(formatSeasonalAnomalyRow('2026-12-01', -0.04, 5, metric)).toBe(
      '- **Dec 2026:** temperature near normal · precipitation +5.0 mm vs normal'
    );
  });

  it('0.1 mm is near normal in inches (display 0.00) and +0.1 mm in metric', () => {
    expect(formatSeasonalAnomalyRow('2026-12-01', 1.0, 0.1, imperial)).toBe(
      '- **Dec 2026:** temperature +1.8°F vs normal · precipitation near normal'
    );
    expect(formatSeasonalAnomalyRow('2026-12-01', 1.0, 0.1, metric)).toBe(
      '- **Dec 2026:** temperature +1.0°C vs normal · precipitation +0.1 mm vs normal'
    );
  });

  it('a real 0 K is near normal, not unavailable', () => {
    expect(formatSeasonalAnomalyRow('2026-12-01', 0, 0, metric)).toBe(
      '- **Dec 2026:** temperature near normal · precipitation near normal'
    );
  });
});

describe('missing parts', () => {
  it('null temperature', () => {
    expect(formatSeasonalSection(one(null, 4.3), metric).text).toBe(
      HEAD + MODEL +
      '- **Dec 2026:** temperature unavailable · precipitation +4.3 mm vs normal\n\n' + DISCLOSURE
    );
  });

  it('null precipitation', () => {
    expect(formatSeasonalSection(one(2.7, null), metric).text).toBe(
      HEAD + MODEL +
      '- **Dec 2026:** temperature +2.7°C vs normal · precipitation unavailable\n\n' + DISCLOSURE
    );
  });

  it('both null in one month, another month present', () => {
    const response: OpenMeteoSeasonalResponse = {
      monthly: {
        time: ['2026-12-01', '2027-01-01'],
        temperature_2m_anomaly: [null, 2.7],
        precipitation_anomaly: [null, 4.3],
      },
    };
    expect(formatSeasonalSection(response, metric).text).toBe(
      HEAD + MODEL +
      '- **Dec 2026:** no anomaly data\n' +
      '- **Jan 2027:** temperature +2.7°C vs normal · precipitation +4.3 mm vs normal\n\n' + DISCLOSURE
    );
  });

  it('a series shorter than time reads as missing', () => {
    const response: OpenMeteoSeasonalResponse = {
      monthly: {
        time: ['2026-12-01', '2027-01-01'],
        temperature_2m_anomaly: [2.7],
        precipitation_anomaly: undefined,
      },
    };
    expect(formatSeasonalSection(response, metric).text).toBe(
      HEAD + MODEL +
      '- **Dec 2026:** temperature +2.7°C vs normal · precipitation unavailable\n' +
      '- **Jan 2027:** no anomaly data\n\n' + DISCLOSURE
    );
  });
});

describe('isSeasonalNotCovered', () => {
  it('true for an absent monthly', () => {
    expect(isSeasonalNotCovered({})).toBe(true);
    expect(isSeasonalNotCovered({ monthly: undefined })).toBe(true);
  });

  it('true for an absent or empty time', () => {
    expect(isSeasonalNotCovered({ monthly: {} })).toBe(true);
    expect(
      isSeasonalNotCovered({
        monthly: { time: [], temperature_2m_anomaly: [1], precipitation_anomaly: [1] },
      })
    ).toBe(true);
  });

  it('true when every sample is null or NaN on both series', () => {
    expect(
      isSeasonalNotCovered({
        monthly: {
          time: ['2026-12-01', '2027-01-01'],
          temperature_2m_anomaly: [null, Number.NaN],
          precipitation_anomaly: [Number.NaN, null],
        },
      })
    ).toBe(true);
  });

  it('false when a single sample is finite, including a real 0', () => {
    expect(isSeasonalNotCovered(one(0, null))).toBe(false);
    expect(isSeasonalNotCovered(one(null, 0))).toBe(false);
    expect(isSeasonalNotCovered(one(null, -3))).toBe(false);
  });

  it('false when only a later month has a sample', () => {
    expect(
      isSeasonalNotCovered({
        monthly: {
          time: ['2026-12-01', '2027-01-01'],
          temperature_2m_anomaly: [null, null],
          precipitation_anomaly: [null, 1],
        },
      })
    ).toBe(false);
  });
});

describe('not-covered section', () => {
  const NOT_COVERED =
    '# Seasonal Outlook (Monthly)\n\nSeasonal outlook data is not available for this location. This is not a forecast of normal conditions.\n';

  it('renders the whole text, and ignores an ENSO line', () => {
    const ens = '**ENSO (NOAA CPC):** El Niño Advisory';
    expect(formatSeasonalSection({}, imperial, ens)).toEqual({ text: NOT_COVERED, trimmed: false, length: 0 });
    expect(formatSeasonalSection(one(null, null), imperial, ens)).toEqual({
      text: NOT_COVERED,
      trimmed: false,
      length: 1,
    });
  });
});

describe('month label is a calendar date, not an instant', () => {
  const originalTz = process.env.TZ;
  afterEach(() => {
    if (originalTz === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = originalTz;
    }
  });

  for (const zone of ['Pacific/Kiritimati', 'America/Adak']) {
    it(`2026-12-01 is Dec 2026 under TZ=${zone}`, () => {
      process.env.TZ = zone;
      expect(formatSeasonalAnomalyRow('2026-12-01', 1.0, 1, metric)).toBe(
        '- **Dec 2026:** temperature +1.0°C vs normal · precipitation +1.0 mm vs normal'
      );
    });
  }
});

describe('twelve-month bound', () => {
  function months(n: number): OpenMeteoSeasonalResponse {
    const time: string[] = [];
    const temp: (number | null)[] = [];
    const precip: (number | null)[] = [];
    for (let i = 0; i < n; i++) {
      const year = 2026 + Math.floor((10 + i) / 12);
      const month = ((10 + i) % 12) + 1;
      time.push(`${year}-${String(month).padStart(2, '0')}-01`);
      temp.push(1);
      precip.push(1);
    }
    return { monthly: { time, temperature_2m_anomaly: temp, precipitation_anomaly: precip } };
  }

  it('13 months render 12 rows with the caveat before the disclosure', () => {
    const result = formatSeasonalSection(months(13), metric, '**ENSO (NOAA CPC):** Not Active');
    expect(result.trimmed).toBe(true);
    expect(result.length).toBe(13);
    const lines = result.text.split('\n');
    expect(lines.filter((l) => l.startsWith('- **')).length).toBe(12);
    expect(result.text).not.toContain('Dec 2027');
    expect(result.text).toContain('- **Oct 2027:**');
    expect(result.text.endsWith(
      '- **Oct 2027:** temperature +1.0°C vs normal · precipitation +1.0 mm vs normal\n' +
      '\n**ENSO (NOAA CPC):** Not Active\n' +
      '\n*Upstream returned more months than this server renders; showing the first 12.*\n' +
      '\n' + DISCLOSURE
    )).toBe(true);
  });

  it('7 months are not trimmed and carry no caveat', () => {
    const result = formatSeasonalSection(months(7), metric);
    expect(result.trimmed).toBe(false);
    expect(result.text).not.toContain('Upstream returned more months');
  });

  it('exactly 12 months are not trimmed', () => {
    const result = formatSeasonalSection(months(12), metric);
    expect(result.trimmed).toBe(false);
    expect(result.length).toBe(12);
  });
});

describe('ENSO line placement', () => {
  const ens = '**ENSO (NOAA CPC):** El Niño Advisory — strengthening.';

  it('sits between the rows and the disclosure', () => {
    expect(formatSeasonalSection(one(2.7, 4.3), metric, ens).text).toBe(
      HEAD + MODEL +
      '- **Dec 2026:** temperature +2.7°C vs normal · precipitation +4.3 mm vs normal\n' +
      '\n' + ens + '\n' +
      '\n' + DISCLOSURE
    );
  });

  it('leaves no extra gap without one', () => {
    const text = formatSeasonalSection(one(2.7, 4.3), metric).text;
    expect(text).not.toContain('\n\n\n');
    expect(text).toBe(
      HEAD + MODEL +
      '- **Dec 2026:** temperature +2.7°C vs normal · precipitation +4.3 mm vs normal\n' +
      '\n' + DISCLOSURE
    );
  });
});

describe('months that have ended', () => {
  const two = { monthly: {
    time: ['2026-11-01', '2026-12-01', 'odd'], temperature_2m_anomaly: [1, 2, 3], precipitation_anomaly: [1, 2, 3]
  } };

  it('are not listed; the running month and an unreadable date are', () => {
    const { text } = formatSeasonalSection(two, metric, undefined, '2026-12');
    expect(text).not.toContain('Nov 2026');
    expect(text).toContain('- **Dec 2026:** temperature +2.0°C');
    expect(text).toContain('temperature +3.0°C');
  });

  it('with none left the answer says so', () => {
    const ended = { monthly: { time: ['2026-11-01'], temperature_2m_anomaly: [1], precipitation_anomaly: [1] } };
    expect(formatSeasonalSection(ended, metric, 'ENSO line', '2026-12').text).toBe(
      HEAD + 'The seasonal outlook received covers only months that have ended. This is not a forecast of normal conditions.\n'
    );
  });

  const from = (year: number, month: number, count: number): string[] =>
    Array.from({ length: count }, (_, i) => new Date(Date.UTC(year, month - 1 + i)).toISOString().slice(0, 10));
  const section = (time: string[]): ReturnType<typeof formatSeasonalSection> =>
    formatSeasonalSection({ monthly: { time, temperature_2m_anomaly: time.map((_, i) => i + 1) } }, metric, undefined, '2026-12');

  it('the limit of 12 counts the months that are left', () => {
    const last = section(from(2025, 12, 13));
    expect(last.text).toContain('- **Dec 2026:** temperature +13.0°C');
    expect(last).toMatchObject({ trimmed: false, length: 13 });
    const two = section(from(2026, 1, 13));
    expect(two.text).toContain('- **Jan 2027:** temperature +13.0°C');
    expect(two.text).not.toContain('showing the first 12');
    const many = section(from(2026, 11, 14));
    expect(many.trimmed).toBe(true);
    expect(many.text).toContain('Nov 2027');
    expect(many.text).not.toContain('Dec 2027');
    expect(many.text).toContain('showing the first 12');
  });

  it.each([
    ['2026-11', null], ['2026-11-01T00:00', null], ['2026-11-30', null],
    ['2026-12', 'Dec 2026'], ['2026-11-31', '2026-11-31'], ['2026-13-01', '2026-13-01'], ['odd', 'odd']
  ])('%s: the label and the end are read alike', (date, label) => {
    const { text } = section([date, '2027-01-01']);
    expect(text).toContain('Jan 2027');
    expect(text.match(/^- /gm)).toHaveLength(label === null ? 1 : 2);
    if (label !== null) expect(text).toContain(`- **${label}:** temperature +1.0°C`);
  });
});
