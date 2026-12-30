/**
 * The lightning answer prints only the values the feed sends. Blitzortung's live message carries
 * no `pol` and no `mcs`, so a strike has no polarity and no strength: the parser leaves both
 * absent, the statistics refuse the cloud-to-ground / intra-cloud split, and the render prints
 * neither a count nor a per-strike line for a value that was never sent (G56, G68).
 *
 * Assertions name bold labels (constructs), never a bare unit or a scale word (G62). The TYPE-NONE
 * line contains lowercase "cloud-to-ground", so every absence check on the count label is
 * case-sensitive `Cloud-to-Ground`. The service is stubbed; the clock is pinned.
 */

import { describe, it, expect, vi, beforeEach, afterEach, Mock } from 'vitest';
import type { LightningStrike } from '../../src/types/lightning.js';
import { parseStrike } from '../../src/utils/strikeBuffer.js';

vi.mock('../../src/services/blitzortung.js', () => ({
  blitzortungService: {
    getLightningStrikes: vi.fn(),
    getCoverageStart: vi.fn(),
    getFeedFailure: vi.fn(() => null)
  }
}));

const otherSection = vi.fn();
vi.mock('../../src/handlers/currentConditionsHandler.js', () => ({
  handleGetCurrentConditions: (...args: unknown[]) => otherSection(...args)
}));
vi.mock('../../src/handlers/forecastHandler.js', () => ({
  handleGetForecast: (...args: unknown[]) => otherSection(...args)
}));
vi.mock('../../src/handlers/alertsHandler.js', () => ({
  handleGetAlerts: (...args: unknown[]) => otherSection(...args)
}));
vi.mock('../../src/handlers/airQualityHandler.js', () => ({
  handleGetAirQuality: (...args: unknown[]) => otherSection(...args)
}));

import { handleGetLightningActivity } from '../../src/handlers/lightningHandler.js';
import { handleGetWeatherSummary } from '../../src/handlers/weatherSummaryHandler.js';
import { blitzortungService } from '../../src/services/blitzortung.js';

const NOW = new Date('2026-06-15T18:00:00.000Z').getTime();
const LAT = 40.0;
const LON = -74.0;

const TYPE_NONE =
  '**Strike type:** not published by the feed (cloud-to-ground and in-cloud strikes are counted together above)';
const HEURISTIC =
  '*Cloud-to-ground here means a peak current above 20 kA. That split is this server\'s estimate, ' +
  'not a classification Blitzortung publishes.*';

type Sent = { polarity?: number; amplitude?: number };

/** Strikes at distinct distances (G13); `sent` is exactly what the feed carried for each. */
function strikes(sent: Sent[]): LightningStrike[] {
  const distances = [1.1, 4.2, 12.5, 20.3, 33.7, 41.9];
  return sent.map((s, i) => {
    const strike: LightningStrike = {
      timestamp: new Date(NOW - (i + 1) * 78_000),
      latitude: 40.01,
      longitude: -74.0,
      distance: distances[i] as number
    };
    if (s.polarity !== undefined) strike.polarity = s.polarity;
    if (s.amplitude !== undefined) strike.amplitude = s.amplitude;
    return strike;
  });
}

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.map(c => c.text ?? '').join('\n');
}

async function render(list: LightningStrike[]): Promise<string> {
  (blitzortungService.getLightningStrikes as Mock).mockResolvedValue(list);
  return textOf(await handleGetLightningActivity(
    { latitude: LAT, longitude: LON, radius: 50, timeWindow: 60 }, {} as never, {} as never
  ));
}

function statsBlock(text: string): string {
  const start = text.indexOf('## 📊 Lightning Statistics');
  const end = text.indexOf('## 🌩️ Recent Strikes');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return text.slice(start, end);
}

function strikeSection(text: string, n: number): string {
  const part = text.split(`### Strike ${n}\n`)[1] ?? '';
  return part.split('### Strike ')[0] ?? '';
}

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

