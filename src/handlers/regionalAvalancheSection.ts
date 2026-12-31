/**
 * The texts on avalanche danger in the answers of `get_alerts` for Austria and Italy
 * (`src/services/regionalAvalanche.ts`). Pure: the one result of `regionalAnswer` and the clock after the last wait go in,
 * and the parts of the answer come out, in the form of the Norwegian and Swiss ones.
 *
 * **Contract, seven states with seven texts:** a level; none for this region while others have one; the bulletin is
 * over; outside all regions; "no snow" or "no rating" in place of a level; could not be read; Vorarlberg, which is not
 * read. Each of the last six says that it is not an all-clear. Level 1 is explained as the lowest rating and not as "no
 * danger". A failure is a stated line and no error result, because the weather answer beside it stands.
 *
 * In the evening AINEVA's latest bulletin is for tomorrow. Then today's level is the answer, and one line and a part of the
 * line at the top give that of the next bulletin, with its region when that is another one. When today's bulletin could
 * not be read, a line says so. These lines stand in every state and at every detail.
 *
 * All levels are shown, the highest first, each with its height and its time of day. A bulletin that is over for up to
 * 48 hours is shown with a line that says so, and "in force" is then not said. On an edge a level in force goes first, and
 * a higher one beside it that is over or has not begun is named in the line at the top and in the section, at every
 * detail (`higherNotInForce`), so that neither can hide the other. Heights are as published, with feet after
 * the metres where the server's distances are in miles. No word, colour or advice of this server is put to a level.
 *
 * Upstream text is one line, behind a label of ours. A list line that could open a block of its own gets a word of
 * ours in front (`withList`, G203).
 */

import { defaultUnitPreferences, type DistanceUnit, type TimeFormat } from '../config/units.js';
import { RegionalAvalancheError, type RegionalAvalancheFailureReason } from '../services/regionalAvalanche.js';
import { SectionWaitExpiredError } from '../utils/boundedSection.js';
import type {
  AvalancheService,
  NextBulletin,
  RegionalAnswer,
  RegionalHeights,
  RegionalLevel,
  RegionalProblem
} from '../utils/regionalAvalanche.js';
import type { SlfValidity } from '../utils/slfBulletin.js';
import { clockText } from '../utils/timezone.js';
import { heightsText, withList, type AvalancheParts } from './avalancheSection.js';
import { PERIOD_TEXT, clockLine } from './slfSection.js';

type Detail = 'summary' | 'standard' | 'full';
type Rated = Extract<RegionalAnswer, { state: 'rated' }>;
type NextRated = Extract<NextBulletin, { state: 'rated' }>;
type OnRegions = Exclude<RegionalAnswer, { state: 'outside' }>;

const NO_ALL_CLEAR = 'This is not an all-clear.';
const NOT_GIVEN = 'not given here';
const ALL_SLOPES = 8;
const MAY_BE_HIGHER = ' (another level could not be read, so the danger may be higher)';
const NOT_USABLE = "not usable in the service's English file.";
const IN_MARGIN = 'This point is just outside the outline of this region (0.5 km at most)';

/** Austria and Italy have the same time. */
const LOCAL_TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Vienna',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});

/** "2026-12-27" and "17:00", in Austria. */
function localParts(ms: number): { date: string; time: string } {
  const parts = LOCAL_TIME.formatToParts(ms);
  const part = (type: string): string => parts.find(one => one.type === type)?.value ?? '';
  return { date: `${part('year')}-${part('month')}-${part('day')}`, time: `${part('hour')}:${part('minute')}` };
}

function localTime(ms: number, timeFormat: TimeFormat): string {
  const { date, time } = localParts(ms);
  return `${date} ${clockText(time, timeFormat)}`;
}

const lookAt = ({ link }: AvalancheService): string => `Look at the service's page: ${link}`;

/** `undefined` when the bulletin gives none. */
function heightsOf(heights: RegionalHeights, distance: DistanceUnit): string | undefined {
  if (heights === 'none') {
    return undefined;
  }
  if (heights === 'unreadable') {
    return NOT_GIVEN;
  }
  const { from, to } = heights;
  if (from !== 'treeline' && to !== 'treeline') {
    return heightsText({ from, to }, distance);
  }
  const limit = (word: string, value: number | 'treeline' | undefined): string | undefined =>
    value === undefined ? undefined
      : value === 'treeline' ? `${word} the tree line`
        : heightsText(word === 'above' ? { from: value } : { to: value }, distance);
  return [limit('above', from), limit('below', to)].filter(Boolean).join(' and ');
}

