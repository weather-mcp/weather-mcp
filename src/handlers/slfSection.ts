/**
 * The texts on avalanche danger in the Swiss answers of `get_alerts` (SLF, `src/services/slfBulletin.ts`). Pure: the
 * outcome of the read and the clock go in, and the parts of the answer come out, in the form of the Norwegian ones.
 *
 * **Contract, six states with six texts:** a level; none for this region while others have one; no bulletin in force;
 * outside all regions; "no snow" or "no rating" in place of a level; could not be read. Each of the last five says that
 * it is not an all-clear. Level 1 is explained as the lowest rating and not as "no danger". A failure is a stated line
 * and no error result, because the weather answer beside it stands.
 *
 * All levels of a day are shown, the highest first. A bulletin whose validity is over is shown with a line that says
 * so, because hiding a level would be worse. The same line stands when there is no level, and then "in force" is not said. The slopes and heights stand in SLF's own sentence, in metres in every
 * unit setting. No word, colour or advice of this server is put to a level.
 *
 * Upstream text is one line, behind a label of ours. A list line that could open a block of its own gets a word of
 * ours in front (`withList`, G203).
 */

import { SlfBulletinError, type SlfFailureReason } from '../services/slfBulletin.js';
import { SectionWaitExpiredError } from '../utils/boundedSection.js';
import {
  SLF_ATTRIBUTION,
  SLF_BULLETIN_LINK,
  type SlfAnswer,
  type SlfLevel,
  type SlfPeriod,
  type SlfProblemText,
  type SlfRated,
  type SlfValidity
} from '../utils/slfBulletin.js';
import type { TimeFormat } from '../config/units.js';
import { clockText } from '../utils/timezone.js';
import { withList, type AvalancheParts } from './avalancheSection.js';

const HEADING = '## Avalanche danger (SLF)\n\n';
const FOOTER = `*${SLF_ATTRIBUTION}*\n`;
const UNREAD_TEXT = "SLF's avalanche bulletin";
const NO_ALL_CLEAR = `This is not an all-clear. SLF's bulletin: ${SLF_BULLETIN_LINK}`;

export const PERIOD_TEXT: Record<SlfPeriod, string> = {
  all_day: 'all day',
  earlier: 'earlier in the day',
  later: 'as the day progresses',
  unknown: 'time of day not given here'
};

const SWISS_TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Zurich',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});

