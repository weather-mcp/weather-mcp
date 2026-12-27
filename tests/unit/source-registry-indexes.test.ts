import { describe, it, expect } from 'vitest';
import { NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { buildIndexes, coverageReport } from '../../src/sources/indexes.js';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { REGISTRY_CONTEXT } from '../../src/sources/references.js';
import type { SourceProduct, SourceProductId, SourceRegistry } from '../../src/sources/schema.js';

function real(id: SourceProductId): SourceProduct {
  const found = SOURCE_REGISTRY.products.find(product => product.id === id);
  if (found === undefined) {
    throw new Error(`no product has the ID ${id}`);
  }
  return found;
}

function withState(product: SourceProduct, state: 'approved' | 'held' | 'retired'): SourceProduct {
  return { ...product, approval: { ...product.approval, state } };
}

function registryOf(products: SourceProduct[]): SourceRegistry {
  return { ...SOURCE_REGISTRY, products };
}

const ids = (products: readonly SourceProduct[] | undefined): string[] | undefined => products?.map(({ id }) => id);

describe('buildIndexes', () => {
  const swob: SourceProduct = { ...real('eccc-swob'), aliases: ['swob-hourly'] };
  const invented = registryOf([
    swob,
    withState(real('pegelonline'), 'held'),
    withState(real('nea-rain'), 'retired'),
    real('nea-wbgt'),
    real('nea-humidity'),
  ]);
  const indexes = buildIndexes(invented, REGISTRY_CONTEXT);

  it('leaves a held and a retired record out of every map', () => {
    expect([...indexes.byId.keys()]).toEqual(['eccc-swob', 'nea-humidity', 'nea-wbgt', 'swob-hourly']);
    expect(ids(indexes.byCapability.get('rivers'))).toBeUndefined();
    expect(indexes.byFile.has('pegelonline.ts')).toBe(false);
    expect(ids(indexes.byHost.get('api-open.data.gov.sg'))).toEqual(['nea-humidity', 'nea-wbgt']);
  });

  it('resolves an alias to its product', () => {
    expect(indexes.byId.get('swob-hourly')).toBe(swob);
    expect(indexes.byId.get('eccc-swob')).toBe(swob);
  });

  it('keeps two products on one host as two entries in every map', () => {
    expect(ids(indexes.byHost.get('api-open.data.gov.sg'))).toEqual(['nea-humidity', 'nea-wbgt']);
    expect(ids(indexes.byFile.get('neaSingapore.ts'))).toEqual(['nea-humidity', 'nea-wbgt']);
    expect(ids(indexes.byTool.get('get_current_conditions'))).toEqual(['eccc-swob', 'nea-humidity', 'nea-wbgt']);
    expect(ids(indexes.byCapability.get('observations'))).toEqual(['eccc-swob', 'nea-humidity', 'nea-wbgt']);
  });

  it('finds nothing under an inherited key', () => {
    for (const map of [indexes.byId, indexes.byCapability, indexes.byTool, indexes.byFile, indexes.byHost]) {
      expect(map.get('constructor')).toBeUndefined();
      expect(map.get('__proto__')).toBeUndefined();
    }
  });

  it('indexes no file for an adapter ID that only an inherited key matches', () => {
    const odd = { ...real('eccc-swob'), channel: { ...real('eccc-swob').channel, adapter: 'constructor' } } as unknown as SourceProduct;
    expect([...buildIndexes(registryOf([odd]), REGISTRY_CONTEXT).byFile.keys()]).toEqual([]);
  });

  it('orders keys and products by code unit, whatever the input order', () => {
    const shuffled = buildIndexes(registryOf([...invented.products].reverse()), REGISTRY_CONTEXT);
    expect([...shuffled.byId.keys()]).toEqual([...indexes.byId.keys()]);
    expect([...shuffled.byHost.keys()]).toEqual(['api-open.data.gov.sg', 'api.weather.gc.ca']);
    expect(ids(shuffled.byHost.get('api-open.data.gov.sg'))).toEqual(['nea-humidity', 'nea-wbgt']);
  });

  it('serves the four NEA products from their one host on the real registry', () => {
    const all = buildIndexes(SOURCE_REGISTRY, REGISTRY_CONTEXT);
    expect(ids(all.byHost.get('api-open.data.gov.sg'))).toEqual([
      'nea-air-temperature',
      'nea-humidity',
      'nea-rain',
      'nea-wbgt',
    ]);
  });
});

describe('coverageReport', () => {
  it('lists an approved product once per country or once as global, and skips the others', () => {
    const report = coverageReport(
      registryOf([real('eccc-swob'), real('open-meteo-forecast'), withState(real('pegelonline'), 'held')]),
      REGISTRY_CONTEXT
    );
    expect(report.rows).toEqual([
      { capability: 'forecasts', area: 'global', products: ['open-meteo-forecast'] },
      { capability: 'observations', area: 'CA', products: ['eccc-swob'] },
    ]);
  });

  it('lists a product once under each of its countries, beside the others there', () => {
    const swob = real('eccc-swob');
    const wide: SourceProduct = { ...swob, coverage: { ...swob.coverage, area: ['SG', 'CA'] } };
    expect(coverageReport(registryOf([real('nea-wbgt'), wide]), REGISTRY_CONTEXT).rows).toEqual([
      { capability: 'observations', area: 'CA', products: ['eccc-swob'] },
      { capability: 'observations', area: 'SG', products: ['eccc-swob', 'nea-wbgt'] },
    ]);
  });

  it('reports the real registry', () => {
    const report = coverageReport(SOURCE_REGISTRY, REGISTRY_CONTEXT);
    const canada = report.rows.find(row => row.capability === 'observations' && row.area === 'CA');
    expect(canada?.products).toEqual(['eccc-swob']);
    expect(report.undefinedFiles).toHaveLength(42);
    expect(report.partialFiles).toEqual(['landslideWarnings.ts', 'nationalCap.ts', 'neaSingapore.ts', 'openmeteo.ts']);
    expect(report.noRequestFiles).toEqual(['archiveTableStore.ts', 'gibs.ts', 'locationStore.ts']);
    expect(report.undefinedFeeds).toHaveLength(25);
    expect(report.undefinedFeeds).not.toContain('ar');
    expect(report.undefinedFeeds).not.toContain('tc');
    expect(Object.keys(NATIONAL_CAP_FEEDS)).toHaveLength(27);
  });

  it('sorts rows, files and feeds by code unit', () => {
    const report = coverageReport(SOURCE_REGISTRY, REGISTRY_CONTEXT);
    const keys = report.rows.map(row => `${row.capability}/${row.area}`);
    expect(keys).toEqual([...keys].sort());
    for (const list of [report.undefinedFiles, report.undefinedFeeds]) {
      expect(list).toEqual([...list].sort());
    }
  });

  it('counts a held product as a definition for its feed', () => {
    const report = coverageReport(registryOf([withState(real('smn-argentina-cap'), 'held')]), REGISTRY_CONTEXT);
    expect(report.undefinedFeeds).not.toContain('ar');
    expect(report.rows).toEqual([]);
  });
});