const enc = (o: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(o));
const msg = (extra: Record<string, unknown>): Uint8Array =>
  enc({ lat: 40.01, lon: -74.0, region: 1, status: 0, time: NOW * 1e6, ...extra });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  (blitzortungService.getCoverageStart as Mock).mockReturnValue(new Date(NOW - 3 * 60 * 60 * 1000));
  otherSection.mockResolvedValue({ content: [{ type: 'text', text: '# Other\nok' }] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('parseStrike leaves unsent polarity and strength absent', () => {
  it('yields undefined for both, keys present, when the message carries neither', () => {
    const r = parseStrike(msg({}), NOW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.strike.polarity).toBeUndefined();
      expect(r.strike.amplitude).toBeUndefined();
      expect('polarity' in r.strike).toBe(true);
      expect('amplitude' in r.strike).toBe(true);
    }
  });

  it('keeps a sent 0 for both (a reading, not an absence)', () => {
    const r = parseStrike(msg({ pol: 0, mcs: 0 }), NOW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.strike.polarity).toBe(0);
      expect(r.strike.amplitude).toBe(0);
    }
  });

  it('keeps pol 1 and mcs -25 as sent', () => {
    const r = parseStrike(msg({ pol: 1, mcs: -25 }), NOW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.strike.polarity).toBe(1);
      expect(r.strike.amplitude).toBe(-25);
    }
  });
});

describe('Feed-shaped strikes (no polarity, no strength)', () => {
  it('prints the type-not-published line once and no count, note or per-strike value', async () => {
    const text = await render(strikes([{}, {}, {}]));
    expect(text).toContain('**Total Strikes:** 3');
    expect(count(text, TYPE_NONE)).toBe(1);
    expect(text).not.toContain('**Cloud-to-Ground:**');
    expect(text).not.toContain('**Intra-Cloud:**');
    expect(text).not.toContain('**Polarity:**');
    expect(text).not.toContain('**Amplitude:**');
    expect(text).not.toContain(HEURISTIC);
    expect(text).not.toContain('strikes that carry a strength');
    expect(text).toContain('### Strike 3');
  });
});

describe('The split at 20 kA', () => {
  it.each([[20.04, '20.0', 0], [-20.04, '-20.0', 0], [19.96, '20.0', 0], [20.06, '20.1', 1], [-20.06, '-20.1', 1]])(
    '%f kA prints as %s kA and is counted by that number', async (amplitude, shown, cloudToGround) => {
      const text = await render(strikes([{ amplitude }]));
      expect(text).toContain(`- **Amplitude:** ${shown} kA`);
      expect(statsBlock(text)).toContain(`**Cloud-to-Ground:** ${cloudToGround}`);
      expect(statsBlock(text)).toContain(`**Intra-Cloud:** ${1 - cloudToGround}`);
    });
});

describe('Every strike carries a strength', () => {
  // 20 is exactly on the seam (not above it: intra-cloud); -20.5 is above it in magnitude.
  const sent: Sent[] = [
    { polarity: -1, amplitude: 32.4 },
    { polarity: 1, amplitude: 20 },
    { polarity: -1, amplitude: -20.5 },
    { polarity: 1, amplitude: 12 },
    { polarity: -1, amplitude: -3 }
  ];

  it('prints the counts as before, the heuristic note once, no partial and no type-none line', async () => {
    const text = await render(strikes(sent));
    const stats = statsBlock(text);
    expect(stats).toContain('**Cloud-to-Ground:** 2');
    expect(stats).toContain('**Intra-Cloud:** 3');
    expect(count(text, HEURISTIC)).toBe(1);
    expect(text).not.toContain('strikes that carry a strength');
    expect(text).not.toContain(TYPE_NONE);
  });

  it('puts a blank line before and after the heuristic note', async () => {
    const stats = statsBlock(await render(strikes(sent)));
    expect(stats).toContain(`**Intra-Cloud:** 3\n\n${HEURISTIC}\n\n**Nearest Strike:**`);
  });
});

