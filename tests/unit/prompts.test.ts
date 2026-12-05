/**
 * MCP prompts and the server instructions text (T1 of .devdocs/plan-mcp-prompts-impl.md).
 * Expected values are literals. The wording lock is scoped to these fixed strings only,
 * never to a tool result (G62).
 */

import { describe, it, expect } from 'vitest';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { SERVER_INSTRUCTIONS, PROMPT_NAMES, getPrompt, listPrompts } from '../../src/server/prompts.js';
import { PRESETS, type ToolName } from '../../src/config/tools.js';

const BANNED = /\b(?:check(?:s|ed|ing)?|monitor(?:s|ed|ing)?|guarantee(?:s|d)?|ensure(?:s|d)?)\b/i;
const ALL: readonly ToolName[] = PRESETS.full;
const RLO = String.fromCodePoint(0x202e);
const ZWSP = String.fromCodePoint(0x200b);
const BEL = String.fromCodePoint(0x07);
const SENTINEL = 'SENTINEL-VALUE-XYZ';

function text(name: string, args: Record<string, unknown>): string {
  const result = getPrompt(name, args, ALL);
  expect(result.messages).toHaveLength(1);
  const content = result.messages[0].content;
  expect(content.type).toBe('text');
  return content.type === 'text' ? content.text : '';
}

function refusal(name: string, args: Record<string, unknown> | undefined, enabled: readonly ToolName[] = ALL): McpError {
  try {
    getPrompt(name, args, enabled);
  } catch (error) {
    expect(error).toBeInstanceOf(McpError);
    return error as McpError;
  }
  throw new Error('expected a refusal');
}

function expectRefusal(error: McpError, detail: string, argument: string): void {
  expect(error.code).toBe(ErrorCode.InvalidParams);
  // SDK 1.32.2 prefixes the detail once (rev 2, plan triage codex-R2).
  expect(error.message).toBe(`MCP error -32602: ${detail}`);
  expect(error.data).toEqual({ argument });
  expect(error.message).not.toContain(SENTINEL);
}

describe('wording lock (no tool is said to check, monitor, guarantee or ensure)', () => {
  it('positive control: the regex matches the forbidden claim and not a tool name', () => {
    expect(BANNED.test('This server checks for alerts.')).toBe(true);
    expect(BANNED.test('check_service_status')).toBe(false);
  });

  it('holds over the instructions, every description and every rendered message', () => {
    const strings: string[] = [SERVER_INSTRUCTIONS];
    for (const p of listPrompts(ALL)) {
      strings.push(p.description ?? '', p.title ?? '');
      for (const a of p.arguments ?? []) strings.push(a.description ?? '');
    }
    strings.push(text('severe_weather_briefing', { location: 'Paris' }));
    strings.push(text('trip_weather_check', { destination: 'Paris', dates: 'next week' }));
    strings.push(text('trip_weather_check', { destination: 'Paris' }));
    strings.push(text('compare_places', { place_1: 'Lyon', place_2: 'Nice' }));
    for (const s of strings) expect(s).not.toMatch(BANNED);
  });
});

describe('SERVER_INSTRUCTIONS', () => {
  it('names the location inputs, the summary and get_alerts, is ASCII and at most 700 bytes', () => {
    for (const word of ['location_name', 'city_name', 'get_weather_summary', 'get_alerts']) {
      expect(SERVER_INSTRUCTIONS).toContain(word);
    }
    expect(SERVER_INSTRUCTIONS).toMatch(/^[\x20-\x7E]*$/);
    expect(Buffer.byteLength(SERVER_INSTRUCTIONS, 'utf8')).toBeLessThanOrEqual(700);
  });
});

describe('prompt text', () => {
  it('briefing: get_alerts before get_forecast, the covered-area rule and the not-an-all-clear rule', () => {
    const t = text('severe_weather_briefing', { location: 'Paris' });
    expect(t.indexOf('get_alerts')).toBeLessThan(t.indexOf('get_forecast'));
    expect(t).toContain('only if get_alerts returned that for an area it covers');
    expect(t).toContain('not an all-clear');
    expect(t).toContain('"Paris"');
  });

  it('trip: names the forecast range rule; absent and blank dates render the same, with no dates clause', () => {
    const absent = text('trip_weather_check', { destination: 'Paris' });
    const blank = text('trip_weather_check', { destination: 'Paris', dates: '   ' });
    expect(absent).toContain('beyond the forecast range');
    expect(blank).toBe(absent);
    expect(absent).not.toContain('The trip dates are');
    expect(text('trip_weather_check', { destination: 'Paris', dates: 'June 3-5' })).toContain('The trip dates are "June 3-5".');
  });

  it('compare: each place appears once, in order, JSON-quoted, for 2 and 5 places', () => {
    expect(text('compare_places', { place_1: 'Lyon', place_2: 'Nice' })).toContain('these places: "Lyon", "Nice".');
    const five = text('compare_places', { place_1: 'A', place_2: 'B', place_3: 'C', place_4: 'D', place_5: 'E' });
    expect(five).toContain('these places: "A", "B", "C", "D", "E".');
  });

  it('compare: a qualified place name stays one place (diff review codex-DR-C1)', () => {
    const t = text('compare_places', { place_1: 'Washington, DC', place_2: 'New York, NY' });
    expect(t).toContain('these places: "Washington, DC", "New York, NY".');
    expect(t.split('"Washington, DC"')).toHaveLength(2);
    expect(t.split('"New York, NY"')).toHaveLength(2);
  });

  it('compare: blank optional places are absent, and the order follows the argument numbers', () => {
    expect(text('compare_places', { place_1: 'A', place_2: 'B', place_3: '  ', place_5: 'E' })).toContain('these places: "A", "B", "E".');
  });

  it('a value containing a quote is escaped by JSON.stringify', () => {
    expect(text('severe_weather_briefing', { location: 'Say "hi"' })).toContain('"Say \\"hi\\""');
  });

  it('an undeclared argument key is ignored', () => {
    expect(text('severe_weather_briefing', { location: 'Paris', extra: 'x' })).toBe(
      text('severe_weather_briefing', { location: 'Paris' })
    );
  });
});