/** The heights of a level. One without any says so only when another level of the same time of day is beside it. */
function levelHeights(level: RegionalLevel, levels: readonly RegionalLevel[], distance: DistanceUnit): string | undefined {
  const isAlone = !levels.some(other => other !== level && other.period === level.period);
  const text = heightsOf(level.heights, distance) ?? (isAlone ? undefined : NOT_GIVEN);
  return text === NOT_GIVEN ? `heights: ${NOT_GIVEN}` : text;
}

/** All levels in one line: "3 Considerable above 2,200 m, 2 Moderate below 2,200 m". Times of day only when not all are "all day". */
function levelsText(levels: readonly RegionalLevel[], distance: DistanceUnit): string {
  const allDay = levels.every(({ period }) => period === 'all_day');
  return levels
    .map(level => {
      const heights = levelHeights(level, levels, distance);
      const place = heights === undefined ? '' : heights.endsWith(NOT_GIVEN) ? ` (${heights.replace(':', '')})` : ` ${heights}`;
      return `${level.level} ${level.name}${place}${allDay ? '' : ` ${PERIOD_TEXT[level.period]}`}`;
    })
    .join(', ');
}

function problemLine({ name, period, levelWord, slopes, heights }: RegionalProblem, distance: DistanceUnit): string {
  const facing = slopes === undefined ? NOT_GIVEN : slopes.length === ALL_SLOPES ? 'all directions' : slopes.join(', ');
  return (
    `${name ?? 'Avalanche problem'}, ${PERIOD_TEXT[period]}${levelWord === undefined ? '' : `, level ${levelWord}`}. ` +
    `Slopes facing: ${facing}. Heights: ${heightsOf(heights, distance) ?? NOT_GIVEN}.`
  );
}

function closingText({ bulletin: { problems }, region: { service } }: Rated, detail: Detail): string {
  const scale = 'The scale runs from 1 Low to 5 Very high. Level 1 is the lowest rating, not "no danger".';
  if (detail === 'summary') {
    return `*${scale} Not all of the bulletin is shown here (only the levels). The whole bulletin: ${service.link}*\n\n`;
  }
  const none = problems.items.length + problems.leftOut === 0
    ? ' No avalanche problem is listed above, which does not mean that there is no danger.'
    : '';
  return (
    `*${scale} Other slopes than those named can be dangerous too. Not all of the bulletin is shown here ` +
    `(its snowpack, weather and outlook texts are missing).${none} The whole bulletin: ${service.link}*\n\n`
  );
}

/** The line on a file of today that could not be read. It names the service when the answer is on the region of another one. */
function todayUnreadLines({ todayUnread = [], region }: OnRegions): string {
  return todayUnread
    .map(({ service, reason }) =>
      `⚠️ **The bulletin${service === region.service ? '' : ` of the ${service.title}`} for today could not be read (${reason}), ` +
      `so a warning may be in force now. ${NO_ALL_CLEAR}** Look here: ${service.link}\n`)
    .join('');
}

const isOtherRegion = (next: NextBulletin, { region }: OnRegions): boolean => next.region.id !== region.id;

/** The line on the next bulletin. */
function nextLine(answer: OnRegions, distance: DistanceUnit, timeFormat: TimeFormat): string {
  const { next } = answer;
  if (next === undefined) {
    return '';
  }
  const { name, service } = next.region;
  if (next.state !== 'rated') {
    const region = isOtherRegion(next, answer) ? `${name} (${service.area}), at the edge of which this place also is,` : 'this region';
    return `*The next bulletin is out, but no level for ${region} could be read from it. ${NO_ALL_CLEAR} ${lookAt(service)}*\n`;
  }
  const { levels, startMs, endMs } = next.bulletin;
  const where = isOtherRegion(next, answer) ? `, for ${name} (${service.area}), at the edge of which this place also is` : '';
  const second = next.others
    .map(others => ` The file has a second bulletin for this region, with other levels: ${levelsText(others, distance)}. The more cautious one is given.`)
    .join('');
  const beside = next.beside
    .map(other => ` This place is also at the edge of ${other.region.name} (${other.region.service.area}), which has ${levelsText(other.levels, distance)} until ${localTime(other.endMs, timeFormat)}.`)
    .join('');
  return (
    `**Next bulletin${where}, valid from ${localTime(startMs, timeFormat)} to ${localTime(endMs, timeFormat)} local time:** ${levelsText(levels, distance)}` +
    `${next.mayBeHigher ? MAY_BE_HIGHER : ''}. Its texts are not shown here.${second}${beside}\n`
  );
}