describe('Some strikes carry a strength, some do not', () => {
  const sent: Sent[] = [
    { polarity: -1, amplitude: 32.4 },
    {},
    { polarity: 1, amplitude: 12 },
    {},
    {}
  ];

  it('counts over the strikes with a strength and says so', async () => {
    const stats = statsBlock(await render(strikes(sent)));
    expect(stats).toContain('**Cloud-to-Ground:** 1');
    expect(stats).toContain('**Intra-Cloud:** 1');
    expect(stats).toContain('the 2 of 5 strikes');
    expect(count(stats, HEURISTIC)).toBe(1);
    expect(stats).not.toContain(TYPE_NONE);
  });

  it('separates the partial note and the heuristic note by blank lines', async () => {
    const stats = statsBlock(await render(strikes(sent)));
    const partial =
      '*Strike type counted over the 2 of 5 strikes that carry a strength; the feed sent none for the rest.*';
    expect(stats).toContain(`**Intra-Cloud:** 1\n\n${partial}\n\n${HEURISTIC}\n\n**Nearest Strike:**`);
  });

  it('prints per-strike values only for the strikes that carry them', async () => {
    const text = await render(strikes(sent));
    expect(strikeSection(text, 1)).toContain('- **Polarity:**');
    expect(strikeSection(text, 1)).toContain('- **Amplitude:** 32.4 kA');
    expect(strikeSection(text, 2)).not.toContain('**Polarity:**');
    expect(strikeSection(text, 2)).not.toContain('**Amplitude:**');
    expect(strikeSection(text, 3)).toContain('- **Amplitude:** 12.0 kA');
    expect(strikeSection(text, 4)).not.toContain('**Amplitude:**');
    expect(strikeSection(text, 5)).not.toContain('**Polarity:**');
  });
});

describe('A sent strength of 0 is a reading', () => {
  it('lists it as 0.0 kA and counts it as intra-cloud', async () => {
    const text = await render(strikes([{ polarity: 0, amplitude: 0 }, { polarity: 1, amplitude: 35 }]));
    expect(strikeSection(text, 1)).toContain('- **Amplitude:** 0.0 kA');
    const stats = statsBlock(text);
    expect(stats).toContain('**Cloud-to-Ground:** 1');
    expect(stats).toContain('**Intra-Cloud:** 1');
    expect(stats).not.toContain('strikes that carry a strength');
  });

  it('counts a lone sent 0 as intra-cloud, not as unknown', async () => {
    const stats = statsBlock(await render(strikes([{ amplitude: 0 }])));
    expect(stats).toContain('**Cloud-to-Ground:** 0');
    expect(stats).toContain('**Intra-Cloud:** 1');
    expect(stats).not.toContain(TYPE_NONE);
  });
});

describe('Only the type lines differ between a feed-shaped and a strength-carrying answer', () => {
  it('leaves safety, coverage, total, nearest, average, rate and density unchanged', async () => {
    const plain = await render(strikes([{}, {}, {}]));
    const strong = await render(strikes([
      { amplitude: 30 }, { amplitude: 30 }, { amplitude: 30 }
    ]));
    const head = (t: string): string => t.slice(0, t.indexOf('## 🌩️ Recent Strikes'));
    const stripType = (t: string): string => t
      .replace(`${TYPE_NONE}\n`, '')
      .replace('**Cloud-to-Ground:** 3\n**Intra-Cloud:** 0\n\n', '')
      .replace(`${HEURISTIC}\n\n`, '');
    const a = head(plain);
    const b = head(strong);
    expect(a).not.toBe(b);
    expect(stripType(a)).toBe(stripType(b));
    expect(stripType(b)).toContain('**Nearest Strike:** 1.1 km away');
    expect(stripType(b)).toContain('**Strike Rate:**');
    expect(stripType(b)).toContain('**Density:**');
    expect(stripType(b)).not.toContain('**Cloud-to-Ground:**');
    expect(stripType(a)).not.toContain('**Strike type:**');
  });

  it('answers the no-strike case with none of the four type lines', async () => {
    const text = await render([]);
    expect(text).toContain('No lightning strikes detected');
    expect(text).not.toContain(TYPE_NONE);
    expect(text).not.toContain('**Cloud-to-Ground:**');
    expect(text).not.toContain('**Intra-Cloud:**');
    expect(text).not.toContain(HEURISTIC);
    expect(text).not.toContain('strikes that carry a strength');
  });
});

describe('get_weather_summary lightning section', () => {
  it('carries the type-not-published line for feed-shaped strikes', async () => {
    (blitzortungService.getLightningStrikes as Mock).mockResolvedValue(strikes([{}, {}, {}]));
    const text = textOf(await handleGetWeatherSummary(
      { latitude: LAT, longitude: LON, include: ['lightning'] },
      {} as never, {} as never, {} as never, {} as never, {} as never
    ));
    expect(count(text, TYPE_NONE)).toBe(1);
    expect(text).not.toContain('**Cloud-to-Ground:**');
    expect(text).not.toContain('**Amplitude:**');
  });
});

