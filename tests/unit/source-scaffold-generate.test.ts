import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CANDIDATE_FILE_NAMES, generate } from '../../scripts/sources/scaffold/generate.js';
import type { CandidateSet } from '../../scripts/sources/scaffold/generate.js';
import { readCandidate } from '../../scripts/sources/scaffold/input.js';
import type { CandidateInput } from '../../scripts/sources/scaffold/input.js';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { REGISTRY_CONTEXT } from '../../src/sources/references.js';
import type { SourceProduct } from '../../src/sources/schema.js';

type Json = Record<string, unknown>;

const REAL = { registry: SOURCE_REGISTRY, context: REGISTRY_CONTEXT };

/** The facts of eccc-swob, under another ID. */
function garnishInput(): Json {
  return {
    productId: 'eccc-swob-copy',
    producerId: 'eccc',
    family: 'garnish-json',
    title: 'ECCC surface observations (copy)',
    cadence: 'Hourly',
    hosts: ['api.weather.gc.ca'],
    capability: 'observations',
    tool: 'get_current_conditions',
    kind: 'observed',
    coverage: { area: ['CA'], radiusKm: 25 },
    rights: {
      basis: 'licence',
      evidenceUrl: 'https://eccc-msc.github.io/open-data/licence/readme_en/',
      attribution: 'Environment and Climate Change Canada',
      reviewedOn: '2026-12-14',
    },
  };
}

/** The facts of the Argentina national warning feed, under another ID. */
function capInput(): Json {
  return {
    productId: 'smn-argentina-cap-copy',
    producerId: 'smn-argentina',
    family: 'national-cap',
    title: 'SMN Argentina warnings (copy)',
    cadence: 'When the service issues a warning',
    hosts: ['ssl.smn.gob.ar', 'www3.smn.gob.ar'],
    capability: 'warnings',
    tool: 'get_alerts',
    kind: 'official',
    coverage: { area: ['AR'] },
    rights: {
      basis: 'licence',
      evidenceUrl: 'https://ssl.smn.gob.ar/CAP/AR.php',
      attribution: 'SMN Argentina (CC BY 4.0)',
      reviewedOn: '2026-12-14',
    },
    feedCode: 'ar',
  };
}

const FAMILIES: ReadonlyArray<readonly [string, () => Json, string]> = [
  ['garnish-json', garnishInput, 'eccc-swob'],
  ['national-cap', capInput, 'smn-argentina-cap'],
];

function read(value: unknown): CandidateInput {
  const result = readCandidate(value);
  if (!result.ok) {
    throw new Error(`expected an accepted input, got: ${result.problems.join(' | ')}`);
  }
  return result.input;
}

function setOf(value: Json): CandidateSet {
  return generate(read(value), REAL);
}

function file(set: CandidateSet, name: string): string {
  const text = set.files.get(name);
  if (text === undefined) {
    throw new Error(`no file ${name}`);
  }
  return text;
}

function realProduct(id: string): SourceProduct {
  const product = SOURCE_REGISTRY.products.find(candidate => candidate.id === id);
  if (product === undefined) {
    throw new Error(`no product ${id}`);
  }
  return product;
}

/** The dotted path of every leaf: an object is walked, and anything else (an array included) is a leaf. */
function leafPaths(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return [prefix];
  }
  return Object.keys(value).flatMap(key =>
    leafPaths((value as Record<string, unknown>)[key], prefix === '' ? key : `${prefix}.${key}`)
  );
}

function transpile(definition: string): { js: string; diagnostics: readonly string[] } {
  const output = ts.transpileModule(definition, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    reportDiagnostics: true,
  });
  const diagnostics = (output.diagnostics ?? []).map(diagnostic =>
    ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
  );
  return { js: output.outputText, diagnostics };
}

