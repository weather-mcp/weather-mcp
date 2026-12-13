/**
 * The install buttons carry this server's launch command inside an encoded link, where a wrong
 * character is invisible in review. This test decodes every link on both pages and compares it with
 * the JSON configuration that the README prints. It opens no link.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string): string =>
  readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const README = read('README.md');
const PAGES: [string, string][] = [
  ['README.md', README],
  ['docs/CLIENT_SETUP.md', read('docs/CLIENT_SETUP.md')],
];

interface Install {
  editor: string;
  name: unknown;
  config: unknown;
}

/** Decode one install link, or return undefined for any other link. */
function decodeInstallLink(href: string): Install | undefined {
  const url = new URL(href);
  if (url.hostname === 'cursor.com' && url.pathname === '/install-mcp') {
    const encoded = url.searchParams.get('config') ?? '';
    return {
      editor: 'cursor',
      name: url.searchParams.get('name'),
      config: JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')),
    };
  }
  if (url.hostname === 'vscode.dev' && url.pathname === '/redirect') {
    const inner = url.searchParams.get('url') ?? '';
    const match = /^(vscode|vscode-insiders):mcp\/install\?(.+)$/.exec(inner);
    if (!match) throw new Error(`Not an install link: ${inner}`);
    const { name, ...config } = JSON.parse(decodeURIComponent(match[2])) as Record<string, unknown>;
    return { editor: match[1], name, config };
  }
  return undefined;
}

function installLinks(markdown: string): Install[] {
  return [...markdown.matchAll(/\]\((https:\/\/[^\s)]+)\)/g)]
    .map(([, href]) => decodeInstallLink(href))
    .filter((link): link is Install => link !== undefined);
}

describe('install buttons', () => {
  const block = [...README.matchAll(/```json\n([\s\S]*?)```/g)]
    .map(([, json]) => json)
    .find((json) => json.includes('"mcpServers"'));
  const documented = JSON.parse(block ?? '{}') as { mcpServers?: Record<string, unknown> };

  it('reads the documented configuration from the README', () => {
    expect(documented.mcpServers).toEqual({
      weather: { command: 'npx', args: ['-y', '@dangahagan/weather-mcp@latest'] },
    });
  });

  it.each(PAGES)('%s has one link for each editor', (_page, markdown) => {
    expect(installLinks(markdown).map((link) => link.editor).sort()).toEqual([
      'cursor',
      'vscode',
      'vscode-insiders',
    ]);
  });

  it.each(PAGES)('%s installs exactly the documented configuration', (_page, markdown) => {
    const links = installLinks(markdown);
    expect(links).not.toHaveLength(0);
    for (const link of links) {
      // toEqual on the whole object: an extra key, such as env, fails.
      expect({ [String(link.name)]: link.config }).toEqual(documented.mcpServers);
    }
  });
});
