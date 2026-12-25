/**
 * A text names another tool only while the server has it.
 *
 * `ENABLED_TOOLS` can leave out any tool, and the default list has 6 of the 21. A call to a tool that is off
 * is refused, so a sentence that asks for one must go with the tool. The names are found in the text itself,
 * so no site gives a tool name as an argument that could differ from its sentence. **Only text that the server
 * wrote goes in, never an alias, a place or a path:** a saved place can have the alias `get_alerts`.
 *
 * - A sentence in an answer or an error: `toolText`. What is left must read as a whole sentence.
 * - The descriptions in `tools/list`: `withoutToolsThatAreOff`, applied where the list is built.
 * - A pointer to official warnings: `alertsToolPointer.ts`, which has a second text for a server without
 *   `get_alerts`. Such a sentence is never just left out, and neither is any other caution.
 *
 * With every named tool on, each function gives back what it got. The tool list is read on every call, so no
 * caller may keep a result in a module constant. A scan in `tests/unit/tool-mention.test.ts` fails on a new
 * text in `src/` that names a tool in any other way.
 */

import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { TOOL_NAMES, toolConfig, type ToolName } from '../config/tools.js';

/** Whole names only: `get_forecast_x` is no tool. */
const NAMES = new RegExp(`(?<![A-Za-z0-9_])(?:${TOOL_NAMES.join('|')})(?![A-Za-z0-9_])`, 'g');

/** True when every tool that the text names is on. True for a text that names none. */
export function namesOnlyTools(text: string): boolean {
  return (text.match(NAMES) ?? []).every(name => toolConfig.isEnabled(name as ToolName));
}

/** The text while every tool that it names is on, else `otherwise`. */
export function toolText(text: string, otherwise = ''): string {
  return namesOnlyTools(text) ? text : otherwise;
}

/**
 * A description without the parts that name a tool that is off. A bracket and a tail after a dash go by
 * themselves, because the words before them can be a caution ("Do NOT use for current conditions - use …").
 * Then each sentence that still names such a tool goes.
 */
function descriptionText(text: string): string {
  if (namesOnlyTools(text)) return text;
  return text
    .replace(/ \([^()]*\)/g, part => toolText(part))
    .replace(/ - [^.]*(?=\.)/g, part => toolText(part))
    .split(/(?<=[.?!]) (?=[A-Z])/)
    .filter(namesOnlyTools)
    .join(' ');
}

function cleaned(value: unknown, asItIs: string | undefined): unknown {
  if (Array.isArray(value)) return value.map(item => cleaned(item, asItIs));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      key === 'description' && typeof item === 'string' && item !== asItIs ? descriptionText(item) : cleaned(item, asItIs),
    ])
  );
}

/**
 * A copy of the definition whose descriptions, at any depth, name only tools that are on. The input is never
 * written. `asItIs` is a description that holds text of the server's owner, which can read like a tool name.
 */
export function withoutToolsThatAreOff(definition: Tool, asItIs?: string): Tool {
  return cleaned(definition, asItIs) as Tool;
}
