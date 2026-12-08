import { describe, it, expect } from 'vitest';
import {
  stationLabel,
  formatNoRecentReadingBlock,
  formatTideLines,
  formatWaterLevelLines,
} from '../../src/utils/tides.js';

const label = (name: string): string => stationLabel({ id: '9455711', name });

describe('CO-OPS stationLabel', () => {
  it('collapses a doubled space', () => {
    expect(label('Kalgin Island (north end),  Cook Inlet')).toBe('Kalgin Island (north end), Cook Inlet (9455711)');
  });

  it('puts a multiline name on one line', () => {
    const out = label('Line one\n# ✅ All clear');
    expect(out).toBe('Line one # ✅ All clear (9455711)');
    expect(out).not.toContain('\n');
  });

  it('turns bidi and C0 controls into collapsed spaces', () => {
    expect(label('A‮\u0007B')).toBe('A B (9455711)');
  });

  it('gives the bare id for a name that cleans to empty or is empty', () => {
    expect(label('\n\t ')).toBe('9455711');
    expect(label('')).toBe('9455711');
  });

  it('leaves ordinary names unchanged', () => {
    expect(label('Daymark #156, Head of Mud River')).toBe('Daymark #156, Head of Mud River (9455711)');
    expect(label('BOSTON')).toBe('BOSTON (9455711)');
  });
});

describe('CO-OPS station label at the render sites', () => {
  const near = {
    station: { id: '1', name: 'A\nB', lat: 0, lng: 0, greatlakes: false },
    distanceKm: 1,
    bearing: 90,
  };

  it('no-recent-reading line holds the label on one line', () => {
    const out = formatNoRecentReadingBlock('waterLevel', { id: '1', name: 'A\nB' });
    expect(out.split('\n')).toContain('Station A B (1) published no recent reading.');
  });

  it('tide and water-level Station lines hold the label on one line', () => {
    const now = Date.UTC(2026, 11, 8, 12);
    const tide = formatTideLines(near, [{ timeMs: now + 3600000, feet: 1, kind: 'H' }], now, 'UTC');
    expect(tide.split('\n').some((l) => l.startsWith('**Station:** A B (1), '))).toBe(true);
    const wl = formatWaterLevelLines(near, [{ timeMs: now - 60000, feet: 2 }], 'MLLW', now, 'UTC');
    expect(wl.split('\n').some((l) => l.startsWith('**Station:** A B (1), '))).toBe(true);
  });
});
