/**
 * The texts on NVE's landslide warnings in the Norwegian answers of `get_alerts` (`src/services/landslideWarnings.ts`).
 * Pure: the outcome of the read goes in, and the parts of the answer come out.
 *
 * **Contract.** Nothing that NVE lists is left out without a word: a warning over the point, within 5 km of it or of
 * uncertain area is a full block, every other one is a line or in a count with its level, and a message that could not
 * be read is named by its title and may apply to the point. A failed feed is a stated line and no error result,
 * because the weather answer beside it stands. There is no ✅ here, and `allClear` can only take one away.
 *
 * Whether a warning has ended is asked here, with the clock of the caller, which makes the text after its last wait
 * (G385). A warning that MeteoAlarm's list has too is marked and stays, compared by its number alone.
 *
 * No word, colour or advice of this server is put to a level. NVE's prose stands in a fence, everything else is one
 * line. A list line starts with a word of ours, or gets one when its text could open a block of its own (G203).
 */

import { LandslideWarningsError } from '../services/landslideWarnings.js';
import { NEAR_OUTLINE_KM } from '../services/meteoalarm.js';
import type { LandslideList, LandslideMessage, LandslideWarning } from '../types/landslide.js';
import { capSeverityRank, compareByColourThenSeverity } from '../utils/alertOrder.js';
import { SectionWaitExpiredError } from '../utils/boundedSection.js';
import {
  LANDSLIDE_ATTRIBUTION,
  LANDSLIDE_LINK,
  LANDSLIDE_MAX_ITEMS,
  currentLandslides,
  groupLandslides
} from '../utils/landslideWarnings.js';
import type { NveFailureReason } from '../utils/nveFailure.js';
import { fenceRawText, singleLineText } from '../utils/upstreamText.js';
import {
  FULL_DISPLAY_CAP,
  STANDARD_DISPLAY_CAP,
  UNCERTAIN_AREA_NOTE,
  capSeverityEmoji,
  capitalize,
  colourCounts,
  formatPublishedTime,
  hasText,
  leftOutColours,
  nearAreaNote,
  nearCountLine,
  remainderNote,
  uncertainCountLine,
  type Detail
} from './alertText.js';
import { OPENS_A_BLOCK } from './avalancheSection.js';

export interface LandslideParts {
  /** One paragraph for above the headline when anything is, or may be, for the point, else ''. */
  topLine: string;
  /**
   * At `summary` the line above asks for more detail, because no text of a warning follows. This is the same line
   * without that, for an answer whose weather part says it already. Set only when the two differ.
   */
  topLineBesideHint?: string;
  /** The section with its heading. Never empty. */
  section: string;
  /** The credit, when the feed was read, else ''. */
  footer: string;
  /** Whether an empty weather list may keep its ✅, or why not. Never a reason to add one. */
  allClear: 'keep' | 'listed' | 'unread' | 'notNormal';
}

export interface LandslideView {
  latitude: number;
  longitude: number;
  detail: Detail;
  /** The numbers of the warnings that MeteoAlarm's list shows. */
  alsoListed: ReadonlySet<string>;
  /** Read after the caller's last wait. */
  nowMs: number;
}

const HEADING = '## Landslide warnings (NVE)\n\n';
const COVERAGE_NOTE =
  '**Coverage note:** NVE warns for debris avalanches, debris flows and slushflows in mainland Norway. ' +
  "MeteoAlarm's list had none of these warnings in an earlier check. They are matched by the areas that NVE draws; " +
  `one drawn within ${NEAR_OUTLINE_KM} km of your point is listed with those for your point.\n\n`;
const NOTHING_LISTED =
  "ℹ️ **NVE's list has no landslide warning in force or announced.** NVE lists warnings from yellow level up, for " +
  `today and the next two days. A landslide can also happen without a warning. All warnings: ${LANDSLIDE_LINK}\n\n`;
const CLOSING = `*A landslide can also happen where no warning is in force. All warnings: ${LANDSLIDE_LINK}*\n\n`;
const FOOTER = `*${LANDSLIDE_ATTRIBUTION}*\n`;

/**
 * Most one-line entries for the warnings elsewhere and for the messages that are no warnings, at every detail level;
 * the rest are counted. Unread messages may be for the point, so each one that was asked for is named.
 */
const LINE_CAP = 10;

const failedFeed = (reason: NveFailureReason): string =>
  `⚠️ **NVE's landslide warnings could not be read (${reason}), so a warning may be in force. This is not an all-clear.** Look here: ${LANDSLIDE_LINK}\n\n`;

/** Never from the text of the error. */
function reasonOf(error: unknown): NveFailureReason {
  if (error instanceof LandslideWarningsError) {
    return error.reason;
  }
  return error instanceof SectionWaitExpiredError ? 'timed out' : 'not available';
}

