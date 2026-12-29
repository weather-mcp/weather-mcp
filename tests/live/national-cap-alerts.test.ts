/**
 * Live integration smoke for the national CAP 1.2 alert feeds (T8,
 * NDMA SACHET / India, PAGASA / Philippines, BMKG / Indonesia, SMN-CONAGUA /
 * Mexico, IDEAM / Colombia, NCM / Saudi Arabia, MetService / New Zealand, INMET / Brazil, SMN / Argentina, TMD / Thailand, Solomon Islands
 * Meteorological Service, TCI Emergency Alerts / Turks and Caicos Islands (three language feeds: English, Haitian Creole, Spanish), Botswana Department of
 * Meteorological Services, National Meteorological Service of Belize, Météo Madagascar and
 * NiMet / Nigeria, IMN / Costa Rica, INAMHI / Ecuador, IMHPA / Panama, DMH-DINAC / Paraguay, the
 * Libyan National Meteorological Center, and the Qatar Civil Aviation Authority, the Bahrain
 * Meteorological Directorate, the Tanzania Meteorological Authority, the Cameroon National Meteorology
 * Department and the Egyptian Meteorological Authority (two language feeds each), INDOMET / the
 * Dominican Republic, and the Office National de la Météorologie / Algeria — see
 * `src/services/nationalCap.ts` and `src/utils/capParse.ts`).
 *
 * This file joins the project's live-network integration set: it makes real
 * HTTP requests to government feeds with no mocking, so it can flake
 * independently of any diff in this repo (see the "Flaky live-network tests"
 * memory) — re-run before blaming a diff if only this file goes red.
 *
 * **Why SACHET and PAGASA are index-only here.** This file runs only under
 * `npm run test:live` (the `live` project), never in `npm test`, CI or
 * publish. It still should not hammer the feeds.
 * SACHET's index alone carries close to `MAX_INDEX_ITEMS`
 * (200) entries, and its per-alert document lives behind a separate polygon
 * document (`getWarnings('in')` is therefore roughly N document fetches plus
 * N polygon fetches — ~200 requests for a full refresh). PAGASA's index is
 * smaller but its document fan-out is still unbounded here. Driving either
 * feed's full `getWarnings` path live is T9's job (a scratch driver run on
 * demand), not something every live run should pay for. This
 * file therefore calls only the cheap, unbounded-request-free `getIndex`
 * for `in` and `ph`, and reserves the (cheap, rate-limited) `getWarnings`
 * document path for BMKG and SMN-CONAGUA only, and only when the windowed index is small
 * enough that paying for it stays well inside the test timeout (see
 * `BMKG_SMOKE_MAX_ENTRIES` and `MX_SMOKE_MAX_ENTRIES` below). SMN's index is
 * windowed to 7 days by the service; its document path is gated because a busy
 * week holds about 40 documents behind a 6-way fan-out (inside the 40 s
 * refresh and the 120 s live timeout), and an uncapped run belongs to a scratch
 * driver.
 *
 * **INMET (Brazil).** Its index is windowed to 7 days by the service, so the document-path gate
 * (`CAP_SMOKE_MAX_ENTRIES.br`) is on the windowed count `getIndex` returns: 45 items measured, a busy
 * week holds about 60 documents behind the default 6-way fan-out (about 10 s by the probe's 7.0 s for
 * 45). A gate that trips skips the test with a note and leaves the uncapped run to a scratch driver.
 *
 * **SMN (Argentina).** Its index is not windowed. It carries raw `http://www3.smn.gob.ar/…` links, which
 * the feed's `upgradeHttpLinks` rewrites to https, and `forms.smn.gob.ar` links, which its
 * `linkHostAliases` fetches from `ssl.smn.gob.ar`. Every entry runs through `upgradeFeedLink` and then
 * the allowlist, as the service does; a refused entry is logged by host and counted, never failed (G33).
 *
 * **TMD (Thailand).** Its item `pubDate` runs about 7 hours earlier than the CAP `sent`, so the logged
 * age of the newest entry reads high.
 *
 * **Publishers with several language feeds.** Turks and Caicos (English, Haitian Creole `ht`, Spanish
 * `es`), Qatar, Bahrain and Egypt (English, Arabic `ar`), Tanzania (English, Swahili `sw`) and Cameroon
 * (French `fr`, English) send each language through a feed of its own. The document loop reads each
 * edition alone, from a copy of the shipped entry with that edition's index, path prefix and language, so
 * a shape fault in one fails by its own name. One more test per country reads the joined `getWarnings`; it skips when the result names an unread edition,
 * because the edition cases already read each edition's index and documents. Cameroon has a third feed, in
 * Hausa, that the server does not read, because it is empty. The last test fails when it lists a message.
 *
 * **Freshness (G72).** The Atom index's top-level stamp is generated per
 * request and proves nothing. The Mexico test reads the newest entry
 * `published` stamp instead and logs it with its age. A feed with no recent
 * dated entry logs "freshness unconfirmed" — a quiet feed and a stale source
 * look the same here — and that is not a failure.
 *
 * **Tolerant-but-not-silent** (GOTCHAS G9). Every `expect` in this file sits
 * *after* its catch block, gated on the result being defined, so a shape
 * regression can never be swallowed and logged as a network flake. `isTransportFailure` decides, for each
 * caught error, whether it is one of the service's own fixed transport
 * strings (connection refused, timeout, rate limit, 5xx) — those skip the test
 * with a note — or anything else (an XML validation error, a root/envelope
 * shape error, an allowlist rejection, or a Vitest assertion failure), which
 * is rethrown and fails the suite. A genuine shape regression in
 * `capParse.ts` or a live host/path drift in `NATIONAL_CAP_FEEDS` must never
 * be swallowed as "the network was flaky".
 *
 * **India's index body.** SACHET may answer RSS or its HTML rendering of the index; both are
 * accepted, and the log names which one answered.
 *
 * Assertions here are shape-only — array-ness, field presence/typeof,
 * polygon-ring closure — never on live *content* (alerts come and go; a
 * specific event/count/identifier is never asserted). The feed **allowlist**
 * is asserted at the one grain that is ours rather than the publisher's:
 * that `NATIONAL_CAP_FEEDS` still matches the feed at all. Which individual
 * documents a publisher chooses to serve from a host outside it is live
 * content like any other — see the comment on that assertion below.
 */

