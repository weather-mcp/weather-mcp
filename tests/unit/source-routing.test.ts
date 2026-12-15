import { describe, it, expect } from 'vitest';
import { TOOL_NAMES } from '../../src/config/tools.js';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { REGISTRY_CONTEXT } from '../../src/sources/references.js';
import { selectRoutes } from '../../src/sources/routing.js';
import type { RoutableProduct, RoutableRegistry, RouteQuery, RoutingContext } from '../../src/sources/routing.js';
import { CAPABILITIES } from '../../src/sources/schema.js';
import type { CountryCode, SourceRegistry } from '../../src/sources/schema.js';

// Inside the box: north of the equator. Global products and boxes are invented here, so a change to
// the real registry moves none of these rows.
const NORTH = { latitude: 10, longitude: 20 };
const SOUTH = { latitude: -10, longitude: 20 };

const context: RoutingContext = {
  predicates: {
    'north-box': (latitude: number): boolean => latitude > 0,
    'truthy-box': (): number => 1,
    'not-a-function': 'north-box',
  },
};

function product(
  id: string,
  area: 'global' | readonly CountryCode[],
  predicate: string | null,
  overrides: Partial<Pick<RoutableProduct, 'capability' | 'tool'>> & { state?: 'approved' | 'held' | 'retired' } = {}
): RoutableProduct {
  return {
    id,
    capability: overrides.capability ?? 'observations',
    tool: overrides.tool ?? 'get_current_conditions',
    approval: { state: overrides.state ?? 'approved' },
    coverage: { area, predicate },
  };
}

const registryOf = (...products: RoutableProduct[]): RoutableRegistry => ({ products });

function query(point: { latitude: number; longitude: number }, countryCode?: string): RouteQuery {
  return { capability: 'observations', tool: 'get_current_conditions', ...point, countryCode };
}

const decisionOf = (registry: RoutableRegistry, q: RouteQuery): string[] =>
  selectRoutes(registry, context, q).map(route => route.decision);

describe('selectRoutes: one row per decision', () => {
  const boxed = registryOf(product('synthetic-0001', ['CA'], 'north-box'));

  it('outside-filter: the predicate is false at the point', () => {
    expect(decisionOf(boxed, query(SOUTH))).toEqual(['outside-filter']);
  });

  it('global: a global area with no predicate', () => {
    expect(decisionOf(registryOf(product('g', 'global', null)), query(SOUTH))).toEqual(['global']);
  });

  it('needs-country: inside the filter, no code', () => {
    expect(decisionOf(boxed, query(NORTH))).toEqual(['needs-country']);
  });

  it('eligible: inside the filter, the code is in the area', () => {
    expect(decisionOf(boxed, query(NORTH, 'CA'))).toEqual(['eligible']);
  });

  it('other-country: inside the filter, a known code outside the area', () => {
    expect(decisionOf(boxed, query(NORTH, 'US'))).toEqual(['other-country']);
  });

  it('returns the product ID beside the decision', () => {
    expect(selectRoutes(boxed, context, query(NORTH, 'ca'))).toEqual([{ id: 'synthetic-0001', decision: 'eligible' }]);
  });
});

describe('selectRoutes: the country code', () => {
  const boxed = registryOf(product('p', ['SG'], 'north-box'));

  it.each(['SG', 'sg', 'sG', 'Sg'])('reads %j as the area code', code => {
    expect(decisionOf(boxed, query(NORTH, code))).toEqual(['eligible']);
  });

  it.each(['US', 'us', 'mY'])('reads %j as another country', code => {
    expect(decisionOf(boxed, query(NORTH, code))).toEqual(['other-country']);
  });

  it('gives undefined, an empty string and null the same decision', () => {
    const asNull = { ...query(NORTH), countryCode: null } as unknown as RouteQuery;
    expect(decisionOf(boxed, query(NORTH))).toEqual(['needs-country']);
    expect(decisionOf(boxed, query(NORTH, ''))).toEqual(['needs-country']);
    expect(decisionOf(boxed, asNull)).toEqual(['needs-country']);
  });

  it('never lets a matching code skip the filter (G99)', () => {
    for (const code of ['SG', 'sg', undefined, '']) {
      expect(decisionOf(boxed, query(SOUTH, code))).toEqual(['outside-filter']);
    }
  });

  it('reads a two-country area', () => {
    const two = registryOf(product('p', ['MY', 'SG'], 'north-box'));
    expect(decisionOf(two, query(NORTH, 'my'))).toEqual(['eligible']);
    expect(decisionOf(two, query(NORTH, 'SG'))).toEqual(['eligible']);
    expect(decisionOf(two, query(NORTH, 'ID'))).toEqual(['other-country']);
    expect(decisionOf(two, query(NORTH))).toEqual(['needs-country']);
  });
});