describe('listPrompts', () => {
  it('lists all three under every preset', () => {
    for (const preset of [PRESETS.basic, PRESETS.standard, PRESETS.full]) {
      expect(listPrompts(preset).map((p) => p.name)).toEqual([...PROMPT_NAMES]);
    }
    expect(PROMPT_NAMES).toEqual(['severe_weather_briefing', 'trip_weather_check', 'compare_places']);
  });

  it('without get_alerts only compare_places; without get_forecast none', () => {
    expect(listPrompts(ALL.filter((t) => t !== 'get_alerts')).map((p) => p.name)).toEqual(['compare_places']);
    expect(listPrompts(ALL.filter((t) => t !== 'get_forecast'))).toEqual([]);
  });
});

describe('refusals', () => {
  it.each(['nope', 'constructor', '__proto__', 'hasOwnProperty'])('unknown prompt %s', (name) => {
    expectRefusal(refusal(name, {}), 'Unknown prompt.', 'name');
  });

  it('a prompt whose tool is disabled', () => {
    expectRefusal(
      refusal('severe_weather_briefing', { location: 'Paris' }, ALL.filter((t) => t !== 'get_alerts')),
      'Prompt "severe_weather_briefing" is not available: a tool it uses is disabled by ENABLED_TOOLS.',
      'name'
    );
  });

  it.each([
    ['missing', undefined, 'Missing required argument "location".'],
    ['empty', '', 'Missing required argument "location".'],
    ['whitespace only', '   ', 'Missing required argument "location".'],
    ['a number', 42, 'Argument "location" must be a string.'],
    ['an object', { a: 1 }, 'Argument "location" must be a string.'],
    ['a BEL control character', `${SENTINEL}${BEL}`, 'Argument "location" contains a control or formatting character.'],
    ['a right-to-left override', `${SENTINEL}${RLO}`, 'Argument "location" contains a control or formatting character.'],
    ['a zero-width space', `${SENTINEL}${ZWSP}`, 'Argument "location" contains a control or formatting character.'],
    ['201 code points', `${SENTINEL}${'x'.repeat(201 - SENTINEL.length)}`, 'Argument "location" is longer than 200 characters.'],
  ])('location: %s', (_label, value, detail) => {
    const args = value === undefined ? {} : { location: value };
    expectRefusal(refusal('severe_weather_briefing', args), detail, 'location');
  });

  it('200 code points are accepted, and an astral character counts as one', () => {
    expect(() => text('severe_weather_briefing', { location: 'x'.repeat(200) })).not.toThrow();
    const astral = String.fromCodePoint(0x1f600);
    expect(astral.length).toBe(2);
    expect(() => text('severe_weather_briefing', { location: astral.repeat(200) })).not.toThrow();
    expectRefusal(refusal('severe_weather_briefing', { location: astral.repeat(201) }), 'Argument "location" is longer than 200 characters.', 'location');
  });

  it.each([
    ['place_2 missing', { place_1: 'Lyon' }, 'Missing required argument "place_2".', 'place_2'],
    ['place_1 blank', { place_1: '  ', place_2: 'Nice' }, 'Missing required argument "place_1".', 'place_1'],
    ['a 101-point place', { place_1: 'Lyon', place_2: `${SENTINEL}${'y'.repeat(101 - SENTINEL.length)}` }, 'Argument "place_2" is longer than 100 characters.', 'place_2'],
    ['a control character in an optional place', { place_1: 'A', place_2: 'B', place_4: `${SENTINEL}${BEL}` }, 'Argument "place_4" contains a control or formatting character.', 'place_4'],
  ])('compare: %s', (_label, args, detail, argument) => {
    expectRefusal(refusal('compare_places', args), detail, argument);
  });

  it('compare: a sixth place is an undeclared key and is ignored', () => {
    expect(text('compare_places', { place_1: 'A', place_2: 'B', place_6: 'F' })).toContain('these places: "A", "B".');
  });

  it('a refusal never echoes the offending value', () => {
    const error = refusal('severe_weather_briefing', { location: `${SENTINEL}${BEL}` });
    expect(error.message).not.toContain(SENTINEL);
  });

  it('instructions say a no-warnings line speaks only for its own source', () => {
    expect(SERVER_INSTRUCTIONS).toContain(
      ' An answer may list more than one source; a no-warnings line speaks only for its own source.'
    );
    expect(Buffer.byteLength(SERVER_INSTRUCTIONS, 'utf8')).toBeLessThanOrEqual(700);
  });

  it.each([
    ['severe_weather_briefing', { location: 'Paris' }],
    ['trip_weather_check', { destination: 'Paris' }],
  ])('%s carries the per-source rule', (name, args) => {
    expect(text(name, args)).toContain(
      "When get_alerts lists more than one source, report each source's answer: an all-clear from one source is not an all-clear from the others."
    );
  });
});
