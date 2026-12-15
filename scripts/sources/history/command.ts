import { createHash } from 'crypto';
import { SOURCE_REGISTRY } from '../../../src/sources/products.js';
import type { SourceProductId } from '../../../src/sources/schema.js';
import { PROBE_DEFINITIONS } from '../probe/probes.js';
import { advance } from './advance.js';
import type { ProductFacts, Refusal } from './advance.js';
import { renderJson, renderMarkdown, renderTransition, viewOf } from './render.js';
import { emptyState } from './schema.js';
import type { HistoryState, ProductAliases } from './schema.js';
import { StoreError, readReportFile, readStore, withStoreLock, writeStore } from './store.js';

/**
 * The arguments of `sources:history` and each command, from its arguments to `{ stdout, stderr, exitCode }`.
 * The entry only prints that. Exit 2: the arguments, the report, or a refusal to overwrite. Exit 3: the store.
 */

export const HISTORY_USAGE = [
  'Usage: npm run --silent sources:history -- <command>',
  '  init --store FILE',
  '  record --store FILE --report FILE --runner NAME [--run-id ID]',
  '  report --store FILE [--format text|json]',
  '  restore --store FILE --from FILE [--replace]',
].join('\n');

export type HistoryCommand =
  | { readonly command: 'init'; readonly store: string }
  | {
      readonly command: 'record';
      readonly store: string;
      readonly report: string;
      readonly runner: string;
      readonly runId: string | null;
    }
  | { readonly command: 'report'; readonly store: string; readonly format: 'text' | 'json' }
  | { readonly command: 'restore'; readonly store: string; readonly from: string; readonly replace: boolean };

interface Shape {
  readonly required: readonly string[];
  readonly optional: readonly string[];
}

// Arrays, not an object keyed by the caller's word (G117).
const SHAPES: readonly (readonly [string, Shape])[] = [
  ['init', { required: ['--store'], optional: [] }],
  ['record', { required: ['--store', '--report', '--runner'], optional: ['--run-id'] }],
  ['report', { required: ['--store'], optional: ['--format'] }],
  ['restore', { required: ['--store', '--from'], optional: ['--replace'] }],
];

/** Pairs of flag and value, each flag once. `--replace` takes no value. */
export function parseHistoryArguments(argv: readonly string[]): HistoryCommand | { readonly error: string } {
  const bad = { error: HISTORY_USAGE };
  const name = argv[0];
  const shape = SHAPES.find(([known]) => known === name)?.[1];
  if (shape === undefined) return bad;
  const values = new Map<string, string>();
  for (let i = 1; i < argv.length; i += 1) {
    const flag = argv[i] ?? '';
    if (!shape.required.includes(flag) && !shape.optional.includes(flag)) return bad;
    if (values.has(flag)) return bad;
    if (flag === '--replace') {
      values.set(flag, '');
      continue;
    }
    i += 1;
    const value = argv[i];
    if (value === undefined || value === '' || value.startsWith('-')) return bad;
    values.set(flag, value);
  }
  if (!shape.required.every(flag => values.has(flag))) return bad;
  const store = values.get('--store') ?? '';
  switch (name) {
    case 'init':
      return { command: 'init', store };
    case 'record':
      return {
        command: 'record',
        store,
        report: values.get('--report') ?? '',
        runner: values.get('--runner') ?? '',
        runId: values.get('--run-id') ?? null,
      };
    case 'report': {
      const format = values.get('--format') ?? 'text';
      return format === 'text' || format === 'json' ? { command: 'report', store, format } : bad;
    }
    default:
      return { command: 'restore', store, from: values.get('--from') ?? '', replace: values.has('--replace') };
  }
}

export interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export interface Environment {
  readonly nowMs: number;
  readonly products: ReadonlyMap<SourceProductId, ProductFacts>;
  readonly aliases: ProductAliases;
}

/** The facts of every registry product that has a probe, and each former ID. */
export function registryEnvironment(nowMs: number = Date.now()): Environment {
  const products = new Map<SourceProductId, ProductFacts>();
  const aliases = new Map<string, SourceProductId>();
  for (const product of SOURCE_REGISTRY.products) {
    for (const alias of product.aliases) aliases.set(alias, product.id);
    if ('id' in product.probe) {
      const host = PROBE_DEFINITIONS[product.probe.id].host(product);
      products.set(product.id, { host, isWarning: product.capability === 'warnings' });
    }
  }
  return { nowMs, products, aliases };
}

