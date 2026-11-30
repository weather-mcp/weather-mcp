/**
 * Prompt arguments never reach the log (GD5 of .devdocs/plan-mcp-prompts-impl.md).
 * Method as tests/unit/log-privacy.test.ts: spy the console method the logger calls
 * (never process.stderr.write, G34), one sentinel per argument,
 * served and every refusal class, at the default level and under LOG_PII=true.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  process.env.ENABLED_TOOLS = 'standard';
  process.env.ANALYTICS_ENABLED = 'false';
  process.env.ANALYTICS_SALT = 'prompts-log-privacy-test';
  process.env.WEATHER_DEFAULT_LOCATION = '';
});

import { createWeatherServer } from '../../src/server/weatherServer.js';
import { LocationStore } from '../../src/services/locationStore.js';
import { logger, LogLevel } from '../../src/utils/logger.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';

// One distinct sentinel per argument (G62).
const LOC = 'zqloc7731';
const DEST = 'zqdest7732';
const DATES = 'zqdates7733';
const P1 = 'zqplaceone7734';
const P2 = 'zqplacetwo7735';
const P3 = 'zqplacethree7736';
const UNDECLARED_KEY = 'zqextrakey7737';
const UNDECLARED_VALUE = 'zqextraval7738';
const SENTINELS = [LOC, DEST, DATES, P1, P2, P3, UNDECLARED_KEY, UNDECLARED_VALUE];

interface LogRecord {
  message: string;
  [key: string]: unknown;
}

interface Row {
  name: string;
  args: Record<string, string>;
  refused: boolean;
  prompt: string;
  argKeys: string[];
  argument?: string;
}

const EXTRA = { [UNDECLARED_KEY]: UNDECLARED_VALUE };

const ROWS: Row[] = [
  { name: 'severe_weather_briefing', args: { location: LOC, ...EXTRA }, refused: false, prompt: 'severe_weather_briefing', argKeys: ['location'] },
  { name: 'trip_weather_check', args: { destination: DEST, dates: DATES, ...EXTRA }, refused: false, prompt: 'trip_weather_check', argKeys: ['dates', 'destination'] },
  { name: 'compare_places', args: { place_1: P1, place_2: P2, place_3: P3, ...EXTRA }, refused: false, prompt: 'compare_places', argKeys: ['place_1', 'place_2', 'place_3'] },
  { name: 'no_such_prompt', args: { location: LOC, ...EXTRA }, refused: true, prompt: 'unknown', argKeys: [] },
  { name: 'trip_weather_check', args: { dates: DATES, ...EXTRA }, refused: true, prompt: 'trip_weather_check', argKeys: ['dates'], argument: 'destination' },
  { name: 'severe_weather_briefing', args: { location: `${LOC}\u0007`, ...EXTRA }, refused: true, prompt: 'severe_weather_briefing', argKeys: ['location'], argument: 'location' },
  { name: 'severe_weather_briefing', args: { location: LOC + 'x'.repeat(500), ...EXTRA }, refused: true, prompt: 'severe_weather_briefing', argKeys: ['location'], argument: 'location' },
  { name: 'compare_places', args: { place_1: P1, place_2: `${P2}\u0007`, ...EXTRA }, refused: true, prompt: 'compare_places', argKeys: ['place_1', 'place_2'], argument: 'place_2' },
  { name: 'compare_places', args: { place_1: P1, ...EXTRA }, refused: true, prompt: 'compare_places', argKeys: ['place_1'], argument: 'place_2' },
  { name: 'compare_places', args: { place_1: P1, place_2: `${P2}${'x'.repeat(101)}`, place_3: P3, ...EXTRA }, refused: true, prompt: 'compare_places', argKeys: ['place_1', 'place_2', 'place_3'], argument: 'place_2' }
];

describe('prompt log privacy', () => {
  let savedLevel: LogLevel;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let dir: string;
  let client: Client;

  beforeEach(async () => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    savedLevel = logger.getLevel();
    logger.setLevel(LogLevel.INFO);
    vi.stubEnv('LOG_PII', '');
    dir = mkdtempSync(join(tmpdir(), 'prompts-log-privacy-'));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWeatherServer({ locationStore: new LocationStore(join(dir, 'locations.json')) });
    await server.connect(serverTransport);
    client = new Client({ name: 'prompts-log-privacy-test', version: '0.0.0' });
    await client.connect(clientTransport);
    errorSpy.mockClear();
  });

  afterEach(async () => {
    await client.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    logger.setLevel(savedLevel);
    rmSync(dir, { recursive: true, force: true });
  });

  const records = (): LogRecord[] =>
    errorSpy.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0])) as LogRecord);

  describe.each([
    ['default level', ''],
    ['LOG_PII=true', 'true']
  ])('%s', (_label, pii) => {
    it.each(ROWS.map((r, i) => [`${i}: ${r.name} ${r.refused ? 'refused' : 'served'}`, r] as const))(
      '%s',
      async (_title, row) => {
        vi.stubEnv('LOG_PII', pii);
        let threw = false;
        try {
          await client.getPrompt({ name: row.name, arguments: row.args });
        } catch {
          threw = true;
        }
        expect(threw).toBe(row.refused);

        // Positive control (G41): the capture saw the record, with the expected fields.
        const wanted = row.refused ? 'Prompt refused' : 'Prompt served';
        const found = records().filter((r) => r.message === wanted);
        expect(found).toHaveLength(1);
        const ctx = (found[0] as { metadata?: Record<string, unknown> }).metadata ?? {};
        expect(ctx.prompt).toBe(row.prompt);
        expect(ctx.argKeys).toEqual(row.argKeys);
        expect(ctx.extraArgCount).toBe(Object.keys(row.args).length - row.argKeys.length);
        if (row.argument) expect(ctx.argument).toBe(row.argument);

        const whole = JSON.stringify(records());
        for (const s of SENTINELS) expect(whole).not.toContain(s);
      }
    );
  });
});