/** The end of the line at the top: the levels of the next bulletin. */
function nextInTopLine(next: NextRated, answer: Rated, timeFormat: TimeFormat): string {
  const { levels, startMs } = next.bulletin;
  const from = startMs === answer.bulletin.endMs ? 'from then' : `from ${localTime(startMs, timeFormat)}`;
  const where = isOtherRegion(next, answer) ? ` (for ${next.region.name}, at the edge too)` : '';
  const higher = next.beside
    .filter(({ isHigher }) => isHigher)
    .map(({ region, levels: others, endMs }) => ` (${region.name}, at the edge too, has ${levelsText(others, 'km')} until ${localTime(endMs, timeFormat)})`)
    .join('');
  return `; ${from}${where} ${levelsText(levels, 'km')}${next.mayBeHigher ? MAY_BE_HIGHER : ''}${higher}`;
}

/** The lines on a region beside this one with a higher level that is over or has not begun. */
function higherLines({ higherNotInForce }: Rated, nowMs: number, distance: DistanceUnit, timeFormat: TimeFormat): string {
  return higherNotInForce
    .map(({ region: { name, service }, bulletin: { levels, startMs, endMs }, others }) => {
      const second = others
        .map(other => ` Its file has a second bulletin for that region, with other levels: ${levelsText(other, distance)}. The more cautious one is given.`)
        .join('');
      const clock = nowMs < startMs
        ? `is valid from ${localTime(startMs, timeFormat)} local time`
        : `ended on ${localTime(endMs, timeFormat)} local time, and no newer one in force was read, so the danger may be higher than the level above`;
      return (
        `⚠️ *This place is also at the edge of ${name} (${service.area}), whose bulletin has ${levelsText(levels, distance)}.${second} ` +
        `By this computer's clock that bulletin ${clock}. ${lookAt(service)}*\n`
      );
    })
    .join('');
}

/** The same at the end of the line at the top, which can be read alone. */
function higherInTopLine({ higherNotInForce }: Rated, nowMs: number, timeFormat: TimeFormat): string {
  return higherNotInForce
    .map(({ region, bulletin: { levels, startMs, endMs } }) => {
      const text = levelsText(levels, 'km');
      return `; ${region.name}, at the edge too, ${nowMs < startMs ? `has ${text} from ${localTime(startMs, timeFormat)}` : `had ${text} until ${localTime(endMs, timeFormat)}, no longer valid`}`;
    })
    .join('');
}

function ratedSection(answer: Rated, detail: Detail, nowMs: number, distance: DistanceUnit, timeFormat: TimeFormat): string {
  const { region, bulletin, mayBeHigher, sameLevel, others } = answer;
  const { levels, words, startMs, endMs, publishedMs, problems, highlights, comment, unusableTexts = [] } = bulletin;
  const where = (heights: string | undefined, period: keyof typeof PERIOD_TEXT): string =>
    [heights, PERIOD_TEXT[period]].filter(Boolean).join(', ');
  let output = `**Region:** ${region.name}. The level is for the whole region, not for your exact point or for one slope.\n\n`;
  output += levels
    .map(level => `**Danger level: ${level.level} ${level.name}**, ${where(levelHeights(level, levels, distance), level.period)}\n`)
    .join('');
  output += words
    .map(({ word, period, heights }) => `**The bulletin also says "${word}"**, ${where(heightsOf(heights, distance), period)}\n`)
    .join('');
  if (mayBeHigher) {
    output += '*Another level for this place could not be read, so the danger may be higher.*\n';
  }
  for (const { region: other, levels: same } of sameLevel) {
    const places = same.map(level => where(levelHeights(level, same, distance), level.period)).join('; ');
    output += `*This place is also at the edge of ${other.name} (${other.service.area}), which has ${same[0].level} ${same[0].name} too: ${places}.*\n`;
  }
  output += `**Valid:** ${localTime(startMs, timeFormat)} to ${localTime(endMs, timeFormat)} local time\n`;
  output += clockLine([bulletin], nowMs, lookAt(region.service)) + higherLines(answer, nowMs, distance, timeFormat);
  output += todayUnreadLines(answer) + nextLine(answer, distance, timeFormat);
  output += others
    .map(other => `*The same file has a second bulletin for this region, with other levels: ${levelsText(other, distance)}. The more cautious one is shown.*\n`)
    .join('');
  output += answer.inMargin ? `*${IN_MARGIN}, so the level of the region is shown.*\n` : '';
  if (detail !== 'summary') {
    output = withList(output, 'Avalanche problems', 'Problem', {
      items: problems.items.map(problem => problemLine(problem, distance)),
      leftOut: problems.leftOut
    });
    const textLine = (label: string, name: 'highlights' | 'comment', text: string | undefined): string =>
      unusableTexts.includes(name) ? `**${label}:** ${NOT_USABLE}\n` : text === undefined ? '' : `**${label}:** ${text}\n`;
    output += textLine('In short', 'highlights', highlights) + textLine('Danger description', 'comment', comment);
    output += publishedMs === undefined ? '' : `**Published:** ${localTime(publishedMs, timeFormat)} local time\n`;
  }
  return `${output.trimEnd()}\n\n${closingText(answer, detail)}`;
}

