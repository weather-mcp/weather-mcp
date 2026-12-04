/**
 * The CAP lifecycle filter shared by MeteoAlarm (`filterActiveWarnings`,
 * `src/services/meteoalarm.ts`) and the national CAP feeds
 * (`filterActiveCapWarnings`, `src/utils/capParse.ts`). Pure, zero imports:
 * it reads five alert-level fields both record types already carry, by
 * structural typing, so neither caller is imported and no cycle forms.
 *
 * Read-time only. Both services cache the **unfiltered** set and apply this
 * on every return, so a warning that expired, or was cancelled, after it was
 * cached is never served (G6).
 *
 * A `Cancel` that sits past a national feed's 200-item index cut never
 * reaches this filter. The renderer's trimmed-index disclosure covers that
 * case; this module adds no cap of its own (G8).
 *
 * `collapseCapIdentityDuplicates` and `mergeCapAreas` sit beside it: the
 * national CAP service runs them once per assembly, before this filter, so
 * one CAP message listed at two index URLs renders and counts once, with the
 * areas of every copy.
 */

/** The alert-level CAP fields the lifecycle rules read. */
export interface CapLifecycleFields {
  identifier: string;
  status?: string;
  msgType?: string;
  expires?: string;
  /** Identifiers already parsed out of the CAP `references` triples. */
  references: string[];
}

/**
 * The existing status test: an absent `status` reads as `Actual`, any other
 * value is a `Test`, `Exercise`, `System` or `Draft` message and is inert.
 */
function isActual(record: CapLifecycleFields): boolean {
  return record.status === undefined || record.status === 'Actual';
}

/**
 * The lifecycle pipeline, in this order:
 *  1. **Cancelled set.** Every `msgType === 'Cancel'` that passes the status
 *     test contributes its `references` — **whether or not the `Cancel`
 *     itself has expired.** A `Cancel` ends an alert; it is not a
 *     replacement with its own validity window, so gating it on its own
 *     `expires` would resurrect the cancelled alert until the original's
 *     expiry. A non-`Actual` `Cancel` retires nothing: a `Test` or `Exercise`
 *     cancellation that silenced a real warning would be a fabricated
 *     all-clear. A status-less `Cancel` retires, consistent with the status
 *     test treating an absent status as `Actual`.
 *  2. **Current.** Drop non-`Actual` status, drop every `Cancel` (it never
 *     renders), drop expired `expires` (unparseable or missing → keep).
 *  3. **Superseded set** from every *surviving* `msgType === 'Update'` —
 *     after expiry, so the references of an expired `Update` stay inert.
 *  4. Return current minus superseded minus cancelled.
 */
export function filterCapLifecycle<T extends CapLifecycleFields>(warnings: T[], now: Date): T[] {
  const cancelled = new Set<string>();
  for (const warning of warnings) {
    if (warning.msgType === 'Cancel' && isActual(warning)) {
      for (const identifier of warning.references) {
        cancelled.add(identifier);
      }
    }
  }

  const current = warnings.filter(warning => {
    if (!isActual(warning)) {
      return false;
    }
    if (warning.msgType === 'Cancel') {
      return false;
    }
    if (warning.expires) {
      const expires = new Date(warning.expires);
      if (!isNaN(expires.getTime()) && expires.getTime() <= now.getTime()) {
        return false;
      }
    }
    return true;
  });

  const superseded = new Set<string>();
  for (const warning of current) {
    if (warning.msgType === 'Update') {
      for (const identifier of warning.references) {
        superseded.add(identifier);
      }
    }
  }

  return current.filter(warning => !superseded.has(warning.identifier) && !cancelled.has(warning.identifier));
}

/** The CAP 1.2 message-identity fields: the triple a `references` entry names. */
export interface CapIdentityFields {
  identifier: string;
  sender?: string;
  sent?: string;
}

/**
 * A record's CAP message identity as one injective key, or `undefined` when
 * any of `sender`, `identifier` and `sent` is absent or empty: without the
 * full triple there is no identity to compare, so such a record matches no
 * other. JSON keeps the key injective; the parts are untrusted strings that
 * may hold any delimiter.
 */