import { describe, expect, it } from 'vitest';
import { NATIONAL_CAP_FEEDS, NationalCapService } from '../../src/services/nationalCap.js';
import { isAllowedFeedUrl, upgradeFeedLink } from '../../src/utils/capParse.js';
import type { NationalCapResult } from '../../src/types/cap.js';
import { capDocumentSmokeVerdict } from '../helpers/liveCapDocumentOutcome.js';
import { skipRationed, skipUnverified } from '../helpers/liveSkip.js';

/** The twenty-eight national CAP feeds this file smoke-tests. */
const FEED_CODES = [
  'in', 'ph', 'id', 'mx', 'co', 'sa', 'nz', 'br', 'ar', 'th', 'sb', 'tc', 'bw', 'bz', 'mg', 'ng',
  'cr', 'ec', 'pa', 'py', 'ly', 'qa', 'bh', 'tz', 'cm', 'eg', 'do', 'dz'
] as const;

/** The feeds read in several language editions. */
const EDITION_CODES = ['tc', 'qa', 'bh', 'tz', 'cm', 'eg'] as const;

/** The feeds that leave `senderName` out, because the publisher puts a person or an account there. */
const OMITS_SENDER_NAME: ReadonlySet<string> = new Set(['tc', 'bh']);

/**
 * The feeds in one shared bucket, all read with `polygonSource: 'none'`. They do not share a language:
 * the channel of every index says `en`, the Spanish and Arabic ones included, so the language is read
 * from the parsed documents (see `SHARED_BUCKET_LANGUAGE`).
 */
const SHARED_BUCKET_CODES: ReadonlySet<string> = new Set([
  'sb', 'tc', 'bw', 'bz', 'mg', 'ng', 'cr', 'ec', 'pa', 'py', 'ly', 'qa', 'bh', 'tz', 'cm', 'eg', 'do'
]);

/**
 * The language prefix each shared-bucket feed's documents carry. The feeds of `EDITION_CODES` are not
 * here: each edition case below states its own language.
 */
const SHARED_BUCKET_LANGUAGE: Readonly<Record<string, string>> = {
  sb: 'en', bw: 'en', bz: 'en', mg: 'en', ng: 'en',
  cr: 'es', ec: 'es', pa: 'es', py: 'es', ly: 'ar', do: 'es'
};

/**
 * BMKG's document/polygon path (`getWarnings('id')`) is only exercised when
 * its index has this many entries or fewer. At BMKG's declared 1
 * request/second limiter (`requestsPerMinute: 60` in `NATIONAL_CAP_FEEDS`),
 * this bounds the document fan-out to roughly 6 seconds of sequential
 * requests plus one retry — comfortably inside the `live` project's timeout.
 * BMKG's index carried 2 entries on 2026-08-23 — an observation, not a
 * bound the live feed is expected to respect going forward.
 */
const BMKG_SMOKE_MAX_ENTRIES = 5;

/**
 * SMN-CONAGUA's document/polygon path (`getWarnings('mx')`) runs only when the
 * 7-day windowed index holds this many entries or fewer. Design arithmetic:
 * about 40 documents in a busy week, a 6-way fan-out, inside the 40 s refresh
 * and the `live` project's 120 s timeout.
 */
const MX_SMOKE_MAX_ENTRIES = 40;

/**
 * Per-feed gate for the document path (`getWarnings`) of the three unwindowed feeds added with
 * Colombia, Saudi Arabia and New Zealand. Their indexes list only current alerts (13, 42 and 7
 * entries on 2026-12-03). Colombia's documents reach 1.8 MB behind a fan-out of 2, so its gate is
 * low; Saudi Arabia's are small behind the default 6-way fan-out, so 42 entries must pass. The
 * service's own 40 s refresh deadline bounds every case inside the 120 s live timeout; a gate that
 * trips logs a skip and leaves the uncapped run to a scratch driver.
 */