/** Metres only: the feet stand in the section. */
function topLine(answer: Rated, nowMs: number, timeFormat: TimeFormat): string {
  const { region, bulletin, mayBeHigher, next } = answer;
  const higher = mayBeHigher ? MAY_BE_HIGHER : '';
  const note = clockLine([bulletin], nowMs) === '' ? '' : ' (see the note below)';
  // Without today's file the level is that of the next bulletin: the line itself says so, because it can be read alone.
  const notToday = answer.todayUnread && nowMs < bulletin.startMs;
  const from = notToday ? `valid from ${localTime(bulletin.startMs, timeFormat)} to` : 'valid until';
  const today = notToday ? '; the bulletin for today could not be read' : '';
  return (
    `**Avalanche danger (${region.service.area}), ${region.name}:** ${levelsText(bulletin.levels, 'km')}${higher}, ` +
    `${from} ${localTime(bulletin.endMs, timeFormat)} local time${today}${note}${next?.state === 'rated' ? nextInTopLine(next, answer, timeFormat) : ''}${higherInTopLine(answer, nowMs, timeFormat)}. Details below.\n\n`
  );
}

/** Never from the text of the error. Without a failed read the file came, and could not be understood for the region. */
function reasonOf(failure: { error: unknown } | undefined): RegionalAvalancheFailureReason {
  if (failure === undefined) {
    return 'unreadable answer';
  }
  if (failure.error instanceof RegionalAvalancheError) {
    return failure.error.reason;
  }
  return failure.error instanceof SectionWaitExpiredError ? 'timed out' : 'not available';
}

/** The lines that follow the text of a state without a level, each in a paragraph of its own. */
function linesAfter(answer: RegionalAnswer, distance: DistanceUnit, timeFormat: TimeFormat): string {
  if (answer.state === 'outside') {
    return '';
  }
  const lines = todayUnreadLines(answer) + nextLine(answer, distance, timeFormat) + (answer.inMargin ? `*${IN_MARGIN}.*\n` : '');
  return lines.replaceAll('\n', '\n\n');
}

