/**
 * The texts on avalanche danger in the Norwegian answers of `get_alerts` (NVE, `src/services/avalancheForecast.ts`).
 * Pure: the outcome of the read goes in, and the parts of the answer come out.
 *
 * **Contract, five states with five texts:** rated; no rating in a region that is rated daily; no rating in one that
 * is not; outside all regions; could not be read. Each of the last four says that it is not an all-clear. Level 0 is
 * never printed, and level 1 is explained as the lowest rating and not as "no danger". A failure is a stated line and
 * no error result, because the weather answer beside it stands.
 *
 * No word, colour or advice of this server is put to a level. The slope directions and heights of a problem come here as
 * decoded values, never as codes. What `utils/avalancheForecast.ts` could not read, code 3 and contradictions included, is
 * "not given here", which does not claim that NVE gave nothing. NVE asks that nothing is left out, so every rated answer
 * says that not all is shown and has the link. Where a slope direction or height is shown, it also says that other slopes
 * can be dangerous, because a bulletin can warn in its text of slopes that are not in the code (Finnmarkskysten,
 * 2026-04-10). Where no problem is listed, it says that this does not mean that there is no danger.
 *
 * A main text, an advice or a name is one line; the Norwegian prose stands in a fence. A list line whose text could
 * open a block of its own gets a word of ours in front (G203). Each list has an empty line before and after it, because a
 * label right below an item is read as part of that item.
 */

import { defaultUnitPreferences, type DistanceUnit } from '../config/units.js';
import { AvalancheForecastError, type AvalancheFailureReason, type AvalancheForecast } from '../services/avalancheForecast.js';
import {
  AVALANCHE_ATTRIBUTION,
  AVALANCHE_LAST_SEASON,
  AVALANCHE_LINK,
  type AvalancheDay,
  type AvalancheProblem,
  type AvalancheRegion,
  type ProblemHeights,
  type RatedDay,
  type Shortened
} from '../utils/avalancheForecast.js';
import { SectionWaitExpiredError } from '../utils/boundedSection.js';
import { fenceRawText } from '../utils/upstreamText.js';

type Detail = 'summary' | 'standard' | 'full';

export interface AvalancheParts {
  /** One paragraph for above the headline when any day is rated, else ''. */
  topLine: string;
  /** The section with its heading. Never empty. */
  section: string;
  /** The credit, when a forecast was read, else ''. */
  footer: string;
  /** Whether an empty weather list may keep its ✅. Never a reason to add one. */
  allClear: 'keep' | 'rated' | 'unread';
  /** Whose bulletin could not be read, for the headline of an empty weather list. Left out, it is NVE's avalanche forecast. */
  unreadText?: string;
  /** The whole sentence that follows an empty weather list at `unread`, where "could not be read" is not what happened. */
  quietText?: string;
}

const HEADING = '## Avalanche danger (NVE)\n\n';
const DAY_NAMES = ['Today', 'Tomorrow', 'Day after tomorrow'];
const FOOTER = `*${AVALANCHE_ATTRIBUTION}*\n`;

/** One labelled line. The whole section makes its lines here, so their form is changed in one place. */
const field = (label: string, value: string | undefined): string => (value === undefined ? '' : `**${label}:** ${value}\n`);

