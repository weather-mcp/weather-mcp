/**
 * The CAP lifecycle filter shared by MeteoAlarm (`filterActiveWarnings`,
 * `src/services/meteoalarm.ts`) and the national CAP feeds
 * (`filterActiveCapWarnings`, `src/utils/capParse.ts`). Pure, zero imports:
 * it reads the alert-level fields both record types carry, by structural
 * typing, so neither caller is imported and no cycle forms.
 *
 * A CAP `references` entry names a **message** — `sender,identifier,sent` —
 * not an identifier. Two issuers may use one identifier, and some feeds keep
 * one identifier along an update chain, so a `Cancel` or `Update` retires
 * only the message its reference names: an exact triple match, else, for a
 * bare or partial reference (or a target with no triple to compare), the one
 * message that carries the identifier. An ambiguous or unmatched reference
 * retires nothing; the failure is an extra alert on screen, never a
 * fabricated all-clear. `parseCapReferences` is the shared parser.
 *
 * Read-time only. Both services cache the **unfiltered** set and apply this
 * on every return, so a warning that expired, or was cancelled, after it was
 * cached is never served (G6).
 *
 * A `Cancel` that sits past a national feed's 200-item index cut never
 * reaches this filter. The renderer's trimmed-index disclosure covers that
 * case; this module adds no cap of its own (G8).
 *
 * `collapseAgreeingCapCopies` sits beside it: the services run it before this
 * filter, once per assembly (national CAP, with `mergeCapAreas`) or per fetch
 * (MeteoAlarm, with `mergeMeteoAlarmAreas`), so one CAP message listed twice
 * renders and counts once, with the areas of every copy. Only copies that
 * agree on every lifecycle field merge; a group that disagrees passes through
 * and this filter judges each copy on its own.
 */

/**
 * One parsed CAP `references` entry. `identifier` is always present and
 * non-empty; `sender` and `sent` are present only when the entry carried them
 * non-empty (an empty part is absent, never `''`).
 */
export interface CapReference {
  identifier: string;
  sender?: string;
  sent?: string;
}

/**
 * Parse a CAP `references` value — whitespace-separated `sender,identifier,sent`
 * entries — into message references. Same tokenisation as both
 * `parseReferences` copies (`src/utils/capParse.ts`, `src/services/meteoalarm.ts`),
 * so `parseCapReferences(x).map(r => r.identifier)` equals `parseReferences(x)`:
 *  - one part → a bare identifier;
 *  - two parts → `sender,identifier` (partial; no `sent`);
 *  - three parts → the full triple;
 *  - more than three → `sender,identifier` only (malformed; with no `sent` it
 *    can only take the unique-identifier fallback).
 * An empty part is absent; an entry with no identifier is skipped.
 */
export function parseCapReferences(references: string | undefined): CapReference[] {
  if (!references) {
    return [];
  }
  const out: CapReference[] = [];
  for (const entry of references.trim().split(/\s+/)) {
    if (!entry) {
      continue;
    }
    const parts = entry.split(',');
    const identifier = parts.length >= 2 ? parts[1] : parts[0];
    if (!identifier) {
      continue;
    }
    const reference: CapReference = { identifier };
    if (parts.length >= 2 && parts[0]) {
      reference.sender = parts[0];
    }
    if (parts.length === 3 && parts[2]) {
      reference.sent = parts[2];
    }
    out.push(reference);
  }
  return out;
}

/** The alert-level CAP fields the lifecycle rules read. */
export interface CapLifecycleFields {
  identifier: string;
  status?: string;
  msgType?: string;
  expires?: string;
  /** Identifiers already parsed out of the CAP `references` triples. */
  references: string[];
  /** CAP message identity, compared with `capIdentityKey` when all three parts are strings. */
  sender?: string;
  sent?: string;
  /**
   * The parsed `references` (`parseCapReferences`). When present the filter
   * reads these; when absent it reads `references` as bare identifiers.
   */
  referenceIdentities?: CapReference[];
}

/**
 * The existing status test: an absent `status` reads as `Actual`, any other
 * value is a `Test`, `Exercise`, `System` or `Draft` message and is inert.
 */
function isActual(record: CapLifecycleFields): boolean {
  return record.status === undefined || record.status === 'Actual';
}

/**
 * A record's or reference's full message key, or `undefined` unless
 * `sender`, `identifier` and `sent` are all non-empty **strings**. The
 * `typeof` test keeps a non-string `sender` or `sent` from an unvalidated
 * JSON feed from ever being comparable.
 */
function fullIdentityKey(fields: { identifier: unknown; sender?: unknown; sent?: unknown }): string | undefined {
  if (typeof fields.sender !== 'string' || typeof fields.identifier !== 'string' || typeof fields.sent !== 'string') {
    return undefined;
  }
  return capIdentityKey({ sender: fields.sender, identifier: fields.identifier, sent: fields.sent });
}

