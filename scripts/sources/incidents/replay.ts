import { SOURCE_REGISTRY } from '../../../src/sources/products.js';
import type { SourceProductId } from '../../../src/sources/schema.js';
import { formatTime } from '../history/render.js';
import { readReport } from '../history/schema.js';
import type { HistoryState } from '../history/schema.js';
import { PROBE_DEFINITIONS } from '../probe/probes.js';
import type { ProbeReason } from '../probe/report.js';
import { runProbes, selectProducts } from '../probe/run.js';
import type { ProbeDeps } from '../probe/run.js';
import { compareChecks, notComparable } from './compare.js';
import type { Comparison, Network } from './compare.js';
import { openIncidents, recordedStarts } from './facts.js';

/**
 * One more check of an open incident, made in the same way as the check that failed. It asks nothing when the answer
 * could not be compared, or when the host said a short time ago that it had too many requests.
 */

/** One check interval. Something exactly this old still holds. */
export const LIMITED_MS = 6 * 60 * 60 * 1000;

export interface Replayed {
  readonly kind: 'replayed';
  readonly incident: string;
  readonly product: SourceProductId;
  readonly comparison: Comparison;
  readonly network: Network;
  readonly checkedAt: string;
  readonly reason: ProbeReason;
}

export type ReplayOutcome = Replayed | { readonly kind: 'refused'; readonly message: string };

const refused = (message: string): ReplayOutcome => ({ kind: 'refused', message: `${message} Nothing was asked.` });

/** By the registry, so nothing in a file or an argument can name a host. */
function hostOf(id: SourceProductId): string | null {
  const product = SOURCE_REGISTRY.products.find(one => one.id === id);
  return product !== undefined && 'id' in product.probe ? PROBE_DEFINITIONS[product.probe.id].host(product) : null;
}

/** When the host last said that it had too many requests, if nothing newer of any product on it says otherwise. */
function limitedAt(state: HistoryState, host: string): string | null {
  const results = state.series.filter(one => hostOf(one.product) === host).flatMap(one => one.results);
  const newest = results.reduce((best, one) => (one.at > best ? one.at : best), '');
  const limited = results.some(
    one => one.at === newest && (one.reason === 'rate-limited' || one.reason === 'host-rate-limited')
  );
  return limited ? newest : null;
}

export async function replay(
  state: HistoryState,
  incidentId: string,
  network: Network,
  revision: string | null,
  deps: ProbeDeps
): Promise<ReplayOutcome> {
  const incident = openIncidents(state).find(one => one.id === incidentId);
  if (incident === undefined) {
    const ids = openIncidents(state).map(one => one.id);
    return refused(
      ids.length === 0
        ? 'The history has no open incident.'
        : `The history has no open incident with this ID. Open incidents: ${ids.join(', ')}.`
    );
  }
  const selected = selectProducts([incident.product], SOURCE_REGISTRY);
  if ('error' in selected) return refused(selected.error);
  const [product] = selected.products;
  if (product === undefined) return refused('The registry has no such product.');

  const nowMs = deps.now();
  const limited = limitedAt(state, PROBE_DEFINITIONS[product.probe.id].host(product));
  if (limited !== null && nowMs - Date.parse(limited) <= LIMITED_MS) {
    return refused(
      `The source said at ${formatTime(limited)} that it had too many requests. Try again after ${formatTime(new Date(Date.parse(limited) + LIMITED_MS).toISOString())}. A second place is not a way round a limit.`
    );
  }

  const { version: probeVersion, scope } = PROBE_DEFINITIONS[product.probe.id];
  const setup = { probe: product.probe.id, probeVersion, scope, revision, at: new Date(nowMs).toISOString() };
  switch (notComparable(incident, setup)) {
    case 'other-probe':
      return refused('This checkout checks the product in another way, so the two checks could not be compared.');
    case 'other-revision': {
      const wanted = incident.last?.revision ?? null;
      return refused(
        wanted === null
          ? 'The commit of the last failure is not on record, so the two checks could not be compared.'
          : `The last failure was on commit ${wanted}, and this checkout is not on it. Check out that commit.`
      );
    }
    case 'too-far-apart':
      return refused('The last failure on record is more than 12 hours from now, so the two checks could not be compared.');
    case null:
      break;
  }

  const outcome = readReport(await runProbes([product], revision, deps));
  const result = outcome.ok ? outcome.value.results[0] : undefined;
  if (!outcome.ok || result === undefined) throw new Error('The check gave a report that its own reader refuses.');
  const second = { report: outcome.value, network };
  return {
    kind: 'replayed',
    incident: incident.id,
    product: incident.product,
    comparison: compareChecks(incident, second, recordedStarts(state)),
    network,
    checkedAt: outcome.value.startedAt,
    reason: result.reason,
  };
}
