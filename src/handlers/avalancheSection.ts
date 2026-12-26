/**
 * The texts on avalanche danger in the Norwegian answers of `get_alerts` (NVE, `src/services/avalancheForecast.ts`).
 * Pure: the outcome of the read goes in, and the parts of the answer come out.
 *
 * **Contract, five states with five texts:** rated; no rating in a region that is rated daily; no rating in one that
 * is not; outside all regions; could not be read. Each of the last four says that it is not an all-clear. Level 0 is
 * never printed, and level 1 is explained as the lowest rating and not as "no danger". A failure is a stated line and
 * no error result, because the weather answer beside it stands.
 *
 * No word, colour or advice of this server is put to a level. NVE asks that nothing is left out, and heights and slope
 * directions come as codes that are not decoded here, so every rated answer says what is missing and has the link.
 *
 * A main text, an advice or a name is one line; the Norwegian prose stands in a fence. A list line whose text could
 * open a block of its own gets a word of ours in front (G203). Each list has an empty line before and after it, because a
 * label right below an item is read as part of that item.
 */

import { AvalancheForecastError, type AvalancheFailureReason, type AvalancheForecast } from '../services/avalancheForecast.js';
import {
  AVALANCHE_ATTRIBUTION,
  AVALANCHE_LAST_SEASON,
  AVALANCHE_LINK,
  type AvalancheDay,
  type AvalancheRegion,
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
}

const HEADING = '## Avalanche danger (NVE)\n\n';
const DAY_NAMES = ['Today', 'Tomorrow', 'Day after tomorrow'];
const FOOTER = `*${AVALANCHE_ATTRIBUTION}*\n`;

/** One labelled line. The whole section makes its lines here, so their form is changed in one place. */
const field = (label: string, value: string | undefined): string => (value === undefined ? '' : `**${label}:** ${value}\n`);

/** What would open a heading, quote, list, rule, fence, table, link definition or HTML after a list mark. */
const OPENS_A_BLOCK = /^(?:#{1,6}(?:\s|$)|[-*+](?:\s|$)|\d{1,9}[.)](?:\s|$)|`{3}|~{3}|(?:[-*_]\s*){3,}$|[><[|])/;

/** The text with exactly one empty line at its end. */
const spaced = (text: string): string => (text.endsWith('\n\n') ? text : `${text}\n`);

/** `before` with the list after it, when there is one. */
function withList(before: string, label: string, word: string, { items, leftOut }: Shortened<string>): string {
  if (items.length + leftOut === 0) {
    return before;
  }
  const lines = items.map(item => `- ${OPENS_A_BLOCK.test(item) ? `${word}: ` : ''}${item}\n`).join('');
  const rest = leftOut === 0 ? '' : `${items.length === 0 ? '' : '\n'}*${leftOut} more ${leftOut === 1 ? 'entry is' : 'entries are'} not shown here.*\n`;
  return `${spaced(before)}**${label}:**\n${lines}${rest}\n`;
}

const levelText = ({ level, levelName }: RatedDay): string => levelName ?? String(level);

function ratedBlock(day: RatedDay, name: string, detail: Detail): string {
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
    items: day.problems.items.map(({ name: problem, text }) => [problem, text].filter(Boolean).join(': ')),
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

/** The parts of the answer for the settled read: its value, or its error. */
export function avalancheParts(
  outcome: { ok: true; value: AvalancheForecast } | { ok: false; error: unknown },
  detail: Detail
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
    ? ratedBlock(today, DAY_NAMES[0], detail)
    : today.state === 'none' ? notRatedLine(region) : unreadLine('unreadable answer');
  later.forEach((day, index) => {
    const name = DAY_NAMES[index + 1];
    if (day.state === 'rated') {
      section += ratedBlock(day, name, detail);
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
      `*NVE's scale runs from 1 Low to 5. Level 1 is the lowest rating, not "no danger". Not all of NVE's bulletin is shown here ` +
      `(${detail === 'summary' ? 'only the levels' : 'heights and slope directions are missing'}). The whole bulletin: ${AVALANCHE_LINK}*\n\n`;
  }

  return {
    topLine: anyRated ? topLine(region, days) : '',
    section,
    footer: days.some(({ state }) => state !== 'unreadable') ? FOOTER : '',
    allClear: anyRated ? 'rated' : days.some(({ state }) => state === 'unreadable') ? 'unread' : 'keep'
  };
}