const CAP_SMOKE_MAX_ENTRIES = {
  co: 20, sa: 60, nz: 20, br: 60, ar: 40, th: 20, sb: 40, tc: 20, bw: 20, bz: 40, mg: 40, ng: 30,
  cr: 20, ec: 60, pa: 40, py: 40, ly: 40, qa: 20, bh: 30, tz: 40, cm: 20, eg: 40, do: 60, dz: 40
} as const;
// br is windowed (7 days): its gate counts windowed entries. About 60 documents at fan-out 6,
// about 10 s by the probe's 7.0 s for 45.
// ar has no `indexMaxAgeDays`: the gate counts every indexed entry (97 on 2026-12-05).
// th has no `indexMaxAgeDays` either: 2 entries on 2026-12-11, 7 on 2026-12-02.
// sb and tc: 5 and 3 entries on 2026-12-12; their indexes keep about 10 days.
// bw, bz, mg and ng: 5, 13, 10 and 6 entries on 2026-12-16.
// cr, ec, pa, py and ly: 4, 16, 8, 7 and 10 items on 2026-12-16.
// qa, bh and tz, for each edition: 4 + 4, 5 + 6 and 1 + 10 items on 2026-12-21.
// cm and eg, for each edition: 1 + 2 and 10 + 0 items on 2026-12-25.
// do: the index always holds the 50 newest messages, so a gate below 50 would skip the case for ever.
// dz: 9 and 10 entries on 2026-12-29, and 27 at most in the archived lists.

/**
 * The host of a published link, for a log line only. Total: a link the publisher wrote that does not
 * parse must not throw out of the log and fail the suite (G33).
 */
function hostForLog(link: string): string {
  try {
    return new URL(link).host;
  } catch {
    return '<unparseable>';
  }
}

type IndexSmokeResult = Awaited<ReturnType<NationalCapService['getIndex']>>;

/**
 * True only for the service's own fixed transport-failure strings (see
 * `NationalCapService['toFeedError']` in `src/services/nationalCap.ts`):
 * connection failure, timeout, rate limit, or a 5xx "server error (status".
 * Everything else — XML validation errors, root/envelope shape errors,
 * allowlist rejections, and Vitest assertion errors — returns `false`, so
 * the caller rethrows rather than swallowing a real regression as a
 * network flake.
 */
function isTransportFailure(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const message = err.message;
  return (
    message.includes('Unable to connect') ||
    message.includes('timed out') ||
    message.includes('rate limit') ||
    message.includes('server error (status')
  );
}

describe('National CAP alerts — live index smoke (tolerant of network flake)', () => {
  for (const cc of FEED_CODES) {
    it(`${cc}: index has the expected shape`, async (ctx) => {
      if (cc === 'ar') skipRationed(ctx, 'SMN Argentina');
      const service = new NationalCapService();
      const feed = NATIONAL_CAP_FEEDS[cc];
      let result: IndexSmokeResult;
      const start = Date.now();

      try {
        result = await service.getIndex(cc);
      } catch (err) {
        if (isTransportFailure(err)) {
          skipUnverified(
            ctx,
            `National CAP (${cc}) index: transport failure (${err instanceof Error ? err.message : String(err)})`
          );
        } else {
          // Not a transport failure: a shape/allowlist/assertion problem
          // must fail the suite, never be logged as a skip.
          throw err;
        }
      }

      const elapsed = Date.now() - start;

      console.log(
        `National CAP index (${cc}): ${result.entries.length} entries, ` +
          `trimmed=${result.trimmed}, dropped=${result.dropped}, ${elapsed}ms`
      );

      expect(Array.isArray(result.entries)).toBe(true);

      if (result.entries.length === 0) {
        // Declared explicitly rather than left as a silently-vacuous loop
        // below: an empty feed passing an all-entries check must be
        // distinguishable from a broken parser that also returns [].
        console.log(`National CAP index (${cc}) is empty right now.`);
      } else {
        for (const entry of result.entries) {
          expect(typeof entry.identifier).toBe('string');
          expect(entry.identifier.length).toBeGreaterThan(0);
        }

        if (cc === 'ar') {
          const upgraded = result.entries.filter(entry => entry.documentUrl.startsWith('http://')).length;
          const aliasMap = feed.linkHostAliases ?? {};
          const aliased = result.entries.filter(entry =>
            Object.prototype.hasOwnProperty.call(aliasMap, hostForLog(entry.documentUrl))
          ).length;
          const aliasPairs = Object.entries(aliasMap)
            .map(([from, to]) => `${from} \u2192 ${to}`)
            .join(', ');
          console.log(
            `National CAP index (ar): ${upgraded}/${result.entries.length} entries carried a raw ` +
              `http:// link, ${aliased}/${result.entries.length} named an aliased host (${aliasPairs}), ` +
              'before the allowlist test.'
          );
        }

        // The allowlist is an SSRF control, not a prediction of what the
        // publisher will serve. A feed may legitimately start publishing
        // *some* documents from a host outside it — PAGASA served its four
        // newest CAP documents from a bare IP (`https://121.58.193.10/output/`)
        // on 2026-08-26 while the other 47 stayed on
        // `publicalert.pagasa.dost.gov.ph` — and the service already handles
        // that correctly: `loadDocument` refuses the URL, logs a
        // `url-not-allowed` security event, returns `undefined`, and the
        // caller counts it into `unavailableCount`, which renders as an
        // explicit "could not be loaded ... this is not an all-clear for
        // those alerts". Asserting that *every* live entry is allowlisted
        // therefore turned a correct refusal into a red release gate.
        //
        // What is still a real regression is our allowlist no longer
        // matching the feed **at all** — a host or path move in
        // `NATIONAL_CAP_FEEDS` that this file exists to catch. That is what
        // is asserted; every rejection is logged by host so a drift is
        // visible in the run rather than silent.
        const rejected = result.entries.filter(
          entry => !isAllowedFeedUrl(upgradeFeedLink(entry.documentUrl, feed), feed)
        );
        if (rejected.length > 0) {
          const hosts = [...new Set(rejected.map(entry => hostForLog(entry.documentUrl)))];
          console.warn(
            `National CAP index (${cc}): ${rejected.length}/${result.entries.length} ` +
              `document URLs are outside the feed allowlist [${hosts.join(', ')}] — ` +
              `they will be refused and disclosed as unavailable, not silently dropped.`
          );
        }
        expect(rejected.length).toBeLessThan(result.entries.length);
      }

      expect(typeof result.trimmed).toBe('boolean');

      if (cc === 'in') {
        // SACHET may answer RSS or its HTML rendering; both are accepted. A shape error from
        // the HTML reader is not a transport failure and was rethrown above (G9).
        if (result.indexFormat === 'html') {
          expect(cc).toBe('in');
          expect(result.entries.length).toBeGreaterThan(0);
          console.log(
            `National CAP index (in): HTML body, ${result.entries.length} entries, dropped=${result.dropped}`
          );
        } else {
          console.log('National CAP index (in): RSS body');
        }

        // G72 freshness: newest `published` stamp and its age. Logged, never asserted.
        let newestMs: number | undefined;
        for (const entry of result.entries) {
          const ms = entry.published === undefined ? Number.NaN : Date.parse(entry.published);
          if (Number.isFinite(ms)) {
            newestMs = newestMs === undefined ? ms : Math.max(newestMs, ms);
          }
        }
        if (newestMs === undefined) {
          console.log('National CAP index (in): freshness unconfirmed — no entry stamp parses.');
        } else {
          const ageHours = (Date.now() - newestMs) / 3_600_000;
          console.log(
            `National CAP index (in): newest entry published ${new Date(newestMs).toISOString()} ` +
              `(${ageHours.toFixed(1)} h ago)`
          );
        }
      }
    });
  }
});

