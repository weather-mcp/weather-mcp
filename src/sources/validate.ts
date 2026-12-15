import { ADAPTER_FAMILIES, COUNTRY_CODES, FEED_ADAPTER_ID, SOURCE_SCHEMA_VERSION } from './schema.js';
import type { RegistryContext, SourceProduct, SourceRegistry } from './schema.js';

/**
 * Checks a source registry and returns every problem, in a fixed order. Pure.
 *
 * The compiler already refuses most of these. The checks repeat them at run time because a
 * cast or a changed reference table can get past it.
 */

const KNOWN_COUNTRIES: ReadonlySet<string> = new Set(COUNTRY_CODES);
const REPOSITORY_PATH = /^(?:src|tests|docs)\/[\w./-]+$/;

// Own keys only: `constructor` and `__proto__` are on every object literal.
function ownValue<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

function hasOwnKey(table: Readonly<Record<string, unknown>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(table, key);
}

// By components, because Date parsing rolls 30 February over to March.
function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return false;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isHttpsUrl(value: string): boolean {
  return /^https:\/\/\S+$/.test(value) && URL.canParse(value);
}

// An allowlist, so a private, home or http: reference needs no pattern of its own.
function isPublicEvidence(value: string): boolean {
  return isHttpsUrl(value) || (REPOSITORY_PATH.test(value) && !value.includes('..'));
}

function identityProblems(registry: SourceRegistry, context: RegistryContext): string[] {
  const problems: string[] = [];
  const allIds = new Set<string>(registry.products.map(product => product.id));
  const declared = new Set(context.productIds);
  const seenIds = new Set<string>();
  const seenAliases = new Set<string>();

  for (const { id, aliases } of registry.products) {
    if (!declared.has(id)) {
      problems.push(`${id}: the ID is not in the declared list`);
    }
    if (seenIds.has(id)) {
      problems.push(`${id}: more than one product has this ID`);
    }
    seenIds.add(id);
    for (const alias of aliases) {
      if (allIds.has(alias)) {
        problems.push(`${id}: alias "${alias}" is also a product ID`);
      }
      if (seenAliases.has(alias)) {
        problems.push(`${id}: alias "${alias}" is used more than once`);
      }
      seenAliases.add(alias);
    }
  }
  for (const id of context.productIds) {
    if (!allIds.has(id)) {
      problems.push(`${id}: the ID is declared but has no record`);
    }
  }
  return problems;
}

function referenceProblems(product: SourceProduct, context: RegistryContext): string[] {
  const problems: string[] = [];
  const { channel, coverage, probe } = product;

  if (!hasOwnKey(context.producers, product.producerId)) {
    problems.push(`producer "${product.producerId}" is unknown`);
  }
  if (!hasOwnKey(context.producers, channel.distributorId)) {
    problems.push(`distributor "${channel.distributorId}" is unknown`);
  }

  const adapter = ownValue(context.adapters, channel.adapter);
  if (adapter === undefined) {
    problems.push(`adapter "${channel.adapter}" is unknown`);
  } else {
    if (!adapter.methodExists) {
      problems.push(`adapter "${channel.adapter}" names ${adapter.service}.${adapter.method}, which does not exist`);
    }
    const knownHosts = ownValue(context.hostsByFile, adapter.file) ?? [];
    for (const host of channel.hosts) {
      if (!knownHosts.includes(host)) {
        problems.push(`host "${host}" is not listed for ${adapter.file}`);
      }
    }
  }
  if (channel.hosts.length === 0) {
    problems.push('no host is listed');
  }

  if (coverage.predicate !== null && !hasOwnKey(context.predicates, coverage.predicate)) {
    problems.push(`predicate "${coverage.predicate}" is unknown`);
  }
  if ('id' in probe && !hasOwnKey(context.probes, probe.id)) {
    problems.push(`probe "${probe.id}" is unknown`);
  }
  if (!context.tools.includes(product.tool)) {
    problems.push(`tool "${product.tool}" is unknown`);
  }
  if (!context.ttlNames.includes(product.budget.cacheTtl)) {
    problems.push(`cache TTL "${product.budget.cacheTtl}" is unknown`);
  }
  return problems;
}