/** What would open a heading, quote, list, rule, fence, table, link definition or HTML after a list mark. */
export const OPENS_A_BLOCK = /^(?:#{1,6}(?:\s|$)|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|`{3}|~{3}|(?:[-*_]\s*){3,}$|[><[|])/;

/** The text with exactly one empty line at its end. */
export const spaced = (text: string): string => (text.endsWith('\n\n') ? text : `${text}\n`);

/** `before` with the list after it, when there is one. */
export function withList(before: string, label: string, word: string, { items, leftOut }: Shortened<string>): string {
  if (items.length + leftOut === 0) {
    return before;
  }
  const lines = items.map(item => `- ${OPENS_A_BLOCK.test(item) ? `${word}: ` : ''}${item}\n`).join('');
  const rest = leftOut === 0 ? '' : `${items.length === 0 ? '' : '\n'}*${leftOut} more ${leftOut === 1 ? 'entry is' : 'entries are'} not shown here.*\n`;
  return `${spaced(before)}**${label}:**\n${lines}${rest}\n`;
}

const NOT_GIVEN = 'not given here';
const ALL_SLOPES = 8;
const NUMBER = new Intl.NumberFormat('en-US');

/** To 100 ft, so that the zone never gets smaller: a lower limit goes down, an upper limit up. By the exact foot, 0.3048 m. */
const lowerFeet = (metres: number): string => NUMBER.format(Math.floor(metres * 100 / 3048) * 100);
const upperFeet = (metres: number): string => NUMBER.format(Math.ceil(metres * 100 / 3048) * 100);

/** Metres as published, with feet after them where the server's distances are in miles. */
export function heightsText({ from, to }: ProblemHeights, distance: DistanceUnit): string {
  const feet = (text: string): string => (distance === 'mi' ? ` (about ${text} ft)` : '');
  if (from !== undefined && to !== undefined) {
    return `between ${NUMBER.format(from)} and ${NUMBER.format(to)} m${feet(`${lowerFeet(from)} to ${upperFeet(to)}`)}`;
  }
  if (to !== undefined) {
    return `below ${NUMBER.format(to)} m${feet(upperFeet(to))}`;
  }
  if (from === undefined) {
    return NOT_GIVEN;
  }
  return from === 0 ? 'all heights (above 0 m)' : `above ${NUMBER.format(from)} m${feet(lowerFeet(from))}`;
}

function problemLine({ name, text, slopes, heights = {} }: AvalancheProblem, distance: DistanceUnit): string {
  const said = [name, text].filter(Boolean).join(': ');
  const facing = slopes === undefined ? NOT_GIVEN : slopes.length === ALL_SLOPES ? 'all directions' : slopes.join(', ');
  return `${said}${/[.!?]$/.test(said) ? '' : '.'} Slopes facing: ${facing}. Heights: ${heightsText(heights, distance)}.`;
}

/**
 * What the closing line says of the parts that are not shown, over all problems of all days that are. A problem that was
 * left out is one that NVE has, so "no problem is listed" needs lists with nothing left out.
 */
function notShownText(days: readonly AvalancheDay[], detail: Detail): string {
  if (detail === 'summary') {
    return ' (only the levels).';
  }
  const lists = days.flatMap(day => (day.state === 'rated' ? [day.problems] : []));
  if (lists.every(({ items, leftOut }) => items.length + leftOut === 0)) {
    return '. No avalanche problem is listed above, which does not mean that there is no danger.';
  }
  const problems = lists.flatMap(({ items }) => items);
  if (!problems.some(({ slopes, heights }) => slopes ?? heights)) {
    return ' (heights and slope directions are missing).';
  }
  const whole = lists.every(({ leftOut }) => leftOut === 0) && problems.every(({ slopes, heights }) => slopes && heights);
  return `${whole ? '' : ' (some heights or slope directions are missing)'}. The heights and slope directions are where NVE sees each problem, and other slopes can be dangerous too.`;
}

const levelText = ({ level, levelName }: RatedDay): string => levelName ?? String(level);

function ratedBlock(day: RatedDay, name: string, detail: Detail, distance: DistanceUnit): string {
  let output = `**${name}, ${day.date}: ${levelText(day)}**${day.outlook ? ' (short outlook)' : ''}\n`;
  if (day.mayBeHigher) {
    output += '*Another entry for this day could not be read, so the level may be higher.*\n';
  }
  if (detail === 'summary') {
    return `${output}\n`;
  }
  output += field('Emergency note', day.emergency);
  output += field('Main message', day.mainText);
  output = withList(output, 'Avalanche problems', 'Problem', {
    items: day.problems.items.map(problem => problemLine(problem, distance)),
    leftOut: day.problems.leftOut
  });
  output = withList(output, "NVE's advice", 'Advice', day.advice);
  if (detail === 'full') {
    output = withList(output, 'Mountain weather', 'Weather', day.weather);
  }
  output += field('Published', day.published && `${day.published} (as published, no time zone given)`);
  if (detail === 'full') {
    const { assessment, snowSurface, weakLayers, activity, observations } = day.norwegian;
    const addProse = (label: string, text: string | undefined): void => {
      if (text !== undefined) {
        output = `${spaced(output)}**${label} (in Norwegian):**\n${fenceRawText(text)}\n`;
      }
    };
    addProse("NVE's assessment", assessment);
    addProse('Snow surface', snowSurface);
    addProse('Weak layers', weakLayers);
    addProse('Latest avalanche activity', activity);
    addProse('Latest observations', observations);
  }
  return spaced(output);
}

const regionName = ({ id, name }: AvalancheRegion): string => name ?? `NVE region ${id}`;

function notRatedLine(region: AvalancheRegion): string {
  const name = regionName(region);
  return region.type === 'A'
    ? `ℹ️ **No avalanche rating is published for today for ${name}.** NVE rates this region daily in winter (${AVALANCHE_LAST_SEASON}). ` +
      `A missing rating does not mean that there is no danger. This is not an all-clear. NVE's bulletins: ${AVALANCHE_LINK}\n\n`
    : `ℹ️ **NVE does not rate avalanche danger daily for ${name}.** For this region it publishes a warning only when it expects level 4 or 5, ` +
      `and none is published for today. Lower levels are not announced. This is not an all-clear. NVE's bulletins: ${AVALANCHE_LINK}\n\n`;
}

const unreadLine = (reason: AvalancheFailureReason): string =>
  `⚠️ **NVE's avalanche forecast could not be read (${reason}), so a warning may be in force. This is not an all-clear.** Look here: ${AVALANCHE_LINK}\n\n`;

/** Never from the text of the error. */
function reasonOf(error: unknown): AvalancheFailureReason {
  if (error instanceof AvalancheForecastError) {
    return error.reason;
  }
  return error instanceof SectionWaitExpiredError ? 'timed out' : 'not available';
}

function topLine(region: AvalancheRegion, days: readonly AvalancheDay[]): string {
  const parts = days
    .map((day, index) => ({ day, index }))
    // The third day is empty until the afternoon on most days, and that says nothing.
    .filter(({ day, index }) => index < 2 || day.state === 'rated')
    .map(({ day, index }) => {
      const text = day.state === 'rated' ? levelText(day) : day.state === 'none' ? 'no rating' : 'could not be read';
      return `${DAY_NAMES[index].toLowerCase()} ${text}`;
    });
  return `**Avalanche danger (NVE), ${regionName(region)}:** ${parts.join(', ')}. Details below.\n\n`;
}

/** The parts of the answer for the settled read: its value, or its error. `distance` decides only on the feet. */
export function avalancheParts(
  outcome: { ok: true; value: AvalancheForecast } | { ok: false; error: unknown },
  detail: Detail,
  distance: DistanceUnit = defaultUnitPreferences.distance
): AvalancheParts {
  if (!outcome.ok) {
    return { topLine: '', section: HEADING + unreadLine(reasonOf(outcome.error)), footer: '', allClear: 'unread' };
  }
  if (outcome.value.state === 'outside') {
    return {
      topLine: '',
      section: `${HEADING}ℹ️ **This point is outside all of NVE's avalanche regions, so there is no rating for it.** This is not an all-clear. NVE's bulletins: ${AVALANCHE_LINK}\n\n`,
      footer: '',
      allClear: 'keep'
    };
  }

  const { region } = outcome.value;
  // With a type that is neither of the two, "no rating" cannot be explained, so it is not claimed.
  const days = outcome.value.days.map((day): AvalancheDay =>
    day.state === 'none' && region.type === undefined ? { date: day.date, state: 'unreadable' } : day
  );
  const [today, ...later] = days;
  const anyRated = days.some(({ state }) => state === 'rated');

  let section = HEADING;
  if (anyRated) {
    section += `**Region:** ${regionName(region)}. The level is for the whole region, not for your exact point or for one slope.\n\n`;
  }
  section += today.state === 'rated'
    ? ratedBlock(today, DAY_NAMES[0], detail, distance)
    : today.state === 'none' ? notRatedLine(region) : unreadLine('unreadable answer');
  later.forEach((day, index) => {
    const name = DAY_NAMES[index + 1];
    if (day.state === 'rated') {
      section += ratedBlock(day, name, detail, distance);
    } else if (day.state === 'none') {
      section += index === 0 && today.state === 'rated'
        ? `**${name}, ${day.date}:** no rating published. This does not mean that there is no danger.\n\n`
        : '';
    } else if (today.state !== 'unreadable' || anyRated) {
      section += `**${name}, ${day.date}:** could not be read. This is not an all-clear.\n\n`;
    }
  });
  if (anyRated) {
    section +=
      `*NVE's scale runs from 1 Low to 5. Level 1 is the lowest rating, not "no danger". Not all of NVE's bulletin is shown here` +
      `${notShownText(days, detail)} The whole bulletin: ${AVALANCHE_LINK}*\n\n`;
  }

  return {
    topLine: anyRated ? topLine(region, days) : '',
    section,
    footer: days.some(({ state }) => state !== 'unreadable') ? FOOTER : '',
    allClear: anyRated ? 'rated' : days.some(({ state }) => state === 'unreadable') ? 'unread' : 'keep'
  };
}