describe('National CAP alerts — BMKG document path (fan-out guarded, tolerant of network flake)', () => {
  it('id: getWarnings has the expected shape, only when the index is small enough', async (ctx) => {
    const service = new NationalCapService();

    let indexResult: IndexSmokeResult;
    const indexStart = Date.now();
    try {
      indexResult = await service.getIndex('id');
    } catch (err) {
      if (isTransportFailure(err)) {
        skipUnverified(
          ctx,
          `National CAP (id) index: transport failure (${err instanceof Error ? err.message : String(err)})`
        );
      } else {
        throw err;
      }
    }
    console.log(
      `National CAP index (id, pre-check for document smoke): ` +
        `${indexResult.entries.length} entries, ${Date.now() - indexStart}ms`
    );

    if (indexResult.entries.length > BMKG_SMOKE_MAX_ENTRIES) {
      skipUnverified(
        ctx,
        `National CAP (id) document leg: index has ${indexResult.entries.length} entries, ` +
          `above the smoke cap of ${BMKG_SMOKE_MAX_ENTRIES}`
      );
    }

    let result: NationalCapResult;
    const start = Date.now();
    try {
      result = await service.getWarnings('id');
    } catch (err) {
      if (isTransportFailure(err)) {
        skipUnverified(
          ctx,
          `National CAP (id) document leg: transport failure (${err instanceof Error ? err.message : String(err)})`
        );
      } else {
        throw err;
      }
    }
    const elapsed = Date.now() - start;

    console.log(
      `National CAP BMKG warnings (id): ${result.warnings.length} warning(s), ` +
        `unavailableCount=${result.unavailableCount}, ` +
        `polygonUnavailableCount=${result.polygonUnavailableCount}, ` +
        `indexTrimmed=${result.indexTrimmed}, ${elapsed}ms`
    );

    const outcomes = result.documentOutcomes;
    console.log(`National CAP document outcomes (id): ${JSON.stringify(outcomes)}`);
    const verdict = capDocumentSmokeVerdict(outcomes, result.unavailableCount);
    const outcomeText = `loaded=${outcomes?.loaded}, unusable=${outcomes?.unusable}, refused=${outcomes?.refused}, unreachable=${outcomes?.unreachable}, unsettled=${outcomes?.unsettled}, unavailableCount=${result.unavailableCount}`;
    if (verdict === 'fail-all-unusable' || verdict === 'fail-index-dropped' || verdict === 'missing') {
      expect.fail(`National CAP (id) document smoke: ${verdict} (${outcomeText})`);
    } else if (verdict === 'transport') {
      skipUnverified(ctx, `National CAP (id) document leg: no document loaded (${outcomeText})`);
    } else if (outcomes?.loaded === 0 && indexResult.entries.length > 0) {
      // 'pass' with nothing loaded on a non-empty index verified no document.
      skipUnverified(ctx, `National CAP (id) document leg: no document loaded (${outcomeText})`);
    }

    expect(Array.isArray(result.warnings)).toBe(true);

    if (result.warnings.length === 0) {
      console.log('National CAP BMKG warnings (id) list is empty right now.');
    } else {
      for (const warning of result.warnings) {
        expect(typeof warning.identifier).toBe('string');
        expect(warning.identifier.length).toBeGreaterThan(0);
        expect(warning.countryCode).toBe('id');

        for (const ring of warning.polygons) {
          expect(ring.length).toBeGreaterThan(0);
          const first = ring[0];
          const last = ring[ring.length - 1];
          // Every published ring must already be closed — `parseCapPolygon`
          // never auto-closes one.
          expect(first[0]).toBe(last[0]);
          expect(first[1]).toBe(last[1]);
          for (const [lat, lon] of ring) {
            expect(Number.isFinite(lat)).toBe(true);
            expect(Number.isFinite(lon)).toBe(true);
          }
        }
      }
    }

    expect(typeof result.unavailableCount).toBe('number');
    expect(Number.isInteger(result.unavailableCount)).toBe(true);
    expect(result.unavailableCount).toBeGreaterThanOrEqual(0);

    expect(typeof result.polygonUnavailableCount).toBe('number');
    expect(Number.isInteger(result.polygonUnavailableCount)).toBe(true);
    expect(result.polygonUnavailableCount).toBeGreaterThanOrEqual(0);

    expect(typeof result.indexTrimmed).toBe('boolean');
  });
});

