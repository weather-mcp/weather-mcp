import type { ProbeId, SourceProduct, SourceRegistry } from '../../../src/sources/schema.js';
import { runWithToolBudget } from '../../../src/utils/toolBudget.js';
import { classifyAsk, classifySample } from './classify.js';
import type { AskFacts, Classification, SampleClassification } from './classify.js';
import { observeRequests } from './observe.js';
import { PROBE_DEFINITIONS, defaultServices } from './probes.js';
import type { Ask, ProbeServices } from './probes.js';
import { OUTCOME_OF_REASON, PROBE_REPORT_VERSION } from './report.js';
import type { ProbeReason, ProbeReport, ProbeResult, ProbeScope } from './report.js';

/** Selects the products, runs their probes one at a time, and makes the report. */

/** For all the questions of one probe together, waits included. */
const PROBE_BUDGET_MS = 20_000;

/** Between the starts of two questions to one host. */
const HOST_SPACING_MS = 2_000;

/** No probe starts after this. */
const RUN_LIMIT_MS = 180_000;

export type ProbedProduct = SourceProduct & { readonly probe: { readonly id: ProbeId } };

export const hasProbe = (product: SourceProduct): product is ProbedProduct => 'id' in product.probe;

export interface ProbeDeps {
  /** Wall clock, in milliseconds since the epoch. */
  readonly now: () => number;
  /** For durations. Never goes back. */
  readonly monotonicNow: () => number;
  readonly wait: (ms: number) => Promise<void>;
  readonly services: ProbeServices;
}

export const defaultDeps: ProbeDeps = {
  now: () => Date.now(),
  monotonicNow: () => performance.now(),
  // A wait can be the only thing that keeps the process alive, so its timer is never unref'd.
  wait: ms =>
    new Promise(resolve => {
      setTimeout(resolve, ms);
    }),
  services: defaultServices,
};

/**
 * The products to check, in registry order, or a sentence that says why not. No ID means every
 * approved product.
 */
export function selectProducts(
  ids: readonly string[],
  registry: Pick<SourceRegistry, 'products'>
): { readonly products: readonly ProbedProduct[] } | { readonly error: string } {
  const { products } = registry;
  const approved = products.filter(product => product.approval.state === 'approved');
  const wanted = new Set<SourceProduct>(ids.length === 0 ? approved : []);
  for (const id of ids) {
    const product =
      products.find(candidate => candidate.id === id) ?? products.find(candidate => candidate.aliases.includes(id));
    if (product === undefined) {
      // The text goes to a terminal, so it is repeated only when it looks like an ID.
      const shown = /^[\w-]{1,60}$/.test(id) ? ` "${id}"` : '';
      return { error: `Unknown product${shown}. Approved products: ${approved.map(known => known.id).join(', ')}` };
    }
    if (product.approval.state !== 'approved') {
      return { error: `Product ${product.id} is ${product.approval.state}. Only an approved product is checked.` };
    }
    wanted.add(product);
  }

  const selected = products.filter(product => wanted.has(product));
  const exempt = selected.find(product => !hasProbe(product));
  if (exempt !== undefined) return { error: `Product ${exempt.id} has no probe, so it cannot be checked.` };
  return { products: selected.filter(hasProbe) };
}

/** What the probes of one run share. */
interface RunState {
  readonly startedMs: number;
  readonly lastAskMs: Map<string, number>;
  readonly limitedHosts: Set<string>;
  hostAnswered: boolean;
}

const newRun = (deps: ProbeDeps): RunState => ({
  startedMs: deps.monotonicNow(),
  lastAskMs: new Map(),
  limitedHosts: new Set(),
  hostAnswered: false,
});

/** The host that a probe asks, and every host that its product may reach. */
interface AskTarget {
  readonly host: string;
  readonly registeredHosts: readonly string[];
}

interface AskResult {
  readonly requests: number;
  readonly classification: Classification;
}

/** A thrown value that no service sends, so it always reads as a fault in our own code. */
const OUR_FAULT: AskFacts['ending'] = { settled: 'threw', error: undefined };

async function waitForTurn(host: string, deps: ProbeDeps, run: RunState): Promise<void> {
  const last = run.lastAskMs.get(host);
  if (last === undefined) return;
  const remaining = (): number => last + HOST_SPACING_MS - deps.monotonicNow();
  // A timer can fire early, so look again. Stop if the wait did not move the clock at all.
  let left = remaining();
  while (left > 0) {
    await deps.wait(left);
    const next = remaining();
    if (next >= left) return;
    left = next;
  }
}