/** Runs the transpiled definition in a fresh context and returns CANDIDATE. */
function evaluateDefinition(definition: string): Json {
  const { js, diagnostics } = transpile(definition);
  expect(diagnostics).toEqual([]);
  const exports: Json = {};
  runInNewContext(js, { exports });
  const candidate = exports.CANDIDATE;
  if (typeof candidate !== 'object' || candidate === null) {
    throw new Error('the definition exports no CANDIDATE object');
  }
  return candidate as Json;
}

function todoPaths(definition: string): string[] {
  return [...definition.matchAll(/TODO\(([A-Za-z.]+)\)/g)].map(match => match[1] ?? '');
}

const CASE_HEADINGS = ['## In region', '## Border', '## Out of region', '## Stale', '## Unavailable'];

afterEach(() => {
  vi.useRealTimers();
});

describe('generate: the file set', () => {
  it.each(FAMILIES)('writes the six files in code-unit order, each ending in one newline (%s)', (_family, input) => {
    const set = setOf(input());
    expect(CANDIDATE_FILE_NAMES).toEqual([
      'coverage-cases.md',
      'definition.ts.txt',
      'docs-preview.md',
      'evidence.md',
      'probe.md',
      'report.json',
    ]);
    expect([...set.files.keys()]).toEqual([
      'coverage-cases.md',
      'definition.ts.txt',
      'docs-preview.md',
      'evidence.md',
      'probe.md',
      'report.json',
    ]);
    for (const [name, text] of set.files) {
      expect(text.endsWith('\n'), name).toBe(true);
      expect(text.endsWith('\n\n'), name).toBe(false);
    }
  });

  it.each(FAMILIES)('gives the same bytes on a second call, at another clock (%s)', (_family, input) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const first = setOf(input());
    vi.setSystemTime(new Date('2031-07-15T12:34:56Z'));
    const second = setOf(input());
    expect([...second.files]).toEqual([...first.files]);
    expect(second.findings).toEqual(first.findings);
  });

  it.each(FAMILIES)('gives the same bytes for JSON keys in another order (%s)', (_family, input) => {
    const reverse = (value: unknown): unknown => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return value;
      }
      return Object.fromEntries(
        Object.entries(value as Json)
          .reverse()
          .map(([key, item]) => [key, reverse(item)])
      );
    };
    const reordered = JSON.parse(JSON.stringify(reverse(input()))) as Json;
    expect(Object.keys(reordered)[0]).not.toBe(Object.keys(input())[0]);
    expect([...setOf(reordered).files]).toEqual([...setOf(input()).files]);
  });

  it('gives no files when a finding is refused', () => {
    const set = setOf({ ...garnishInput(), productId: 'eccc-swob' });
    expect(set.files.size).toBe(0);
    expect(set.findings.filter(finding => finding.level === 'refused').map(finding => finding.code)).toEqual([
      'id-collision',
    ]);
  });
});