describe('National CAP alerts — SMN-CONAGUA freshness and document path (fan-out guarded, tolerant of network flake)', () => {
  it('mx: logs the newest entry stamp (G72) and getWarnings has the expected shape, only when the windowed index is small enough', async (ctx) => {
    const service = new NationalCapService();

    let indexResult: IndexSmokeResult;
    const indexStart = Date.now();
    try {
      indexResult = await service.getIndex('mx');
    } catch (err) {
      if (isTransportFailure(err)) {
        skipUnverified(
          ctx,
          `National CAP (mx) index: transport failure (${err instanceof Error ? err.message : String(err)})`
        );
      } else {
        throw err;
      }
    }
    console.log(
      `National CAP index (mx, pre-check for document smoke): ` +
        `${indexResult.entries.length} windowed entries, ${Date.now() - indexStart}ms`
    );

    // G72 freshness: the newest entry `published` that parses to a finite
    // stamp. Logged, never asserted — a quiet feed and a frozen one both have
    // no recent dated entry, and the top-level Atom stamp is not a signal.
    let newestMs: number | undefined;
    let unknownStamps = 0;
    for (const entry of indexResult.entries) {
      const ms = entry.published === undefined ? Number.NaN : Date.parse(entry.published);
      if (Number.isFinite(ms)) {
        newestMs = newestMs === undefined ? ms : Math.max(newestMs, ms);
      } else {
        unknownStamps += 1;
      }
    }
    if (newestMs === undefined) {
      console.log(
        `National CAP index (mx): freshness unconfirmed — quiet feed or stale source ` +
          `(${indexResult.entries.length} windowed entries, ${unknownStamps} with an unknown stamp).`
      );
    } else {
      const ageHours = (Date.now() - newestMs) / 3_600_000;
      console.log(
        `National CAP index (mx): newest entry published ${new Date(newestMs).toISOString()} ` +
          `(${ageHours.toFixed(1)} h ago), ${unknownStamps} unknown stamp(s) of ` +
          `${indexResult.entries.length} windowed entries.`
      );
    }

    if (indexResult.entries.length > MX_SMOKE_MAX_ENTRIES) {
      skipUnverified(
        ctx,
        `National CAP (mx) document leg: index has ${indexResult.entries.length} windowed entries, ` +
          `above the smoke cap of ${MX_SMOKE_MAX_ENTRIES}`
      );
    }

    let result: NationalCapResult;
    const start = Date.now();
    try {
      result = await service.getWarnings('mx');
    } catch (err) {
      if (isTransportFailure(err)) {
        skipUnverified(
          ctx,
          `National CAP (mx) document leg: transport failure (${err instanceof Error ? err.message : String(err)})`
        );
      } else {
        throw err;
      }
    }
    const elapsed = Date.now() - start;

    let ringCount = 0;
    for (const warning of result.warnings) {
      ringCount += warning.polygons.length;
    }
    console.log(
      `National CAP SMN warnings (mx): ${result.warnings.length} warning(s), ` +
        `unavailableCount=${result.unavailableCount}, ` +
        `polygonUnavailableCount=${result.polygonUnavailableCount}, ` +
        `rings=${ringCount}, indexTrimmed=${result.indexTrimmed}, ${elapsed}ms`
    );

    const outcomes = result.documentOutcomes;
    console.log(`National CAP document outcomes (mx): ${JSON.stringify(outcomes)}`);
    const verdict = capDocumentSmokeVerdict(outcomes, result.unavailableCount);
    const outcomeText = `loaded=${outcomes?.loaded}, unusable=${outcomes?.unusable}, refused=${outcomes?.refused}, unreachable=${outcomes?.unreachable}, unsettled=${outcomes?.unsettled}, unavailableCount=${result.unavailableCount}`;
    if (verdict === 'fail-all-unusable' || verdict === 'fail-index-dropped' || verdict === 'missing') {
      expect.fail(`National CAP (mx) document smoke: ${verdict} (${outcomeText})`);
    } else if (verdict === 'transport') {
      skipUnverified(ctx, `National CAP (mx) document leg: no document loaded (${outcomeText})`);
    } else if (outcomes?.loaded === 0 && indexResult.entries.length > 0) {
      // 'pass' with nothing loaded on a non-empty index verified no document.
      skipUnverified(ctx, `National CAP (mx) document leg: no document loaded (${outcomeText})`);
    }

    expect(Array.isArray(result.warnings)).toBe(true);

    if (result.warnings.length === 0) {
      console.log('National CAP SMN warnings (mx) list is empty right now.');
    } else {
      for (const warning of result.warnings) {
        expect(typeof warning.identifier).toBe('string');
        expect(warning.identifier.length).toBeGreaterThan(0);
        expect(warning.countryCode).toBe('mx');
        expect(typeof warning.language).toBe('string');
        expect((warning.language ?? '').toLowerCase().startsWith('es')).toBe(true);

        for (const ring of warning.polygons) {
          expect(ring.length).toBeGreaterThan(0);
          const first = ring[0];
          const last = ring[ring.length - 1];
          expect(first[0]).toBe(last[0]);
          expect(first[1]).toBe(last[1]);
          for (const [lat, lon] of ring) {
            expect(Number.isFinite(lat)).toBe(true);
            expect(Number.isFinite(lon)).toBe(true);
          }
        }
      }
    }

    expect(typeof result.unavailableCount).toBe('number');
    expect(Number.isInteger(result.unavailableCount)).toBe(true);
    expect(result.unavailableCount).toBeGreaterThanOrEqual(0);

    expect(typeof result.polygonUnavailableCount).toBe('number');
    expect(Number.isInteger(result.polygonUnavailableCount)).toBe(true);
    expect(result.polygonUnavailableCount).toBeGreaterThanOrEqual(0);

    expect(typeof result.indexTrimmed).toBe('boolean');
  });
});