/** A record's references: `referenceIdentities` when present, else `references` as bare identifiers. */
function referencesOf(record: CapLifecycleFields): CapReference[] {
  if (record.referenceIdentities !== undefined) {
    return record.referenceIdentities;
  }
  return record.references.map(identifier => ({ identifier }));
}

/**
 * The records reference `reference`, held by `holder`, retires, drawn from
 * `pool` (the whole input array).
 *
 * Message grain: a reference naming the holder's own full key is inert, and
 * no record sharing the holder's full key (or the holder itself, by object
 * identity) is a target, so a self-reference retires nothing and two copies
 * of one message never retire each other. A `Cancel` is never a target.
 *
 *  1. The reference is a full triple and some same-identifier target has a
 *     full identity: retire the targets whose key equals the reference's.
 *     None equal → nothing (the triple names a message not in the set).
 *  2. Otherwise the candidates are the same-identifier targets, counted as
 *     distinct messages (records sharing a full key count once; a record
 *     without one counts alone). Exactly one message → retire all its
 *     records. Zero or several → nothing.
 */
function retiredBy<T extends CapLifecycleFields>(holder: T, reference: CapReference, pool: T[]): T[] {
  const holderKey = fullIdentityKey(holder);
  const referenceKey = fullIdentityKey(reference);
  if (referenceKey !== undefined && referenceKey === holderKey) {
    return [];
  }
  const targets = pool.filter(
    record =>
      record !== holder &&
      record.msgType !== 'Cancel' &&
      record.identifier === reference.identifier &&
      (holderKey === undefined || fullIdentityKey(record) !== holderKey)
  );

  if (referenceKey !== undefined && targets.some(record => fullIdentityKey(record) !== undefined)) {
    return targets.filter(record => fullIdentityKey(record) === referenceKey);
  }

  const messages = new Map<string, T[]>();
  let unkeyed = 0;
  for (const record of targets) {
    const key = fullIdentityKey(record);
    if (key === undefined) {
      unkeyed++;
      continue;
    }
    const copies = messages.get(key);
    if (copies === undefined) {
      messages.set(key, [record]);
    } else {
      copies.push(record);
    }
  }
  if (messages.size + unkeyed !== 1) {
    return [];
  }
  return targets;
}

/**
 * The lifecycle pipeline, in this order:
 *  1. **Cancelled set.** Every `msgType === 'Cancel'` that passes the status
 *     test contributes the records its references name (`retiredBy`) —
 *     **whether or not the `Cancel` itself has expired.** A `Cancel` ends an
 *     alert; it is not a replacement with its own validity window, so gating
 *     it on its own `expires` would resurrect the cancelled alert until the
 *     original's expiry. A non-`Actual` `Cancel` retires nothing: a `Test` or
 *     `Exercise` cancellation that silenced a real warning would be a
 *     fabricated all-clear. A status-less `Cancel` retires, consistent with
 *     the status test treating an absent status as `Actual`.
 *  2. **Current.** Drop non-`Actual` status, drop every `Cancel` (it never
 *     renders), drop expired `expires` (unparseable or missing → keep).
 *  3. **Superseded set** from every *surviving* `msgType === 'Update'` —
 *     after expiry, so the references of an expired `Update` stay inert.
 *  4. Return current minus superseded minus cancelled.
 *
 * A reference names a message, not an identifier, and the sets hold
 * records. Targets are drawn from the whole input array, so an expired or
 * non-`Actual` record sharing an identifier makes a bare reference ambiguous;
 * an ambiguous reference retires nothing (over-warning, never a false
 * all-clear).
 */
