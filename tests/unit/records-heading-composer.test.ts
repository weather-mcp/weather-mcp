import { describe, it, expect } from 'vitest';
import { composeClimateSection } from '../../src/utils/normals.js';

describe('composeClimateSection', () => {
  const records = 'Records line';

  it('appends the records line to a non-empty section', () => {
    expect(composeClimateSection('\n## 📊 Climate Context\n\nNormals\n', records)).toBe(
      '\n## 📊 Climate Context\n\nNormals\n\nRecords line\n'
    );
  });

  it('opens the heading when the section is empty', () => {
    expect(composeClimateSection('', records)).toBe('\n## 📊 Climate Context\n\nRecords line\n');
  });

  it('returns a non-empty section unchanged without a records line', () => {
    const section = '\n## 📊 Climate Context\n\nNormals\n';
    expect(composeClimateSection(section, undefined)).toBe(section);
    expect(composeClimateSection(section, '')).toBe(section);
  });

  it('returns an empty section unchanged without a records line', () => {
    expect(composeClimateSection('', undefined)).toBe('');
    expect(composeClimateSection('', '')).toBe('');
  });
});
