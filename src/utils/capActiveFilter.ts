/**
 * The CAP lifecycle filter shared by MeteoAlarm (`filterActiveWarnings`,
 * `src/services/meteoalarm.ts`) and the national CAP feeds
 * (`filterActiveCapWarnings`, `src/utils/capParse.ts`). Pure, and it imports
 * only the pure readers of a status word (`capStatus.ts`) and of a time
 * (`capTime.ts`), and the join of two large drawings (`largeOutline.ts`): it reads the alert-level fields both record types carry, by structural
 * typing, so neither caller is imported and no cycle forms.
 *
 * A CAP `references` entry names a **message** — `sender,identifier,sent` —
 * not an identifier. Two issuers may use one identifier, and some feeds keep
 * one identifier along an update chain, so a `Cancel` or `Update` retires
 * only the message its reference names: an exact triple match, else, for a
 * bare or partial reference (or a target with no triple to compare), the one
 * message that carries the identifier. A bare or partial reference never ends a
 * message that was sent later than its own: it does not say which version it
 * means. An ambiguous or unmatched reference
 * retires nothing; the failure is an extra alert on screen, never a
 * fabricated all-clear. `parseCapReferences` is the shared parser.
 *
 * One triple can also name several warnings with different text (SMN
 * Argentina). National CAP passes `textOf`, and a reference that fits records
 * of different text then retires none of them. MeteoAlarm must not pass it:
 * one of its messages gives many entries with different text, and the guard
 * would stop real cancellations.
 *
 * An `Update` ends the message it names only when the two periods meet. Some
 * offices send the warning for the next period as an `Update` of the running
 * one, hours early (Tanzania, Bahrain, Madagascar, Libya); the running one
 * then stays until it expires (`endsBeforeStartOf`).
 *
 * Read-time only. Both services cache the **unfiltered** set and apply this
 * on every return, so a warning that expired, or was cancelled, after it was
 * cached is never served (G6).
 *
 * A `Cancel` that sits past the item cap of a national feed's index never
 * reaches this filter. The renderer's trimmed-index disclosure covers that
 * case; this module adds no cap of its own (G8).
 *
 * Two collapses sit beside it, and a service runs one of them before this
 * filter, so one CAP message listed twice renders and counts once, with the
 * areas of every copy. National CAP runs `collapseEqualCapCopies` once per
 * assembly, with `capMessageSignature` and `mergeCapCopies`: equal copies merge
 * whatever else carries their triple. MeteoAlarm runs `collapseAgreeingCapCopies`
 * once per fetch, with its own signature and `mergeMeteoAlarmAreas`: a group
 * with any disagreement passes through whole. This filter judges each record
 * that stays. An equal triple alone is not proof of one message: SMN Argentina
 * gives one triple to different warnings of a batch.
 *
 * The rule for a signature: a field that the active filter reads is either
 * compared by the signature or joined by the merge. A field that is neither
 * takes the first copy's value, and that value can hide a live warning: an
 * expired first copy hides a live second one, and a rain warning hides a wind
 * warning (G239).
 */

import { readCapStatus } from './capStatus.js';
import { capInstantMs } from './capTime.js';
import { joinLargeOutlines, type LargeOutline } from './largeOutline.js';

/**
 * One parsed CAP `references` entry. `identifier` is always present and
 * non-empty; `sender` and `sent` are present only when the entry carried them
 * non-empty (an empty part is absent, never `''`).
 */
export interface CapReference {
  identifier: string;
  sender?: string;
  sent?: string;
  /**
   * The time from which an `Update` may retire a message through this entry. The parser never sets
   * it; only a reference that a feed setting adds carries it (`referencesWithSuffix`,
   * `src/utils/capParse.ts`, which checks that it is a full stamp). Absent: from the moment the
   * `Update` is in the list, unless it is for a later period (`endsBeforeStartOf`). Unreadable: never, so the old warning stays until it expires. A `Cancel`
   * ends a warning at once and does not read it.
   */
  from?: string;
}

