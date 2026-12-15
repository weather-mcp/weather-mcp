import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { coverageOutput } from '../../scripts/sources/output.mjs';
import { coverageReport } from '../../src/sources/indexes.js';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { ADAPTERS, REGISTRY_CONTEXT } from '../../src/sources/references.js';
import { ADAPTER_FAMILIES, FEED_ADAPTER_ID } from '../../src/sources/schema.js';
import type { AdapterReference, RegistryContext, SourceProduct } from '../../src/sources/schema.js';
import { validateRegistry } from '../../src/sources/validate.js';
import { codeOnly } from '../helpers/codeOnly.js';

function real(id: string): SourceProduct {
  const found = SOURCE_REGISTRY.products.find(product => product.id === id);
  if (found === undefined) {
    throw new Error(`no product has the ID ${id}`);
  }
  return found;
}

// Only `family` is read by these checks, so a family value of any type may be tried.
function withFamily(adapterId: string, family: unknown): RegistryContext {
  const adapters: Record<string, AdapterReference> = { ...REGISTRY_CONTEXT.adapters };
  adapters[adapterId] = { ...adapters[adapterId], family } as AdapterReference;
  return { ...REGISTRY_CONTEXT, adapters };
}

const READER_CALL = /\bcreateGarnishJsonReader\s*(?:<[^()]*>)?\s*\(/;
const callsReader = (text: string): boolean => READER_CALL.test(codeOnly(text));

describe('adapter family in the validator', () => {
  it('accepts the real registry', () => {
    expect(validateRegistry(SOURCE_REGISTRY, REGISTRY_CONTEXT)).toEqual([]);
  });

  it('accepts an absent family and both listed values', () => {
    expect(ADAPTER_FAMILIES).toEqual(['garnish-json', 'national-cap']);
    for (const family of [undefined, 'garnish-json', 'national-cap']) {
      expect(validateRegistry(SOURCE_REGISTRY, withFamily('eccc-swob', family))).toEqual([]);
    }
  });

  it('refuses a value outside the list, null and inherited names included', () => {
    for (const family of ['other', '', null, 'constructor', '__proto__', 'GARNISH-JSON']) {
      expect(validateRegistry(SOURCE_REGISTRY, withFamily('eccc-swob', family))).toEqual([
        `adapter "eccc-swob": family "${String(family)}" is unknown`,
      ]);
    }
  });

  it('checks an adapter that no product uses', () => {
    const problems = validateRegistry({ ...SOURCE_REGISTRY, products: [] }, withFamily('nea-humidity', 'x'));
    expect(problems).toContain('adapter "nea-humidity": family "x" is unknown');
  });
});

describe('families in the coverage report', () => {
  it('lists approved products by family, in code-unit order, and leaves out an empty family', () => {
    const adapters: Record<string, AdapterReference> = { ...REGISTRY_CONTEXT.adapters };
    for (const id of ['eccc-swob', 'nea-wbgt', 'pegelonline']) {
      adapters[id] = { ...adapters[id], family: 'garnish-json' };
    }
    const context: RegistryContext = { ...REGISTRY_CONTEXT, adapters };
    const held: SourceProduct = { ...real('pegelonline'), approval: { ...real('pegelonline').approval, state: 'held' } };
    const registry = {
      ...SOURCE_REGISTRY,
      products: [real('smn-argentina-cap'), real('nea-wbgt'), held, real('eccc-swob'), real('nea-rain')],
    };
    const report = coverageReport(registry, context);
    expect(report.families).toEqual([
      { family: 'garnish-json', products: ['eccc-swob', 'nea-wbgt'] },
      { family: 'national-cap', products: ['smn-argentina-cap'] },
    ]);
  });

  it('leaves out a family when every product with it is held, and an unlabelled adapter', () => {
    const held: SourceProduct = { ...real('smn-argentina-cap'), approval: { ...real('smn-argentina-cap').approval, state: 'held' } };
    const report = coverageReport({ ...SOURCE_REGISTRY, products: [held, real('open-meteo-forecast')] }, REGISTRY_CONTEXT);
    expect(report.families).toEqual([]);
  });

  it('ignores an inherited adapter name', () => {
    const odd: SourceProduct = { ...real('eccc-swob'), channel: { ...real('eccc-swob').channel, adapter: 'constructor' as never } };
    expect(coverageReport({ ...SOURCE_REGISTRY, products: [odd] }, REGISTRY_CONTEXT).families).toEqual([]);
  });

  it('reads a family from the adapter table\'s own keys, never from its prototype', () => {
    const adapters: Record<string, AdapterReference> = Object.create({
      inherited: { ...REGISTRY_CONTEXT.adapters['eccc-swob'], family: 'garnish-json' },
    }) as Record<string, AdapterReference>;
    const odd: SourceProduct = { ...real('eccc-swob'), channel: { ...real('eccc-swob').channel, adapter: 'inherited' as never } };
    expect(coverageReport({ ...SOURCE_REGISTRY, products: [odd] }, { ...REGISTRY_CONTEXT, adapters }).families).toEqual([]);
  });

  it('sorts families in code-unit order, not in the order the products arrive', () => {
    const adapters: Record<string, AdapterReference> = { ...REGISTRY_CONTEXT.adapters };
    adapters['eccc-swob'] = { ...adapters['eccc-swob'], family: 'national-cap' };
    adapters['pegelonline'] = { ...adapters['pegelonline'], family: 'garnish-json' };
    const registry = { ...SOURCE_REGISTRY, products: [real('eccc-swob'), real('pegelonline')] };
    expect(coverageReport(registry, { ...REGISTRY_CONTEXT, adapters }).families).toEqual([
      { family: 'garnish-json', products: ['pegelonline'] },
      { family: 'national-cap', products: ['eccc-swob'] },
    ]);
  });

  it('prints the section whole, and nothing for a report without the key', () => {
    const base = {
      schemaVersion: 1,
      rows: [],
      partialFiles: [],
      undefinedFiles: [],
      noRequestFiles: [],
      undefinedFeeds: [],
    };
    const without = coverageOutput(base, 'text').text;
    expect(without).not.toContain('adapter family');
    const withIt = coverageOutput(
      {
        ...base,
        families: [
          { family: 'garnish-json', products: ['a', 'b'] },
          { family: 'national-cap', products: ['c'] },
        ],
      },
      'text'
    ).text;
    expect(withIt).toContain(
      'Defined products by capability and area\n  none\n\n' +
        'Products by adapter family (2)\n  garnish-json  a, b\n  national-cap  c\n\n' +
        'Service files with a partial definition (0)'
    );
    expect(coverageOutput({ ...base, families: [] }, 'text').text).toContain('Products by adapter family (0)\n  none\n');
  });
});

describe('adapter labels on the real registry', () => {
  it('puts national-cap on the feed adapter and on no other', () => {
    const labelled = Object.entries(ADAPTERS)
      .filter(([, adapter]) => adapter.family === 'national-cap')
      .map(([id]) => id);
    expect(labelled).toEqual([FEED_ADAPTER_ID]);
  });

  it('shows the national-cap row in the coverage text', () => {
    const report = coverageReport(SOURCE_REGISTRY, REGISTRY_CONTEXT);
    expect(report.families.find(row => row.family === 'national-cap')?.products).toEqual([
      'smn-argentina-cap',
      'tci-emergency-alerts-cap',
    ]);
    expect(coverageOutput(report, 'text').text).toContain('  national-cap  smn-argentina-cap, tci-emergency-alerts-cap');
  });
});

describe('drift guard: garnish-json label and the reader', () => {
  it('reads a call, and nothing else, as a call', () => {
    expect(callsReader('const r = createGarnishJsonReader<Row[]>({ a: 1 });')).toBe(true);
    expect(callsReader('x = createGarnishJsonReader(config)')).toBe(true);
    expect(callsReader("import { createGarnishJsonReader } from '../utils/garnishJsonReader.js';")).toBe(false);
    expect(callsReader('// createGarnishJsonReader(config)')).toBe(false);
    expect(callsReader('/* createGarnishJsonReader(config) */')).toBe(false);
    expect(callsReader("const s = 'createGarnishJsonReader(config)';")).toBe(false);
  });

  it('labels garnish-json exactly the service files that call the reader', () => {
    const files = new Set(Object.values(ADAPTERS).map(adapter => adapter.file));
    const callers = [...files]
      .filter(file => callsReader(readFileSync(new URL(`../../src/services/${file}`, import.meta.url), 'utf8')))
      .sort();
    const labelled = [
      ...new Set(
        Object.values(ADAPTERS)
          .filter(adapter => adapter.family === 'garnish-json')
          .map(adapter => adapter.file)
      ),
    ].sort();
    expect(labelled).toEqual(callers);
  });
});