/**
 * One case of the document path below. `cc` is the key the service is asked for and the country code a
 * record must carry. `label` names the test. `service` is built per test. `language` is the language
 * prefix of this case's documents; it is set for the editions of `EDITION_CODES` only, and the
 * other feeds look theirs up in `SHARED_BUCKET_LANGUAGE`.
 */
interface DocumentCase {
  label: string;
  cc: keyof typeof CAP_SMOKE_MAX_ENTRIES;
  service: () => NationalCapService;
  language?: string;
}

/**
 * One case for each language edition of a feed that has several (one index each): a copy of the shipped
 * entry with that edition's index, path prefix and language, and without `languageFeeds`, so the service
 * reads that one edition and a shape fault in it fails here by name. The joined read has its own test
 * further down.
 */
function editionCases(cc: (typeof EDITION_CODES)[number]): DocumentCase[] {
  const feed = NATIONAL_CAP_FEEDS[cc];
  const editions = [
    {
      label: cc as string,
      language: feed.preferLanguage,
      indexUrl: feed.indexUrl,
      allowedPathPrefixes: feed.allowedPathPrefixes
    },
    ...(feed.languageFeeds ?? []).map(edition => ({
      label: `${cc}/${edition.language}`,
      language: edition.language,
      indexUrl: edition.indexUrl,
      allowedPathPrefixes: edition.allowedPathPrefixes
    }))
  ];
  return editions.map(edition => ({
    label: edition.label,
    cc,
    language: edition.language,
    service: () =>
      new NationalCapService({
        feeds: {
          ...NATIONAL_CAP_FEEDS,
          [cc]: {
            ...feed,
            indexUrl: edition.indexUrl,
            allowedPathPrefixes: edition.allowedPathPrefixes,
            preferLanguage: edition.language,
            languageFeeds: undefined,
            languageName: undefined
          }
        }
      })
  }));
}

const DOCUMENT_CASES: DocumentCase[] = [
  ...(['co', 'sa', 'nz', 'br', 'ar', 'th', 'sb'] as const).map(cc => ({
    label: cc,
    cc,
    service: () => new NationalCapService()
  })),
  ...editionCases('tc'),
  ...(['bw', 'bz', 'mg', 'ng', 'cr', 'ec', 'pa', 'py', 'ly'] as const).map(cc => ({
    label: cc,
    cc,
    service: () => new NationalCapService()
  })),
  ...editionCases('qa'),
  ...editionCases('bh'),
  ...editionCases('tz'),
  ...editionCases('cm'),
  ...editionCases('eg'),
  { label: 'do', cc: 'do', service: () => new NationalCapService() },
  { label: 'dz', cc: 'dz', service: () => new NationalCapService() }
];

