/**
 * Live control: every product in FIRMS_PRODUCTS is current (G72).
 *
 * **This file makes live network calls** and runs only under
 * `npm run test:live`. Both rows read `FIRMS_PRODUCTS`, so a table edit is
 * covered with no change here.
 *
 * Row 1 (keyless): HEAD each product's Global 24 h flat file, once plain and
 * once with a cache-buster, and assert `last-modified` is present and
 * `classifyLastModified` says current. If the two readings disagree about
 * whether the header exists, the buster is the variable, not the upstream, and
 * the test says so. A sibling non-product file on the same host
 * (`MODIS_C6_1_Global_24h.csv`) is read in the same row, so a host-wide outage
 * reads differently from one dead product.
 *
 * Row 2 (keyed, needs FIRMS_MAP_KEY): `getProductAvailability()` names every
 * product, and `classifyMaxDate` says each is current. The key is passed to
 * the service and never printed; no keyed URL is logged.
 *
 * Transport failures are reported skipped, with the reason as the note. The sibling, each product, and within a
 * leg the plain and the cache-busted HEAD, are separate legs: every leg that answered is asserted first, and the
 * test skips once at the end naming the legs that did not. Anything else is rethrown, and every `expect` sits
 * after its try/catch (G9).
 */

import 'dotenv/config';
import { describe, it, expect } from 'vitest';
import { skipUnverified } from '../helpers/liveSkip.js';
import { FIRMSService } from '../../src/services/firms.js';
import {
  FIRMS_PRODUCTS,
  classifyLastModified,
  classifyMaxDate,
} from '../../src/utils/firmsProducts.js';

const HOST = 'https://firms.modaps.eosdis.nasa.gov/data/active_fire';
const SIBLING_URL = `${HOST}/modis-c6.1/csv/MODIS_C6_1_Global_24h.csv`;
const SIBLING_LABEL = 'sibling MODIS_C6_1';
const HEAD_TIMEOUT_MS = 20_000;

class TransportFailure extends Error {}

function productUrl(p: { flatFileDir: string; flatFilePrefix: string }): string {
  return `${HOST}/${p.flatFileDir}/csv/${p.flatFilePrefix}_Global_24h.csv`;
}

/** HEAD one URL. Returns status and the `last-modified` header (or null). */
async function head(url: string): Promise<{ status: number; lastModified: string | null }> {
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      signal: AbortSignal.timeout(HEAD_TIMEOUT_MS),
    });
    return { status: res.status, lastModified: res.headers.get('last-modified') };
  } catch (err) {
    // fetch rejects with TypeError (connect/DNS/reset) or a Timeout/Abort DOMException.
    const name = err instanceof Error ? err.name : '';
    if (name === 'TypeError' || name === 'TimeoutError' || name === 'AbortError') {
      throw new TransportFailure(`${name} on ${new URL(url).host}`);
    }
    throw err;
  }
}

interface HeadReading {
  status: number;
  lastModified: string | null;
}

/** One answered leg. `buster` is null when the cache-busted HEAD hit a transport failure. */
interface Reading {
  label: string;
  url: string;
  plain: HeadReading;
  buster: HeadReading | null;
}

function busterUrl(url: string): string {
  return `${url}?cb=${Date.now()}${Math.floor(Math.random() * 1e6)}`;
}

