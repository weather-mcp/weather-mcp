/**
 * A stand-in for `feeds.meteoalarm.org`: the real `MeteoAlarmService` and the real axios client, with an
 * adapter that answers by path. The Dutch short list and its documents come from
 * `tests/fixtures/meteoalarm-netherlands/`, or are made here.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { AxiosError, type AxiosAdapter, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';
// axios's own unsafe subpath export, as in stubAdapter.ts
import settle from 'axios/unsafe/core/settle.js';
import { MeteoAlarmService } from '../../src/services/meteoalarm.js';
import { withRequestDeadline } from '../../src/utils/httpDeadline.js';

const FIXTURES = new URL('../fixtures/meteoalarm-netherlands/', import.meta.url);

/** The time at which every saved warning is in force and the saved list is 10 minutes old. */
export const SAVED_AT = new Date('2026-12-24T10:20:00Z');
export const INDEX_PATH = '/feeds/meteoalarm-legacy-atom-netherlands';
export const DOCUMENT_FOLDER = '/api/v1/warnings/feeds-netherlands/';

/** A country whose list is made here: the end of its addresses, and the code at the end of its list's `id`. */
export interface ListCountry {
  slug: string;
  code: string;
}
const NETHERLANDS: ListCountry = { slug: 'netherlands', code: 'NL' };

export function documentFolder({ slug }: ListCountry): string {
  return `/api/v1/warnings/feeds-${slug}/`;
}
export const KNMI_ENDING =
  ' This is not an all-clear. See the official warnings of KNMI: https://www.knmi.nl/nederland-nu/weer/waarschuwingen (land) ' +
  'and https://www.knmi.nl/nederland-nu/weer/waarschuwingen-en-verwachtingen/waarschuwingen-kust-en-noordzee (coast and North Sea)';

export function fixture(name: string): string {
  return readFileSync(new URL(name, FIXTURES), 'utf-8');
}

