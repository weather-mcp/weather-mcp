/**
 * The loop with which the live CPC outlook test asks the map server again.
 *
 * The server sometimes answers HTTP 200 with
 * `{"error":{"code":400,"message":"Failed to execute query."}}`. That body has two causes that
 * cannot be told apart: a bad spell of the server, and a query that is wrong (a renamed field
 * gives exactly the same body). So it is never transport and never a skip (GOTCHAS G9). The layer
 * is asked again, only a good answer counts, and a layer with no good answer is red.
 *
 * For each layer:
 * - a good answer is kept, and a later ask never replaces it;
 * - an unusable answer is counted, and the layer is asked again;
 * - a failure that the classifier refuses (a 404, another shape error) is thrown after that ask;
 * - a transport failure leaves the layer unverified, and it is not asked again for its own sake;
 *   but once a layer gave an unusable answer, a transport failure does not make it unverified,
 *   because that answer may be a broken query.
 *
 * This is apart from `liveServiceTransport.ts`, which imports nothing from `src/`.
 */

import type { AxiosInstance } from 'axios';
import type { CpcOutlookLayerResult } from '../../src/services/cpcOutlook.js';
import {
  CPC_OUTLOOK_LAYERS,
  CPC_OUTLOOK_VARIABLES,
  CPC_OUTLOOK_WINDOWS,
  type CpcOutlookLayer
} from '../../src/utils/cpcOutlook.js';
import { fanOutFailureToThrow } from './liveServiceTransport.js';

/** The parser's text for a body with no usable envelope. Only this exact text is asked again. */
export const CPC_UNUSABLE_ANSWER = 'Malformed CPC outlook response';

const MAX_ASKS = 5;
const WAIT_MS = 3_000;
const MAX_TEXT_LENGTH = 200;

/** `<window> <variable>` for the four layers, in the order that the service answers in. */
export const CPC_LAYER_KEYS: readonly string[] = CPC_OUTLOOK_LAYERS.map((l) => `${l.window} ${l.variable}`);

export type CpcAnswer<T> = { readonly value: T } | { readonly error: unknown };

export interface CpcAskOptions<T> {
  /** One ask. It must answer every open key, and may answer others. What it throws goes straight through. */
  readonly ask: (openKeys: readonly string[]) => Promise<ReadonlyMap<string, CpcAnswer<T>>>;
  readonly wait: (ms: number) => Promise<void>;
  readonly isTransport: (err: unknown) => boolean;
  /** What the last body of a layer said, from `recordCpcBodies`. */
  readonly lastBody: (key: string) => string | undefined;
}

export interface CpcAskResult<T> {
  /** Each good layer in order, with the number of unusable answers that came before. */
  readonly good: ReadonlyMap<string, { readonly value: T; readonly unusableBefore: number }>;
  /** Each layer that gave an unusable answer and no good one, with its message. */
  readonly neverAnswered: ReadonlyMap<string, string>;
  /** Each layer that only failed in transport, with its last failure. */
  readonly transport: ReadonlyMap<string, unknown>;
}

function isUnusableAnswer(err: unknown): boolean {
  return err instanceof Error && err.message === CPC_UNUSABLE_ANSWER;
}

