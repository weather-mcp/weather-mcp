/**
 * Live control: the keyed and the keyless FIRMS paths agree on each satellite.
 *
 * **This file makes live network calls** and runs only under `npm run test:live`. It needs
 * `FIRMS_MAP_KEY` (from the environment or the repo `.env`) and is skipped without it. The key is
 * passed to the service and never printed; no URL is logged.
 *
 * It tests our classification, not NASA's health: during an outage of one satellite both paths
 * should leave it out and name it, and the test stays green. At two points (Brazil, Alaska) the
 * real handler is called with `source: 'firms'` twice, on a keyed service and on a fresh service
 * with `mapKey: ''` (G166). Each product's state is read from the rendered text:
 *   - on the `**Satellites:**` line → live;
 *   - named in the not-every-satellite note, or in the not-updating error, with a reason other than
 *     `request failed` → excluded;
 *   - neither → the test fails, because the text shape changed.
 * Both paths must give the same state.
 *
 * Reported unverified (a skip, with the reasons as the note) instead of failed, and only after every
 * answered leg is asserted (G9): a FIRMS transport failure, a keyed `data_availability` table that is
 * missing or lacks a product, a keyless Global-file check that answered `undefined` (each makes a
 * path fail open), and a disagreement inside the changeover window: `max_date` counts UTC days while
 * a `_24h` file has been measured holding rows up to 45 h old (G168), so a disagreement with
 * `max_date` 1 or 2 UTC days behind is unverified. At 0 days, or 3 or more, it fails.
 * A rejected key is a failure. The handler renders only the first rejection, so every product
 * rejection is recorded through call-through spies.
 */

import 'dotenv/config';
import { describe, it, expect, vi } from 'vitest';
import { handleGetWildfireInfo } from '../../src/handlers/wildfireHandler.js';
import { FIRMSService, FIRMSKeyRejectedError } from '../../src/services/firms.js';
import { FIRMS_PRODUCTS } from '../../src/utils/firmsProducts.js';
import type { NIFCService } from '../../src/services/nifc.js';
import type { LocationStore } from '../../src/services/locationStore.js';
import type { GeocodingService } from '../../src/services/geocoding.js';
import type { NominatimService } from '../../src/services/nominatim.js';
import { isFirmsTransportFailure } from '../helpers/liveServiceTransport.js';
import { skipUnverified } from '../helpers/liveSkip.js';

// Trimmed, as `isKeyAvailable()` does: a blank key would run the keyed leg on the keyless path.
const KEY = process.env.FIRMS_MAP_KEY?.trim();
const itKeyed = KEY ? it : it.skip;

const inertNifcService = {} as unknown as NIFCService;
const inertLocationStore = {} as unknown as LocationStore;
const inertGeocodingService = {} as unknown as GeocodingService;

function nominatimFake(countryCode: string): NominatimService {
  return { reverseCountry: vi.fn(async () => countryCode) } as unknown as NominatimService;
}

const POINTS = [
  { label: 'Brazil', latitude: -15.8, longitude: -47.9, country: 'br' },
  { label: 'Alaska', latitude: 64.8, longitude: -147.7, country: 'us' },
] as const;

type PathName = 'keyed' | 'keyless';
type ProductState = 'live' | 'excluded' | 'failed';

interface Leg {
  point: string;
  path: PathName;
  /** One entry per FIRMS_PRODUCTS item; undefined when the text named nothing usable (path unverified). */
  states: Map<string, ProductState | undefined>;
  /** Product ids whose state this path cannot vouch for (a fail-open signal), with the reason. */
  unvouched: Map<string, string>;
  /** Reasons that make the whole leg unverified. */
  legUnverified: string[];
  /** Keyed only: the data_availability max_date per product id. */
  maxDates: Map<string, string>;
  text: string;
}

function readStates(text: string): { states: Map<string, ProductState>; shapeProblem: string | null } {
  const states = new Map<string, ProductState>();
  const satellites = /\*\*Satellites:\*\* (.+?) \(VIIRS\)/.exec(text)?.[1]?.split(', ') ?? [];
  const noteBody = /\*Note: not every satellite is included — (.+?)\.\*/.exec(text)?.[1];
  const errorBody = /not currently updating \((.+)\)\./.exec(text)?.[1];
  const parts = [...(noteBody?.split('; ') ?? []), ...(errorBody?.split('; ') ?? [])];
  for (const product of FIRMS_PRODUCTS) {
    if (satellites.includes(product.displayName)) {
      states.set(product.id, 'live');
      continue;
    }
    const part = parts.find((p) => p.startsWith(`${product.displayName}: `));
    if (part === undefined) {
      continue;
    }
    const reason = part.slice(product.displayName.length + 2).trim();
    states.set(product.id, reason === 'request failed' ? 'failed' : 'excluded');
  }
  const unread = FIRMS_PRODUCTS.filter((p) => !states.has(p.id)).map((p) => p.displayName);
  return {
    states,
    shapeProblem: unread.length > 0 ? `no state readable for ${unread.join(', ')}` : null,
  };
}

