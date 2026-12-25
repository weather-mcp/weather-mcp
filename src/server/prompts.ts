/**
 * MCP prompts and the server `instructions` text.
 *
 * Pure: no I/O, no logger, no tool configuration import. The enabled tool list is a
 * parameter, so the factory decides what is listed. A prompt is a text template that tells
 * the model which tools to call and how to report; it never calls a tool itself, so it makes
 * no upstream request and spends no tool budget.
 *
 * Wording rule (CLAUDE.md "Garnish vs contract"): nothing here describes a tool or the server
 * as checking, monitoring, guaranteeing or ensuring alerts. `get_alerts` is named as the tool
 * for official warnings; a forecast's banner is not a substitute, and its absence asserts
 * nothing.
 *
 * Every refusal is an `McpError(InvalidParams, <fixed detail>, { argument })`. The detail
 * names the argument and never its value.
 */

import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import type { GetPromptResult, Prompt } from '@modelcontextprotocol/sdk/types.js';
import type { ToolName } from '../config/tools.js';

/** Left out when the server does not have the summary tool. */
const SUMMARY_SENTENCE =
  'For a general question, call get_weather_summary once rather than several tools. ';
/** The sentences on both sides of the one about official warnings, the same in both texts. */
const INSTRUCTIONS_BEFORE =
  'Weather data from NOAA, Open-Meteo and other public sources. Location: pass a saved alias as ' +
  'location_name, a place name as city_name, or latitude and longitude; you do not need to geocode ' +
  `first. ${SUMMARY_SENTENCE}Units ` +
  "follow the server's settings unless a call sets them. ";
const INSTRUCTIONS_AFTER =
  ' A banner on a forecast is not a substitute: its absence does not mean there are no warnings.' +
  ' An answer may list more than one source; a no-warnings line speaks only for its own source.';

/**
 * Static, ASCII-only, at most 700 bytes. Names only tools present in every preset. A hand-made
 * `ENABLED_TOOLS` can still leave out the alerts tool or the summary: `serverInstructions` serves those cases.
 */
export const SERVER_INSTRUCTIONS =
  INSTRUCTIONS_BEFORE +
  'For official watches and warnings, call get_alerts and report what it returns, including any ' +
  'note that an area is not covered.' +
  INSTRUCTIONS_AFTER;

/** Within the same limits. It names an official source in place of the tool. */
const SERVER_INSTRUCTIONS_WITHOUT_ALERTS =
  INSTRUCTIONS_BEFORE +
  "This server's alerts tool is switched off, so see the national weather service for official " +
  'watches and warnings.' +
  INSTRUCTIONS_AFTER;

/** The `instructions` for a server with these tools. */
export function serverInstructions(enabled: readonly ToolName[]): string {
  const text = enabled.includes('get_alerts') ? SERVER_INSTRUCTIONS : SERVER_INSTRUCTIONS_WITHOUT_ALERTS;
  return enabled.includes('get_weather_summary') ? text : text.replace(SUMMARY_SENTENCE, '');
}

interface ArgSpec {
  name: string;
  description: string;
  required: boolean;
  /** Maximum length in code points, after trim. */
  max: number;
}

interface PromptSpec {
  name: string;
  title: string;
  description: string;
  args: readonly ArgSpec[];
  requiredTools: readonly ToolName[];
  render: (values: Readonly<Record<string, string | undefined>>) => string;
}

const PLACE_MAX = 100;

const ALERTS_REPORTING =
  'Report the get_alerts result first and in substance as returned, including any coverage or ' +
  'not-covered note. Say there are no active warnings only if get_alerts returned that for an area ' +
  'it covers. If get_alerts failed or the area is not covered, say so plainly: that is not an ' +
  'all-clear, and the forecast is not evidence of warnings or of their absence. ' +
  "When get_alerts lists more than one source, report each source's answer: an all-clear from one " +
  'source is not an all-clear from the others.';

function locationHint(quoted: string): string {
  return `${quoted} (as location_name if it is a saved alias, otherwise as city_name)`;
}

