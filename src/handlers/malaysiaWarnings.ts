/**
 * The Malaysian answer of `get_alerts`: MET Malaysia's national warning list (`src/services/metMalaysiaWarnings.ts`), judged
 * by `src/utils/malaysiaWarnings.ts` and written here.
 *
 * **Contract.** A failed read propagates, as in Japan. Nothing that MET Malaysia lists is left out without a word: each bulletin
 * is a warning, a line, or in the count of rows that could not be read, and a warning past the display limit is named.
 *
 * **Never a ✅.** The list has held an old warning before and could not be compared with MET Malaysia's own site, so an empty
 * one proves nothing. **Never a word on the point either**: the areas stand in free text, in several forms, and a wrong "not
 * for you" is the worst answer. So every bulletin is shown for every Malaysian point, under a line that says so.
 *
 * The list has no severity, so there is no colour and no rank of ours. A line starts with a word of ours or a mark, prose
 * stands in a fence (G116, G203).
 */

import type { MetMalaysiaWarningsService } from '../services/metMalaysiaWarnings.js';
import {
  MALAYSIA_WARNINGS_CREDIT,
  MALAYSIA_WARNINGS_LINK,
  MALAYSIA_WARNINGS_MAX_ROWS,
  hasMalaysiaDoubt,
  malaysiaTime,
  malaysiaWarningsAt,
  type MalaysiaBulletin,
  type MalaysiaDoubts,
  type MalaysiaEnd,
  type MalaysiaEndTime,
  type MalaysiaWarning,
  type MalaysiaWarningsNow
} from '../utils/malaysiaWarnings.js';
import { prependLocationLine, type ResolvedLocation } from '../utils/locationResolver.js';
import { warningIds, withAlertNote } from '../utils/unreadParts.js';
import { fenceRawText, singleLineText } from '../utils/upstreamText.js';
import { FULL_DISPLAY_CAP, STANDARD_DISPLAY_CAP, formatPublishedTime, hasText, type Detail } from './alertText.js';

type HandlerResult = { content: Array<{ type: string; text: string }> };

export type MalaysiaWarningsReader = Pick<MetMalaysiaWarningsService, 'getWarnings'>;

export async function handleMalaysiaWarnings(
  resolved: ResolvedLocation,
  service: MalaysiaWarningsReader,
  active_only: boolean,
  detail: Detail
): Promise<HandlerResult> {
  const list = await service.getWarnings();
  const now = malaysiaWarningsAt(list, Date.now());
  const { warnings, doubts } = now;

  let output = `# Weather Alerts — Malaysia\n\n`;
  output += `**Location:** ${resolved.latitude.toFixed(4)}, ${resolved.longitude.toFixed(4)}\n\n`;
  if (!active_only) {
    output += `*Note: historical alerts are not available for this region — showing current warnings only.*\n\n`;
  }
  output += headline(now);
  output += doubtLines(doubts);
  output += warningBlocks(warnings, detail);
  output += otherLines(now);
  if (warnings.length > 0) {
    output += `*MET Malaysia's list has no severity field. A category or stage, where there is one, stands in the heading.*\n\n`;
  }
  output += `---\n*${MALAYSIA_WARNINGS_CREDIT}*\n`;

  const answer = prependLocationLine({ content: [{ type: 'text', text: output }] }, resolved);
  const bulletins = warnings.map(({ bulletin }) => bulletin);
  return withAlertNote(answer, {
    parts: [{
      name: 'my',
      missing: 0,
      whole: !hasMalaysiaDoubt(doubts),
      // The list gives no identifier, so the whole bulletin is one
      shown: warningIds(bulletins, () => undefined),
      contents: warnings.map(({ bulletin: { periods, ...content }, end }) => ({
        text: JSON.stringify(content),
        areas: [],
        ...(end.state === 'certain' ? { endsMs: end.ms } : {}),
        alsoShown: periods
      }))
    }]
  });
}

