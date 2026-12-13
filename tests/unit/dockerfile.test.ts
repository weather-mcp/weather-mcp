/**
 * Locks for the container image's inputs: the Dockerfile, its allowlist and its labels.
 * Text only: no engine is started here. The image itself is checked by scripts/smoke-image.sh.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (name: string): string => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

interface Instruction {
  op: string;
  args: string;
}
interface Stage {
  from: string;
  body: Instruction[];
}

const dockerfileText = read('Dockerfile');
const pkg = JSON.parse(read('package.json')) as { mcpName: string; license: string };

// Join continued lines and drop comments, then cut the instructions into stages at each FROM.
const instructions: Instruction[] = dockerfileText
  .replace(/\\\n/g, ' ')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line !== '' && !line.startsWith('#'))
  .map((line) => {
    const space = line.search(/\s/);
    return space === -1 ? { op: line.toUpperCase(), args: '' } : { op: line.slice(0, space).toUpperCase(), args: line.slice(space).trim() };
  });

const stages: Stage[] = [];
for (const ins of instructions) {
  if (ins.op === 'FROM') stages.push({ from: ins.args, body: [] });
  else stages[stages.length - 1]?.body.push(ins);
}

const imageOf = (from: string): string => from.replace(/^--platform=\S+\s+/, '').replace(/\s+AS\s+\S+$/i, '');

// Every check below runs on exactly two stages, or it would pass over nothing (G96).
const requireTwoStages = (): [Stage, Stage] => {
  expect(instructions.filter((i) => i.op === 'FROM')).toHaveLength(2);
  expect(stages).toHaveLength(2);
  return [stages[0] as Stage, stages[1] as Stage];
};

describe('Dockerfile base image', () => {
  it('pins both stages to the same node:24-alpine digest', () => {
    const [build, final] = requireTwoStages();
    const pin = /^node:24-alpine@sha256:[0-9a-f]{64}$/;
    expect(imageOf(build.from)).toMatch(pin);
    expect(imageOf(final.from)).toBe(imageOf(build.from));
  });

  it('records the upstream and licence in the comment block above the first FROM', () => {
    const head = dockerfileText.slice(0, dockerfileText.search(/^FROM /m));
    const comment = head.split('\n').filter((l) => l.startsWith('#')).join('\n');
    expect(comment).toContain('https://github.com/nodejs/docker-node');
    expect(comment).toMatch(/\bMIT\b/);
  });
});

describe('Dockerfile stages', () => {
  it('uses $BUILDPLATFORM in the build stage only', () => {
    const [build, final] = requireTwoStages();
    expect(build.from).toMatch(/^--platform=\$BUILDPLATFORM\s/);
    expect(final.from).not.toContain('--platform');
    expect(final.from).not.toContain('BUILDPLATFORM');
  });

  it('runs nothing and declares no volume, health check or port in the final stage', () => {
    const [, final] = requireTwoStages();
    const ops = final.body.map((i) => i.op);
    expect(ops.length).toBeGreaterThan(0);
    for (const forbidden of ['RUN', 'VOLUME', 'HEALTHCHECK', 'EXPOSE']) expect(ops).not.toContain(forbidden);
  });

  it('runs as node and starts the stdio entry', () => {
    const [, final] = requireTwoStages();
    const users = final.body.filter((i) => i.op === 'USER');
    expect(users.at(-1)?.args).toBe('node');
    const cmds = final.body.filter((i) => i.op === 'CMD');
    expect(cmds).toHaveLength(1);
    expect(JSON.parse((cmds[0] as Instruction).args) as unknown).toEqual(['node', 'dist/index.js']);
  });

  it('runs every npm ci and npm prune with --ignore-scripts', () => {
    const [build] = requireTwoStages();
    const commands = build.body
      .filter((i) => i.op === 'RUN')
      .flatMap((i) => i.args.split('&&').map((c) => c.trim()));
    const installs = commands.filter((c) => /^npm (ci|prune)\b/.test(c));
    expect(installs.some((c) => c.startsWith('npm ci'))).toBe(true);
    expect(installs.some((c) => c.startsWith('npm prune'))).toBe(true);
    for (const c of installs) {
      const flags = c.split(/\s+/).filter((word) => /^--(no-)?ignore-scripts/.test(word));
      expect(flags).toEqual(['--ignore-scripts']);
    }
  });
});

describe('.dockerignore allowlist', () => {
  const rules = read('.dockerignore')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'));

  it('ignores everything first, then only admits paths', () => {
    expect(rules[0]).toBe('*');
    expect(rules.length).toBeGreaterThan(1);
    for (const rule of rules.slice(1)) expect(rule.startsWith('!')).toBe(true);
  });

  it('admits exactly the paths the Dockerfile copies from the build context', () => {
    requireTwoStages();
    const copied = new Set<string>();
    for (const ins of instructions) {
      if (ins.op !== 'COPY' || /(^|\s)--from=/.test(ins.args)) continue;
      const words = ins.args.split(/\s+/).filter((w) => !w.startsWith('--'));
      for (const src of words.slice(0, -1)) copied.add(src.replace(/^\.\//, ''));
    }
    expect(copied.size).toBeGreaterThan(0);
    expect(new Set(rules.slice(1).map((r) => r.slice(1)))).toEqual(copied);
  });
});

describe('Dockerfile labels', () => {
  // The final stage only: a label in the build stage never reaches the image.
  const final = stages[1]?.body ?? [];
  const label = final.filter((i) => i.op === 'LABEL').map((i) => i.args).join(' ');
  const labels = new Map<string, string>();
  for (const m of label.matchAll(/([A-Za-z0-9_.-]+)="([^"]*)"/g)) labels.set(m[1] as string, m[2] as string);

  it('carries the seven labels', () => {
    expect([...labels.keys()].sort()).toEqual(
      [
        'io.modelcontextprotocol.server.name',
        'org.opencontainers.image.description',
        'org.opencontainers.image.licenses',
        'org.opencontainers.image.revision',
        'org.opencontainers.image.source',
        'org.opencontainers.image.title',
        'org.opencontainers.image.version',
      ].sort(),
    );
  });

  it('takes the server name and licence from package.json', () => {
    expect(labels.get('io.modelcontextprotocol.server.name')).toBe(pkg.mcpName);
    expect(labels.get('org.opencontainers.image.licenses')).toBe(pkg.license);
  });

  it('names the public repository as the source', () => {
    expect(labels.get('org.opencontainers.image.source')).toBe('https://github.com/weather-mcp/weather-mcp');
  });

  it('keeps digits out of the description, so no count goes stale', () => {
    const description = labels.get('org.opencontainers.image.description') ?? '';
    expect(description.length).toBeGreaterThan(0);
    expect(description).not.toMatch(/\d/);
  });

  it('takes version and revision from build arguments that default to unknown', () => {
    expect(labels.get('org.opencontainers.image.version')).toBe('${VERSION}');
    expect(labels.get('org.opencontainers.image.revision')).toBe('${REVISION}');
    const before = final.slice(0, final.findIndex((i) => i.op === 'LABEL'));
    const args = before.filter((i) => i.op === 'ARG').map((i) => i.args);
    expect(args).toEqual(['VERSION=unknown', 'REVISION=unknown']);
  });
});