function feedProblems(product: SourceProduct, context: RegistryContext): string[] {
  const { adapter, feedCode } = product.channel;
  const { area } = product.coverage;

  if (feedCode === undefined) {
    return adapter === FEED_ADAPTER_ID ? [`adapter "${adapter}" needs a feed code`] : [];
  }
  const problems: string[] = [];
  if (adapter !== FEED_ADAPTER_ID) {
    problems.push(`feed code "${feedCode}" is set, but adapter "${adapter}" reads no national feed`);
  }
  if (!hasOwnKey(context.feeds, feedCode)) {
    problems.push(`feed code "${feedCode}" is unknown`);
  } else if (area === 'global' || area.length !== 1 || area[0] !== feedCode.toUpperCase()) {
    const named = area === 'global' ? area : area.join(', ');
    problems.push(`feed code "${feedCode}" does not match the area "${named}"`);
  }
  return problems;
}

function coverageProblems(product: SourceProduct): string[] {
  const problems: string[] = [];
  const { area, limit, predicate, radiusKm } = product.coverage;

  if (area !== 'global') {
    if (area.length === 0) {
      problems.push('the area names no country');
    }
    const seen = new Set<string>();
    for (const code of area) {
      if (!KNOWN_COUNTRIES.has(code)) {
        problems.push(`country code "${code}" is unknown`);
      }
      if (seen.has(code)) {
        problems.push(`country code "${code}" is listed more than once`);
      }
      seen.add(code);
    }
  }

  const isPartial = radiusKm !== null || predicate !== null;
  const isGlobalObserved = area === 'global' && product.kind === 'observed';
  if ((isPartial || isGlobalObserved) && (limit ?? '').trim() === '') {
    problems.push('the product does not cover its whole area, but no limit is stated');
  }
  return problems;
}

function boundProblems(product: SourceProduct): string[] {
  const problems: string[] = [];
  const { budget, coverage, freshness } = product;
  // Only the radius and the stale limit may be null. The commands run without the compiler, so a
  // null in any other bound is refused here.
  const bounds: Array<readonly [string, number | null]> = [
    ...(coverage.radiusKm === null ? [] : [['radiusKm', coverage.radiusKm] as const]),
    ['requestsPerAnswer', budget.requestsPerAnswer],
    ['timeoutMs', budget.timeoutMs],
    ['maxResponseBytes', budget.maxResponseBytes],
  ];
  if ('maxAgeMs' in freshness) {
    bounds.push(['maxAgeMs', freshness.maxAgeMs]);
    if (freshness.staleAfterMs !== null) {
      bounds.push(['staleAfterMs', freshness.staleAfterMs]);
    }
  }
  for (const [name, value] of bounds) {
    if (value === null || !Number.isFinite(value) || value <= 0) {
      problems.push(`${name} must be finite and positive, but it is ${value}`);
    }
  }
  if ('maxAgeMs' in freshness && freshness.staleAfterMs !== null && freshness.staleAfterMs > freshness.maxAgeMs) {
    problems.push(`staleAfterMs ${freshness.staleAfterMs} is above maxAgeMs ${freshness.maxAgeMs}`);
  }
  if (product.units.length === 0 && product.kind !== 'official') {
    problems.push('no unit is listed, and only an official product may omit units');
  }
  return problems;
}

function reviewProblems(product: SourceProduct): string[] {
  const problems: string[] = [];
  const { approval, rights } = product;

  // A held or retired record may be incomplete. It never enters an index.
  if (approval.state === 'approved') {
    if (approval.evidence.length === 0) {
      problems.push('the product is approved with no evidence');
    }
    if (rights.evidenceUrl === '') {
      problems.push('the product is approved with no rights evidence URL');
    }
    if (!isCalendarDate(rights.reviewedOn)) {
      problems.push(`rights review date "${rights.reviewedOn}" is not a real YYYY-MM-DD date`);
    }
    if (!isCalendarDate(approval.reviewedOn)) {
      problems.push(`approval review date "${approval.reviewedOn}" is not a real YYYY-MM-DD date`);
    }
  }

  // Every state: the file is public whatever the state says.
  if (rights.evidenceUrl !== '' && !isHttpsUrl(rights.evidenceUrl)) {
    problems.push(`rights evidence "${rights.evidenceUrl}" is not an https link`);
  }
  for (const item of approval.evidence) {
    if (!isPublicEvidence(item)) {
      problems.push(`evidence "${item}" is not an https link or a path under src/, tests/ or docs/`);
    }
  }
  return problems;
}