describe('Polarity and strength are independent end to end (parseStrike into the handler)', () => {
  /** Real parser output for each message, placed at a distinct distance and time (G13). */
  function parsed(extras: Record<string, unknown>[]): LightningStrike[] {
    const distances = [1.1, 4.2, 12.5, 20.3, 33.7, 41.9];
    return extras.map((extra, i) => {
      const r = parseStrike(msg({ ...extra, time: (NOW - (i + 1) * 78_000) * 1e6 }), NOW);
      if (!r.ok) throw new Error(`message ${i} rejected: ${r.reason}`);
      return { ...r.strike, distance: distances[i] as number };
    });
  }

  it('prints each row\'s own sent values and counts only the strength-bearing strikes', async () => {
    const text = await render(parsed([
      { pol: 1 },                // polarity only
      { mcs: 25 },               // strength only
      { pol: 0, mcs: 'x' },      // sent zero polarity, malformed strength
      { mcs: 0, pol: 'x' },      // sent zero strength, malformed polarity
      {}                         // neither
    ]));

    expect(strikeSection(text, 1)).toContain('- **Polarity:** + (Positive)');
    expect(strikeSection(text, 1)).not.toContain('**Amplitude:**');

    expect(strikeSection(text, 2)).not.toContain('**Polarity:**');
    expect(strikeSection(text, 2)).toContain('- **Amplitude:** 25.0 kA');

    expect(strikeSection(text, 3)).toContain('- **Polarity:** − (Negative)');
    expect(strikeSection(text, 3)).not.toContain('**Amplitude:**');

    expect(strikeSection(text, 4)).not.toContain('**Polarity:**');
    expect(strikeSection(text, 4)).toContain('- **Amplitude:** 0.0 kA');

    expect(strikeSection(text, 5)).not.toContain('**Polarity:**');
    expect(strikeSection(text, 5)).not.toContain('**Amplitude:**');

    // Only the two strikes with a strength are counted: 25 kA is above the seam, a sent 0 is not.
    const stats = statsBlock(text);
    expect(stats).toContain('**Cloud-to-Ground:** 1');
    expect(stats).toContain('**Intra-Cloud:** 1');
    expect(stats).toContain('the 2 of 5 strikes');
    expect(stats).not.toContain(TYPE_NONE);
  });
});

describe('Statistics cover every strike, not only the listed ones', () => {
  // Currents only on the 11th and 26th strikes: both lie past the 10-row cap, the 26th past 25.
  const sent: Sent[] = Array.from({ length: 26 }, (_, i) =>
    i === 10 ? { amplitude: 30 } : i === 25 ? { amplitude: 5 } : {});
  const list = (): LightningStrike[] => {
    const base = strikes(sent.slice(0, 6));
    return sent.map((s, i) => ({
      ...(base[i % 6] as LightningStrike),
      timestamp: new Date(NOW - (i + 1) * 60_000),
      distance: 1 + i,
      ...(s.amplitude !== undefined ? { amplitude: s.amplitude } : {})
    }));
  };

  async function renderAt(detail: 'standard' | 'full' | undefined): Promise<string> {
    (blitzortungService.getLightningStrikes as Mock).mockResolvedValue(list());
    return textOf(await handleGetLightningActivity(
      { latitude: LAT, longitude: LON, radius: 50, timeWindow: 60, ...(detail ? { detail } : {}) },
      {} as never, {} as never
    ));
  }

  it.each([
    ['default', undefined, 10],
    ['standard', 'standard' as const, 10],
    ['full', 'full' as const, 25]
  ])('counts 2 of 26 at %s detail and lists the capped rows', async (_label, detail, rows) => {
    const text = await renderAt(detail);
    const stats = statsBlock(text);
    expect(stats).toContain('**Total Strikes:** 26');
    expect(stats).toContain('**Cloud-to-Ground:** 1');
    expect(stats).toContain('**Intra-Cloud:** 1');
    expect(stats).toContain('the 2 of 26 strikes');
    expect(count(text, '### Strike ')).toBe(rows);
    expect(text).toContain(`### Strike ${rows}\n`);
    expect(text).not.toContain(`### Strike ${rows + 1}\n`);
  });
});
