/**
 * The upgrade advice in the status answer and the start-up log links to the README and quotes its
 * commands. This test reads README.md and checks that the linked heading exists once, that the
 * Upgrading section holds the pull command, and that every `claude mcp add` line uses the npx command.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DOCKER_PULL_COMMAND,
  NPX_LATEST_COMMAND,
  UPGRADE_INSTRUCTIONS_URL,
} from '../../src/utils/version.js';

const README = readFileSync(new URL('../../README.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

/** The README with fenced code blocks removed, so a `#` line in a code block is not a heading. */
const WITHOUT_FENCES = README.replace(/^(`{3,}|~{3,}).*\n[\s\S]*?^\1[`~]*[ \t]*$/gm, '');

interface Heading {
  level: number;
  slug: string;
  start: number;
  end: number;
}

function headings(text: string): Heading[] {
  const found: Heading[] = [];
  const re = /^(#{1,6}) +(.+?) *#*$/gm;
  for (const m of text.matchAll(re)) {
    const slug = (m[2] ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9 _-]/g, '')
      .replace(/ /g, '-');
    found.push({ level: (m[1] ?? '').length, slug, start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
  }
  return found;
}

const FRAGMENT = new URL(UPGRADE_INSTRUCTIONS_URL).hash.slice(1);

describe('upgrade advice and the README', () => {
  it('has exactly one heading for the link in the advice', () => {
    expect(FRAGMENT).not.toBe('');
    expect(headings(WITHOUT_FENCES).filter((h) => h.slug === FRAGMENT)).toHaveLength(1);
  });

  it('holds the container pull command in a code span in that section', () => {
    const all = headings(WITHOUT_FENCES);
    const index = all.findIndex((h) => h.slug === FRAGMENT);
    const heading = all[index];
    if (!heading) {
      throw new Error(`No heading with the slug "${FRAGMENT}" found`);
    }
    const next = all.slice(index + 1).find((h) => h.level <= heading.level);
    const section = WITHOUT_FENCES.slice(heading.end, next ? next.start : undefined);
    expect(section).toContain(`\`${DOCKER_PULL_COMMAND}\``);
  });

  it('gives the npx command on every `claude mcp add` line', () => {
    const lines = README.split('\n').filter((line) => line.startsWith('claude mcp add weather -- '));
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line.slice('claude mcp add weather -- '.length).trim()).toBe(NPX_LATEST_COMMAND);
    }
  });
});
