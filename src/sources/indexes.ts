import { SOURCE_SCHEMA_VERSION } from './schema.js';
import type { Capability, RegistryContext, SourceProduct, SourceRegistry } from './schema.js';

/**
 * Lookup tables and the coverage report, both built from approved definitions only. Pure.
 * A held or retired record is in no table, and a sort never depends on locale or clock.
 */

export interface SourceIndexes {
  /** An alias resolves to its product, so a retired name keeps working. */
  readonly byId: ReadonlyMap<string, SourceProduct>;
  readonly byCapability: ReadonlyMap<string, readonly SourceProduct[]>;
  readonly byTool: ReadonlyMap<string, readonly SourceProduct[]>;
  readonly byFile: ReadonlyMap<string, readonly SourceProduct[]>;
  readonly byHost: ReadonlyMap<string, readonly SourceProduct[]>;
}

export interface CoverageRow {
  readonly capability: Capability;
  /** `global`, or one upper-case country code. */
  readonly area: string;
  readonly products: readonly string[];
}

export interface CoverageReport {
  readonly schemaVersion: number;
  readonly rows: readonly CoverageRow[];
  /** Service files that only some definitions cover. */
  readonly partialFiles: readonly string[];
  readonly undefinedFiles: readonly string[];
  /** Service files that send no request, so no definition fits them. */
  readonly noRequestFiles: readonly string[];
  /** National warning feed codes that no product names. */
  readonly undefinedFeeds: readonly string[];
  /** Approved products by the family of their adapter. A family with no product is left out. */
  readonly families: readonly FamilyRow[];
}

export interface FamilyRow {
  readonly family: string;
  readonly products: readonly string[];
}

// Code-unit order, not localeCompare: the same bytes on every machine.
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const sortedUnique = (values: readonly string[]): string[] => [...new Set(values)].sort(byCodeUnit);

function approved(registry: SourceRegistry): SourceProduct[] {
  return registry.products.filter(product => product.approval.state === 'approved').sort((a, b) => byCodeUnit(a.id, b.id));
}

// Own keys only: `constructor` is on every object literal.
function serviceFile(context: RegistryContext, product: SourceProduct): string | undefined {
  const { adapter } = product.channel;
  return Object.prototype.hasOwnProperty.call(context.adapters, adapter) ? context.adapters[adapter].file : undefined;
}

function familyOf(context: RegistryContext, product: SourceProduct): string | undefined {
  const { adapter } = product.channel;
  return Object.prototype.hasOwnProperty.call(context.adapters, adapter) ? context.adapters[adapter].family : undefined;
}

/** `products` arrive sorted by ID, so every list does too. Keys are added in code-unit order. */
function group(
  products: readonly SourceProduct[],
  keysOf: (product: SourceProduct) => readonly string[]
): ReadonlyMap<string, readonly SourceProduct[]> {
  const groups = new Map<string, SourceProduct[]>();
  for (const product of products) {
    for (const key of new Set(keysOf(product))) {
      groups.set(key, [...(groups.get(key) ?? []), product]);
    }
  }
  return new Map([...groups].sort(([a], [b]) => byCodeUnit(a, b)));
}

export function buildIndexes(registry: SourceRegistry, context: RegistryContext): SourceIndexes {
  const products = approved(registry);
  const byId = new Map<string, SourceProduct>();
  for (const product of products) {
    byId.set(product.id, product);
  }
  // Aliases second, so a clash with an ID (which the validator refuses) never hides a real ID.
  for (const product of products) {
    for (const alias of product.aliases) {
      if (!byId.has(alias)) {
        byId.set(alias, product);
      }
    }
  }
  return {
    byId,
    byCapability: group(products, product => [product.capability]),
    byTool: group(products, product => [product.tool]),
    byFile: group(products, product => {
      const file = serviceFile(context, product);
      return file === undefined ? [] : [file];
    }),
    byHost: group(products, product => product.channel.hosts),
  };
}

export function coverageReport(registry: SourceRegistry, context: RegistryContext): CoverageReport {
  const cells = new Map<string, { capability: Capability; area: string; products: string[] }>();
  for (const product of approved(registry)) {
    const areas = product.coverage.area === 'global' ? ['global'] : product.coverage.area;
    for (const area of areas) {
      const key = `${product.capability}\u0000${area}`;
      const cell = cells.get(key) ?? { capability: product.capability, area, products: [] };
      cell.products.push(product.id);
      cells.set(key, cell);
    }
  }
  const rows = [...cells.values()].sort(
    (a, b) => byCodeUnit(a.capability, b.capability) || byCodeUnit(a.area, b.area)
  );

  const filesIn = (state: string): string[] =>
    sortedUnique(registry.unmappedServices.filter(entry => entry.state === state).map(entry => entry.file));
  // Any record counts as a definition, held ones included.
  const usedFeeds = new Set(registry.products.flatMap(product => (product.channel.feedCode === undefined ? [] : [product.channel.feedCode])));

  const familyCells = new Map<string, string[]>();
  for (const product of approved(registry)) {
    const family = familyOf(context, product);
    if (family !== undefined) {
      familyCells.set(family, [...(familyCells.get(family) ?? []), product.id]);
    }
  }
  const families = [...familyCells]
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([family, ids]) => ({ family, products: ids }));

  return {
    schemaVersion: SOURCE_SCHEMA_VERSION,
    rows,
    partialFiles: filesIn('partial'),
    undefinedFiles: filesIn('none'),
    noRequestFiles: filesIn('no-upstream'),
    undefinedFeeds: sortedUnique(Object.keys(context.feeds).filter(code => !usedFeeds.has(code))),
    families,
  };
}
