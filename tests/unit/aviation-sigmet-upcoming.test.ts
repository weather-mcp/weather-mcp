/** A SIGMET over the point that is issued and not valid yet is listed as such (safety review of 2026-12-30, S3). */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderSigmetPart } from '../../src/handlers/aviationWeatherHandler.js';
import { evaluateSigmets } from '../../src/utils/aviationHazards.js';
import { logger } from '../../src/utils/logger.js';
import type { SigmetAdvisory } from '../../src/types/aviationWeather.js';

const NOW = new Date('2026-12-29T12:00:00Z');
const S = NOW.getTime() / 1000;
const ring = (lat: number, lon: number): Array<{ lat: number; lon: number }> => [
  { lat: lat - 1, lon: lon - 1 }, { lat: lat + 1, lon: lon - 1 }, { lat: lat + 1, lon: lon + 1 }, { lat: lat - 1, lon: lon + 1 }
];

function sigmet(id: string, from: number, to: number, coords: unknown = ring(40, -105)): SigmetAdvisory {
  return {
    icaoId: 'KKCI', firName: 'KZDV DENVER', hazard: 'TURB', qualifier: 'SEV', seriesId: id, base: 24000, top: 39000,
    validTimeFrom: S + from, validTimeTo: S + to, rawSigmet: `SIGMET ${id}`, coords
  } as unknown as SigmetAdvisory;
}
const FAR = sigmet('FAR', -600, 3600, ring(10, -145));
const SOURCE = 'The feed holds international SIGMETs as received by the US Aviation Weather Center, and not every flight information region sends them.';
const block = (id: string, starts: string | undefined, valid: string): string =>
  `**TURB (turbulence), SEV** — KZDV DENVER, issued by KKCI, series ${id}\n` +
  (starts === undefined ? '' : `**Not valid yet:** starts ${starts}\n`) +
  `**Altitude:** 24,000 ft (FL240)–39,000 ft (FL390)\n**Valid:** ${valid}\n\n\`\`\`\nSIGMET ${id}\n\`\`\``;

const render = (rows: SigmetAdvisory[], now = NOW): string => renderSigmetPart({ kind: 'ok', rows }, 40, -105, now);