describe('FIRMS product freshness — keyless flat files (live)', () => {
  it('every product and the MODIS sibling control are current', async (ctx) => {
    // Each of the sibling and every product is its own leg, and within a leg the
    // plain HEAD and the cache-busted HEAD are guarded separately. A leg that
    // answers is asserted; one that does not is named, and the test skips once at the end.
    const readings: Reading[] = [];
    const unverified: string[] = [];
    // Labels whose plain HEAD never answered (no Reading was pushed for them).
    const noPlain: string[] = [];

    async function readLeg(label: string, url: string): Promise<void> {
      let plain: HeadReading;
      try {
        plain = await head(url);
      } catch (err) {
        if (!(err instanceof TransportFailure)) throw err;
        noPlain.push(label);
        unverified.push(`FIRMS ${label}: transport failure (${err.message}); cache-busted HEAD not tried`);
        return;
      }
      let buster: HeadReading | null = null;
      try {
        buster = await head(busterUrl(url));
      } catch (err) {
        if (!(err instanceof TransportFailure)) throw err;
        unverified.push(`FIRMS ${label}: cache-busted HEAD transport failure (${err.message})`);
      }
      readings.push({ label, url, plain, buster });
    }

    await readLeg(SIBLING_LABEL, SIBLING_URL);
    for (const p of FIRMS_PRODUCTS) {
      await readLeg(p.id, productUrl(p));
    }

    expect(FIRMS_PRODUCTS.length, 'FIRMS_PRODUCTS is empty; the loop would pass vacuously').toBeGreaterThan(0);
    // Every leg either has a reading (plain answered) or is named in noPlain; a buster
    // failure keeps its reading, so it does not change this count.
    expect(
      readings.length + noPlain.length,
      'the answered and plain-unverified legs do not add up to the sibling plus every product',
    ).toBe(FIRMS_PRODUCTS.length + 1);
    const now = Date.now();
    const sibling = readings.find((r) => r.label === SIBLING_LABEL);
    const siblingState =
      sibling === undefined ? undefined : classifyLastModified(sibling.plain.lastModified ?? undefined, now).state;
    const hostNote =
      sibling === undefined
        ? 'sibling control unverified this run: no host judgement'
        : sibling.plain.lastModified === null || siblingState !== 'current'
          ? 'sibling control is NOT current: the whole host looks down or stale, not one product'
          : 'sibling control is current: any stale product below is that product alone';

    for (const r of readings) {
      expect(r.plain.status, `${r.label}: plain HEAD status`).toBe(200);
      if (r.buster !== null) {
        expect(r.buster.status, `${r.label}: cache-busted HEAD status`).toBe(200);
        expect(
          r.plain.lastModified !== null,
          `${r.label}: the plain and cache-busted readings disagree about whether last-modified exists ` +
            `(plain=${r.plain.lastModified !== null}, buster=${r.buster.lastModified !== null}); ` +
            'the buster is the variable, not the upstream',
        ).toBe(r.buster.lastModified !== null);
      }
      expect(r.plain.lastModified, `${r.label}: no last-modified header; ${hostNote}`).not.toBeNull();
      const verdict = classifyLastModified(r.plain.lastModified ?? undefined, now);
      expect(
        verdict,
        `${r.label}: last-modified ${r.plain.lastModified} is stale (${r.url}); ${hostNote}`,
      ).toEqual({ state: 'current' });
    }
    if (unverified.length > 0) skipUnverified(ctx, unverified.join('; '));
  });
});

const KEY = process.env.FIRMS_MAP_KEY;
const itKeyed = KEY ? it : it.skip;

describe('FIRMS product freshness — keyed data_availability (live)', () => {
  itKeyed(
    KEY ? 'every product max_date is current' : 'every product max_date is current (skipped: FIRMS_MAP_KEY unset)',
    async () => {
      const service = new FIRMSService({ mapKey: KEY });
      // getProductAvailability never throws by contract: it maps every transport,
      // HTTP and key failure to undefined, and the runtime check then fails open.
      // So undefined is exactly the silently dead keyed check this control exists
      // to catch. With a key set it fails; it is never a skip.
      const availability = await service.getProductAvailability();
      expect(
        availability,
        'FIRMS data_availability returned no table with FIRMS_MAP_KEY set ' +
          '(rejected key, HTTP error, transport failure or empty body); ' +
          'the runtime freshness check is failing open for every keyed product',
      ).toBeDefined();
      if (availability === undefined) {
        return;
      }

      const now = Date.now();
      for (const p of FIRMS_PRODUCTS) {
        const maxDate = availability.get(p.id);
        expect(maxDate, `${p.id} missing from data_availability`).toBeDefined();
        expect(
          classifyMaxDate(maxDate, now),
          `${p.id}: max_date ${maxDate} is stale`,
        ).toEqual({ state: 'current' });
      }
    },
  );
});
