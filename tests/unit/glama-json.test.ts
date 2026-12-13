/**
 * `glama.json` lets a person control this repository's listing on glama.ai. Glama reads it from the
 * default branch, and nothing in the build does, so a broken file would go unnoticed without this.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** GitHub's rule: letters, digits and single inner hyphens, at most 39 characters. */
const GITHUB_USERNAME = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

describe('glama.json', () => {
  const file: unknown = JSON.parse(readFileSync(new URL('../../glama.json', import.meta.url), 'utf8'));

  it('holds only the schema URL and the maintainers, so no release has to update it', () => {
    expect(Object.keys(file as object).sort()).toEqual(['$schema', 'maintainers']);
    expect(file).toHaveProperty('$schema', 'https://glama.ai/mcp/schemas/server.json');
  });

  it('names at least one maintainer, each a GitHub username listed once', () => {
    const { maintainers } = file as { maintainers: unknown };
    expect(Array.isArray(maintainers)).toBe(true);
    const names = maintainers as unknown[];
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(name).toEqual(expect.stringMatching(GITHUB_USERNAME));
    }
  });
});