function headline({ warnings, doubts }: MalaysiaWarningsNow): string {
  if (warnings.length === 0) {
    return (
      `ℹ️ **No warning in force was found in MET Malaysia's list. This is not an all-clear.**\n\n` +
      `*The list can be incomplete, so a warning can be missing here. Check MET Malaysia's own site: ${MALAYSIA_WARNINGS_LINK}. ` +
      `Earthquake, tsunami and river flood warnings are not in the list.*\n\n`
    );
  }
  // With a part of the list unread, no start is worked out, so a warning can also be one that is announced
  const mayBeAhead = warnings.some(({ starts }) => starts !== undefined) || doubts.trimmed || doubts.unreadable > 0;
  return (
    `⚠️ **${warnings.length} warning${warnings.length > 1 ? 's' : ''} in force${mayBeAhead ? ' or announced' : ''} in Malaysia**\n\n` +
    `*Matched at country level. MET Malaysia names the areas in the text. This server does not compare them with your point, so read them.*\n\n` +
    `*This list can be incomplete. This is not an all-clear for anything that is not in it. Earthquake, tsunami and river flood ` +
    `warnings are not in it. MET Malaysia's own site: ${MALAYSIA_WARNINGS_LINK}*\n\n`
  );
}

function doubtLines({ unreadable, trimmed, noCycloneRow, age }: MalaysiaDoubts): string {
  const lines: string[] = [];
  if (unreadable > 0) {
    lines.push(`${unreadable} ${unreadable > 1 ? 'entries' : 'entry'} in MET Malaysia's list could not be read, so a warning can be missing here.`);
  }
  if (trimmed) {
    lines.push(`MET Malaysia's list is longer than this server reads. Only the first ${MALAYSIA_WARNINGS_MAX_ROWS} entries were read, so a warning can be missing here.`);
  }
  if (noCycloneRow) {
    lines.push(`The entry on tropical cyclones, which MET Malaysia's list always had, is not there. The list may have been read while it was being written.`);
  }
  if (age === 'unknown') {
    lines.push(`No issue time in MET Malaysia's list can be used, so its age is not known. It may be an old list.`);
  } else if (age !== undefined) {
    lines.push(`The newest entry in MET Malaysia's list is ${Math.floor(age / 3_600_000)} hours old. The list may have stopped.`);
  }
  return lines.map(line => `⚠️ *${line} This is not an all-clear.*\n\n`).join('');
}

function warningBlocks(warnings: readonly MalaysiaWarning[], detail: Detail): string {
  if (warnings.length === 0) {
    return '';
  }
  if (detail === 'summary') {
    return (
      warnings.map(warningLine).join('') +
      `\n*The areas, and any further warnings in the same bulletin, are in the text of each warning. Use detail="standard" to read it.*\n\n`
    );
  }
  const cap = detail === 'full' ? FULL_DISPLAY_CAP : STANDARD_DISPLAY_CAP;
  const left = warnings.slice(cap);
  let output = warnings.slice(0, cap).map(warning => warningBlock(warning, detail)).join('');
  if (left.length > 0) {
    output += `**${left.length} more, without the text:**\n\n${left.map(warningLine).join('')}\n`;
    output += detail === 'standard'
      ? `*Use detail="full" to see more.*\n\n`
      : `*Read the others on MET Malaysia's own site: ${MALAYSIA_WARNINGS_LINK}*\n\n`;
  }
  return output;
}

/** The English field, or the Malay one with a word on it. */
function withStandIn(english: unknown, malay: unknown): string | undefined {
  const text = singleLineText(malay);
  return singleLineText(english) ?? (text === undefined ? undefined : `${text} (Malay)`);
}

const titleOf = ({ titleEn, titleBm }: MalaysiaBulletin): string | undefined => withStandIn(titleEn, titleBm);

const nameOf = (bulletin: MalaysiaBulletin): string =>
  withStandIn(bulletin.headingEn, bulletin.headingBm) ?? titleOf(bulletin) ?? 'Warning';

/** The title when the heading does not say the same. */
function otherTitle(bulletin: MalaysiaBulletin): string | undefined {
  const title = titleOf(bulletin);
  return title !== undefined && title.toLowerCase() !== nameOf(bulletin).toLowerCase() ? title : undefined;
}

function issuedText({ issued }: MalaysiaBulletin): string {
  return formatPublishedTime(malaysiaTime(issued)?.iso) ?? 'issue time not readable';
}

function endTimeText({ iso, readAs, textSays }: MalaysiaEndTime): string {
  const how = readAs === undefined ? '' : readAs === 'end of day' ? ', read as the end of that day' : ', read as 24 hours later';
  return `${formatPublishedTime(iso)}${how}${textSays ? `, but its text says "${textSays}"` : ''}`;
}

function endText(end: MalaysiaEnd): string {
  switch (end.state) {
    case 'certain':
      return endTimeText(end);
    case 'uncertain':
      return `${endTimeText(end)}, but not certain, because the list was not read whole`;
    case 'none':
      return end.last
        ? `MET Malaysia gives no end for a part of it; the last end it gives is ${endTimeText(end.last)}`
        : 'MET Malaysia gives no end';
    case 'unusable':
      return 'the end MET Malaysia gives cannot be used';
  }
}