/** Whether `reference` already works at `now` (`CapReference.from`). An unreadable time gives `false`. */
function hasStarted(reference: CapReference, now: Date): boolean {
  return reference.from === undefined || new Date(reference.from).getTime() <= now.getTime();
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
  /**
   * When the warning begins: `onset`, else `effective`. A field that is there and cannot be read must not
   * come as absent. MeteoAlarm records have no `effective`, and must not get one before
   * `meteoAlarmCopySignature` compares it.
   */
  onset?: string;
  effective?: string;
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

/** Whether a record has power over other records: only an `Actual` or an absent status gives it. */
function isActual(record: CapLifecycleFields): boolean {
  return readCapStatus(record.status) === 'actual';
}

/**
 * Whether a record's `expires` is at or before `now`. One that is missing, or that names no certain
 * moment (`capInstantMs`), never ends a warning: it stands until the publisher takes it off the list.
 */
function isExpired(record: CapLifecycleFields, now: Date): boolean {
  const expires = capInstantMs(record.expires);
  return expires !== undefined && expires <= now.getTime();
}

/**
 * Whether a record has an `expires` that names no certain moment. Absent is `undefined` or `null`;
 * an empty text is present. Such a warning stays in the list, so a caller can say that its end is not
 * certain.
 */
export function hasUncertainExpiry(record: CapLifecycleFields): boolean {
  const expires: unknown = record.expires;
  return expires !== undefined && expires !== null && capInstantMs(expires) === undefined;
}

/**
 * Whether `old` has ended by the time `update` begins, so that `update` is the next period and not a new
 * version. `false` when one of the two times names no certain moment.
 */
function endsBeforeStartOf(old: CapLifecycleFields, update: CapLifecycleFields): boolean {
  const starts = capInstantMs(update.onset ?? update.effective);
  const ends = capInstantMs(old.expires);
  return starts !== undefined && ends !== undefined && ends <= starts;
}

/** The two lists of `judgeCapLifecycle`. */
export interface CapLifecycleView<T> {
  /** The messages in force: what `filterCapLifecycle` returns. */
  active: T[];
  /** The messages that would be in `active` if their unreadable status were `Actual`. */
  unread: T[];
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
function referencesOf(record: Pick<CapLifecycleFields, 'references' | 'referenceIdentities'>): CapReference[] {
  if (record.referenceIdentities !== undefined) {
    return record.referenceIdentities;
  }
  return record.references.map(identifier => ({ identifier }));
}

/**
 * Whether a message names an earlier one in its `references`. One that does not is a first message, whatever
 * its `msgType` says, so it can end nothing (G371).
 *
 * A reference counts only when it can name an earlier message: it has a sender, and either another
 * identifier than this message or the same one with a `sent` that is certainly earlier (some feeds keep one
 * identifier through a chain of updates). So `none`, a bare identifier and the message's own triple name
 * nothing. This does not decide what a reference ends (`retiredBy`). A record without
 * `referenceIdentities` has no sender or time to read, so there any reference counts.
 */
export function namesEarlierMessage(
  record: Partial<Pick<CapLifecycleFields, 'identifier' | 'sent' | 'references' | 'referenceIdentities'>>
): boolean {
  if (record.referenceIdentities === undefined) {
    return (record.references ?? []).length > 0;
  }
  return record.referenceIdentities.some(reference => {
    if (reference.sender === undefined) {
      return false;
    }
    if (reference.identifier !== record.identifier) {
      return true;
    }
    const named = capInstantMs(reference.sent);
    const own = capInstantMs(record.sent);
    return named !== undefined && own !== undefined && named < own;
  });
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
 *     records, unless it is a later one (`canEndByIdentifier`). Zero or
 *     several → nothing.
 *
 * With `textOf`, both steps end in one more rule: when the records to retire
 * have more than one text, none is retired, because the reference does not say
 * which warning it means. The failure is an extra warning until it expires.
 * The rule counts texts, not records, so the raw copies and the merged list
 * give the same answer. Expired and non-`Actual` records count too.
 */
function retiredBy<T extends CapLifecycleFields>(
  holder: T,
  reference: CapReference,
  pool: T[],
  textOf: ((record: T) => string) | undefined
): T[] {
  const unlessTextsDiffer = (records: T[]): T[] =>
    textOf !== undefined && new Set(records.map(textOf)).size > 1 ? [] : records;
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
    return unlessTextsDiffer(targets.filter(record => fullIdentityKey(record) === referenceKey));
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
  if (messages.size + unkeyed !== 1 || !canEndByIdentifier(holder, targets)) {
    return [];
  }
  return unlessTextsDiffer(targets);
}

/**
 * Whether `holder` may retire `targets`, the records of the one message that its reference fits by
 * identifier alone (step 2 of `retiredBy`). Without the full triple the reference can fit a version
 * that came after the holder, and that version is a warning in force.
 *
 *  - Both `sent` times can be read and differ: only the earlier message is retired.
 *  - Else the times do not decide. Two `Update`s that name each other end neither, because nothing says
 *    which one is the newer. Any other pair keeps the plain rule: some publishers send no better
 *    reference, and without it a warning that has ended would come back.
 *
 * A reference of the target names the holder when it has the holder's identifier and is not the full
 * triple of another message.
 */
function canEndByIdentifier<T extends CapLifecycleFields>(holder: T, targets: T[]): boolean {
  // The targets are one message: they share a full key, or there is one record.
  const holderSentMs = capInstantMs(holder.sent);
  const targetSentMs = capInstantMs(targets[0].sent);
  if (holderSentMs !== undefined && targetSentMs !== undefined && holderSentMs !== targetSentMs) {
    return targetSentMs < holderSentMs;
  }
  if (holder.msgType !== 'Update') {
    return true;
  }
  const holderKey = fullIdentityKey(holder);
  const namesHolder = (reference: CapReference): boolean => {
    const key = fullIdentityKey(reference);
    return (
      reference.identifier === holder.identifier &&
      (key === undefined || holderKey === undefined || key === holderKey)
    );
  };
  return !targets.some(target => target.msgType === 'Update' && referencesOf(target).some(namesHolder));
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
 *     fabricated all-clear. So would one with an unreadable status, which can
 *     be a `Test`. A status-less `Cancel` retires, consistent with the status
 *     test treating an absent status as `Actual`.
 *  2. **Current.** Drop every `Cancel` (it never renders), drop expired
 *     `expires` (missing, or no certain moment → keep), drop the four CAP words that
 *     are not `Actual` (`readCapStatus`). A message with an unreadable status
 *     goes to a second list, `unread`.
 *  3. **Superseded set** from every *surviving* `msgType === 'Update'` of the
 *     current list — after expiry, so the references of an expired `Update`
 *     stay inert. A reference with a `from` time is inert until then. A
 *     message that expires at or before the begin of the `Update` stays
 *     (`endsBeforeStartOf`, judged for each pair): the `Update` is for the
 *     next period. An
 *     `Update` in `unread` retires nothing. Neither does one whose own
 *     `expires` is present and names no certain moment: it stays in the list
 *     without end, so it would hide the older warning without end, and an
 *     all-clear `Update` is not shown itself. At worst both are shown. A
 *     `Cancel` ends its warning whatever its `expires` says.
 *  4. Return both lists minus superseded minus cancelled.
 *
 * `unread` is not for display. Each of its records can be a warning in force,
 * so the caller counts them as not loaded and gives no all-clear. A record
 * leaves it as a warning leaves `active`: when it expires, or when a readable
 * `Cancel` or a current `Update` names it.
 *
 * A reference names a message, not an identifier, and the sets hold
 * records. Targets are drawn from the whole input array, so an expired or
 * non-`Actual` record sharing an identifier makes a bare reference ambiguous;
 * an ambiguous reference retires nothing (over-warning, never a false
 * all-clear).
 *
 * `textOf` gives the text of a record as one string. When it is passed, a
 * reference of a `Cancel` or an `Update` that fits records of different text
 * retires none of them. It must not read the times: two copies that differ
 * only in `expires` are one warning here and are retired together. National
 * CAP passes `capTextSignature`. MeteoAlarm passes nothing, because one of its
 * messages gives many entries with different text, and a `Cancel` must end
 * them all.
 */
export function judgeCapLifecycle<T extends CapLifecycleFields>(
  warnings: T[],
  now: Date,
  textOf?: (record: T) => string
): CapLifecycleView<T> {
  const cancelled = new Set<T>();
  for (const warning of warnings) {
    if (warning.msgType === 'Cancel' && isActual(warning)) {
      for (const reference of referencesOf(warning)) {
        for (const record of retiredBy(warning, reference, warnings, textOf)) {
          cancelled.add(record);
        }
      }
    }
  }

  const current: T[] = [];
  const unreadCurrent: T[] = [];
  for (const warning of warnings) {
    if (warning.msgType === 'Cancel' || isExpired(warning, now)) {
      continue;
    }
    const status = readCapStatus(warning.status);
    if (status === 'actual') {
      current.push(warning);
    } else if (status === 'unreadable') {
      unreadCurrent.push(warning);
    }
  }

  const superseded = new Set<T>();
  for (const warning of current) {
    if (warning.msgType === 'Update' && !hasUncertainExpiry(warning)) {
      for (const reference of referencesOf(warning).filter(r => hasStarted(r, now))) {
        for (const record of retiredBy(warning, reference, warnings, textOf)) {
          if (!endsBeforeStartOf(record, warning)) {
            superseded.add(record);
          }
        }
      }
    }
  }

  const isStanding = (warning: T): boolean => !superseded.has(warning) && !cancelled.has(warning);
  return { active: current.filter(isStanding), unread: unreadCurrent.filter(isStanding) };
}

/**
 * The messages in force at `now`: the `active` list of `judgeCapLifecycle`. It says nothing about the
 * messages with an unreadable status, so a caller that can answer "no warnings" reads both lists.
 */
export function filterCapLifecycle<T extends CapLifecycleFields>(
  warnings: T[],
  now: Date,
  textOf?: (record: T) => string
): T[] {
  return judgeCapLifecycle(warnings, now, textOf).active;
}

/** The `info` fields that say something to a reader or to the lifecycle filter. */
const INFO_CONTENT_FIELDS = ['event', 'headline', 'description', 'instruction', 'severity', 'expires'] as const;

function isFilledText(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

/** Whether `test` holds for a value, or for one entry of it when it is an array. */
function someValue(value: unknown, test: (entry: unknown) => boolean): boolean {
  return Array.isArray(value) ? value.some(test) : test(value);
}

/** Whether a CAP `area` names a place: a name, a polygon text, or a geocode with a value. */
function namesPlace(area: unknown): boolean {
  if (typeof area !== 'object' || area === null) {
    return false;
  }
  const { areaDesc, polygon, geocode } = area as Record<string, unknown>;
  // The scheme name of a geocode (`valueName`) names no place.
  const isGeocode = (entry: unknown): boolean =>
    isFilledText(entry) ||
    (typeof entry === 'object' && entry !== null && isFilledText((entry as Record<string, unknown>).value));
  return isFilledText(areaDesc) || someValue(polygon, isFilledText) || someValue(geocode, isGeocode);
}

/**
 * Whether a CAP `info` block says anything besides its language. A block with no content is not a
 * message: as a plain record it would print an empty warning, and as an `Update` it would end the
 * warning that it names. So both services choose another block when one has content (`chooseInfo`). When
 * none has, and the message is not a `Cancel`, its record gets the status of `statusWithoutContent`
 * (`capStatus.ts`): it is never shown, ends nothing, and stays a target of references.
 *
 * It reads unvalidated JSON, so no field is trusted and nothing throws. Blank text, an unreadable
 * `expires` (`''`), an empty area and an empty geocode are no content. Urgency, certainty, the other
 * times and the sender's name do not count. MeteoAlarm also asks for a colour, which is in a parameter.
 */
export function hasInfoContent(info: unknown): boolean {
  if (typeof info !== 'object' || info === null) {
    return false;
  }
  const fields = info as Record<string, unknown>;
  return (
    INFO_CONTENT_FIELDS.some(field => isFilledText(fields[field])) ||
    (Array.isArray(fields.responseType) && fields.responseType.some(isFilledText)) ||
    (Array.isArray(fields.area) && fields.area.some(namesPlace))
  );
}

/**
 * The block of a message to show: the one that `select` picks, or, when that one has no content, the one
 * that `select` picks among the blocks that have some. `skippedEmpty` says that the first pick was passed
 * over. With no content anywhere the first pick stays, and with no block `info` is `undefined`.
 */
export function chooseInfo<I>(
  blocks: readonly I[],
  select: (blocks: I[]) => I | undefined,
  hasContent: (block: I) => boolean
): { info: I | undefined; skippedEmpty: boolean } {
  const first = select([...blocks]);
  if (first === undefined || hasContent(first)) {
    return { info: first, skippedEmpty: false };
  }
  const filled = select(blocks.filter(hasContent));
  return filled === undefined ? { info: first, skippedEmpty: false } : { info: filled, skippedEmpty: true };
}

/**
 * What the lifecycle needs of one more `info` block of a message: one in the language that was chosen, or
 * the empty one that `chooseInfo` passed over. CAP lets a message hold several blocks, each with its own
 * text and times, and a record shows only one. MeteoAlarm alone has a `colour`.
 */
export interface CapOtherBlock {
  expires?: string;
  responseType?: string[];
  colour?: string;
  /**
   * Set on the empty block that `chooseInfo` passed over, and on a translation that ends later than the shown block
   * (`countLongerTranslation`). It counts only while the text of its message is
   * not shown because that text has ended or is an all-clear: what the preferred language has to say is
   * not known, so the answer is then no all-clear.
   */
  onlyIfNotShown?: true;
}

/** The entry of `otherBlocks` for the empty block that `chooseInfo` passed over. */
export const SKIPPED_EMPTY_BLOCK: Readonly<CapOtherBlock> = { onlyIfNotShown: true };

/**
 * The blocks of `info` in the language of `chosen` that say something else than it does. The language is
 * compared as text, without outer space and case; two blocks without one are equal in it, and `en` and
 * `en-GB` are two languages. A block that equals `chosen` in every field is a copy and is left out.
 */
export function otherInfoBlocks<I extends { language?: unknown }>(info: readonly I[], chosen: I): I[] {
  const languageOf = (block: I): string =>
    typeof block.language === 'string' ? block.language.trim().toLowerCase() : '';
  const chosenText = JSON.stringify(chosen);
  return info.filter(
    block => block !== chosen && languageOf(block) === languageOf(chosen) && JSON.stringify(block) !== chosenText
  );
}

/** How many further blocks one read judges (`countOtherBlocks`). */
export const MAX_JUDGED_OTHER_BLOCKS = 200;

/**
 * How many further blocks (`otherBlocks`) hold a warning in force at `now` that no reader is shown.
 * Each one counts for itself, whatever becomes of the block that is shown, so the caller counts them as
 * not loaded and gives no all-clear.
 *
 * A block that has expired, or that `blockHoldsNoWarning` calls an all-clear, is left out, and so is one with
 * `onlyIfNotShown` while the text of its message is neither expired nor hidden (`holdsNoWarning`). The two
 * tests differ for national CAP only: there an all-clear can be hidden and still have to be counted. Every other one is
 * put in the place of its message, with the message's own status, text and references, and `judge`
 * judges the whole list. So a block goes with its message: a `Test`, a `Cancel`, and a message that a
 * `Cancel` or an `Update` ends never count. One with an unreadable status counts, as its message does.
 *
 * Each judgement reads the whole list, so only the first `MAX_JUDGED_OTHER_BLOCKS` are made. A block past
 * them counts without one: at worst an all-clear is held back.
 *
 * The answer depends on the clock, so a caller computes it on each read and never caches it (G6).
 * Pure: no input record is changed.
 */
export function countOtherBlocks<T extends CapCopyFields>(
  warnings: T[],
  now: Date,
  judge: (list: T[]) => CapLifecycleView<T>,
  holdsNoWarning: (record: T) => boolean,
  blockHoldsNoWarning = holdsNoWarning
): number {
  let count = 0;
  let judged = 0;
  warnings.forEach((warning, index) => {
    for (const block of warning.otherBlocks ?? []) {
      if (block.onlyIfNotShown === true && !isExpired(warning, now) && !holdsNoWarning(warning)) {
        continue;
      }
      // The three fields are written out: one that the block leaves out must not keep the message's value.
      const inPlace: T = {
        ...warning,
        expires: block.expires,
        responseType: block.responseType,
        colour: block.colour
      };
      if (isExpired(inPlace, now) || blockHoldsNoWarning(inPlace)) {
        continue;
      }
      if (judged === MAX_JUDGED_OTHER_BLOCKS) {
        count += 1;
        continue;
      }
      judged += 1;
      const { active, unread } = judge(warnings.map((other, position) => (position === index ? inPlace : other)));
      if (active.includes(inPlace) || unread.includes(inPlace)) {
        count += 1;
      }
    }
  });
  return count;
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
 * The fields `capLifecycleSignature` compares: the lifecycle fields without
 * `effective`, plus `responseType`. Every added field is optional, so a MeteoAlarm
 * record and a national CAP record both fit by structure. Both carry
 * `responseType` when their feed sends one; a record without it fits too.
 * MeteoAlarm compares its warning disposition in place of the raw array
 * (`meteoAlarmCopySignature`, `src/services/meteoalarm.ts`). National CAP
 * compares the text too (`CapMessageFields`).
 */
export interface CapCopyFields extends CapLifecycleFields {
  responseType?: string[];
  otherBlocks?: CapOtherBlock[];
}

/**
 * The fields that decide whether a copy is active, retired, or retires
 * another. It compares every field a lifecycle filter reads but `effective`,
 * so with records that carry none it is safe with a merge that joins only the
 * area: `filterCapLifecycle` reads `expires`, `onset` (else `effective`),
 * `msgType`, `status`, `references` and `referenceIdentities`; national CAP's
 * `filterActiveCapWarnings` also drops a record whose `responseType` includes
 * `AllClear`. `otherBlocks` decides a count (`countOtherBlocks`). Arrays compare
 * in order: the same entries in a different order count as a disagreement,
 * which is the conservative direction (the copies stay apart) and needs no
 * normalising.
 *
 * This is the default signature of `collapseAgreeingCapCopies` and
 * `agreeingCapIdentityKeys`. No service uses the default: it does not read
 * `effective` or the text, so it cannot tell two warnings apart when a publisher gives them one
 * triple. National CAP uses `collapseEqualCapCopies` with `capMessageSignature`,
 * and MeteoAlarm passes its own signature.
 */
export function capLifecycleSignature(record: CapCopyFields): string {
  return JSON.stringify([...capLifecycleBaseFields(record), record.responseType]);
}

/**
 * The part of a signature for `otherBlocks`: nothing for a record without it, so that its signature is
 * the text it always was.
 */
function otherBlocksPart(record: CapCopyFields): unknown[] {
  return record.otherBlocks === undefined ? [] : [record.otherBlocks];
}

/**
 * The fields `capLifecycleSignature` shares with MeteoAlarm's signature,
 * in order: `expires`, `msgType`, `status`, `references`,
 * `referenceIdentities`, `onset`, and `otherBlocks` when the record has it. A feed whose active filter reads something
 * other than the raw `responseType` builds its own signature from these plus
 * the field it does read (MeteoAlarm: the warning disposition,
 * `meteoAlarmCopySignature`).
 */
export function capLifecycleBaseFields(record: CapCopyFields): unknown[] {
  return [
    record.expires,
    record.msgType,
    record.status,
    record.references,
    record.referenceIdentities,
    record.onset,
    ...otherBlocksPart(record)
  ];
}

/** The fields that carry what a warning says to its reader. */
export interface CapTextFields {
  event?: string;
  headline?: string;
  description?: string;
  instruction?: string;
  severity?: string;
  urgency?: string;
  certainty?: string;
  language?: string;
}

/** The one list of text fields, so `capTextSignature` and `capMessageSignature` cannot drift. */
const CAP_TEXT_FIELDS = [
  'event',
  'headline',
  'description',
  'instruction',
  'severity',
  'urgency',
  'certainty',
  'language'
] as const satisfies ReadonlyArray<keyof CapTextFields>;

function capTextValues(record: CapTextFields): Array<string | undefined> {
  return CAP_TEXT_FIELDS.map(field => record[field]);
}

/**
 * What a warning says, as one string. Two records with equal signatures have
 * the same text. Exact string equality: nothing is trimmed and case counts, so
 * a small difference reads as different text. The times, `status`, `msgType`
 * and `responseType` are not text and are left out. A message whose empty block was
 * passed over (`onlyIfNotShown`) differs from one without such a block.
 */
export function capTextSignature(record: CapTextFields & Pick<CapCopyFields, 'otherBlocks'>): string {
  const skippedEmpty = record.otherBlocks?.some(block => block.onlyIfNotShown === true) ?? false;
  return JSON.stringify([...capTextValues(record), ...(skippedEmpty ? [true] : [])]);
}

/** The fields `capMessageSignature` compares. */
export interface CapMessageFields extends CapCopyFields, CapTextFields {
  polygons: Array<Array<[number, number]>>;
  linkedPolygonUrl?: string;
  polygonUnavailable?: boolean;
}

/**
 * Whether the publisher drew an area for this copy, loaded or not. A linked
 * polygon that is still waiting and polygons that could not be read both count.
 */
function hasDrawnArea(record: CapMessageFields): boolean {
  return (
    record.polygons.length > 0 || record.linkedPolygonUrl !== undefined || record.polygonUnavailable === true
  );
}

/**
 * National CAP's signature for `collapseEqualCapCopies`: two records with
 * one triple are one warning only when the reader would see the same warning.
 * It compares the text, the times, `status`, `msgType`, `responseType`,
 * whether the copy has a drawn area, and `otherBlocks` when it has them.
 *
 *  - The text, because SMN Argentina gives one triple to different warnings of
 *    a batch. Merged, only the first one's text is shown, and a place under a
 *    wind warning reads a rain warning.
 *  - The drawn area, because a copy with none is a country-level warning. Merged
 *    into a copy with rings, it would no longer reach a point outside them.
 *
 * `references` and `referenceIdentities` are left out because `mergeCapCopies`
 * joins them. Use the two together: with another merge, the references of every
 * copy but the first are lost. So is the publisher's `colour`, of which the merge
 * keeps the highest. `senderName` and `web` decide nothing, so the first copy's
 * values stay. The area itself is joined too.
 */
export function capMessageSignature(record: CapMessageFields): string {
  return JSON.stringify([
    ...capTextValues(record),
    record.onset,
    record.effective,
    record.expires,
    record.status,
    record.msgType,
    record.responseType,
    hasDrawnArea(record),
    ...otherBlocksPart(record)
  ]);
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
 * carries one signature (`agreeingCapIdentityKeys`). An agreeing
 * group becomes one record at the first copy's position, built by
 * `merge(merged so far, next copy)` in array order. A group with any
 * disagreement passes through unchanged, every copy at its own position, so
 * the lifecycle filter judges each copy on its own: at worst a duplicate on
 * screen, never a lost warning. A record missing any part of the triple always passes
 * through. Never mutates the input array or a record; `merge` must not either.
 *
 * `signature` decides agreement and defaults to `capLifecycleSignature`. A
 * field that the caller's active filter or render reads to keep or drop a
 * record is either compared by `signature` or joined by `merge`. The merged
 * record has the first copy's value of any field that is neither.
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

/**
 * Collapse records that carry one CAP identity **and** one `signature`, at the
 * first such record's position, built by `merge(merged so far, next copy)` in
 * array order. National CAP uses it: SMN Argentina gives one identity to
 * different warnings and also lists a warning twice, sometimes in one batch.
 * Two equal copies are one warning whatever else carries their identity, so a
 * third record with other text stays apart and does not keep them apart.
 *
 * This is the difference from `collapseAgreeingCapCopies`, which leaves the
 * whole group alone on any disagreement. A record missing any part of the
 * triple passes through. Never mutates the input array or a record; `merge`
 * must not either. The signature rule is the same: a field that the active
 * filter or the render reads is either compared or joined.
 */
export function collapseEqualCapCopies<T extends CapIdentityFields>(
  warnings: T[],
  merge: (merged: T, duplicate: T) => T,
  signature: (record: T) => string
): T[] {
  const out: T[] = [];
  const positionByKey = new Map<string, number>();
  for (const warning of warnings) {
    const identity = capIdentityKey(warning);
    if (identity === undefined) {
      out.push(warning);
      continue;
    }
    const key = JSON.stringify([identity, signature(warning)]);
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
  isReread?: true;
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
 * takes the larger count, and `isReread` of either copy stays. Returns a new record and never mutates either input.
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
  if (duplicate.isReread) {
    merged.isReread = true;
  }
  return merged;
}

/** The publisher's own colours that count (`NationalCapFeed.colourParameter`), the highest first. */
const CAP_WARNING_COLOURS = ['Red', 'Orange', 'Yellow'] as const;
export type CapWarningColour = (typeof CAP_WARNING_COLOURS)[number];

/** The highest colour among `published`; undefined when none of them is exactly one of the three words. */
export function highestCapColour(published: readonly unknown[]): CapWarningColour | undefined {
  return CAP_WARNING_COLOURS.find(colour => published.includes(colour));
}

/** The fields `mergeCapCopies` reads beside the area. */
export interface CapMergeFields extends CapAreaFields {
  references: string[];
  referenceIdentities?: CapReference[];
  linkedPolygonUrl?: string;
  largeOutline?: LargeOutline;
  colour?: CapWarningColour;
  furtherTexts?: unknown[];
}

/** Both lists in order, `first` first, with exact duplicates (by `keyOf`) dropped. */
function joinDistinct<V>(first: V[], second: V[], keyOf: (value: V) => string): V[] {
  const byKey = new Map<string, V>();
  for (const value of [...first, ...second]) {
    const key = keyOf(value);
    if (!byKey.has(key)) {
      byKey.set(key, value);
    }
  }
  return [...byKey.values()];
}

/**
 * Merge two copies of one national CAP warning: `mergeCapAreas`, plus the
 * references of both copies. `capMessageSignature` does not compare the
 * references, so the merged record must retire what either copy named. Two
 * references that differ only in `from` both stay, or one that works at once
 * could be lost to one that waits.
 *
 * A copy with no `referenceIdentities` gives its bare `references`, as the
 * filter would read them. If neither copy has the field, it stays absent.
 *
 * Two copies may link different polygon documents. If one is still waiting for
 * its rings, the merged set is partial, so it is flagged `polygonUnavailable`
 * and never excludes a point (G8). Copies with one URL wait for the same rings
 * and need no flag. Large drawings are joined (`joinLargeOutlines`). Of two
 * colours the higher one stays, whichever copy has it. Returns a new record and never mutates either input.
 */
export function mergeCapCopies<T extends CapMergeFields>(first: T, duplicate: T): T {
  const merged: T = {
    ...mergeCapAreas(first, duplicate),
    references: joinDistinct(first.references, duplicate.references, identifier => identifier)
  };
  if (first.referenceIdentities !== undefined || duplicate.referenceIdentities !== undefined) {
    merged.referenceIdentities = joinDistinct(referencesOf(first), referencesOf(duplicate), reference =>
      JSON.stringify([reference.sender, reference.identifier, reference.sent, reference.from])
    );
  }
  const largeOutline = joinLargeOutlines(first.largeOutline, duplicate.largeOutline);
  if (largeOutline !== undefined) {
    merged.largeOutline = largeOutline;
  }
  const colour = highestCapColour([first.colour, duplicate.colour]);
  if (colour !== undefined) {
    merged.colour = colour;
  }
  if (first.furtherTexts || duplicate.furtherTexts) {
    merged.furtherTexts = [...(first.furtherTexts ?? []), ...(duplicate.furtherTexts ?? [])];
  }
  const isWaiting = (copy: T): boolean => copy.linkedPolygonUrl !== undefined && copy.polygons.length === 0;
  if (first.linkedPolygonUrl !== duplicate.linkedPolygonUrl && (isWaiting(first) || isWaiting(duplicate))) {
    merged.polygonUnavailable = true;
  }
  return merged;
}