/** "2026-12-27 17:00" or "2026-12-27 5:00 PM", in Switzerland. */
function swissTime(ms: number, timeFormat: TimeFormat): string {
  const parts = SWISS_TIME.formatToParts(ms);
  const part = (type: string): string => parts.find(one => one.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')} ${clockText(`${part('hour')}:${part('minute')}`, timeFormat)}`;
}

/** "3 Considerable (3-)". */
const levelText = ({ level, name, subLevel }: SlfLevel): string => `${level} ${name}${subLevel === undefined ? '' : ` (${subLevel})`}`;

/** The line when none of the validities holds now, because all are over or have not begun; else ''. `look`: where to look. */
export function clockLine(validities: readonly SlfValidity[], nowMs: number, look = "Look at SLF's page."): string {
  const state = validities.some(({ startMs, endMs }) => nowMs >= startMs && nowMs < endMs)
    ? undefined
    : validities.every(({ endMs }) => nowMs >= endMs)
      ? 'is no longer valid'
      : validities.every(({ startMs }) => nowMs < startMs)
        ? 'is not valid yet'
        : 'is not valid now';
  return state === undefined ? '' : `⚠️ *By this computer's clock this bulletin ${state}. ${look}*\n`;
}

function problemLine({ name, period, levelWord, coreZone }: SlfProblemText): string {
  const level = levelWord === undefined ? 'Danger level for this problem: not given here.' : `Danger level "${levelWord}" for this problem.`;
  return `${name ?? 'Avalanche problem'}, ${PERIOD_TEXT[period]}. ${coreZone ?? `${level} Slopes and heights: not given here.`}`;
}

/** SLF's danger texts. Problems that follow each other share an equal text; it names its problems unless it is for all. */
function descriptions(problems: readonly SlfProblemText[]): string {
  const groups: Array<{ text: string; names: string[]; size: number }> = [];
  let previous: string | undefined;
  for (const { name, comment } of problems) {
    if (comment !== undefined) {
      if (comment !== previous) {
        groups.push({ text: comment, names: [], size: 0 });
      }
      const group = groups[groups.length - 1];
      group.names.push(name ?? 'Avalanche problem');
      group.size++;
    }
    previous = comment;
  }
  return groups
    .map(({ text, names, size }) => `**Danger description${size === problems.length ? '' : ` (${names.join(', ')})`}:** ${text}\n`)
    .join('');
}

function closingText({ problems }: SlfRated, detail: string): string {
  const scale = `SLF's scale runs from 1 Low to 5 Very high. Level 1 is the lowest rating, not "no danger".`;
  if (detail === 'summary') {
    return `*${scale} Not all of SLF's bulletin is shown here (only the levels). The whole bulletin: ${SLF_BULLETIN_LINK}*\n\n`;
  }
  const none = problems.items.length + problems.leftOut === 0
    ? ' No avalanche problem is listed above, which does not mean that there is no danger.'
    : '';
  return (
    `*${scale} Other slopes than those named can be dangerous too. Not all of SLF's bulletin is shown here ` +
    `(its outlook, snowpack and weather texts are missing).${none} The whole bulletin: ${SLF_BULLETIN_LINK}*\n\n`
  );
}

function ratedSection(answer: SlfRated, detail: string, nowMs: number, timeFormat: TimeFormat): string {
  const { region, levels, words, mayBeHigher, startMs, endMs, publishedMs, problems } = answer;
  let output = `**Region:** ${region}. The level is for the whole region, not for your exact point or for one slope.\n\n`;
  output += levels.map(level => `**Danger level: ${levelText(level)}**, ${PERIOD_TEXT[level.period]}\n`).join('');
  output += words.map(({ word, period }) => `**SLF's entry also says "${word}"**, ${PERIOD_TEXT[period]}\n`).join('');
  if (mayBeHigher) {
    output += '*Another level for this region could not be read, so the danger may be higher.*\n';
  }
  if (answer.isBesideDoubt) {
    output += '*Your point is on the edge of another warning region, and a level of that region could not be read, so the danger may be higher.*\n';
  }
  output += `**Valid:** ${swissTime(startMs, timeFormat)} to ${swissTime(endMs, timeFormat)} Swiss time\n`;
  output += clockLine([answer], nowMs);
  if (detail !== 'summary') {
    output = withList(output, 'Avalanche problems', 'Problem', { items: problems.items.map(problemLine), leftOut: problems.leftOut });
    output += descriptions(problems.items);
    output += publishedMs === undefined ? '' : `**Published:** ${swissTime(publishedMs, timeFormat)} Swiss time\n`;
  }
  return `${output.trimEnd()}\n\n${closingText(answer, detail)}`;
}

function topLine(answer: SlfRated, nowMs: number, timeFormat: TimeFormat): string {
  const levels = answer.levels.map(level => `${levelText(level)} ${PERIOD_TEXT[level.period]}`).join(', ');
  const note = clockLine([answer], nowMs) === '' ? '' : ' (see the note below)';
  const higher = answer.mayBeHigher || answer.isBesideDoubt ? ' (another level could not be read, so the danger may be higher)' : '';
  return `**Avalanche danger (SLF), ${answer.region}:** ${levels}${higher}, valid until ${swissTime(answer.endMs, timeFormat)} Swiss time${note}. Details below.\n\n`;
}

/** Never from the text of the error. */
function reasonOf(error: unknown): SlfFailureReason {
  if (error instanceof SlfBulletinError) {
    return error.reason;
  }
  return error instanceof SectionWaitExpiredError ? 'timed out' : 'not available';
}

function otherSection(answer: Exclude<SlfAnswer, SlfRated>, nowMs: number): string {
  switch (answer.state) {
    case 'unrated': {
      const clock = clockLine(answer.validities, nowMs);
      return (
        `ℹ️ **SLF's bulletin${clock === '' ? ' in force' : ''} has no avalanche danger level for ${answer.region}.** ` +
        `This does not mean that there is no danger. ${NO_ALL_CLEAR}\n\n${clock === '' ? '' : `${clock}\n`}`
      );
    }
    case 'noBulletin':
      return (
        'ℹ️ **SLF has no avalanche bulletin in force now.** In winter it publishes one every day; from early summer until autumn only ' +
        `after heavy snowfall. This does not mean that there is no danger. ${NO_ALL_CLEAR}\n\n`
      );
    case 'outside':
      return `ℹ️ **This point is outside all of SLF's warning regions, so there is no level for it.** ${NO_ALL_CLEAR}\n\n`;
    case 'wordOnly': {
      const clock = clockLine([answer], nowMs);
      const said = [...new Set(answer.words.map(({ word }) => `"${word}"`))].join(' and ');
      return `ℹ️ **SLF gives no avalanche danger level for ${answer.region}: its entry says ${said}.** ${NO_ALL_CLEAR}\n\n${clock === '' ? '' : `${clock}\n`}`;
    }
  }
}

/** The parts of the answer for the settled read: its value, or its error. `nowMs` is the clock after the last wait, `timeFormat` the form of the times. */
export function slfParts(
  outcome: { ok: true; value: SlfAnswer } | { ok: false; error: unknown },
  detail: 'summary' | 'standard' | 'full',
  nowMs: number,
  timeFormat: TimeFormat
): AvalancheParts {
  if (!outcome.ok) {
    return {
      topLine: '',
      section:
        `${HEADING}⚠️ **${UNREAD_TEXT} could not be read (${reasonOf(outcome.error)}), so a warning may be in force. ` +
        `This is not an all-clear.** Look here: ${SLF_BULLETIN_LINK}\n\n`,
      footer: '',
      allClear: 'unread',
      unreadText: UNREAD_TEXT
    };
  }
  const answer = outcome.value;
  return answer.state === 'rated'
    ? {
        topLine: topLine(answer, nowMs, timeFormat),
        section: HEADING + ratedSection(answer, detail, nowMs, timeFormat),
        footer: FOOTER,
        allClear: 'rated',
        unreadText: UNREAD_TEXT
      }
    : { topLine: '', section: HEADING + otherSection(answer, nowMs), footer: FOOTER, allClear: 'keep', unreadText: UNREAD_TEXT };
}