describe('generate: definition.ts.txt', () => {
  it.each(FAMILIES)('parses as TypeScript with no syntax error (%s)', (_family, input) => {
    expect(transpile(file(setOf(input()), 'definition.ts.txt')).diagnostics).toEqual([]);
  });

  it.each(FAMILIES)('quotes a title that holds quotes, a backslash, a comment end and a template start (%s)', (_family, input) => {
    const title = `He said "it's" ${String.fromCharCode(92)} then */ and \${x} and \`tick\``;
    const candidate = evaluateDefinition(file(setOf({ ...input(), title }), 'definition.ts.txt'));
    expect(candidate.title).toBe(title);
  });

  it.each(FAMILIES)('names every field of the real %s product, as a value or a TODO (drift guard)', (_family, input, realId) => {
    const definition = file(setOf(input()), 'definition.ts.txt');
    const valued = leafPaths(evaluateDefinition(definition));
    const todos = todoPaths(definition);
    expect(valued.filter(path => todos.includes(path))).toEqual([]);
    const named = new Set([...valued, ...todos]);
    const absent = leafPaths(realProduct(realId)).filter(path => !named.has(path));
    expect(absent).toEqual([]);
  });

  it('writes the garnish-json family values and the TODOs that no input can fill', () => {
    const definition = file(setOf(garnishInput()), 'definition.ts.txt');
    const candidate = evaluateDefinition(definition);
    expect(candidate).toEqual({
      id: 'eccc-swob-copy',
      aliases: [],
      title: 'ECCC surface observations (copy)',
      producerId: 'eccc',
      channel: { hosts: ['api.weather.gc.ca'] },
      capability: 'observations',
      kind: 'observed',
      tool: 'get_current_conditions',
      role: 'supplement',
      onFailure: 'silent-omit',
      coverage: { area: ['CA'], radiusKm: 25 },
      cadence: 'Hourly',
      freshness: {},
      budget: {},
      access: 'keyless',
      rights: {
        basis: 'licence',
        evidenceUrl: 'https://eccc-msc.github.io/open-data/licence/readme_en/',
        attribution: 'Environment and Climate Change Canada',
        reviewedOn: '2026-12-14',
      },
      probe: {},
      approval: { state: 'held' },
    });
    expect(todoPaths(definition)).toEqual([
      'lineage',
      'channel.distributorId',
      'channel.adapter',
      'coverage.predicate',
      'coverage.limit',
      'units',
      'freshness.maxAgeMs',
      'freshness.staleAfterMs',
      'budget.requestsPerAnswer',
      'budget.timeoutMs',
      'budget.maxResponseBytes',
      'budget.cacheTtl',
      'probe.id',
      'approval.reviewedOn',
      'approval.evidence',
      'approval.note',
    ]);
  });

  it('writes the national-cap family values, and keeps the supplied hosts', () => {
    const definition = file(setOf({ ...capInput(), hosts: ['ssl.smn.gob.ar'] }), 'definition.ts.txt');
    const candidate = evaluateDefinition(definition);
    expect(candidate.channel).toEqual({ hosts: ['ssl.smn.gob.ar'], adapter: 'national-cap', feedCode: 'ar' });
    expect(candidate.role).toBe('contract');
    expect(candidate.onFailure).toBe('error');
    expect(candidate.units).toEqual([]);
    expect(candidate.probe).toEqual({ id: 'national-cap-index' });
    expect(candidate.access).toBe('keyless');
    expect(candidate.coverage).toEqual({ area: ['AR'], radiusKm: null });
    expect(todoPaths(definition)).toContain('lineage');
    expect(todoPaths(definition)).toContain('coverage.limit');
  });

  it('writes a TODO for each missing rights fact, never a value', () => {
    const definition = file(setOf({ ...garnishInput(), rights: { basis: 'terms-not-found' } }), 'definition.ts.txt');
    expect(evaluateDefinition(definition).rights).toEqual({ basis: 'terms-not-found' });
    expect(todoPaths(definition)).toEqual(
      expect.arrayContaining(['rights.evidenceUrl', 'rights.attribution', 'rights.reviewedOn'])
    );
  });

  it('names the ID lists to extend in its header, per family', () => {
    const garnish = file(setOf({ ...garnishInput(), producerId: 'eccc-new' }), 'definition.ts.txt');
    const header = garnish.slice(0, garnish.indexOf('export const'));
    for (const name of ['SOURCE_PRODUCT_IDS', 'PRODUCER_IDS', 'ADAPTER_IDS', 'PROBE_IDS', 'references.ts', 'products.ts']) {
      expect(header).toContain(name);
    }
    expect(header).not.toContain('warningFeed()');

    const knownProducer = file(setOf(garnishInput()), 'definition.ts.txt');
    expect(knownProducer.slice(0, knownProducer.indexOf('export const'))).not.toContain('PRODUCER_IDS');

    const cap = file(setOf(capInput()), 'definition.ts.txt');
    const capHeader = cap.slice(0, cap.indexOf('export const'));
    expect(capHeader).toContain('SOURCE_PRODUCT_IDS');
    expect(capHeader).toContain('warningFeed()');
    expect(capHeader).not.toContain('ADAPTER_IDS');
    expect(capHeader).not.toContain('PROBE_IDS');
  });
});

