import { SOURCE_REGISTRY } from '../../../src/sources/products.js';
import { PRODUCERS } from '../../../src/sources/references.js';
import type { SourceProductId } from '../../../src/sources/schema.js';
import { registryEnvironment } from '../history/command.js';
import type { CommandResult } from '../history/command.js';
import type { ProductAliases } from '../history/schema.js';
import { StoreError, readStore, refuseLockedStore } from '../history/store.js';
import { PROBE_DEFINITIONS } from '../probe/probes.js';
import { readRevision } from '../probe/revision.js';
import { defaultDeps } from '../probe/run.js';
import type { ProbeDeps } from '../probe/run.js';
import { NETWORKS } from './compare.js';
import type { Network, SecondCheck } from './compare.js';
import { applyActions } from './issues.js';
import type { IssueAction } from './issues.js';
import { planReports } from './plan.js';
import type { ReportPlan } from './plan.js';
import { readPractice, withPracticeLock, writePractice } from './practice.js';
import { comparisonSentence } from './render.js';
import type { ProductText } from './render.js';
import { replay } from './replay.js';
import type { Replayed } from './replay.js';
import { readSecondReport } from './second.js';

/**
 * The arguments of `sources:incidents` and each command, from its arguments to `{ stdout, stderr, exitCode }`. The
 * entry only prints that. Exit 2: the arguments, the second report, or a refusal. Exit 3: the history or the practice
 * file. No command can send anything to an issue tracker.
 */

export const INCIDENTS_USAGE = [
  'Usage: npm run --silent sources:incidents -- <command>',
  '  preview --store FILE [--second FILE [--network separate|shared|unknown]] [--practice FILE]',
  '  replay --store FILE --incident ID [--network separate|shared|unknown] [--format text|json]',
].join('\n');

export type IncidentsCommand =
  | {
      readonly command: 'preview';
      readonly store: string;
      readonly second: string | null;
      readonly network: Network;
      readonly practice: string | null;
    }
  | {
      readonly command: 'replay';
      readonly store: string;
      readonly incident: string;
      readonly network: Network;
      readonly format: 'text' | 'json';
    };

interface Shape {
  readonly required: readonly string[];
  readonly optional: readonly string[];
}

// Arrays, not an object keyed by the caller's word (G117).
const SHAPES: readonly (readonly [string, Shape])[] = [
  ['preview', { required: ['--store'], optional: ['--second', '--network', '--practice'] }],
  ['replay', { required: ['--store', '--incident'], optional: ['--network', '--format'] }],
];

/** Pairs of flag and value, each flag once. */
export function parseIncidentsArguments(argv: readonly string[]): IncidentsCommand | { readonly error: string } {
  const bad = { error: INCIDENTS_USAGE };
  const shape = SHAPES.find(([known]) => known === argv[0])?.[1];
  if (shape === undefined) return bad;
  const values = new Map<string, string>();
  for (let i = 1; i < argv.length; i += 2) {
    const flag = argv[i] ?? '';
    const value = argv[i + 1];
    if (!shape.required.includes(flag) && !shape.optional.includes(flag)) return bad;
    if (values.has(flag) || value === undefined || value === '' || value.startsWith('-')) return bad;
    values.set(flag, value);
  }
  if (!shape.required.every(flag => values.has(flag))) return bad;
  const store = values.get('--store') ?? '';
  const network = NETWORKS.find(word => word === (values.get('--network') ?? 'unknown'));
  if (network === undefined) return bad;
  if (argv[0] === 'preview') {
    const second = values.get('--second') ?? null;
    if (second === null && values.has('--network')) return bad;
    return { command: 'preview', store, second, network, practice: values.get('--practice') ?? null };
  }
  const format = values.get('--format') ?? 'text';
  if (format !== 'text' && format !== 'json') return bad;
  return { command: 'replay', store, incident: values.get('--incident') ?? '', network, format };
}

export interface IncidentsDeps {
  readonly aliases: ProductAliases;
  readonly facts: ReadonlyMap<SourceProductId, ProductText>;
  readonly readRevision: () => string | null;
  readonly probe: ProbeDeps;
}