async function runLeg(
  point: (typeof POINTS)[number],
  path: PathName,
): Promise<Leg> {
  // A fresh service per leg (G166). `mapKey: ''` pins the keyless path even with FIRMS_MAP_KEY exported.
  const service = new FIRMSService({ mapKey: path === 'keyed' ? KEY : '' });
  const rejections: unknown[] = [];
  const rejectedProducts = new Set<string>();
  const unvouched = new Map<string, string>();
  const legUnverified: string[] = [];
  const maxDates = new Map<string, string>();

  // Both detection methods take the product among their arguments.
  const productIdOf = (args: unknown[]): string => {
    const found = args.find(
      (a): a is { id: string } => typeof a === 'object' && a !== null && typeof (a as { id?: unknown }).id === 'string',
    );
    return found?.id ?? '';
  };
  const realByRegion = service.getDetectionsByRegion.bind(service);
  const spyByRegion = vi.spyOn(service, 'getDetectionsByRegion').mockImplementation(async (...args) => {
    try {
      return await realByRegion(...args);
    } catch (error) {
      rejections.push(error);
      rejectedProducts.add(productIdOf(args));
      throw error;
    }
  });
  const realByBbox = service.getDetectionsByBbox.bind(service);
  vi.spyOn(service, 'getDetectionsByBbox').mockImplementation(async (...args) => {
    try {
      return await realByBbox(...args);
    } catch (error) {
      rejections.push(error);
      rejectedProducts.add(productIdOf(args));
      throw error;
    }
  });
  const realProbe = service.hasGlobalDetections.bind(service);
  vi.spyOn(service, 'hasGlobalDetections').mockImplementation(async (product) => {
    const answer = await realProbe(product);
    if (answer === undefined) {
      unvouched.set(product.id, `${product.displayName} Global-file check answered undefined (fails open)`);
    }
    return answer;
  });
  const realAvailability = service.getProductAvailability.bind(service);
  const spyAvailability = vi.spyOn(service, 'getProductAvailability').mockImplementation(async () => {
    const table = await realAvailability();
    if (table === undefined) {
      legUnverified.push('data_availability table missing (keyed freshness fails open)');
    } else {
      for (const product of FIRMS_PRODUCTS) {
        const maxDate = table.get(product.id);
        if (maxDate === undefined) {
          unvouched.set(product.id, `${product.displayName} missing from data_availability (fails open)`);
        } else {
          maxDates.set(product.id, maxDate);
        }
      }
    }
    return table;
  });

  const result = await handleGetWildfireInfo(
    { latitude: point.latitude, longitude: point.longitude, source: 'firms' },
    inertNifcService,
    inertLocationStore,
    inertGeocodingService,
    service,
    nominatimFake(point.country),
  );
  const text = result.content[0]?.text ?? '';

  // A rejected key is a failure, not a skip; any other non-transport rejection is rethrown (G9).
  const keyRejection = rejections.find((e) => e instanceof FIRMSKeyRejectedError);
  if (keyRejection !== undefined || text.includes('FIRMS_MAP_KEY was rejected')) {
    throw new Error(`${point.label} ${path}: FIRMS_MAP_KEY was rejected`);
  }
  const regression = rejections.find((e) => !isFirmsTransportFailure(e));
  if (regression !== undefined) {
    throw regression;
  }

  // The run must have taken the path it names (a blank key or a skipped branch would pass silently).
  if (path === 'keyed') {
    expect(spyAvailability, `${point.label} keyed: the keyed freshness call was not made`).toHaveBeenCalled();
    expect(spyByRegion, `${point.label} keyed: the keyless region read ran`).not.toHaveBeenCalled();
  } else {
    expect(spyAvailability, `${point.label} keyless: the keyed freshness call ran`).not.toHaveBeenCalled();
    expect(spyByRegion, `${point.label} keyless: the region read was not made once per product`).toHaveBeenCalledTimes(
      FIRMS_PRODUCTS.length,
    );
  }

  const states = new Map<string, ProductState | undefined>();
  const { states: read, shapeProblem } = readStates(text);
  for (const product of FIRMS_PRODUCTS) {
    states.set(product.id, read.get(product.id));
  }
  if (rejections.length > 0) {
    // Every rejection is a transport failure by now. The answered products still count; the others do not.
    legUnverified.push(`FIRMS transport failure on ${rejections.length} request(s)`);
    // When the answer is the error block, nothing contributed: a product that did not reject was
    // excluded, so it still counts. Only a product whose own request failed stays unread.
    const errorBlock = /not currently updating/.test(text);
    for (const product of FIRMS_PRODUCTS) {
      if (rejectedProducts.has(product.id)) {
        states.set(product.id, undefined);
      } else if (states.get(product.id) === undefined || states.get(product.id) === 'failed') {
        states.set(product.id, errorBlock ? 'excluded' : undefined);
      }
    }
  } else {
    expect(shapeProblem, `${point.label} ${path}: the answer's text shape changed:\n${text.slice(0, 1200)}`).toBeNull();
    for (const product of FIRMS_PRODUCTS) {
      expect(states.get(product.id), `${point.label} ${path}: ${product.displayName} reads as request failed with no rejection`).not.toBe('failed');
    }
  }
  return { point: point.label, path, states, unvouched, legUnverified, maxDates, text };
}

