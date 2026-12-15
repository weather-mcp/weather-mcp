import { byCodeUnit } from './indexes.js';
import type { Capability, RegistryContext, SourceProduct } from './schema.js';
import type { ToolName } from '../config/tools.js';

/**
 * Which approved products a tool would ask at a point, and why. Pure: no request, no clock, no log.
 *
 * The server does not call this module. The parity test and the routes report do.
 *
 * A predicate is a request filter, never a coverage claim (G53). Each box holds places outside its
 * country, so `outside-filter` means "no request", and nothing more.
 *
 * `needs-country` describes a supplement: request first, then confirm the country by lookup once a
 * reading exists. `get_alerts` resolves the country before it asks any feed, so it does not follow
 * this decision.
 */

export type RouteDecision =
  /** The area is `global`, and the predicate (if any) holds. */
  | 'global'
  /** The product's predicate is not true at the point: no request. */
  | 'outside-filter'
  /** A known country outside the area: no request. */
  | 'other-country'
  /** Inside the filter, country not known: request, then confirm by lookup. */
  | 'needs-country'
  /** Inside the filter, and the country is in the area. */
  | 'eligible';

export interface RouteQuery {
  readonly capability: Capability;
  readonly tool: ToolName;
  readonly latitude: number;
  readonly longitude: number;
  /** The caller's code, any case. `undefined`, `''` and a `null` that gets past the type are not known. */
  readonly countryCode?: string;
}

export interface SourceRoute {
  readonly id: string;
  readonly decision: RouteDecision;
}

/** The fields of a product that the selector reads. A real `SourceProduct` is assignable to it. */
export interface RoutableProduct {
  readonly id: string;
  readonly capability: Capability;
  readonly tool: ToolName;
  readonly approval: { readonly state: SourceProduct['approval']['state'] };
  readonly coverage: {
    readonly area: SourceProduct['coverage']['area'];
    readonly predicate: string | null;
  };
}

/** A readonly view of a registry. The real `SourceRegistry` is assignable to it. */
export interface RoutableRegistry {
  readonly products: readonly RoutableProduct[];
}

export type RoutingContext = Pick<RegistryContext, 'predicates'>;

type Predicate = (latitude: number, longitude: number) => unknown;

/** Own keys only (G117): `constructor` is on every object literal. A missing predicate is a fault in the caller. */
function predicateFor(context: RoutingContext, product: RoutableProduct, name: string): Predicate {
  const value: unknown = Object.prototype.hasOwnProperty.call(context.predicates, name)
    ? context.predicates[name]
    : undefined;
  if (typeof value !== 'function') {
    throw new Error(`product "${product.id}": predicate "${name}" is unknown`);
  }
  return value as Predicate;
}

function decide(context: RoutingContext, product: RoutableProduct, query: RouteQuery): RouteDecision {
  const { predicate, area } = product.coverage;
  // A supplied code never skips the filter (G99).
  if (predicate !== null && predicateFor(context, product, predicate)(query.latitude, query.longitude) !== true) {
    return 'outside-filter';
  }
  if (area === 'global') {
    return 'global';
  }
  // typeof, not `!== undefined`: an explicit null is not known (G261).
  const code: unknown = query.countryCode;
  if (typeof code !== 'string' || code === '') {
    return 'needs-country';
  }
  const upper = code.toUpperCase();
  return area.some(entry => entry === upper) ? 'eligible' : 'other-country';
}

export function selectRoutes(
  registry: RoutableRegistry,
  context: RoutingContext,
  query: RouteQuery
): readonly SourceRoute[] {
  return registry.products
    .filter(
      product =>
        product.approval.state === 'approved' && product.capability === query.capability && product.tool === query.tool
    )
    .sort((a, b) => byCodeUnit(a.id, b.id))
    .map(product => ({ id: product.id, decision: decide(context, product, query) }));
}