function messageName({ identifier, title }: LandslideMessage): string {
  return singleLineText(title)
    ?? (identifier === undefined ? 'Landslide warning with no title' : `Landslide warning number ${identifier.slice(identifier.lastIndexOf('.') + 1)}`);
}

/** One line for each message, at most `cap`, then how many more there are. */
function messageLines(messages: readonly LandslideMessage[], cap: number): string {
  const lines = messages.slice(0, cap).map(message => {
    const name = messageName(message);
    return `- ${OPENS_A_BLOCK.test(name) ? 'Warning: ' : ''}${name}\n`;
  }).join('');
  const more = messages.length - cap;
  return `${lines}\n${more > 0 ? `*…and ${more} more, not listed here.*\n\n` : ''}`;
}

function block(warning: LandslideWarning, detail: Detail, areaNote: string | undefined, alsoListed: boolean): string {
  const { colour, norwegianOnly } = warning;
  const severity = singleLineText(warning.severity);
  // The mark follows the colour, not the severity (G372).
  const mark =
    colour === 'red' ? '🔴' :
    colour === 'orange' ? '🟠' :
    colour === 'yellow' ? '🟡' : capSeverityEmoji(warning.severity);
  const level = colour ? `${capitalize(colour)}${severity ? ` (${severity})` : ''}` : severity;
  const inNorwegian = norwegianOnly ? ' (in Norwegian)' : '';
  const line = (label: string, value: string | undefined): string => (value ? `**${label}:** ${value}\n` : '');
  const prose = (label: string, value: string | undefined): string =>
    hasText(value) ? `\n**${label}:**\n${fenceRawText(value)}\n` : '';

  let output = `${mark} **${singleLineText(warning.event) ?? 'Landslide warning'}**${level ? ` — ${level}` : ''}\n\n---\n`;
  const headline = singleLineText(warning.headline);
  output += headline
    ? line(`Headline${inNorwegian}`, headline)
    : line('Headline (in Norwegian)', singleLineText(warning.title));
  output += line(`Type${inNorwegian}`, singleLineText(warning.typeName));
  output += `**Severity:** ${severity ?? 'Unknown'} | **Urgency:** ${singleLineText(warning.urgency) ?? 'Unknown'} | **Certainty:** ${singleLineText(warning.certainty) ?? 'Unknown'}\n`;
  output += line(`Area${inNorwegian}`, singleLineText(warning.area));
  output += line('Area (Norwegian text, may be newer)', singleLineText(warning.areaNorwegian));
  output += line('Area note', areaNote);
  output += line('Issued', formatPublishedTime(warning.sent));
  output += line('Onset', formatPublishedTime(warning.onset));
  output += line('Expires', formatPublishedTime(warning.expires) ??
    (warning.otherExpires ? undefined : `not ${warning.expires === undefined ? 'given' : 'clear'}, so this warning is still listed`));
  // Why a warning is still here after the end above it: one is dropped only when every language has ended.
  output += line(
    `Expires (${norwegianOnly ? 'English' : 'Norwegian'} text)`,
    warning.otherExpires && (formatPublishedTime(warning.otherExpires.at) ?? 'not clear, so this warning is still listed')
  );
  output += line("Also in MeteoAlarm's list", alsoListed ? 'yes, the same message' : undefined);

  // The title alone says little, so the prose prints at standard too.
  output += prose(`Description${inNorwegian}`, warning.description);
  output += detail === 'full' || !hasText(warning.description)
    ? prose('Description (in Norwegian)', warning.descriptionNorwegian)
    : '';
  output += prose(`Consequences${inNorwegian}`, warning.consequences);
  output += prose(`Instructions${inNorwegian}`, warning.instruction);
  return `${output}\n`;
}

function elsewhereLine(warning: LandslideWarning): string {
  const name = singleLineText(warning.headline) ?? messageName(warning);
  const area = singleLineText(warning.areaNorwegian);
  // The Norwegian text can name a place that the English title leaves out.
  const newer = area ? `${name.endsWith('.') ? '' : '.'} Norwegian text, may be newer: ${area}` : '';
  return `- ${warning.colour ? capitalize(warning.colour) : 'Warning'}: ${name}${newer}\n`;
}

function elsewhereLines(warnings: readonly LandslideWarning[]): string {
  const rest = warnings.slice(LINE_CAP);
  const lines = warnings.slice(0, LINE_CAP).map(elsewhereLine).join('');
  // The limit does not grow at detail="full", so the rest never carries the hint to ask for it.
  return `${lines}\n${rest.length > 0 ? remainderNote(rest, 'warning', 'full', capSeverityRank, leftOutColours(rest)) : ''}`;
}

