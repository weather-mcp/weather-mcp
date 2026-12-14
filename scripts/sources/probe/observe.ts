import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import type { RequestFacts } from './classify.js';

/**
 * Watches the HTTP requests that a service makes. The services hide the status and the headers on
 * purpose, so this reads them from Node's own diagnostics channels and changes nothing.
 */

export interface RequestRecord extends RequestFacts {
  /** The socket error's code, such as `ECONNREFUSED`. A deadline gives `ERR_CANCELED`. */
  readonly errorCode: string | null;
}

export interface Observation<T> {
  /** In the order that the requests were first seen. */
  readonly requests: readonly RequestRecord[];
  readonly ending:
    | { readonly settled: 'answered'; readonly value: T }
    | { readonly settled: 'threw'; readonly error: unknown };
}

type MutableRecord = { -readonly [K in keyof RequestRecord]: RequestRecord[K] };

/** Every request that some observation has counted, so that a late event never enters the next one. */
const seen = new WeakSet<object>();

/** The fields of an untrusted value, or none when it is not an object. */
function fieldsOf(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

const stringOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/**
 * Our tunnel agent hands a proxy's refusal to the request as if the origin had answered it. A real
 * answer to an https request always comes over an encrypted socket.
 */
function isRefusedTunnel(request: Readonly<Record<string, unknown>>, statusMessage: unknown): boolean {
  return (
    request.protocol === 'https:' &&
    fieldsOf(request.socket).encrypted !== true &&
    statusMessage === 'Proxy refused CONNECT'
  );
}

/**
 * Runs `fn` and records each request made while it runs. It never rejects. Run one observation at a
 * time: the channels are process-wide, so two at once would share their requests.
 */
export async function observeRequests<T>(fn: () => Promise<T>): Promise<Observation<T>> {
  const requests: MutableRecord[] = [];
  const recordOf = new WeakMap<object, MutableRecord>();

  // Any event can be a request's first: one that gets no socket reports only its error.
  const find = (request: unknown): MutableRecord | undefined => {
    if (typeof request !== 'object' || request === null) return undefined;
    const known = recordOf.get(request);
    if (known !== undefined || seen.has(request)) return known;
    const record: MutableRecord = {
      host: stringOrNull(fieldsOf(request).host) ?? '',
      status: null,
      retryAfter: null,
      errorCode: null,
      tunnelRefused: false,
    };
    seen.add(request);
    recordOf.set(request, record);
    requests.push(record);
    return record;
  };

  const onStart = (message: unknown): void => {
    find(fieldsOf(message).request);
  };
  const onError = (message: unknown): void => {
    const { request, error } = fieldsOf(message);
    const record = find(request);
    if (record !== undefined) record.errorCode = stringOrNull(fieldsOf(error).code);
  };
  // Despite its name, this one fires when the headers arrive, before the body.
  const onResponse = (message: unknown): void => {
    const { request, response } = fieldsOf(message);
    const record = find(request);
    if (record === undefined) return;
    const { statusCode, statusMessage, headers } = fieldsOf(response);
    record.status = typeof statusCode === 'number' ? statusCode : null;
    record.retryAfter = stringOrNull(fieldsOf(headers)['retry-after']);
    record.tunnelRefused = isRefusedTunnel(fieldsOf(request), statusMessage);
  };

  subscribe('http.client.request.start', onStart);
  subscribe('http.client.request.error', onError);
  subscribe('http.client.response.finish', onResponse);
  try {
    return { requests, ending: { settled: 'answered', value: await fn() } };
  } catch (error) {
    return { requests, ending: { settled: 'threw', error } };
  } finally {
    unsubscribe('http.client.request.start', onStart);
    unsubscribe('http.client.request.error', onError);
    unsubscribe('http.client.response.finish', onResponse);
  }
}
