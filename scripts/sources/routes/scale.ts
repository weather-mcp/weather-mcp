/**
 * A synthetic registry for the scale check of `npm run sources:routes`. Pure: no clock of its own,
 * no request, no log. The clock is passed in by the one caller that owns it.
 *
 * Product number n (1-based, ID `synthetic-NNNN`) has its own half-open 1 degree box, and no two
 * boxes overlap. With k = n - 1: latitude in [floor(k / 360), floor(k / 360) + 1) and longitude in
 * [k % 360 - 180, k % 360 - 179). Odd k (even n) has another capability and tool, so a query
 * returns half of the products.
 */
import { SOURCE_REGISTRY } from '../../../src/sources/products.js';
import { selectRoutes, type RoutableProduct, type RoutableRegistry, type RoutingContext } from '../../../src/sources/routing.js';

export interface SyntheticScale {
  readonly registry: RoutableRegistry;
  readonly context: RoutingContext;
}

export const SCALE_COUNT = 1000;
/** Inside the box of product 0003. */
export const SCALE_POINT = { latitude: 0.5, longitude: -177.5 } as const;
const WARM_RUNS = 100;

function realDefinition(): RoutableProduct {
  const product = SOURCE_REGISTRY.products.find(entry => entry.id === 'open-meteo-forecast');
  if (product === undefined) {
    throw new Error('the scale check needs the open-meteo-forecast definition');
  }
  return product;
}

export function syntheticScale(count: number): SyntheticScale {
  const base = realDefinition();
  const products: RoutableProduct[] = [];
  const predicates: Record<string, (latitude: number, longitude: number) => boolean> = {};
  for (let k = 0; k < count; k += 1) {
    const south = Math.floor(k / 360);
    const west = (k % 360) - 180;
    const name = `synthetic-box-${String(k + 1).padStart(4, '0')}`;
    predicates[name] = (latitude, longitude) =>
      latitude >= south && latitude < south + 1 && longitude >= west && longitude < west + 1;
    const other = k % 2 === 1;
    products.push({
      ...base,
      id: `synthetic-${String(k + 1).padStart(4, '0')}`,
      capability: other ? 'observations' : 'forecasts',
      tool: other ? 'get_current_conditions' : 'get_forecast',
      approval: { state: 'approved' },
      coverage: { area: 'global', predicate: name },
    });
  }
  return { registry: { products }, context: { predicates } };
}

export interface SelectorTiming {
  readonly coldMs: number;
  readonly warmMs: number;
}

/** First call on a fresh scale, then the median of the next 100 calls. `now` is milliseconds. */
export function measureSelector(now: () => number, count: number = SCALE_COUNT): SelectorTiming {
  const { registry, context } = syntheticScale(count);
  const query = { capability: 'forecasts', tool: 'get_forecast', ...SCALE_POINT } as const;
  const timeOne = (): number => {
    const start = now();
    selectRoutes(registry, context, query);
    return now() - start;
  };
  const coldMs = timeOne();
  const warm: number[] = [];
  for (let run = 0; run < WARM_RUNS; run += 1) {
    warm.push(timeOne());
  }
  warm.sort((a, b) => a - b);
  const middle = WARM_RUNS / 2;
  return { coldMs, warmMs: ((warm[middle - 1] ?? 0) + (warm[middle] ?? 0)) / 2 };
}