function productProblems(product: SourceProduct, context: RegistryContext): string[] {
  const problems = [
    ...referenceProblems(product, context),
    ...feedProblems(product, context),
    ...coverageProblems(product),
    ...boundProblems(product),
    ...reviewProblems(product),
  ];
  if (product.role === 'contract' && product.onFailure !== 'error') {
    problems.push(`a contract product must fail with "error", but onFailure is "${product.onFailure}"`);
  }
  return problems.map(problem => `${product.id}: ${problem}`);
}

// A country beside a global product is not shared: the narrower area wins.
function sharedArea(first: SourceProduct, second: SourceProduct): string | null {
  const a = first.coverage.area;
  const b = second.coverage.area;
  if (a === 'global' || b === 'global') {
    return a === b ? 'global' : null;
  }
  const shared = a.filter(code => b.includes(code));
  return shared.length === 0 ? null : shared.join(', ');
}

function routeProblems(products: readonly SourceProduct[]): string[] {
  const problems: string[] = [];
  const routes = products.filter(({ approval, role }) => approval.state === 'approved' && role === 'contract');
  routes.forEach((first, index) => {
    for (const second of routes.slice(index + 1)) {
      if (first.tool !== second.tool || first.capability !== second.capability) {
        continue;
      }
      const area = sharedArea(first, second);
      if (area !== null) {
        problems.push(
          `${first.id}: the route is ambiguous, because ${second.id} is also an approved contract product for ` +
            `${first.tool} ${first.capability} (area: ${area})`
        );
      }
    }
  });
  return problems;
}

function unmappedProblems(registry: SourceRegistry, context: RegistryContext): string[] {
  const problems: string[] = [];
  const definedFiles = new Set(
    registry.products.map(product => ownValue(context.adapters, product.channel.adapter)?.file)
  );
  const seenFiles = new Set<string>();
  for (const { file, state } of registry.unmappedServices) {
    if (seenFiles.has(file)) {
      problems.push(`${file}: the unmapped list names this file more than once`);
    }
    seenFiles.add(file);
    if (state === 'partial' && !definedFiles.has(file)) {
      problems.push(`${file}: the unmapped state is "partial", but no product uses the file`);
    }
    if (state !== 'partial' && definedFiles.has(file)) {
      problems.push(`${file}: the unmapped state is "${state}", but a product uses the file`);
    }
  }
  return problems;
}

const KNOWN_FAMILIES: readonly unknown[] = ADAPTER_FAMILIES;

// Every adapter in the context, used or not. An absent family is fine; `null` is not.
function familyProblems(context: RegistryContext): string[] {
  const problems: string[] = [];
  for (const [id, adapter] of Object.entries(context.adapters)) {
    const family: unknown = adapter.family;
    if (family !== undefined && !KNOWN_FAMILIES.includes(family)) {
      problems.push(`adapter "${id}": family "${String(family)}" is unknown`);
    }
  }
  return problems;
}

export function validateRegistry(registry: SourceRegistry, context: RegistryContext): string[] {
  const problems: string[] = [];
  // Widened, because the type admits only the current version.
  const version: number = registry.schemaVersion;
  if (version !== SOURCE_SCHEMA_VERSION) {
    problems.push(`registry: schemaVersion is ${version}, but this code reads version ${SOURCE_SCHEMA_VERSION}`);
  }
  return [
    ...problems,
    ...identityProblems(registry, context),
    ...registry.products.flatMap(product => productProblems(product, context)),
    ...routeProblems(registry.products),
    ...unmappedProblems(registry, context),
    ...familyProblems(context),
  ];
}