const hasReadableText = ({ textEn, textBm }: MalaysiaBulletin): boolean => withStandIn(textEn, textBm) !== undefined;

function warningLine({ bulletin, end, starts, doubtedPart }: MalaysiaWarning): string {
  const title = otherTitle(bulletin);
  return (
    `- ⚠️ **${nameOf(bulletin)}**${title ? ` (${title})` : ''}. Issued: ${issuedText(bulletin)}.` +
    `${starts ? ` Starts: ${formatPublishedTime(starts.iso)}.` : ''} Valid to: ${endText(end)}.` +
    `${doubtedPart ? ` A part of it was valid to ${endTimeText(doubtedPart)}.` : ''}` +
    `${hasReadableText(bulletin) ? '' : ' MET Malaysia gives no text that can be read.'}\n`
  );
}

function warningBlock({ bulletin, end, starts, doubtedPart }: MalaysiaWarning, detail: Detail): string {
  const title = otherTitle(bulletin);
  let output = `⚠️ **${nameOf(bulletin)}**\n\n`;
  output += title ? `**Title:** ${title}\n` : '';
  output += `**Issued:** ${issuedText(bulletin)}\n`;
  output += starts ? `**Starts:** ${formatPublishedTime(starts.iso)}\n` : '';
  output += `**Valid to:** ${endText(end)}\n`;
  output += doubtedPart ? `**A part of it was valid to:** ${endTimeText(doubtedPart)}\n\n` : '\n';

  const { textEn, textBm, instructionEn, instructionBm } = bulletin;
  if (hasText(textEn)) {
    output += `${fenceRawText(textEn)}\n\n`;
  } else if (hasText(textBm)) {
    output += `**Text (Malay):**\n\n${fenceRawText(textBm)}\n\n`;
  } else {
    output += `*MET Malaysia gives no text that can be read. Look here: ${MALAYSIA_WARNINGS_LINK}*\n\n`;
  }
  if (hasText(instructionEn)) {
    output += `**Instruction:**\n\n${fenceRawText(instructionEn)}\n\n`;
  } else if (hasText(instructionBm)) {
    output += `**Instruction (Malay):**\n\n${fenceRawText(instructionBm)}\n\n`;
  }
  return detail === 'full' ? output + malayBlock(bulletin) : output;
}

/** The Malay fields that do not stand in for an English one already. */
function malayBlock({ headingEn, headingBm, textEn, textBm, instructionEn, instructionBm }: MalaysiaBulletin): string {
  let output = '';
  if (hasText(headingEn) && hasText(headingBm)) {
    output += `**Heading (Malay):** ${singleLineText(headingBm)}\n\n`;
  }
  if (hasText(textEn) && hasText(textBm)) {
    output += `**Text (Malay):**\n\n${fenceRawText(textBm)}\n\n`;
  }
  if (hasText(instructionEn) && hasText(instructionBm)) {
    output += `**Instruction (Malay):**\n\n${fenceRawText(instructionBm)}\n\n`;
  }
  return output;
}

/** What is in the list and is no warning in force, at every detail level: the whole text, because it can say more. */
function otherLines({ terminations, over, status }: MalaysiaWarningsNow): string {
  const wordsOf = ({ textEn, textBm, instructionEn, instructionBm }: MalaysiaBulletin): string =>
    [withStandIn(textEn, textBm) ?? 'no text that can be read', withStandIn(instructionEn, instructionBm)].filter(Boolean).join(' ');
  return [
    ...terminations.map(bulletin => `**Ended by MET Malaysia:** ${nameOf(bulletin)} (issued ${issuedText(bulletin)}): ${wordsOf(bulletin)}`),
    ...over.map(({ bulletin, end }) => {
      const title = otherTitle(bulletin);
      return `**Still in MET Malaysia's list, but over by its own time:** ${nameOf(bulletin)}${title ? ` (${title})` : ''}, ` +
        `issued ${issuedText(bulletin)}, valid to ${endTimeText(end)}: ${wordsOf(bulletin)}`;
    }),
    ...status.map(bulletin => `**Tropical cyclone status** (issued ${issuedText(bulletin)}): ${wordsOf(bulletin)}`)
  ].map(line => `${line}\n\n`).join('');
}