function daysBehind(maxDate: string, nowMs: number): number {
  const todayUtc = Date.UTC(
    new Date(nowMs).getUTCFullYear(),
    new Date(nowMs).getUTCMonth(),
    new Date(nowMs).getUTCDate(),
  );
  return Math.round((todayUtc - Date.parse(`${maxDate}T00:00:00Z`)) / 86_400_000);
}

describe('FIRMS keyed and keyless paths agree on each satellite (live)', () => {
  itKeyed(
    KEY
      ? 'both paths give the same live or excluded state for every product at two points'
      : 'both paths give the same live or excluded state (skipped: FIRMS_MAP_KEY unset)',
    async (ctx) => {
      expect(FIRMS_PRODUCTS.length, 'FIRMS_PRODUCTS is empty; the loop would pass vacuously').toBeGreaterThan(0);
      const legs: Leg[] = [];
      for (const point of POINTS) {
        legs.push(await runLeg(point, 'keyed'));
        legs.push(await runLeg(point, 'keyless'));
      }

      const unverified: string[] = [];
      const disagreements: string[] = [];
      const nowMs = Date.now();
      for (const point of POINTS) {
        const keyed = legs.find((l) => l.point === point.label && l.path === 'keyed');
        const keyless = legs.find((l) => l.point === point.label && l.path === 'keyless');
        expect(keyed, `${point.label}: no keyed leg`).toBeDefined();
        expect(keyless, `${point.label}: no keyless leg`).toBeDefined();
        if (keyed === undefined || keyless === undefined) continue;
        for (const leg of [keyed, keyless]) {
          for (const reason of leg.legUnverified) unverified.push(`${leg.point} ${leg.path}: ${reason}`);
        }
        for (const product of FIRMS_PRODUCTS) {
          const a = keyed.states.get(product.id);
          const b = keyless.states.get(product.id);
          console.log(
            `FIRMS agreement ${point.label} ${product.displayName}: keyed=${a ?? 'unread'} keyless=${b ?? 'unread'}`,
          );
          const noVouch =
            keyed.legUnverified.some((r) => r.startsWith('data_availability')) ||
            keyed.unvouched.has(product.id) ||
            keyless.unvouched.has(product.id);
          if (noVouch) {
            unverified.push(
              `${point.label} ${product.displayName}: ${
                [keyed.unvouched.get(product.id), keyless.unvouched.get(product.id)].filter(Boolean).join('; ') ||
                'keyed data_availability missing'
              }`,
            );
            continue;
          }
          if (a === undefined || b === undefined) {
            unverified.push(`${point.label} ${product.displayName}: a path gave no state (transport failure)`);
            continue;
          }
          if (a === b) continue;
          const maxDate = keyed.maxDates.get(product.id);
          const behind = maxDate === undefined ? undefined : daysBehind(maxDate, nowMs);
          if (behind !== undefined && (behind === 1 || behind === 2)) {
            unverified.push(
              `${point.label} ${product.displayName}: keyed=${a} keyless=${b}, max_date ${maxDate} is ${behind} UTC day(s) behind (changeover window)`,
            );
          } else {
            disagreements.push(
              `${point.label} ${product.displayName}: keyed=${a} keyless=${b}` +
                (behind === undefined ? '' : `, max_date ${maxDate} is ${behind} UTC day(s) behind`),
            );
          }
        }
      }

      expect(disagreements, 'the keyed and keyless paths disagree about a satellite').toEqual([]);
      if (unverified.length > 0) skipUnverified(ctx, unverified.join('; '));
    },
    180_000,
  );
});