const done = (stdout: string): CommandResult => ({ stdout, stderr: '', exitCode: 0 });
const fail = (message: string, exitCode: number): CommandResult => ({ stdout: '', stderr: `${message}\n`, exitCode });

const REFUSAL_TEXT: Readonly<Record<Refusal, string>> = {
  older: 'The report started before the newest run in the history. It is not recorded.',
  'same-start': 'The report started at the same time as the newest run, which has another run ID. It is not recorded.',
  future: 'The report starts more than 5 minutes after the clock of this machine. It is not recorded.',
  'unknown-product': 'The report has a product that this checkout does not check. It is not recorded.',
  'bad-run-name':
    'The run ID or the runner is not 1 to 64 letters, digits, dots, underscores or hyphens. Nothing is recorded.',
};

/** The newest run's start, or -1 for a history with no run, which is older than any with one. */
const newestRunMs = (state: HistoryState): number => {
  const newest = state.runs[state.runs.length - 1];
  return newest === undefined ? -1 : Date.parse(newest.startedAt);
};

function record(args: Extract<HistoryCommand, { command: 'record' }>, env: Environment): CommandResult {
  let report;
  try {
    report = readReportFile(args.report);
  } catch (error) {
    if (error instanceof StoreError) {
      return fail(error.message, error.kind === 'missing' || error.kind === 'damaged' ? 2 : 3);
    }
    throw error;
  }
  // The strict reader's copy, so white space and dropped fields do not change the ID.
  const id = args.runId ?? createHash('sha256').update(JSON.stringify(report)).digest('hex').slice(0, 32);
  return withStoreLock(args.store, () => {
    const outcome = advance(
      readStore(args.store, env.aliases),
      report,
      { id, runner: args.runner, products: env.products },
      env.nowMs,
    );
    if (outcome.kind === 'refused') return fail(REFUSAL_TEXT[outcome.reason], 2);
    if (outcome.kind === 'already-recorded') return done(`Run ID ${id} is already recorded. Nothing changed.\n`);
    writeStore(args.store, outcome.state, env.aliases);
    const lines = outcome.transitions.map(renderTransition);
    return done(`${lines.length === 0 ? 'No change.' : lines.join('\n')}\n`);
  });
}

function restore(args: Extract<HistoryCommand, { command: 'restore' }>, env: Environment): CommandResult {
  // Before the lock, and with --replace too: a bad copy never replaces anything.
  const copy = readStore(args.from, env.aliases);
  return withStoreLock(args.store, () => {
    try {
      const current = readStore(args.store, env.aliases);
      if (!args.replace && newestRunMs(current) > newestRunMs(copy)) {
        return fail(`The history ${args.store} is newer than the copy. Use --replace to replace it.`, 2);
      }
    } catch (error) {
      const replaceable = ['missing', 'damaged', 'foreign', 'later-version', 'too-large'];
      if (!(error instanceof StoreError)) throw error;
      // Nobody can tell whether a damaged history was newer, so it needs --replace too.
      if (error.kind !== 'missing' && !(args.replace && replaceable.includes(error.kind))) {
        const hint = replaceable.includes(error.kind) ? ' Use --replace to replace it.' : '';
        return fail(`${error.message}${hint}`, 3);
      }
    }
    writeStore(args.store, copy, env.aliases);
    return done(`Restored ${args.store} from ${args.from}.\n`);
  });
}

export function runHistory(argv: readonly string[], env: Environment = registryEnvironment()): CommandResult {
  const args = parseHistoryArguments(argv);
  if ('error' in args) return fail(args.error, 2);
  try {
    switch (args.command) {
      case 'init':
        return withStoreLock(args.store, () => {
          writeStore(args.store, emptyState(new Date(env.nowMs).toISOString()), env.aliases, 'create');
          return done(`Made an empty history at ${args.store}.\n`);
        });
      case 'record':
        return record(args, env);
      case 'report': {
        const view = viewOf(readStore(args.store, env.aliases), [...env.products.keys()], env.nowMs);
        return done(args.format === 'json' ? renderJson(view) : renderMarkdown(view));
      }
      case 'restore':
        return restore(args, env);
    }
  } catch (error) {
    if (error instanceof StoreError) return fail(error.message, error.kind === 'exists' ? 2 : 3);
    throw error;
  }
}
