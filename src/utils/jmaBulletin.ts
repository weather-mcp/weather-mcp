/**
 * What a whole JMA bulletin says beside its list of warnings: the danger level of its headline, and whether it is a real
 * bulletin at all. Pure: no I/O and no clock.
 *
 * VPWW53 writes `危険警報` (JMA's English: Urgent Warning, Level 4, between the Level 3 Warning and the Level 5 Emergency
 * Warning) in two texts only: the headline, and the `Notice` of the body, which lists the municipalities with an Urgent
 * Warning or an Emergency Warning for flooding, or `なし` (none). The entry of the area keeps the old name, such as
 * `高潮警報`, so an answer made from the entries alone is milder than JMA. Both texts speak for the whole area of the
 * office, so no line here says that they are for the point.
 */

import type { JmaWarningDocument } from '../types/jma.js';
import { fenceRawText, plainPublishedText } from './upstreamText.js';

const URGENT_WARNING = '危険警報';

/** The mark that JMA puts before the sentence on an Urgent Warning in force, such as `〈危険警報（高潮）〉`. */
const URGENT_WARNING_MARK = /[〈<＜]危険警報/;

/** A sentence that lifts one. JMA can write it behind the mark too. */
const URGENT_WARNING_LIFTED = /危険警報[^。\n]*解除/;

/** `Control/Status` of a real bulletin. */
const REAL_STATUS = '通常';

/** `Head/InfoType` of a bulletin that cancels one. */
const CANCELLED_TYPE = '取消';

/**
 * Why a bulletin must not be read as the state of its area, or `undefined` for one that can be. A bulletin without a
 * status counts as real, so that a field that JMA leaves out never hides a warning.
 */
export function jmaSetAsideReason({ controlStatus, infoType }: JmaWarningDocument): string | undefined {
  if (infoType === CANCELLED_TYPE) return `cancelled (${CANCELLED_TYPE})`;
  if (controlStatus === undefined || controlStatus === REAL_STATUS) return undefined;
  const known = controlStatus === '訓練' ? 'a drill' : controlStatus === '試験' ? 'a test' : undefined;
  const published = plainPublishedText(controlStatus) ?? 'not readable';
  return known === undefined ? `not a normal one (${published})` : `${known} (${published})`;
}

/**
 * The line on newer bulletins that were not used, or `''`. `reasons` has one entry for each, the newest first. With
 * `olderUnchecked` the feed has more of them than this server reads.
 */
export function jmaSetAsideLine(reasons: readonly string[], anotherUsed: boolean, olderUnchecked = false): string {
  if (reasons.length === 0) return '';
  const what = reasons.length === 1
    ? `The newest JMA bulletin for this area is marked as ${reasons[0]} and was not used.`
    : `The ${reasons.length} newest JMA bulletins for this area are marked as ${[...new Set(reasons)].join(', ')} and were not used.`;
  return `⚠️ *${what}${anotherUsed ? ' This answer is from the bulletin before.' : olderUnchecked ? ' Older bulletins were not checked.' : ''} This is not an all-clear.*\n\n`;
}

/** What the bulletin says of the two highest levels. `inForce` names those that are in force, the higher first. */
function highestLevels({ headlineText = '', noticeText = '' }: JmaWarningDocument): { inForce: string[]; named: boolean } {
  // The title of the notice has both names, also when the line below it is `なし` (none).
  const stated = noticeText.replace(/［[^］]*］/g, '');
  const urgent = stated.includes(URGENT_WARNING) ||
    (URGENT_WARNING_MARK.test(headlineText) && !URGENT_WARNING_LIFTED.test(headlineText));
  const inForce = [
    ...(stated.includes('特別警報') ? ['an Emergency Warning (特別警報, Level 5)'] : []),
    ...(urgent ? ['an Urgent Warning (危険警報, Level 4, one level above a warning)'] : [])
  ];
  return { inForce, named: inForce.length > 0 || headlineText.includes(URGENT_WARNING) };
}

/** Whether the texts speak of an Urgent Warning, in force or not. Beside it no answer is an all-clear. */
export function namesJmaUrgentWarning(document: JmaWarningDocument): boolean {
  return highestLevels(document).named;
}

/**
 * The block above the list for a bulletin whose texts have a level that its entries do not show, or `''`. The texts are
 * printed verbatim. A headline can also say that an Urgent Warning was lifted (`危険警報を解除します`), so without the
 * mark of one in force the line leaves that open.
 */
export function jmaUrgentWarningBlock(document: JmaWarningDocument): string {
  const { inForce, named } = highestLevels(document);
  if (!named) return '';
  const line = inForce.length > 0
    ? `🔴 **JMA has ${inForce.join(' and ')} in force in the area of this office.** Its text names the hazard and the area:`
    : "⚠️ **JMA's text speaks of an Urgent Warning (危険警報, Level 4, one level above a warning).** The text says what applies, and where:";
  const texts = [document.headlineText, document.noticeText].filter(text => text !== undefined);
  return `${line}\n\n${fenceRawText(texts.join('\n'))}\n\n`;
}