/** The text facts of every registry product that has a probe. */
export function registryFacts(): ReadonlyMap<SourceProductId, ProductText> {
  const facts = new Map<SourceProductId, ProductText>();
  for (const product of SOURCE_REGISTRY.products) {
    facts.set(product.id, {
      title: product.title,
      producer: PRODUCERS[product.producerId],
      tool: product.tool,
      indexOnly: 'id' in product.probe && PROBE_DEFINITIONS[product.probe.id].scope === 'index-only',
    });
  }
  return facts;
}

export const registryDeps = (): IncidentsDeps => ({
  aliases: registryEnvironment().aliases,
  facts: registryFacts(),
  readRevision: () => readRevision(),
  probe: defaultDeps,
});

const done = (stdout: string): CommandResult => ({ stdout, stderr: '', exitCode: 0 });
const fail = (message: string, exitCode: number): CommandResult => ({ stdout: '', stderr: `${message}\n`, exitCode });

const actionHeading = (action: IssueAction): string =>
  action.kind === 'open' ? 'open a new issue' : `${action.kind} issue ${action.number}`;

function planText(plan: Extract<ReportPlan, { kind: 'planned' }>, practice: string | null): string {
  const blocks = plan.actions.map(
    action => `## ${actionHeading(action)}\n\n${action.text.title}\n\n${action.text.body.trimEnd()}`
  );
  if (blocks.length === 0) blocks.push('Nothing to change.');
  blocks.push(
    ...plan.attention.map(
      ({ number, incident }) =>
        `Look at issue ${number}: incident ${incident} is not in the history. Nothing was done to it.`
    )
  );
  const applied = practice !== null && plan.actions.length > 0;
  blocks.push(applied ? `Applied to ${practice}. Nothing was sent.` : 'Nothing was sent.');
  return `${blocks.join('\n\n')}\n`;
}

function preview(args: Extract<IncidentsCommand, { command: 'preview' }>, deps: IncidentsDeps): CommandResult {
  const state = readStore(args.store, deps.aliases);
  let second: SecondCheck | null = null;
  if (args.second !== null) {
    try {
      second = { report: readSecondReport(args.second), network: args.network };
    } catch (error) {
      if (error instanceof StoreError) return fail(error.message, 2);
      throw error;
    }
  }
  const { practice } = args;
  const run = (): CommandResult => {
    const issues = practice === null ? [] : readPractice(practice, deps.aliases);
    const plan = planReports(state, issues, second, deps.facts);
    if (plan.kind === 'refused') {
      return fail('The history is older than the one that the issues were written from. Nothing was changed.', 2);
    }
    if (practice !== null && plan.actions.length > 0) {
      writePractice(practice, applyActions(issues, plan.actions), deps.aliases);
    }
    return done(planText(plan, practice));
  };
  return practice === null ? run() : withPracticeLock(practice, run);
}

const REPLAY_VERSION = 1;

function replayText(outcome: Replayed, format: 'text' | 'json'): string {
  const { incident, product, comparison, network, checkedAt, reason } = outcome;
  if (format === 'json') {
    const unverifiedReason = comparison.word === 'unverified' ? comparison.reason : null;
    const view = { replayVersion: REPLAY_VERSION, incident, product, word: comparison.word, unverifiedReason };
    return `${JSON.stringify({ ...view, network, checkedAt, reason }, null, 2)}\n`;
  }
  return [
    `${incident}: ${comparison.word}`,
    comparisonSentence(comparison),
    `The check gave: ${reason}.`,
    'Nothing was written.',
    '',
  ].join('\n');
}

export async function runIncidents(
  argv: readonly string[],
  deps: IncidentsDeps = registryDeps()
): Promise<CommandResult> {
  const args = parseIncidentsArguments(argv);
  if ('error' in args) return fail(args.error, 2);
  try {
    refuseLockedStore(args.store);
    if (args.command === 'preview') return preview(args, deps);
    const state = readStore(args.store, deps.aliases);
    const outcome = await replay(state, args.incident, args.network, deps.readRevision(), deps.probe);
    return outcome.kind === 'refused' ? fail(outcome.message, 2) : done(replayText(outcome, args.format));
  } catch (error) {
    if (error instanceof StoreError) return fail(error.message, 3);
    throw error;
  }
}
