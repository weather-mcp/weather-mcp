import type { ProbeId, SourceProduct } from '../../../src/sources/schema.js';
import { runWithToolBudget } from '../../../src/utils/toolBudget.js';
import { classifyAsk, classifySample } from './classify.js';
import type { AskFacts, Classification, SampleClassification } from './classify.js';
import { observeRequests } from './observe.js';
import { PROBE_DEFINITIONS } from './probes.js';
import type { Ask, ProbeServices } from './probes.js';
import type { ProbeResult, ProbeScope } from './report.js';

/** Runs a probe and turns what it saw into a result. */

/** For all the questions of one probe together, waits included. */
const PROBE_BUDGET_MS = 20_000;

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

/** Every question to a source goes through here, so a rule about a host needs only this place. */
async function askSource(target: AskTarget, ask: Ask, deps: ProbeDeps): Promise<AskResult> {
  const { requests, ending } = await observeRequests(ask);
  const nowMs = deps.now();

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

/** Checks one product. It never rejects: a fault in our own code is an `internal-error` result. */
export async function runOneProbe(product: ProbedProduct, deps: ProbeDeps): Promise<ProbeResult> {
  const definition = PROBE_DEFINITIONS[product.probe.id];
  const checkedAt = new Date(deps.now()).toISOString();
  const startedMs = deps.monotonicNow();
  const asked: AskResult[] = [];

  const askAll = async (): Promise<Summary> => {
    const target: AskTarget = { host: definition.host(product), registeredHosts: product.channel.hosts };
    for (const ask of definition.asks(product, deps.services)) {
      const result = await askSource(target, ask, deps);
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
    const classification = classifyAsk({ requests: [], registeredHosts: [], ending: OUR_FAULT, nowMs: deps.now() });
    summary = { ...classification, sample: null };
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
