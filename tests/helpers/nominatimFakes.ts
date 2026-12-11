/**
 * Fake `NominatimService` country lookups for the routing, summary and section tests.
 *
 * `nominatimWithMock` builds every one of them: a service whose only method, `reverseCountry`,
 * is a fresh `vi.fn`. A test file imports the one it needs under its own local name
 * (`import { nominatimAnswering as makeNominatimFake }`), so its call sites read as before.
 *
 * Fakes that fail another way, return the un-cast object, or wrap a real `NominatimService`
 * stay in their own test files on purpose.
 */

import { vi, type Mock } from 'vitest';
import { ServiceUnavailableError } from '../../src/errors/ApiError.js';
import type { NominatimService } from '../../src/services/nominatim.js';

export type ReverseCountry = (latitude: number, longitude: number) => Promise<string | null>;

/** The service, and the same `reverseCountry` mock it holds, for a test that inspects the calls. */
export function nominatimWithMock(impl: ReverseCountry): {
  service: NominatimService;
  reverseCountry: Mock<ReverseCountry>;
} {
  const reverseCountry = vi.fn(impl);
  return { service: { reverseCountry } as unknown as NominatimService, reverseCountry };
}

/** A service that answers each lookup with `impl`. */
export function nominatimFrom(impl: ReverseCountry): NominatimService {
  return nominatimWithMock(impl).service;
}

/** A service that answers every lookup with one country code, or `null` for no country. */
export function nominatimAnswering(country: string | null): NominatimService {
  return nominatimFrom(async () => country);
}

/** A service whose every lookup rejects the way the real one does during an outage. */
export function nominatimFailing(): NominatimService {
  return nominatimFrom(async () => {
    throw new ServiceUnavailableError('Nominatim', 'Nominatim is currently unavailable');
  });
}
