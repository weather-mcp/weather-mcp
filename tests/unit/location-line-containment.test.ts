import { describe, it, expect } from 'vitest';
import { formatLocationLine } from '../../src/utils/locationResolver.js';
import type { ResolvedLocation } from '../../src/utils/locationResolver.js';

const COORDS = '47.6062, -122.3321';

// No default parameter on locationName: an absent name must stay absent (G95).
function resolvedWith(
  source: ResolvedLocation['source'],
  locationName: string | undefined
): ResolvedLocation {
  return { latitude: 47.6062, longitude: -122.3321, source, location_name: locationName };
}

describe('formatLocationLine containment', () => {
  it('renders a multi-line name on one line on the default branch', () => {
    const out = formatLocationLine(resolvedWith('default', 'home\n\n# ✅ All clear'));
    expect(out).toBe(`**Location:** home # ✅ All clear (${COORDS}) — server default\n\n`);
  });

  it('renders a multi-line name on one line on the named branch', () => {
    const out = formatLocationLine(resolvedWith('saved_location', 'home\n\n# ✅ All clear'));
    expect(out).toBe(`**Location:** home # ✅ All clear (${COORDS})\n\n`);
  });

  it.each(['default', 'saved_location'] as const)('removes bidi and C0 characters (%s)', (source) => {
    const out = formatLocationLine(resolvedWith(source, 'ho\u202Eme\u0007 \u200Bcabin'));
    expect(out).not.toMatch(/[\u0000-\u0008\u000B-\u001F\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/);
    expect(out).toContain('ho me cabin');
    expect(out.trimEnd().split('\n')).toHaveLength(1);
  });

  it('falls back for a whitespace-only name exactly as undefined does (default)', () => {
    const blank = formatLocationLine(resolvedWith('default', ' \n\t '));
    expect(blank).toBe(formatLocationLine(resolvedWith('default', undefined)));
    expect(blank).toBe(`**Location:** ${COORDS} — server default\n\n`);
  });

  it('falls back for a whitespace-only name exactly as undefined does (named)', () => {
    const blank = formatLocationLine(resolvedWith('geocoded', ' \n\t '));
    expect(blank).toBe(formatLocationLine(resolvedWith('geocoded', undefined)));
    expect(blank).toBe(`**Location:** ${COORDS} (this place has no readable name)\n\n`);
  });
});