describe('National CAP alerts — IDEAM, NCM, MetService, INMET, SMN Argentina, TMD, Solomon Islands, Turks and Caicos (three editions), Botswana, Belize, Madagascar, Nigeria, Costa Rica, Ecuador, Panama, Paraguay, Libya, Qatar, Bahrain, Tanzania, Cameroon and Egypt (two editions each), the Dominican Republic and Algeria freshness and document path (fan-out guarded, tolerant of network flake)', () => {
  for (const { label, cc, service: makeService, language } of DOCUMENT_CASES) {
    const gate = CAP_SMOKE_MAX_ENTRIES[cc];
    it(`${label}: logs the newest entry stamp (G72) and getWarnings has the expected shape, only when the index is small enough`, async (ctx) => {
      if (cc === 'ar') skipRationed(ctx, 'SMN Argentina');
      const service = makeService();

      let indexResult: IndexSmokeResult;
      const indexStart = Date.now();
      try {
        indexResult = await service.getIndex(cc);
      } catch (err) {
        if (isTransportFailure(err)) {
          skipUnverified(
            ctx,
            `National CAP (${label}) index: transport failure (${err instanceof Error ? err.message : String(err)})`
          );
        } else {
          throw err;
        }
      }
      console.log(
        `National CAP index (${label}, pre-check for document smoke): ` +
          `${indexResult.entries.length} entries, ` +
          `dropped=${indexResult.dropped}, ${Date.now() - indexStart}ms`
      );

      // G72 freshness: the newest entry stamp that parses to a finite value, its age and the
      // count of unknown stamps. Logged, never asserted (R8): a quiet feed and a frozen one look
      // the same, and an index with no parseable date proves nothing either way.
      let newestMs: number | undefined;
      let unknownStamps = 0;
      for (const entry of indexResult.entries) {
        const ms = entry.published === undefined ? Number.NaN : Date.parse(entry.published);
        if (Number.isFinite(ms)) {
          newestMs = newestMs === undefined ? ms : Math.max(newestMs, ms);
        } else {
          unknownStamps += 1;
        }
      }
      if (indexResult.entries.length === 0) {
        console.log(
          `National CAP index (${label}): freshness unconfirmed — no usable entries ` +
            `(dropped=${indexResult.dropped}); quiet feed or stale source.`
        );
      } else if (newestMs === undefined) {
        console.log(
          `National CAP index (${label}): freshness unconfirmed — no entry stamp parses ` +
            `(${indexResult.entries.length} entries, ${unknownStamps} unknown, dropped=${indexResult.dropped}).`
        );
      } else {
        const ageHours = (Date.now() - newestMs) / 3_600_000;
        // D11: an onset stamp ahead of the clock counts as fresh; never log a negative "h ago".
        const ageText =
          ageHours < 0
            ? `ahead of the clock by ${(-ageHours).toFixed(1)} h (an onset stamp; counts as fresh, D11)`
            : `${ageHours.toFixed(1)} h ago`;
        console.log(
          `National CAP index (${label}): newest parseable entry stamp ${new Date(newestMs).toISOString()} ` +
            `(${ageText}), ${unknownStamps} unknown stamp(s) of ` +
            `${indexResult.entries.length} entries, dropped=${indexResult.dropped}.`
        );
        if (cc === 'br') {
          // R3: logged, never asserted. The windowed index is non-empty, so the newest stamp is
          // within 7 days or ahead of the clock; that is not proof the feed is live.
          console.log(
            'National CAP index (br): non-empty windowed index, newest stamp within 7 days or ahead ' +
              'of the clock (D11); freshness is not asserted.'
          );
        }
      }

      if (indexResult.entries.length > gate) {
        skipUnverified(
          ctx,
          `National CAP (${label}) document leg: index has ${indexResult.entries.length} entries, ` +
            `above the smoke cap of ${gate}`
        );
      }

      let result: NationalCapResult;
      const start = Date.now();
      try {
        result = await service.getWarnings(cc);
      } catch (err) {
        if (isTransportFailure(err)) {
          skipUnverified(
            ctx,
            `National CAP (${label}) document leg: transport failure (${err instanceof Error ? err.message : String(err)})`
          );
        } else {
          throw err;
        }
      }
      const elapsed = Date.now() - start;

      let ringCount = 0;
      for (const warning of result.warnings) {
        ringCount += warning.polygons.length;
      }
      console.log(
        `National CAP warnings (${label}): getWarnings ran, ${result.warnings.length} warning(s), ` +
          `unavailableCount=${result.unavailableCount}, ` +
          `polygonUnavailableCount=${result.polygonUnavailableCount}, ` +
          `rings=${ringCount}, indexTrimmed=${result.indexTrimmed}, ${elapsed}ms`
      );

      const outcomes = result.documentOutcomes;
      console.log(`National CAP document outcomes (${label}): ${JSON.stringify(outcomes)}`);
      const verdict = capDocumentSmokeVerdict(outcomes, result.unavailableCount);
      const outcomeText = `loaded=${outcomes?.loaded}, unusable=${outcomes?.unusable}, refused=${outcomes?.refused}, unreachable=${outcomes?.unreachable}, unsettled=${outcomes?.unsettled}, unavailableCount=${result.unavailableCount}`;
      if (verdict === 'fail-all-unusable' || verdict === 'fail-index-dropped' || verdict === 'missing') {
        expect.fail(`National CAP (${label}) document smoke: ${verdict} (${outcomeText})`);
      } else if (verdict === 'transport') {
        skipUnverified(ctx, `National CAP (${label}) document leg: no document loaded (${outcomeText})`);
      } else if (outcomes?.loaded === 0 && indexResult.entries.length > 0) {
        // 'pass' with nothing loaded on a non-empty index verified no document.
        skipUnverified(ctx, `National CAP (${label}) document leg: no document loaded (${outcomeText})`);
      }

      expect(Array.isArray(result.warnings)).toBe(true);

      if (result.warnings.length === 0) {
        console.log(`National CAP warnings (${label}) list is empty right now.`);
      } else {
        for (const warning of result.warnings) {
          expect(typeof warning.identifier).toBe('string');
          expect(warning.identifier.length).toBeGreaterThan(0);
          expect(warning.countryCode).toBe(cc);
          if (cc === 'co' || cc === 'th' || cc === 'dz') {
            if (warning.language !== undefined) {
              expect(warning.language.toLowerCase().startsWith('en')).toBe(true);
            }
          }
          if (SHARED_BUCKET_CODES.has(cc) && warning.language !== undefined) {
            // Read from the document: every index channel says `en`, the Spanish and Arabic ones too.
            // An edition case states its own language, so a document in another edition's
            // language fails here.
            const expected = language ?? SHARED_BUCKET_LANGUAGE[cc];
            expect(expected, `${label}: no expected language`).toBeDefined();
            expect(warning.language.toLowerCase().startsWith(expected)).toBe(true);
          }
          if (language !== undefined) {
            // One edition is read on its own here, so the join's edition name must not appear.
            expect(warning.editionLanguage, `${label}: editionLanguage is set by the join only`).toBeUndefined();
          }
          if (cc === 'br' && warning.language !== undefined) {
            expect(warning.language.toLowerCase().startsWith('pt')).toBe(true);
          }
          if (cc === 'ar' && warning.language !== undefined) {
            expect(warning.language.toLowerCase().startsWith('es')).toBe(true);
          }

          if (SHARED_BUCKET_CODES.has(cc)) {
            // Our settings, not the publisher's content (G33): these feeds read no geometry, so a
            // warning carries no ring and is never marked as a failed polygon load.
            expect(warning.polygons.length).toBe(0);
            expect(warning.polygonUnavailable).toBeUndefined();
          }
          if (OMITS_SENDER_NAME.has(cc)) {
            // The comparison is a boolean so a failure never prints the value.
            expect(warning.senderName === undefined, `${label} must omit senderName`).toBe(true);
          }

          for (const ring of warning.polygons) {
            expect(ring.length).toBeGreaterThan(0);
            const first = ring[0];
            const last = ring[ring.length - 1];
            expect(first[0]).toBe(last[0]);
            expect(first[1]).toBe(last[1]);
            for (const [lat, lon] of ring) {
              expect(Number.isFinite(lat)).toBe(true);
              expect(Number.isFinite(lon)).toBe(true);
            }
          }
        }
      }

      if (SHARED_BUCKET_CODES.has(cc)) {
        expect(result.polygonUnavailableCount).toBe(0);
      }

      expect(typeof result.unavailableCount).toBe('number');
      expect(Number.isInteger(result.unavailableCount)).toBe(true);
      expect(result.unavailableCount).toBeGreaterThanOrEqual(0);

      expect(typeof result.polygonUnavailableCount).toBe('number');
      expect(Number.isInteger(result.polygonUnavailableCount)).toBe(true);
      expect(result.polygonUnavailableCount).toBeGreaterThanOrEqual(0);

      expect(typeof result.indexTrimmed).toBe('boolean');
    });
  }
});