export async function askCpcLayers<T>(options: CpcAskOptions<T>): Promise<CpcAskResult<T>> {
  const good = new Map<string, { value: T; unusableBefore: number }>();
  const unusable = new Map<string, number>();
  const transport = new Map<string, unknown>();

  let open: readonly string[] = CPC_LAYER_KEYS;
  let asks = 0;
  while (open.length > 0 && asks < MAX_ASKS) {
    if (asks > 0) await options.wait(WAIT_MS);
    asks += 1;
    const answers = await options.ask(open);
    const failures: unknown[] = [];
    for (const key of CPC_LAYER_KEYS) {
      if (good.has(key)) continue;
      const answer = answers.get(key);
      if (answer === undefined) {
        if (open.includes(key)) throw new Error(`CPC outlook ${key}: the ask gave no answer for this layer`);
        continue;
      }
      if ('value' in answer) {
        good.set(key, { value: answer.value, unusableBefore: unusable.get(key) ?? 0 });
      } else if (isUnusableAnswer(answer.error)) {
        unusable.set(key, (unusable.get(key) ?? 0) + 1);
      } else {
        failures.push(answer.error);
        transport.set(key, answer.error);
      }
    }
    if (failures.some((err) => !options.isTransport(err))) {
      throw fanOutFailureToThrow(failures, options.isTransport);
    }
    open = CPC_LAYER_KEYS.filter((key) => !good.has(key) && unusable.has(key));
  }

  const neverAnswered = new Map<string, string>();
  for (const key of open) {
    const body = options.lastBody(key) ?? 'not recorded';
    neverAnswered.set(
      key,
      `CPC outlook ${key}: no good answer in ${asks} asks (${unusable.get(key)} unusable; last body: ${body})`
    );
  }
  for (const key of CPC_LAYER_KEYS) {
    if (good.has(key) || neverAnswered.has(key)) transport.delete(key);
  }
  // In layer order: a layer that answered late was added last.
  const inOrder = CPC_LAYER_KEYS.flatMap((key) => {
    const answer = good.get(key);
    return answer === undefined ? [] : [[key, answer] as const];
  });
  return { good: new Map(inOrder), neverAnswered, transport };
}

/**
 * The four layers in order. A layer that never answered comes first, then the first transport
 * failure: with one of each the test is red, not unverified.
 */
export function cpcAnswersOrThrow<T>(result: CpcAskResult<T>): T[] {
  if (result.neverAnswered.size > 0) {
    throw new Error([...result.neverAnswered.values()].join('; '));
  }
  for (const failure of result.transport.values()) throw failure;
  return CPC_LAYER_KEYS.map((key) => {
    const answer = result.good.get(key);
    if (answer === undefined) throw new Error(`CPC outlook ${key}: no outcome for this layer`);
    return answer.value;
  });
}

/** One line for each good layer that was asked more than once. */
export function cpcNoteLines(result: CpcAskResult<unknown>): string[] {
  return [...result.good]
    .filter(([, { unusableBefore }]) => unusableBefore > 0)
    .map(([key, { unusableBefore }]) => `Live CPC outlook NOTE ${key}: ${unusableBefore} unusable answers before a good one`);
}

/** The service's four results by layer key. A wrong order is a finding, never an answer to ask again for. */
export function cpcServiceAnswers(
  results: readonly CpcOutlookLayerResult[]
): ReadonlyMap<string, CpcAnswer<CpcOutlookLayer>> {
  const order = results.map((r) => `${r.window} ${r.variable}`);
  if (order.join('|') !== CPC_LAYER_KEYS.join('|')) {
    throw new Error(`CPC outlook layer order changed: ${order.join(' | ')}`);
  }
  return new Map(
    results.map((r, i): [string, CpcAnswer<CpcOutlookLayer>] => [
      order[i],
      'error' in r ? { error: r.error } : { value: r.layer }
    ])
  );
}

const LAYER_PATHS = CPC_OUTLOOK_WINDOWS.flatMap((w) =>
  CPC_OUTLOOK_VARIABLES.map((v) => ({ key: `${w.id} ${v.id}`, path: `/${w.service}/MapServer/${v.layer}/query` }))
);

function describeBody(data: unknown): string {
  const error = typeof data === 'object' && data !== null ? (data as { error?: unknown }).error : undefined;
  if (typeof error !== 'object' || error === null) return 'no error object in the body';
  const { code, message } = error as { code?: unknown; message?: unknown };
  return `error ${String(code)} "${String(message).slice(0, MAX_TEXT_LENGTH)}"`;
}

/**
 * Records, for each layer, what the last HTTP 200 body said, and returns the reader. The response
 * itself is not changed. A path that names no layer throws, so that a changed path is seen.
 */
export function recordCpcBodies(client: AxiosInstance): (key: string) => string | undefined {
  const bodies = new Map<string, string>();
  client.interceptors.response.use((response) => {
    const layer = LAYER_PATHS.find(({ path }) => response.config.url?.endsWith(path));
    if (layer === undefined) throw new Error('CPC outlook request path names no known layer');
    bodies.set(layer.key, describeBody(response.data));
    return response;
  });
  return (key) => bodies.get(key);
}