const PROMPTS: readonly PromptSpec[] = [
  {
    name: 'severe_weather_briefing',
    title: 'Severe weather briefing',
    description: 'Official warnings and the forecast hazards for one place, warnings first.',
    args: [{ name: 'location', description: 'The place: a saved alias or a place name.', required: true, max: 200 }],
    requiredTools: ['get_alerts', 'get_forecast'],
    render: (v) => {
      const place = JSON.stringify(v.location);
      return (
        `Give me a severe weather briefing for ${locationHint(place)}. ` +
        `First call get_alerts for that place, then call get_forecast for it. ${ALERTS_REPORTING} ` +
        'Then summarise the hazards in the forecast.'
      );
    },
  },
  {
    name: 'trip_weather_check',
    title: 'Trip weather',
    description: 'The forecast and official warnings for a trip destination, within the forecast range.',
    args: [
      { name: 'destination', description: 'Where the trip goes: a saved alias or a place name.', required: true, max: 200 },
      { name: 'dates', description: 'Optional trip dates, in any wording.', required: false, max: 100 },
    ],
    requiredTools: ['get_forecast', 'get_alerts'],
    render: (v) => {
      const destination = JSON.stringify(v.destination);
      const datesClause = v.dates !== undefined ? ` The trip dates are ${JSON.stringify(v.dates)}.` : '';
      return (
        `Tell me the weather for a trip to ${locationHint(destination)}.${datesClause} ` +
        'Call get_forecast with enough days to cover the trip (or its default range when no dates ' +
        'are given), then call get_alerts. State the range the forecast covers. A trip date beyond ' +
        `that range is beyond the forecast range: say so, and never estimate it. ${ALERTS_REPORTING}`
      );
    },
  },
  {
    name: 'compare_places',
    title: 'Compare places',
    description: 'The forecast for 2 to 5 places, compared like for like.',
    // One argument per place: a place name can contain a comma ("Washington, DC"), so a single
    // comma-separated string cannot carry a list of them.
    args: [1, 2, 3, 4, 5].map((n) => ({
      name: `place_${n}`,
      description: n <= 2 ? `Place ${n}: a saved alias or a place name.` : `Optional place ${n}: a saved alias or a place name.`,
      required: n <= 2,
      max: PLACE_MAX,
    })),
    requiredTools: ['get_forecast'],
    render: (v) => {
      const list = [1, 2, 3, 4, 5]
        .map((n) => v[`place_${n}`])
        .filter((p): p is string => p !== undefined)
        .map((p) => JSON.stringify(p))
        .join(', ');
      return (
        `Compare the weather forecast for these places: ${list}. ` +
        'Call get_forecast once per place, with the same number of days for each. Compare like ' +
        'for like: the same days and the same units. If a call fails, name that place and say it ' +
        'failed; never drop it or fill it in.'
      );
    },
  },
];

/** The three prompt names, for the factory's log field. */
export const PROMPT_NAMES: readonly string[] = PROMPTS.map((p) => p.name);

function findPrompt(name: string): PromptSpec | undefined {
  // Array search, never an object key lookup: a name such as "constructor" or "__proto__"
  // must not resolve through Object.prototype (G117).
  return PROMPTS.find((p) => p.name === name);
}

function isAvailable(spec: PromptSpec, enabled: readonly ToolName[]): boolean {
  return spec.requiredTools.every((tool) => enabled.includes(tool));
}

function refuse(detail: string, argument: string): never {
  throw new McpError(ErrorCode.InvalidParams, detail, { argument });
}

/** Control (Cc) and formatting (Cf) characters, bidi and zero-width included (G188). */
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;

function codePoints(s: string): number {
  return [...s].length;
}

/** The declared argument names of a prompt, or [] for an unknown name (for the factory's log). */
export function promptArgNames(name: string): readonly string[] {
  return findPrompt(name)?.args.map((a) => a.name) ?? [];
}

/** The prompts whose required tools are all enabled. */
export function listPrompts(enabled: readonly ToolName[]): Prompt[] {
  return PROMPTS.filter((p) => isAvailable(p, enabled)).map((p) => ({
    name: p.name,
    title: p.title,
    description: p.description,
    arguments: p.args.map((a) => ({ name: a.name, description: a.description, required: a.required })),
  }));
}

/**
 * Validate every declared argument, then render the prompt. Undeclared argument keys are
 * ignored (a refusal would have to echo a caller-chosen key).
 */
export function getPrompt(
  name: string,
  args: Record<string, unknown> | undefined,
  enabled: readonly ToolName[]
): GetPromptResult {
  const spec = findPrompt(name);
  if (!spec) {
    refuse('Unknown prompt.', 'name');
  }
  if (!isAvailable(spec, enabled)) {
    refuse(`Prompt "${spec.name}" is not available: a tool it uses is disabled by ENABLED_TOOLS.`, 'name');
  }

  const values: Record<string, string | undefined> = {};
  for (const arg of spec.args) {
    const raw: unknown = args !== undefined && Object.prototype.hasOwnProperty.call(args, arg.name) ? args[arg.name] : undefined;
    if (raw === undefined || raw === null) {
      if (arg.required) refuse(`Missing required argument "${arg.name}".`, arg.name);
      values[arg.name] = undefined;
      continue;
    }
    if (typeof raw !== 'string') {
      refuse(`Argument "${arg.name}" must be a string.`, arg.name);
    }
    const value = raw.trim();
    if (value.length === 0) {
      if (arg.required) refuse(`Missing required argument "${arg.name}".`, arg.name);
      values[arg.name] = undefined;
      continue;
    }
    if (CONTROL_OR_FORMAT.test(value)) {
      refuse(`Argument "${arg.name}" contains a control or formatting character.`, arg.name);
    }
    if (codePoints(value) > arg.max) {
      refuse(`Argument "${arg.name}" is longer than ${arg.max} characters.`, arg.name);
    }
    values[arg.name] = value;
  }

  return {
    description: spec.description,
    messages: [{ role: 'user', content: { type: 'text', text: spec.render(values) } }],
  };
}