/** Every question to a source goes through here, so a rule about a host needs only this place. */
async function askSource(target: AskTarget, ask: Ask, deps: ProbeDeps, run: RunState): Promise<AskResult> {
  await waitForTurn(target.host, deps, run);
  run.lastAskMs.set(target.host, deps.monotonicNow());
  const startedAtMs = deps.now();
  const { requests, ending } = await observeRequests(() => ask(startedAtMs));
  const nowMs = deps.now();
  // Every request counts here, because a result shows the status of one only.
  for (const { host, status, tunnelRefused } of requests) {
    if (status === null || tunnelRefused) continue;
    run.hostAnswered = true;
    // The host that said it, which is not always the host that the probe expected.
    if (status === 429) run.limitedHosts.add(host);
  }

  const judged = (): AskFacts['ending'] => {
    if (ending.settled === 'threw') return ending;
    // With no request seen, nothing checked the host or the status, so the answer proves nothing.
    if (requests.length === 0) return OUR_FAULT;
    try {
      return { settled: 'answered', judgement: ending.value(nowMs) };
    } catch {
      return OUR_FAULT;
    }
  };

  return {
    requests: requests.length,
    classification: classifyAsk({ requests, registeredHosts: target.registeredHosts, ending: judged(), nowMs }),
  };
}

type Summary = Classification & { readonly sample: SampleClassification['sample'] | null };

function summarize(scope: ProbeScope, asked: readonly AskResult[]): Summary {
  const classifications = asked.map(({ classification }) => classification);
  if (scope === 'sample') return classifySample(classifications);
  const [only] = classifications;
  if (only === undefined) throw new Error('A probe needs at least one question');
  return { ...only, sample: null };
}

/** The summary of a probe that has no answer to show. */
const withoutAnswer = (reason: ProbeReason): Summary => ({
  outcome: OUTCOME_OF_REASON[reason],
  reason,
  httpStatus: null,
  retryAfterSeconds: null,
  dataAgeMinutes: null,
  sample: null,
});

/** Checks one product. It never rejects: a fault in our own code is an `internal-error` result. */
export async function runOneProbe(
  product: ProbedProduct,
  deps: ProbeDeps,
  run: RunState = newRun(deps)
): Promise<ProbeResult> {
  const definition = PROBE_DEFINITIONS[product.probe.id];
  const checkedAt = new Date(deps.now()).toISOString();
  const startedMs = deps.monotonicNow();
  const asked: AskResult[] = [];

  const askAll = async (): Promise<Summary> => {
    const target: AskTarget = { host: definition.host(product), registeredHosts: product.channel.hosts };
    if (run.limitedHosts.has(target.host)) return withoutAnswer('host-rate-limited');
    if (startedMs - run.startedMs >= RUN_LIMIT_MS) return withoutAnswer('run-limit');
    for (const ask of definition.asks(product, deps.services)) {
      const result = await askSource(target, ask, deps, run);
      asked.push(result);
      if (result.classification.reason === 'rate-limited') break;
    }
    return summarize(definition.scope, asked);
  };

  let summary: Summary;
  try {
    // Never ask outside a budget: the budget is what stops the warning service from retrying.
    summary = await runWithToolBudget(PROBE_BUDGET_MS, askAll, { now: deps.monotonicNow });
  } catch {
    summary = withoutAnswer('internal-error');
  }

  return {
    product: product.id,
    probe: product.probe.id,
    probeVersion: definition.version,
    scope: definition.scope,
    ...summary,
    requests: asked.reduce((total, { requests }) => total + requests, 0),
    elapsedMs: Math.round(deps.monotonicNow() - startedMs),
    checkedAt,
  };
}

/**
 * Checks the products one at a time and gives one result for each, in order.
 * `revision` is the git commit, or null outside a checkout.
 */
export async function runProbes(
  products: readonly ProbedProduct[],
  revision: string | null,
  deps: ProbeDeps
): Promise<ProbeReport> {
  const run = newRun(deps);
  const startedAt = new Date(deps.now()).toISOString();
  const results: ProbeResult[] = [];
  for (const product of products) results.push(await runOneProbe(product, deps, run));

  // Only the whole run can tell: when nothing answered, the fault can be in our own network.
  const reason: ProbeReason = 'no-host-answered';
  const unreachable = (result: ProbeResult): boolean =>
    !run.hostAnswered && (result.reason === 'timeout' || result.reason === 'connection-failed');

  return {
    reportVersion: PROBE_REPORT_VERSION,
    revision,
    startedAt,
    elapsedMs: Math.round(deps.monotonicNow() - run.startedMs),
    results: results.map(result =>
      unreachable(result) ? { ...result, outcome: OUTCOME_OF_REASON[reason], reason } : result
    ),
  };
}