function otherSection(answer: Exclude<RegionalAnswer, Rated>, nowMs: number): string {
  if (answer.state === 'outside') {
    if (answer.inItaly) {
      return (
        'ℹ️ **This point is outside all regions of the avalanche warning services that this server reads in Italy (the Alps), ' +
        `so there is no level for it.** ${NO_ALL_CLEAR} For the Apennines and Sicily look here: https://meteomont.carabinieri.it\n\n`
      );
    }
    return (
      'ℹ️ **This point is outside all regions of the Austrian avalanche warning services, so there is no level for it.** ' +
      `${NO_ALL_CLEAR} The services: https://www.avalanches.org\n\n`
    );
  }
  const { region } = answer;
  const { service } = region;
  const bulletinHere = `${NO_ALL_CLEAR} Bulletin: ${service.link}\n\n`;
  const withClock = (clock: string): string => (clock === '' ? '' : `${clock}\n`);
  switch (answer.state) {
    case 'noLevel': {
      const clock = clockLine(answer.validities, nowMs, lookAt(service));
      return (
        `ℹ️ **The bulletin of the ${service.title}${clock === '' ? ' in force' : ''} has no avalanche danger level for ${region.name}.** ` +
        `This does not mean that there is no danger. ${bulletinHere}${withClock(clock)}`
      );
    }
    case 'over': {
      const [of, now] = answer.othersNewer ? [` for ${region.name}`, 'for it now'] : ['', 'now'];
      return (
        `ℹ️ **The last avalanche bulletin of the ${service.title}${of} ended on ${localParts(answer.endMs).date}, and none is in force ${now}.** ` +
        `This does not mean that there is no danger. ${bulletinHere}`
      );
    }
    case 'wordOnly': {
      const said = [...new Set(answer.bulletin.words.map(({ word }) => `"${word}"`))].join(' and ');
      return (
        `ℹ️ **The ${service.title} gives no avalanche danger level for ${region.name}: its bulletin says ${said}.** ` +
        `${bulletinHere}${withClock(clockLine([answer.bulletin], nowMs, lookAt(service)))}`
      );
    }
    case 'notRead':
      return (
        `⚠️ **This place is in ${service.area} (${region.name}). This server does not read ${service.area}'s avalanche bulletin, ` +
        `so a warning may be in force. ${NO_ALL_CLEAR}** Look here: ${service.link}\n\n`
      );
    case 'unread':
      return (
        `⚠️ **The avalanche bulletin of the ${service.title} could not be read (${reasonOf(answer.failure)}), so a warning may be in force. ` +
        `${NO_ALL_CLEAR}** Look here: ${service.link}\n\n`
      );
  }
}

/** The sentence after "No active weather alert", where nothing failed and the bulletin says nothing for now. */
function quietTextOf(answer: RegionalAnswer, nowMs: number): string | undefined {
  const notNow = (service: AvalancheService, validities: readonly SlfValidity[]): string => {
    // In force, so it is the next bulletin that takes the ✅ away.
    if (answer.state !== 'outside' && answer.next?.state === 'unread' && validities.some(({ startMs, endMs }) => nowMs >= startMs && nowMs < endMs)) {
      return `The next avalanche bulletin of the ${answer.next.region.service.title} could not be read, so this is not an all-clear.`;
    }
    const state = validities.every(({ endMs }) => nowMs >= endMs) ? 'over' : validities.every(({ startMs }) => nowMs < startMs) ? 'not valid yet' : 'not valid now';
    return `The avalanche bulletin of the ${service.title} is ${state}, so this is not an all-clear.`;
  };
  if (answer.allClear !== 'unread') {
    return undefined;
  }
  switch (answer.state) {
    case 'over':
      return notNow(answer.region.service, []);
    case 'noLevel':
      return notNow(answer.region.service, answer.validities);
    case 'wordOnly':
      return notNow(answer.region.service, [answer.bulletin]);
    case 'notRead':
      return `${answer.region.service.area}'s avalanche bulletin is not read here, so this is not an all-clear.`;
    default:
      return undefined;
  }
}

function headingName(answer: RegionalAnswer): string {
  if (answer.state === 'outside') {
    return answer.inItaly ? 'Italy' : 'Austria';
  }
  const { service } = answer.region;
  return answer.state === 'notRead' ? service.area : service.title;
}

const creditLine = ({ credit, link }: AvalancheService): string =>
  `*Avalanche danger: ${credit}, ${link} (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). Not all fields shown; ` +
  'this server picks the region and takes out the HTML marks. Not an official publication of the service.*\n';

/** The parts of the answer. `timeFormat` is the form of the times; `distance` decides only on the feet. */
export function regionalAvalancheParts(
  answer: RegionalAnswer,
  detail: Detail,
  nowMs: number,
  timeFormat: TimeFormat,
  distance: DistanceUnit = defaultUnitPreferences.distance
): AvalancheParts {
  const isRated = answer.state === 'rated';
  const quietText = quietTextOf(answer, nowMs);
  return {
    topLine: isRated ? topLine(answer, nowMs, timeFormat) : '',
    section: `## Avalanche danger (${headingName(answer)})\n\n${isRated ? ratedSection(answer, detail, nowMs, distance, timeFormat) : otherSection(answer, nowMs) + linesAfter(answer, distance, timeFormat)}`,
    footer: answer.credited.map(creditLine).join(''),
    allClear: answer.allClear,
    ...(answer.state === 'unread' ? { unreadText: `The avalanche bulletin of the ${answer.region.service.title}` } : {}),
    ...(quietText === undefined ? {} : { quietText })
  };
}