/** The parts of the answer for the settled read: its value, or its error. */
export function landslideParts(
  outcome: { ok: true; value: LandslideList } | { ok: false; error: unknown },
  { latitude, longitude, detail, alsoListed, nowMs }: LandslideView
): LandslideParts {
  if (!outcome.ok) {
    return { topLine: '', section: HEADING + failedFeed(reasonOf(outcome.error)), footer: '', allClear: 'unread' };
  }

  const { unread, notCounted } = outcome.value;
  const warnings = currentLandslides(outcome.value.warnings, nowMs);
  if (warnings.length + unread.length + notCounted.length === 0) {
    return { topLine: '', section: HEADING + NOTHING_LISTED, footer: FOOTER, allClear: 'keep' };
  }

  const { over, uncertain, near, elsewhere } = groupLandslides(warnings, latitude, longitude, NEAR_OUTLINE_KM);
  const forPoint = [...over, ...uncertain, ...near].sort(compareByColourThenSeverity);

  let section = HEADING + COVERAGE_NOTE;
  section += forPoint.length > 0
    ? `**For your point: ${forPoint.length}** (${colourCounts(forPoint)})\n\n`
    : `**For your point: none drawn over it or within ${NEAR_OUTLINE_KM} km${unread.length > 0 ? ' among the warnings we could read' : ''}. This is not an all-clear.**\n\n`;
  section += nearCountLine(near.length, NEAR_OUTLINE_KM);
  section += uncertainCountLine(uncertain.length);

  const showsTexts = detail !== 'summary';
  if (showsTexts) {
    const cap = detail === 'full' ? FULL_DISPLAY_CAP : STANDARD_DISPLAY_CAP;
    // Each kind has the whole display limit for itself, so none takes the place of a warning drawn over the point.
    const shown = new Set([over, uncertain, near].flatMap(group => group.slice(0, cap)));
    const areaNote = (warning: LandslideWarning): string | undefined =>
      uncertain.includes(warning) ? UNCERTAIN_AREA_NOTE : near.includes(warning) ? nearAreaNote(NEAR_OUTLINE_KM) : undefined;
    section += forPoint
      .filter(warning => shown.has(warning))
      .map(warning => block(warning, detail, areaNote(warning), alsoListed.has(warning.identifier)))
      .join('');
    const rest = forPoint.filter(warning => !shown.has(warning));
    section += rest.length > 0 ? remainderNote(rest, 'warning', detail, capSeverityRank, leftOutColours(rest)) : '';
  }

  if (unread.length > 0) {
    section += unread.length === 1
      ? '⚠️ **1 landslide warning could not be read, so it may apply to your point. This is not an all-clear.**\n\n'
      : `⚠️ **${unread.length} landslide warnings could not be read, so they may apply to your point. This is not an all-clear.**\n\n`;
    section += showsTexts ? messageLines(unread, LANDSLIDE_MAX_ITEMS) : '';
  }
  if (elsewhere.length > 0) {
    section += `**Elsewhere in Norway: ${elsewhere.length}** (${colourCounts(elsewhere)})\n`;
    section += showsTexts ? elsewhereLines(elsewhere) : '\n';
  }
  if (notCounted.length > 0) {
    const one = notCounted.length === 1;
    section += showsTexts
      ? `*Not counted as ${one ? 'a warning, by its' : 'warnings, by their'} own marking:*\n${messageLines(notCounted, LINE_CAP)}`
      : `*${notCounted.length} ${one ? 'message is not counted as a warning, by its' : 'messages are not counted as warnings, by their'} own marking.*\n\n`;
  }
  section += CLOSING;

  const more = unread.length > 0 ? ` ${unread.length} more could not be read and may apply.` : '';
  const top = forPoint.length > 0
    ? `⚠️ **NVE landslide warnings for your point: ${forPoint.length}** (${colourCounts(forPoint)}).${more}`
    : unread.length > 0
      ? `⚠️ **NVE landslide warnings that could not be read and may apply to your point: ${unread.length}.**`
      : '';
  const missing = forPoint.length > 0 ? 'the warnings themselves' : unread.length === 1 ? 'its title' : 'their titles';
  const pointer = showsTexts ? 'Details below.' : `Use detail="standard" or detail="full" for ${missing}.`;
  return {
    topLine: top && `${top} ${pointer}\n\n`,
    ...(top && !showsTexts ? { topLineBesideHint: `${top}\n\n` } : {}),
    section,
    footer: FOOTER,
    allClear: warnings.length > 0 ? 'listed' : unread.length > 0 ? 'unread' : 'notNormal'
  };
}