describe('generate: nothing approves a candidate', () => {
  it.each(FAMILIES)('holds no approved state and no ticked box in any file (%s)', (_family, input) => {
    const set = setOf(input());
    for (const [name, text] of set.files) {
      expect(text, name).not.toMatch(/state\s*:\s*["']approved/);
      expect(text, name).not.toMatch(/\[[xX]\]/);
    }
    expect((evaluateDefinition(file(set, 'definition.ts.txt')).approval as Json).state).toBe('held');
  });
});

describe('generate: coverage-cases.md', () => {
  it.each(FAMILIES)('names all five cases, in order (%s)', (_family, input) => {
    const headings = file(setOf(input()), 'coverage-cases.md')
      .split('\n')
      .filter(line => line.startsWith('## '));
    expect(headings).toEqual(CASE_HEADINGS);
  });

  it('names the service test and the SITES row for garnish-json', () => {
    const text = file(setOf(garnishInput()), 'coverage-cases.md');
    expect(text).toContain('tests/unit/shared-pull-sites-feeds.test.ts');
    expect(text).toContain('- **Service test:** ');
    expect(text).toContain('no failure is cached');
  });

  it('names the safety review, the quiet-list check and the drawn-area test for national-cap', () => {
    const text = file(setOf(capInput()), 'coverage-cases.md');
    expect(text).toContain('alert-feed safety review');
    expect(text).toContain('**Quiet list:**');
    expect(text).toContain('(G256)');
    expect(text).toContain('A failed or unreadable list is never\nan all-clear.');
  });
});

describe('generate: evidence.md', () => {
  it.each(FAMILIES)('has the four checklist sections, every box unticked (%s)', (_family, input) => {
    const text = file(setOf(input()), 'evidence.md');
    const headings = text.split('\n').filter(line => line.startsWith('## '));
    expect(headings.slice(0, 4)).toEqual([
      '## Inventory before choosing a feature',
      '## Access and evidence',
      '## Accuracy and candidate design',
      '## Close the review',
    ]);
    expect(text.match(/^- \[ \] /gm)?.length ?? 0).toBeGreaterThanOrEqual(15);
    expect(text).not.toContain('.devdocs');
  });

  it.each(FAMILIES)('has an unticked item to trace every requested host (%s, G263)', (_family, input) => {
    const text = file(setOf(input()), 'evidence.md');
    expect(text).toContain(
      '- [ ] Trace every host that the product requests, from the first request to the last fetch, a URL that the\n' +
        '  service hands to another module included. List each one on the product. Leave out rewritten aliases\n' +
        '  and links that only credit a source (G263).'
    );
    const access = text.slice(text.indexOf('## Access and evidence'), text.indexOf('## Accuracy and candidate design'));
    expect(access).toContain('Trace every host');
  });

  it('puts the host and rights facts under Access and evidence', () => {
    const text = file(setOf(capInput()), 'evidence.md');
    const access = text.slice(text.indexOf('## Access and evidence'), text.indexOf('## Accuracy and candidate design'));
    expect(access).toContain(
      [
        '- **Host:** ssl.smn.gob.ar',
        '- **Host:** www3.smn.gob.ar',
        '- **Rights basis:** licence',
        '- **Terms link:** https://ssl.smn.gob.ar/CAP/AR.php',
        '- **Attribution:** SMN Argentina (CC BY 4.0)',
        '- **Terms read on:** 2026-12-14',
      ].join('\n')
    );
  });

  it('says that each missing rights fact blocks activation', () => {
    const text = file(setOf({ ...garnishInput(), rights: { basis: 'licence' } }), 'evidence.md');
    expect(text).toContain('- **Terms link:** missing. This blocks activation.');
    expect(text).toContain('- **Attribution:** missing. This blocks activation.');
    expect(text).toContain('- **Terms read on:** missing. This blocks activation.');
  });
});

describe('generate: supplied text in Markdown (G203)', () => {
  const title = '# Forged heading ``` and > quote';
  const attribution = '## Forged credit';
  const evidenceUrl = 'https://example.org/#forged';

  it.each(FAMILIES)('puts every supplied value after a fixed text label (%s)', (_family, input) => {
    const base = input();
    const set = setOf({ ...base, title, rights: { ...(base.rights as Json), attribution, evidenceUrl } });
    let seen = 0;
    for (const [name, text] of set.files) {
      if (!name.endsWith('.md')) {
        continue;
      }
      for (const line of text.split('\n')) {
        if (line.includes(title) || line.includes(attribution) || line.includes(evidenceUrl)) {
          seen += 1;
          expect(line, `${name}: ${line}`).toMatch(/^- \*\*[A-Za-z][A-Za-z0-9 ,./-]*:\*\* \S/);
        }
      }
    }
    expect(seen).toBeGreaterThanOrEqual(8);
  });
});

describe('generate: probe.md', () => {
  it('gives a PROBE_DEFINITIONS entry as text for garnish-json', () => {
    const text = file(setOf(garnishInput()), 'probe.md');
    expect(text).toContain('PROBE_DEFINITIONS');
    expect(text).toContain('```ts\n  "eccc-swob-copy": {\n');
    expect(text).toContain('- **Probe host:** api.weather.gc.ca');
  });

  it('says that the existing index probe fits national-cap', () => {
    const text = file(setOf(capInput()), 'probe.md');
    expect(text).toContain('- **Probe ID:** national-cap-index');
    expect(text).toContain('No new probe entry is needed.');
    expect(text).not.toContain('```');
  });
});

describe('generate: docs-preview.md', () => {
  it.each(FAMILIES)('is marked as a preview, with the three texts (%s)', (_family, input) => {
    const text = file(setOf(input()), 'docs-preview.md');
    expect(text).toContain('Preview. Nothing here is published.');
    expect(text).toContain('## CHANGELOG.md, under [Unreleased]');
    expect(text).toContain('## docs/ARCHITECTURE.md, the architecture map');
    expect(text).toContain('## docs/TOOLS.md, under ');
    expect(text).toContain('TODO(');
  });
});

describe('generate: report.json', () => {
  it('lists the format, files and findings, with keys in a fixed order', () => {
    const set = setOf(garnishInput());
    const report = JSON.parse(file(set, 'report.json')) as Json;
    expect(Object.keys(report)).toEqual([
      'format',
      'version',
      'productId',
      'family',
      'files',
      'findings',
      'activationBlockers',
    ]);
    expect(report.format).toBe('weather-source-candidate');
    expect(report.version).toBe(1);
    expect(report.productId).toBe('eccc-swob-copy');
    expect(report.family).toBe('garnish-json');
    expect(report.files).toEqual([
      'coverage-cases.md',
      'definition.ts.txt',
      'docs-preview.md',
      'evidence.md',
      'probe.md',
      'report.json',
    ]);
    expect(report.findings).toEqual(set.findings);
    expect(report.activationBlockers).toEqual([]);
  });

  it('lists missing rights evidence as an activation blocker', () => {
    const report = JSON.parse(
      file(setOf({ ...garnishInput(), rights: { basis: 'terms-not-found' } }), 'report.json')
    ) as Json;
    expect(report.activationBlockers).toEqual([
      'terms-not-found',
      'no-rights-evidence',
      'no-attribution',
      'rights-not-reviewed',
    ]);
  });

  it('lists the national-cap blockers, a host mismatch included', () => {
    const report = JSON.parse(file(setOf({ ...capInput(), hosts: ['ssl.smn.gob.ar'] }), 'report.json')) as Json;
    expect(report.activationBlockers).toEqual(['feed-host-mismatch', 'alert-safety-review']);
  });
});