export function capIdentityKey(record: CapIdentityFields): string | undefined {
  if (!record.sender || !record.identifier || !record.sent) {
    return undefined;
  }
  return JSON.stringify([record.sender, record.identifier, record.sent]);
}

/**
 * Collapse records that carry the same CAP message identity into one. CAP
 * 1.2 makes `(sender, identifier, sent)` unique per message, so two records
 * with an equal triple are one message listed twice; SMN Argentina, for one,
 * lists a warning at two RSS URLs, and the index's own identity (the URL)
 * cannot see it.
 *
 * The merged record sits at the first copy's position and is built by
 * `merge(merged so far, next copy)`, in array order. Exact string equality on
 * all three fields (`capIdentityKey`); a record missing any of them is never
 * merged. A shared identifier with a different `sender` or `sent` is a
 * different message (an `Update` chain keeps the identifier stable on some
 * feeds); retiring it is `filterCapLifecycle`'s job, not this.
 *
 * Runs before the lifecycle filter. Copies with one identity carry the same
 * `msgType`, `references` and `expires`, so merging changes no cancelled or
 * superseded set.
 */
export function collapseCapIdentityDuplicates<T extends CapIdentityFields>(
  warnings: T[],
  merge: (merged: T, duplicate: T) => T
): T[] {
  const out: T[] = [];
  const positionByKey = new Map<string, number>();
  for (const warning of warnings) {
    const key = capIdentityKey(warning);
    if (key === undefined) {
      out.push(warning);
      continue;
    }
    const position = positionByKey.get(key);
    if (position === undefined) {
      positionByKey.set(key, out.length);
      out.push(warning);
    } else {
      out[position] = merge(out[position], warning);
    }
  }
  return out;
}

/** The area fields `mergeCapAreas` unions; the national CAP record carries them all. */
export interface CapAreaFields {
  areaDesc: string[];
  polygons: Array<Array<[number, number]>>;
  polygonUnavailable?: boolean;
  geometryTrimmed?: boolean;
  ringsDropped?: number;
}

/**
 * Merge two copies of one CAP message: the first copy's record (text, order,
 * timing fields) with the union of both copies' areas. Keeping one copy's
 * area alone would turn a point covered only by the other copy into
 * "elsewhere", a false negative on safety data; the union only adds coverage
 * the publisher stated.
 *
 * `areaDesc` and rings are unioned in order with exact duplicates dropped, so
 * byte-equal copies give one ring set. An incomplete-geometry flag
 * (`polygonUnavailable`, `geometryTrimmed`) on either copy carries to the
 * merge, so a partial union is never used for exclusion (G8); `ringsDropped`
 * takes the larger count. Returns a new record and never mutates either input.
 */
export function mergeCapAreas<T extends CapAreaFields>(first: T, duplicate: T): T {
  const areaDesc = [...first.areaDesc];
  for (const desc of duplicate.areaDesc) {
    if (!areaDesc.includes(desc)) {
      areaDesc.push(desc);
    }
  }
  const polygons = [...first.polygons];
  const ringKeys = new Set(first.polygons.map(ring => JSON.stringify(ring)));
  for (const ring of duplicate.polygons) {
    const key = JSON.stringify(ring);
    if (!ringKeys.has(key)) {
      ringKeys.add(key);
      polygons.push(ring);
    }
  }
  const merged: T = { ...first, areaDesc, polygons };
  if (first.polygonUnavailable || duplicate.polygonUnavailable) {
    merged.polygonUnavailable = true;
  }
  if (first.geometryTrimmed || duplicate.geometryTrimmed) {
    merged.geometryTrimmed = true;
  }
  const ringsDropped = Math.max(first.ringsDropped ?? 0, duplicate.ringsDropped ?? 0);
  if (ringsDropped > 0) {
    merged.ringsDropped = ringsDropped;
  }
  return merged;
}