/** The uuids of the ten saved documents, in the order of the saved list. */
export function savedUuids(): string[] {
  const links = fixture('index.xml').matchAll(/cap\+xml" href="[^"]*\/([0-9a-f-]{36})"/g);
  return [...new Set([...links].map(match => match[1]))];
}

/** One answer: a body, a status with a body, a failed request, or any of these after a delay in ms. */
export type Reply =
  | string
  | { status: number; body?: string; delay?: number }
  | { code: string; delay?: number }
  | { throws: unknown };

export type Replies = Record<string, Reply>;

/** The saved list and its ten documents. */
export function savedReplies(): Replies {
  const replies: Replies = { [INDEX_PATH]: fixture('index.xml') };
  for (const file of readdirSync(FIXTURES)) {
    if (file.endsWith('.xml') && file !== 'index.xml') {
      replies[DOCUMENT_FOLDER + file.slice(0, -'.xml'.length)] = fixture(file);
    }
  }
  return replies;
}

export interface DocumentParts {
  status?: string;
  severity?: string;
  expires?: string;
  level?: string;
  event?: string;
  /** Leave the identifier or the info block out. */
  without?: 'identifier' | 'info';
}

export function capDocument(name: string, parts: DocumentParts = {}): string {
  const info =
    `<info><language>en-GB</language><event>${parts.event ?? `Wind ${name}`}</event><urgency>Expected</urgency>` +
    `<severity>${parts.severity ?? 'Moderate'}</severity><certainty>Likely</certainty>` +
    `<expires>${parts.expires ?? '2026-12-25T08:00:00+00:00'}</expires><headline>Headline ${name}</headline>` +
    `<parameter><valueName>awareness_level</valueName><value>${parts.level ?? '2; yellow; Moderate'}</value></parameter>` +
    '<area><areaDesc>Texel</areaDesc></area></info>';
  return (
    '<?xml version="1.0"?><alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">' +
    (parts.without === 'identifier' ? '' : `<identifier>NL.${name}</identifier>`) +
    '<sender>noreply@knmi.nl</sender><sent>2026-12-24T08:16:10+00:00</sent>' +
    `<status>${parts.status ?? 'Actual'}</status><msgType>Alert</msgType><scope>Public</scope>` +
    `${parts.without === 'info' ? '' : info}</alert>`
  );
}

export interface ListEntry {
  name: string;
  severity?: string;
  link?: string;
  /** The `cap:identifier` of the entry: by default the one of `capDocument(name)`; `null` leaves it out. */
  identifier?: string | null;
}

/** A short list with one entry for each document. */
export function shortList(
  entries: readonly (string | ListEntry)[],
  updated = '2026-12-24T10:10:40.140450Z',
  country = NETHERLANDS
): string {
  const body = entries
    .map(entry => (typeof entry === 'string' ? { name: entry } : entry))
    .map(({ name, severity = 'Moderate', link, identifier = `NL.${name}` }: ListEntry) =>
      `<entry><cap:severity>${severity}</cap:severity>` +
      (identifier === null ? '' : `<cap:identifier>${identifier}</cap:identifier>`) +
      `<link type="application/cap+xml" ` +
      `href="${link ?? `https://feeds.meteoalarm.org${documentFolder(country)}${name}`}"/><id>${name}</id></entry>`)
    .join('');
  return (
    '<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2">' +
    `<id>tag:meteoalarm.org,2021-02-19:${country.code}</id><title>MeteoAlarm</title><updated>${updated}</updated>${body}</feed>`
  );
}

/** A list of made documents, and the documents. */
export function madeReplies(names: readonly string[], updated?: string, country = NETHERLANDS): Replies {
  const replies: Replies = {
    [`/feeds/meteoalarm-legacy-atom-${country.slug}`]: shortList(names, updated, country)
  };
  for (const name of names) {
    replies[documentFolder(country) + name] = capDocument(name);
  }
  return replies;
}

export interface ExchangeOptions {
  deadline?: boolean;
  /** The service's own timeout, in place of `API_TIMEOUT_MS`. */
  timeout?: number;
}

export interface Exchange {
  service: MeteoAlarmService;
  /** Every request, in order. */
  requests: InternalAxiosRequestConfig[];
  /** The path of each request; clear with `requests.length = 0`. */
  paths: () => string[];
  /** The most requests that were open at one time. */
  mostOpen: () => number;
}

function pathOf(config: InternalAxiosRequestConfig): string {
  const url = config.url ?? '';
  return new URL(url.startsWith('http') ? url : `${config.baseURL ?? ''}${url}`).pathname;
}

/**
 * `replies` is read at each request, so a test may change it between calls. An unknown path rejects.
 *
 * A stub adapter takes the place of the service's own, and with it goes the deadline of each request and the
 * clamp to the tool budget. `deadline: true` puts them back around the stub, which then ends a delayed answer at
 * the request's signal, as a real request does.
 */
export function exchange(replies: Replies, { deadline = false, timeout }: ExchangeOptions = {}): Exchange {
  const service = new MeteoAlarmService(timeout === undefined ? {} : { timeout });
  const requests: InternalAxiosRequestConfig[] = [];
  let open = 0;
  let most = 0;
  const answer: AxiosAdapter = async config => {
    requests.push(config);
    const reply = replies[pathOf(config)];
    if (reply === undefined) {
      throw new Error(`no reply for ${pathOf(config)}`);
    }
    open++;
    most = Math.max(most, open);
    try {
      if (typeof reply === 'object' && 'delay' in reply && reply.delay !== undefined) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, reply.delay);
          config.signal?.addEventListener?.('abort', () => {
            clearTimeout(timer);
            resolve();
          });
        });
        if (config.signal?.aborted) {
          throw new AxiosError('canceled', AxiosError.ERR_CANCELED, config);
        }
      }
      if (typeof reply === 'object' && 'throws' in reply) {
        throw reply.throws;
      }
      if (typeof reply === 'object' && 'code' in reply) {
        throw new AxiosError(`SENTINEL ${reply.code}`, reply.code, config);
      }
      const { status, body } = typeof reply === 'string' ? { status: 200, body: reply } : reply;
      return await new Promise((resolve, reject) => {
        settle(resolve, reject, { status, statusText: '', headers: {}, data: body ?? '', config, request: {} });
      });
    } finally {
      open--;
    }
  };
  (service as unknown as { client: AxiosInstance }).client.defaults.adapter = deadline
    ? withRequestDeadline(answer)
    : answer;
  return { service, requests, paths: () => requests.map(pathOf), mostOpen: () => most };
}