describe('National CAP alerts — the language editions joined (tolerant of network flake)', () => {
  it.for(EDITION_CODES)('%s: getWarnings joins the editions and each warning names its own', async (cc, ctx) => {
    const service = new NationalCapService();

    let result: NationalCapResult;
    const start = Date.now();
    try {
      result = await service.getWarnings(cc);
    } catch (err) {
      if (isTransportFailure(err)) {
        skipUnverified(
          ctx,
          `National CAP (${cc}) joined read: transport failure (${err instanceof Error ? err.message : String(err)})`
        );
      } else {
        throw err;
      }
    }

    console.log(
      `National CAP warnings (${cc}, joined): ${result.warnings.length} warning(s), ` +
        `unreadLanguages=${JSON.stringify(result.unreadLanguages ?? [])}, ` +
        `unavailableCount=${result.unavailableCount}, indexTrimmed=${result.indexTrimmed}, ` +
        `${Date.now() - start}ms`
    );

    if (result.unreadLanguages !== undefined) {
      // The edition cases above read each index and its documents, and fail on a shape fault.
      // An edition unread here is a read failure the service named, so this run did not verify the join.
      skipUnverified(
        ctx,
        `National CAP (${cc}) joined read: edition(s) not read (${result.unreadLanguages.join(', ')})`
      );
    }

    const feed = NATIONAL_CAP_FEEDS[cc];
    const editionLanguages: Readonly<Record<string, string | undefined>> = Object.fromEntries([
      [feed.preferLanguage, feed.languageName],
      ...(feed.languageFeeds ?? []).map(edition => [edition.language, edition.languageName])
    ]);
    for (const warning of result.warnings) {
      expect(warning.countryCode).toBe(cc);
      expect(warning.editionLanguage, `${cc}: editionLanguage is not set`).toBeDefined();
      if (OMITS_SENDER_NAME.has(cc)) {
        // The comparison is a boolean so a failure never prints the value.
        expect(warning.senderName === undefined, `${cc} must omit senderName`).toBe(true);
      }
      if (warning.language !== undefined) {
        const code = warning.language.toLowerCase().slice(0, 2);
        expect(editionLanguages[code], `${cc}: unknown document language "${code}"`).toBeDefined();
        expect(warning.editionLanguage).toBe(editionLanguages[code]);
      }
    }
    if (result.warnings.length === 0) {
      console.log(`National CAP warnings (${cc}, joined) list is empty right now.`);
    }
  });
});

describe('National CAP alerts — the Cameroonian feed that is not read (tolerant of network flake)', () => {
  it('the Hausa feed lists no message', async (ctx) => {
    const service = new NationalCapService({
      feeds: {
        cm: {
          ...NATIONAL_CAP_FEEDS.cm,
          indexUrl: 'https://cap-sources.s3.amazonaws.com/cm-meteo-ha/rss.xml',
          allowedPathPrefixes: ['/cm-meteo-ha/'],
          languageFeeds: undefined,
          languageName: undefined
        }
      }
    });
    let result: IndexSmokeResult;
    try {
      result = await service.getIndex('cm');
    } catch (err) {
      if (isTransportFailure(err)) {
        skipUnverified(
          ctx,
          `National CAP (cm, Hausa) index: transport failure (${err instanceof Error ? err.message : String(err)})`
        );
      } else {
        throw err;
      }
    }
    console.log(`National CAP index (cm, Hausa): ${result.entries.length} entries, dropped=${result.dropped}`);
    // Content on purpose, the one exception to G33: the server leaves this feed out because it is empty.
    expect(
      result.entries.length + result.dropped,
      'the unread Hausa feed of Cameroon is in use again: a warning sent only there is missing from the answer'
    ).toBe(0);
  });
});