export function filterCapLifecycle<T extends CapLifecycleFields>(warnings: T[], now: Date): T[] {
  const cancelled = new Set<T>();
  for (const warning of warnings) {
    if (warning.msgType === 'Cancel' && isActual(warning)) {
      for (const reference of referencesOf(warning)) {
        for (const record of retiredBy(warning, reference, warnings)) {
          cancelled.add(record);
        }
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

  const superseded = new Set<T>();
  for (const warning of current) {
    if (warning.msgType === 'Update') {
      for (const reference of referencesOf(warning)) {
        for (const record of retiredBy(warning, reference, warnings)) {
          superseded.add(record);
        }
      }
    }
  }

  return current.filter(warning => !superseded.has(warning) && !cancelled.has(warning));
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
 * feeds); retiring it is `filterCapLifecycle`'s job, not this, and that
 * filter matches a reference to the message it names by the same key.
 *
 * It merges every copy of an identity **unconditionally**: equal identity
 * does not prove equal lifecycle. Production code calls
 * `collapseAgreeingCapCopies` instead, which merges a group only when every
 * copy carries one `capLifecycleSignature`. A first-wins merge of copies that
 * disagree carries one copy's lifecycle fields, so an expired first copy hides
 * a live second one, which is a fabricated all-clear (G239).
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

/**
 * The fields `capLifecycleSignature` compares: the lifecycle fields plus
 * `onset` and `responseType`. Every added field is optional, so a MeteoAlarm
 * record and a national CAP record both fit by structure. Both carry
 * `responseType` when their feed sends one; a record without it fits too.
 * MeteoAlarm compares its warning disposition in place of the raw array
 * (`meteoAlarmCopySignature`, `src/services/meteoalarm.ts`).
 */
export interface CapCopyFields extends CapLifecycleFields {
  onset?: string;
  responseType?: string[];
}

/**
 * The one list of fields that decide whether a copy is active, retired, or
 * retires another. Every field a lifecycle filter reads must be here:
 * `filterCapLifecycle` reads `expires`, `msgType`, `status`, `references` and
 * `referenceIdentities`; national CAP's `filterActiveCapWarnings` also drops
 * a record whose `responseType` includes `AllClear`. `onset` is kept from
 * MeteoAlarm's original list. Arrays compare in order: the same entries in a
 * different order count as a disagreement, which is the conservative
 * direction (the copies stay apart) and needs no normalising.
 *
 * This is the default signature of `collapseAgreeingCapCopies` and
 * `agreeingCapIdentityKeys`, and the one national CAP uses: its active filter
 * reads the raw `responseType`, so the signature compares the raw array.
 */
export function capLifecycleSignature(record: CapCopyFields): string {
  return JSON.stringify([...capLifecycleBaseFields(record), record.responseType]);
}

/**
 * The six fields every CAP copy signature compares, in order: `expires`,
 * `msgType`, `status`, `references`, `referenceIdentities`, `onset`. A feed
 * whose active filter reads something other than the raw `responseType`
 * builds its own signature from these plus the field it does read
 * (MeteoAlarm: the warning disposition, `meteoAlarmCopySignature`).
 */
export function capLifecycleBaseFields(record: CapCopyFields): unknown[] {
  return [
    record.expires,
    record.msgType,
    record.status,
    record.references,
    record.referenceIdentities,
    record.onset
  ];
}

/**
 * The `capIdentityKey`s whose group holds more than one copy **and** one
 * signature across every copy (`capLifecycleSignature` unless the caller
 * passes its own): the groups `collapseAgreeingCapCopies` merges. Agreement is
 * per group, not per pair, so a group of A, A, B is not in the set. A record
 * with no full triple is in no group.
 */
export function agreeingCapIdentityKeys<T extends CapCopyFields>(
  warnings: T[],
  signature: (record: T) => string = capLifecycleSignature
): Set<string> {
  const groups = new Map<string, T[]>();
  for (const warning of warnings) {
    const key = capIdentityKey(warning);
    if (key !== undefined) {
      const group = groups.get(key);
      if (group === undefined) {
        groups.set(key, [warning]);
      } else {
        group.push(warning);
      }
    }
  }
  const agreeing = new Set<string>();
  for (const [key, group] of groups) {
    const first = signature(group[0]);
    if (group.length > 1 && group.every(copy => signature(copy) === first)) {
      agreeing.add(key);
    }
  }
  return agreeing;
}

/**
 * Collapse copies of one CAP message (equal full `sender`, `identifier`,
 * `sent` triple) into one record, but only when every copy in the group
 * agrees on its lifecycle fields (`agreeingCapIdentityKeys`). An agreeing
 * group becomes one record at the first copy's position, built by
 * `merge(merged so far, next copy)` in array order. A group with any
 * disagreement passes through unchanged, every copy at its own position, so
 * the lifecycle filter judges each copy on its own: a duplicate on screen,
 * never a lost warning. A record missing any part of the triple always passes
 * through. Never mutates the input array or a record; `merge` must not either.
 *
 * `signature` decides agreement and defaults to `capLifecycleSignature`
 * (national CAP). It must cover every field the caller's active filter and
 * render read to keep or drop a record: a merge keeps the first copy's value
 * of any field it leaves out.
 */
export function collapseAgreeingCapCopies<T extends CapCopyFields>(
  warnings: T[],
  merge: (merged: T, duplicate: T) => T,
  signature: (record: T) => string = capLifecycleSignature
): T[] {
  const agreeing = agreeingCapIdentityKeys(warnings, signature);
  const out: T[] = [];
  const positionByKey = new Map<string, number>();
  for (const warning of warnings) {
    const key = capIdentityKey(warning);
    if (key === undefined || !agreeing.has(key)) {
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
