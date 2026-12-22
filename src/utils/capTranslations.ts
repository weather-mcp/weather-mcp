/**
 * Groups a national CAP warning with its translations (pure, I/O-free, reads no clock).
 *
 * Some publishers send one warning as separate messages, one per language edition (Turks and
 * Caicos: English, Haitian Creole, Spanish). A reference never crosses editions, so nothing in
 * the documents says which message translates which. This module matches them on the facts that
 * every edition repeats: `onset`, `expires` (as instants) and `severity`.
 *
 * Measured basis (Turks and Caicos, 2026-12-19): 118 message pairs matched, none of them wrong.
 * `urgency` and `certainty` are not used: translators and the sending tool changed them between
 * editions of one warning. Send time and event name are not used either: the send time differs
 * by minutes between editions and the event name is translated ("high seas", "mare wo",
 * "marea alta"). The match is a fact about one publisher: the renderer calls this only for a feed
 * that sets `matchTranslations`, and another feed needs its own replay before it sets that.
 *
 * Safety: a wrong match must never hide a warning, so the rule is strict and every doubt leaves
 * the message alone. A message joins only when exactly one block of an earlier language fits it,
 * that block has no message in this language, and no other message of this language has the same
 * values. A message is never dropped and appears exactly once in the result.
 */
import { DateTime } from 'luxon';
import type { NationalCapWarning } from '../types/cap.js';
import { singleLineText } from './upstreamText.js';

/** One original message and the translations that joined it, in `languageOrder`. */
export interface CapTranslationBlock {
  original: NationalCapWarning;
  translations: NationalCapWarning[];
}

const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** An instant, or undefined for anything unreadable. No offset means unreadable (G162). */
function instantMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !ISO_WITH_OFFSET.test(value)) return undefined;
  // Date.parse rolls 2026-11-31 into December; Luxon refuses an impossible calendar date (G272).
  if (!DateTime.fromISO(value, { setZone: true }).isValid) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** The three values a match needs, or undefined when any is absent or unreadable. */
function matchKey(warning: NationalCapWarning): string | undefined {
  const onset = instantMs(warning.onset);
  const expires = instantMs(warning.expires);
  const severity = typeof warning.severity === 'string' ? warning.severity.trim() : '';
  if (onset === undefined || expires === undefined || severity === '') return undefined;
  return `${onset}|${expires}|${severity}`;
}

/** A translation needs a line to print: a headline or an event with text left after cleaning. */
function hasLineText(warning: NationalCapWarning): boolean {
  return singleLineText(warning.headline) !== undefined || singleLineText(warning.event) !== undefined;
}

/**
 * Return blocks: the languages of `languageOrder` in turn (input order inside one language), then
 * any message with no edition or an edition outside `languageOrder`, each as its own block.
 */
export function groupCapTranslations(
  warnings: readonly NationalCapWarning[],
  languageOrder: readonly string[],
): CapTranslationBlock[] {
  const blocks: CapTranslationBlock[] = [];
  const known = new Set<string>();
  for (const language of languageOrder) {
    if (known.has(language)) continue;
    known.add(language);

    const inLanguage = warnings.filter((w) => w.editionLanguage === language);
    // How many messages of this language share each key: a shared key is ambiguous on this side.
    const perKey = new Map<string, number>();
    for (const w of inLanguage) {
      const key = matchKey(w);
      if (key !== undefined) perKey.set(key, (perKey.get(key) ?? 0) + 1);
    }
    // Only blocks from earlier languages count, so this language's own messages never see each other.
    const earlier = blocks.slice();
    const earlierKeys = earlier.map((b) => matchKey(b.original));
    const joined = new Map<CapTranslationBlock, NationalCapWarning>();
    const standing: NationalCapWarning[] = [];

    for (const w of inLanguage) {
      const key = matchKey(w);
      let target: CapTranslationBlock | undefined;
      if (key !== undefined && perKey.get(key) === 1 && hasLineText(w)) {
        const fits = earlier.filter((_, i) => earlierKeys[i] === key);
        const only = fits.length === 1 ? fits[0] : undefined;
        if (only !== undefined && !only.translations.some((t) => t.editionLanguage === language)) {
          target = only;
        }
      }
      if (target === undefined) standing.push(w);
      else joined.set(target, w);
    }
    for (const [block, w] of joined) block.translations.push(w);
    for (const w of standing) blocks.push({ original: w, translations: [] });
  }
  for (const w of warnings) {
    if (w.editionLanguage === undefined || !known.has(w.editionLanguage)) {
      blocks.push({ original: w, translations: [] });
    }
  }
  return blocks;
}