beforeEach(() => {
  for (const level of ['info', 'warn', 'error', 'debug'] as const) vi.spyOn(logger, level).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('SIGMETs that are issued and not valid yet', () => {
  it('lists one with its start, and "no SIGMET" speaks of now', () => {
    expect(render([sigmet('N1', 600, 15_000), FAR])).toBe([
      `No SIGMET that is valid now contains this point. 1 SIGMET is current in the feed. ${SOURCE}`,
      '**Issued and not valid yet:** 1 SIGMET for an area that contains this point.',
      block('N1', '2026-12-29 12:10Z', '2026-12-29 12:10Z to 16:10Z')
    ].join('\n\n'));
  });

  it('lists it as valid from its first second', () => {
    expect(render([sigmet('N1', 600, 15_000)], new Date(NOW.getTime() + 600_000))).toBe(block('N1', undefined, '2026-12-29 12:10Z to 16:10Z'));
  });

  it('puts those not valid yet after the current ones, the first to start first', () => {
    const text = render([sigmet('LATE', 7200, 14_400), sigmet('SOON', 60, 7200), sigmet('CUR', -60, 3600)]);
    expect(text.match(/series \w+/g)).toEqual(['series CUR', 'series SOON', 'series LATE']);
    expect(text).toContain('**Issued and not valid yet:** 2 SIGMETs for an area that contains this point.');
    expect(text).not.toContain('No SIGMET');
  });

  it('says nothing about one that has ended or is elsewhere', () => {
    expect(render([sigmet('OLD', -7200, 0), sigmet('ELSE', 600, 7200, ring(10, -145)), FAR]))
      .toBe(`No SIGMET contains this point. 1 SIGMET is current in the feed. ${SOURCE}`);
  });

  it('names one whose area cannot be read, with its start, and does not count it as current', () => {
    const text = render([sigmet('VA1', 600, 7200, [{ lat: 14, lon: -91 }]), FAR]);
    expect(text).toContain(`No SIGMET that is valid now contains this point. 1 SIGMET is current in the feed. ${SOURCE}\n\n`);
    expect(text).toContain('- Region KZDV DENVER, TURB, series VA1, not valid yet, starts 2026-12-29 12:10Z (nearest stated point ');
    expect(text).toContain('These could not be tested against this point. This is not an all-clear for them.');
  });

  it('counts only current ones as tested when a current one cannot be tested either', () => {
    const point = [{ lat: 14, lon: -91 }];
    expect(render([sigmet('A', 600, 7200, point), sigmet('B', -60, 7200, point), FAR]))
      .toContain('No SIGMET with a usable area that is valid now contains this point (1 of 2 current SIGMETs tested).');
  });

  it('names one that ends at or before its own start as one that could not be tested', () => {
    for (const to of [600, 0, -600]) {
      const result = evaluateSigmets([sigmet('X', 600, to)], 40, -105, NOW);
      expect(result).toEqual({
        status: 'ok', matches: [], currentCount: 0,
        untestable: [{ firName: 'KZDV DENVER', hazard: 'TURB', seriesId: 'X', reason: 'validity', startsMs: (S + 600) * 1000 }]
      });
    }
  });

  it('never lets one that starts later take the place of one that was named before', () => {
    const near = [{ lat: 40, lon: -105 }];
    const later = (n: number): SigmetAdvisory[] => Array.from({ length: n }, (_, i) => sigmet(`F${i}`, 600, 7200, near));
    const current = Array.from({ length: 11 }, (_, i) => sigmet(`C${i}`, -60, 7200, [{ lat: 45 + i, lon: -105 }]));
    const noTime = { ...sigmet('NOTIME', 0, 0), validTimeFrom: null } as unknown as SigmetAdvisory;
    const named = (rows: SigmetAdvisory[]): string[] => render(rows).match(/series \w+/g) ?? [];

    expect(named([current[0], noTime, sigmet('BACK', 600, 600), ...later(10)]))
      .toEqual(['C0', 'NOTIME', 'F0', 'F1', 'F2', 'F3', 'F4'].map(id => `series ${id}`));
    expect(render([current[0], ...later(10)])).toContain('\n- and 5 more that start later\n\nThese could not be tested against this point.');
    const both = render([...later(1), ...current]);
    expect(both).toContain('- and 1 more\n- Region KZDV DENVER, TURB, series F0, not valid yet');
    expect(named(current)).toEqual(named([...later(5), ...current]).slice(0, 10));
  });

  it('names one with no end after its start as such', () => {
    expect(render([sigmet('X', 600, 0)])).toContain('- Region KZDV DENVER, TURB, series X, not valid yet, starts 2026-12-29 12:10Z and has no end after that\n');
  });

  it('does not subtract one with no readable time from the current ones that were tested', () => {
    const noTime = { ...sigmet('NOTIME', 0, 0), validTimeFrom: null } as unknown as SigmetAdvisory;
    const elsewhere = sigmet('AWAY', -60, 7200, [[9, -16], [11, -16], [11, -14], [9, -14]].map(([lat, lon]) => ({ lat, lon })));
    expect(render([elsewhere, noTime])).toContain('(1 of 1 current SIGMET tested)');
    expect(render([elsewhere, sigmet('C', -60, 7200, [{ lat: 40, lon: -105 }])])).toContain('(1 of 2 current SIGMETs tested)');
  });

  describe('with a readable start after now and an end that is no number', () => {
    const BAD_ENDS = [null, undefined, '2026-12-29T16:00:00Z', Number.NaN];
    const badEnd = (id: string, to: unknown): SigmetAdvisory => ({ ...sigmet(id, 600, 0), validTimeTo: to }) as unknown as SigmetAdvisory;
    const near = [{ lat: 40, lon: -105 }];
    const series = (rows: SigmetAdvisory[]): string[] => (render(rows).match(/series \w+/g) ?? []).map(name => name.slice(7));

    it.each(BAD_ENDS)('says the start and that the end cannot be read (%s)', to => {
      expect(render([badEnd('X', to), FAR])).toBe([
        `No SIGMET that is valid now contains this point. 1 SIGMET is current in the feed. ${SOURCE}`,
        '- Region KZDV DENVER, TURB, series X, not valid yet, starts 2026-12-29 12:10Z and has no readable end',
        'These could not be tested against this point. This is not an all-clear for them.'
      ].join('\n\n'));
    });

    it('says so too when the end is left out', () => {
      const row = { ...sigmet('X', 600, 0) } as Partial<SigmetAdvisory>;
      delete row.validTimeTo;
      expect(render([row as SigmetAdvisory])).toContain('series X, not valid yet, starts 2026-12-29 12:10Z and has no readable end\n');
    });

    it('keeps one with a start before now among the current names', () => {
      const text = render([{ ...sigmet('X', -600, 0), validTimeTo: null } as unknown as SigmetAdvisory]);
      expect(text).toContain('\n- Region KZDV DENVER, TURB, series X\n');
    });

    it('goes before the other later ones and has as many names as the current ones', () => {
      const bad = Array.from({ length: 12 }, (_, i) => badEnd(`B${i}`, null));
      const others = Array.from({ length: 6 }, (_, i) => sigmet(`F${i}`, 600, 7200, near));
      const prior = sigmet('PRIOR', -60, 3600, []);
      expect(series([...others, ...bad, prior])).toEqual(['PRIOR', ...bad.slice(0, 10).map(({ seriesId }) => seriesId)]);
      expect(render([...others, ...bad, prior])).toContain('\n- and 8 more that start later\n');
      expect(series([...others, ...bad.slice(0, 2)])).toEqual(['B0', 'B1', 'F0', 'F1', 'F2']);
      expect(series([...others, ...bad.slice(0, 7)])).toEqual(bad.slice(0, 7).map(({ seriesId }) => seriesId));
    });
  });

  it('never starts the line of a current one with the text of the feed', () => {
    const row = { ...sigmet('X', -600, 7200, []), firName: '1. North' } as SigmetAdvisory;
    expect(render([row])).toContain('\n- Region 1. North, TURB, series X\n');
    expect(render([{ ...row, firName: undefined } as unknown as SigmetAdvisory])).toContain('\n- FIR not stated, TURB, series X\n');
  });

  it('never starts a list line of a later one with the text of the feed', () => {
    const row = { ...sigmet('X', 600, 7200, []), firName: '1. North' } as SigmetAdvisory;
    expect(render([row])).toContain('\n- Region 1. North, TURB, series X, not valid yet');
    expect(render([{ ...row, firName: undefined } as unknown as SigmetAdvisory])).toContain('\n- FIR not stated, TURB, series X');
  });

  it('says the seconds of a start that is still ahead when they are not 0', () => {
    const text = render([sigmet('X', 5, 3665), sigmet('Y', 9, 0)]);
    expect(text).toContain('**Not valid yet:** starts 2026-12-29 12:00:05Z\n');
    expect(text).toContain('**Valid:** 2026-12-29 12:00:05Z to 13:01:05Z\n');
    expect(text).toContain('series Y, not valid yet, starts 2026-12-29 12:00:09Z and has no end after that');
    expect(render([sigmet('X', -5, 3665)])).toContain('**Valid:** 2026-12-29 11:59Z to 13:01Z\n');
  });
});