describe('selectRoutes: predicates and areas', () => {
  it('a global product with a predicate is global inside and outside-filter outside', () => {
    const boxedGlobal = registryOf(product('g', 'global', 'north-box'));
    expect(decisionOf(boxedGlobal, query(NORTH))).toEqual(['global']);
    expect(decisionOf(boxedGlobal, query(SOUTH, 'US'))).toEqual(['outside-filter']);
  });

  it('a global product ignores the country code', () => {
    const global = registryOf(product('g', 'global', null));
    for (const code of [undefined, '', 'US', 'zz']) {
      expect(decisionOf(global, query(SOUTH, code))).toEqual(['global']);
    }
  });

  it('a country area with no predicate decides on the country alone, at any point', () => {
    const unboxed = registryOf(product('p', ['AR'], null));
    for (const point of [NORTH, SOUTH]) {
      expect(decisionOf(unboxed, query(point))).toEqual(['needs-country']);
      expect(decisionOf(unboxed, query(point, 'ar'))).toEqual(['eligible']);
      expect(decisionOf(unboxed, query(point, 'CL'))).toEqual(['other-country']);
    }
  });

  it('counts only a predicate result of exactly true as inside', () => {
    const truthy = registryOf(product('p', ['CA'], 'truthy-box'));
    expect(decisionOf(truthy, query(NORTH, 'CA'))).toEqual(['outside-filter']);
  });

  it('throws on a predicate with no own key, even an inherited one', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'missing']) {
      const unknown = registryOf(product('synthetic-0002', ['CA'], name));
      expect(() => selectRoutes(unknown, context, query(NORTH))).toThrow(
        `product "synthetic-0002": predicate "${name}" is unknown`
      );
    }
  });

  it('throws on a predicate that is not a function', () => {
    const notFunction = registryOf(product('p', ['CA'], 'not-a-function'));
    expect(() => selectRoutes(notFunction, context, query(NORTH))).toThrow('product "p": predicate "not-a-function" is unknown');
  });

  it('does not throw for an unknown predicate on a product it leaves out', () => {
    const heldUnknown = registryOf(product('p', ['CA'], 'missing', { state: 'held' }));
    expect(selectRoutes(heldUnknown, context, query(NORTH))).toEqual([]);
  });
});

describe('selectRoutes: which products', () => {
  it('leaves out held and retired products', () => {
    const registry = registryOf(
      product('a', ['CA'], null, { state: 'held' }),
      product('b', ['CA'], null),
      product('c', ['CA'], null, { state: 'retired' })
    );
    expect(selectRoutes(registry, context, query(NORTH)).map(route => route.id)).toEqual(['b']);
  });

  it('leaves out the right capability with the wrong tool, and the reverse', () => {
    const registry = registryOf(
      product('right-both', ['CA'], null),
      product('wrong-tool', ['CA'], null, { tool: 'get_forecast' }),
      product('wrong-capability', ['CA'], null, { capability: 'rivers' })
    );
    expect(selectRoutes(registry, context, query(NORTH)).map(route => route.id)).toEqual(['right-both']);
  });

  it('returns every matching product, refused ones included, sorted by code unit', () => {
    const registry = registryOf(
      product('z-last', ['CA'], 'north-box'),
      product('a-first', 'global', null),
      product('M-upper', ['SG'], null),
      product('m-lower', ['CA'], null)
    );
    expect(selectRoutes(registry, context, query(SOUTH, 'ca'))).toEqual([
      { id: 'M-upper', decision: 'other-country' },
      { id: 'a-first', decision: 'global' },
      { id: 'm-lower', decision: 'eligible' },
      { id: 'z-last', decision: 'outside-filter' },
    ]);
  });

  it('does not mutate its inputs', () => {
    const products = [product('b', ['CA'], 'north-box'), product('a', 'global', null)];
    const registry = registryOf(...products);
    const before = JSON.stringify(registry);
    const q = query(NORTH, 'ca');
    const qBefore = JSON.stringify(q);
    const predicateNames = Object.keys(context.predicates);
    selectRoutes(registry, context, q);
    expect(JSON.stringify(registry)).toBe(before);
    expect(registry.products[0]).toBe(products[0]);
    expect(registry.products[1]).toBe(products[1]);
    expect(JSON.stringify(q)).toBe(qBefore);
    expect(Object.keys(context.predicates)).toEqual(predicateNames);
  });

  it('accepts frozen inputs', () => {
    const registry = Object.freeze({
      products: Object.freeze([Object.freeze(product('b', ['CA'], null)), Object.freeze(product('a', ['CA'], null))]),
    });
    expect(selectRoutes(registry, context, query(NORTH)).map(route => route.id)).toEqual(['a', 'b']);
  });
});

describe('selectRoutes on the real registry', () => {
  it('accepts the real SourceRegistry as its view', () => {
    const view: RoutableRegistry = SOURCE_REGISTRY satisfies SourceRegistry;
    expect(view.products.length).toBe(SOURCE_REGISTRY.products.length);
  });

  it('returns only approved products of the asked capability and tool', () => {
    const points = [
      { latitude: 51.18, longitude: -115.57 },
      { latitude: 1.2897, longitude: 103.8501 },
      { latitude: 50.94, longitude: 6.96 },
      { latitude: 39.74, longitude: -104.99 },
    ];
    let returned = 0;
    for (const capability of CAPABILITIES) {
      for (const tool of TOOL_NAMES) {
        for (const point of points) {
          for (const countryCode of [undefined, 'ca', 'SG', 'de', 'us']) {
            for (const route of selectRoutes(SOURCE_REGISTRY, REGISTRY_CONTEXT, {
              capability,
              tool,
              ...point,
              countryCode,
            })) {
              returned += 1;
              const match = SOURCE_REGISTRY.products.find(entry => entry.id === route.id);
              expect(match?.approval.state).toBe('approved');
              expect(match?.capability).toBe(capability);
              expect(match?.tool).toBe(tool);
            }
          }
        }
      }
    }
    expect(returned).toBeGreaterThan(0);
  });
});
