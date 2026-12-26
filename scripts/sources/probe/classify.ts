import { DataNotFoundError, ServiceUnavailableError } from '../../../src/errors/ApiError.js';
import { AvalancheForecastError } from '../../../src/services/avalancheForecast.js';
import { LandslideWarningsError } from '../../../src/services/landslideWarnings.js';
import { NATIONAL_CAP_FEEDS } from '../../../src/services/nationalCap.js';
import { isConnectionFailureCode } from '../../../src/utils/connectionFailure.js';
import type { NveFailureReason } from '../../../src/utils/nveFailure.js';
import { PEGEL_UNUSABLE_MESSAGE } from '../../../src/utils/pegelGauges.js';
import { NEA_UNUSABLE_MESSAGE } from '../../../src/utils/singaporeReadings.js';
import { SWOB_UNUSABLE_MESSAGE } from '../../../src/utils/swobReadings.js';
import type { Judgement } from './judge.js';
import { OUTCOME_OF_REASON } from './report.js';
import type { ProbeOutcome, ProbeReason } from './report.js';

/**
 * Turns what happened on the network, and what the answer held, into an outcome and a reason. Pure.
 * No text from an error or a header goes into a result.
 */

export interface RequestFacts {
  readonly host: string;
  /** Null when no answer came. */
  readonly status: number | null;
  /** The `Retry-After` header as sent. */
  readonly retryAfter: string | null;
  /** A proxy refused to connect. Then the status is the proxy's, and the source was never reached. */
  readonly tunnelRefused: boolean;
}

/** One question to one source: the requests it made, and how it ended. */
export interface AskFacts {
  readonly requests: readonly RequestFacts[];
  readonly registeredHosts: readonly string[];
  readonly ending:
    | { readonly settled: 'answered'; readonly judgement: Judgement }
    | { readonly settled: 'threw'; readonly error: unknown };
  readonly nowMs: number;
}

export interface Classification {
  readonly outcome: ProbeOutcome;
  readonly reason: ProbeReason;
  readonly httpStatus: number | null;
  readonly retryAfterSeconds: number | null;
  readonly dataAgeMinutes: number | null;
}

export interface SampleClassification extends Classification {
  readonly sample: { readonly asked: number; readonly usable: number };
}

// ---------------------------------------------------------------------------
// Service failures
// ---------------------------------------------------------------------------

type FailureReason = Extract<ProbeReason, 'timeout' | 'connection-failed' | 'too-large' | 'unusable-body'>;

/** Stands in a sentence for the success status of the answer. */
const SUCCESS = '{2xx}';

/** The fixed sentences of one service. `name` begins a sentence, and `target` follows "to the". */
function sentences(name: string, target: string, unusable: string): [string, FailureReason][] {
  return [
    [`${name} request timed out`, 'timeout'],
    [`Unable to connect to the ${target}`, 'connection-failed'],
    [`Unknown error occurred while contacting the ${target}`, 'connection-failed'],
    // A success status in a failure means that the body broke off.
    [`${name} returned status ${SUCCESS}`, 'connection-failed'],
    [`${name} response too large`, 'too-large'],
    [unusable, 'unusable-body'],
  ];
}

/**
 * Whole sentences only. A service that changes its wording then gives `internal-error`, which a
 * person will look at, and never a wrong reason.
 */
const FAILURE_SENTENCES: ReadonlyMap<string, FailureReason> = new Map([
  ...sentences('ECCC station readings', 'ECCC station readings API', SWOB_UNUSABLE_MESSAGE),
  ...sentences('NEA Singapore', 'NEA Singapore service', NEA_UNUSABLE_MESSAGE),
  ...sentences('PEGELONLINE', 'PEGELONLINE service', PEGEL_UNUSABLE_MESSAGE),
  ...Object.values(NATIONAL_CAP_FEEDS).flatMap(({ publisher }) => {
    const feed = `${publisher} alert feed`;
    return sentences(feed, feed, `${feed} index has an unexpected shape`);
  }),
  ['Open-Meteo API request failed', 'connection-failed'],
  [`Open-Meteo API error (${SUCCESS})`, 'connection-failed'],
  ['Open-Meteo response too large', 'too-large'],
]);

/** The errors of both NVE services have their reason as a field, so no sentence is compared. */
function nveReason(reason: NveFailureReason, status: number | null): FailureReason | 'internal-error' {
  switch (reason) {
    case 'timed out': return 'timeout';
    case 'could not connect': return 'connection-failed';
    case 'too large': return 'too-large';
    case 'unreadable answer': return 'unusable-body';
    // A success status in a failure means that the body broke off.
    case 'not available': return status !== null && isSuccess(status) ? 'connection-failed' : 'internal-error';
    default: return 'internal-error';
  }
}

/**
 * The reason that a service's own error gives, or `internal-error` for any other thrown value.
 * `status` is the one that was seen on the network. A sentence that names another one is not known.
 */
export function failureReason(error: unknown, status: number | null): FailureReason | 'internal-error' {
  // Open-Meteo has one sentence for a timeout and a failed connection, so only the code tells.
  if (error instanceof ServiceUnavailableError) {
    if (error.causeCode === 'ECONNABORTED' || error.causeCode === 'ETIMEDOUT') return 'timeout';
    return isConnectionFailureCode(error.causeCode) ? 'connection-failed' : 'internal-error';
  }
  if (error instanceof DataNotFoundError) return 'unusable-body';
  if (error instanceof AvalancheForecastError || error instanceof LandslideWarningsError) return nveReason(error.reason, status);
  if (!(error instanceof Error)) return 'internal-error';
  const sentence = error.message.replace(/(?<=returned status |API error \()\d+/, named =>
    status !== null && isSuccess(status) && named === String(status) ? SUCCESS : named
  );
  return FAILURE_SENTENCES.get(sentence) ?? 'internal-error';
}

// ---------------------------------------------------------------------------
// Retry-After
// ---------------------------------------------------------------------------

const MAX_RETRY_AFTER_SECONDS = 86_400;

/** Whole seconds from now, at most one day. Null when the header has neither of its two legal forms. */
export function readRetryAfter(value: string | null, nowMs: number): number | null {
  if (value === null) return null;
  let seconds: number;
  if (/^\d+$/.test(value)) {
    seconds = Number(value);
  } else {
    const ms = Date.parse(value);
    // Date.parse also reads "-1" and "1.5" as dates, so the text must be exactly an HTTP date.
    if (!Number.isFinite(ms) || new Date(ms).toUTCString() !== value) return null;
    seconds = Math.ceil((ms - nowMs) / 1000);
  }
  return Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(0, seconds));
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

const isSuccess = (status: number): boolean => status >= 200 && status < 300;

/** The item whose status explains the result: the first 429, else the first non-2xx, else the last. */
function decidingItem<T>(items: readonly T[], statusOf: (item: T) => number | null): T | undefined {
  const answered = items.flatMap(item => {
    const status = statusOf(item);
    return status === null ? [] : [{ item, status }];
  });
  const deciding =
    answered.find(({ status }) => status === 429) ?? answered.find(({ status }) => !isSuccess(status)) ?? answered.at(-1);
  return deciding?.item;
}

function statusReason(status: number | null): ProbeReason | undefined {
  if (status === null || isSuccess(status)) return undefined;
  if (status >= 500) return 'server-error';
  if (status >= 400) return 'http-refused';
  return 'redirected';
}

/** One ask. The order of these tests is the rule: the network decides before the answer does. */
export function classifyAsk({ requests, registeredHosts, ending, nowMs }: AskFacts): Classification {
  const result = (
    reason: ProbeReason,
    request?: RequestFacts,
    dataAgeMinutes: number | null = null
  ): Classification => ({
    outcome: OUTCOME_OF_REASON[reason],
    reason,
    httpStatus: request?.status ?? null,
    retryAfterSeconds:
      request?.status === 429 || request?.status === 503 ? readRetryAfter(request.retryAfter, nowMs) : null,
    dataAgeMinutes,
  });

  const unexpectedHost = requests.some(request => !registeredHosts.includes(request.host));
  // First, so that a proxy's own status is never read as the source's.
  if (requests.some(request => request.tunnelRefused)) {
    return result(unexpectedHost ? 'unexpected-host' : 'connection-failed');
  }

  const deciding = decidingItem(requests, request => request.status);
  if (deciding?.status === 429) return result('rate-limited', deciding);
  if (unexpectedHost) return result('unexpected-host', deciding);
  const byStatus = statusReason(deciding?.status ?? null);
  if (byStatus !== undefined) return result(byStatus, deciding);
  if (ending.settled === 'threw') return result(failureReason(ending.error, deciding?.status ?? null), deciding);
  const { judgement } = ending;
  return result(judgement.reason, deciding, judgement.usable ? judgement.ageMinutes : null);
}

const isUsable = ({ outcome }: Classification): boolean => outcome === 'healthy' || outcome === 'degraded';

/** The source answered properly at this place and had nothing to show. That is normal at one place. */
const isEmptyPlace = ({ reason }: Classification): boolean =>
  reason === 'no-usable-reading' || reason === 'stale-data';

/** One result for a probe that asks the same question at several places. `asks` holds those really asked. */
export function classifySample(asks: readonly Classification[]): SampleClassification {
  const good = asks.filter(isUsable);
  const broken = asks.filter(ask => !isUsable(ask) && !isEmptyPlace(ask));
  const sample = { asked: asks.length, usable: good.length };

  // These two stand whatever the other places gave.
  const overriding =
    asks.find(ask => ask.reason === 'rate-limited') ?? asks.find(ask => ask.reason === 'unexpected-host');
  if (overriding !== undefined) return { ...overriding, sample };

  if (good.length > 0) {
    const reason: ProbeReason = broken.length > 0 ? 'partial-answer' : 'ok';
    const deciding = decidingItem(asks, ask => ask.httpStatus);
    const ages = good.flatMap(ask => ask.dataAgeMinutes ?? []);
    return {
      outcome: OUTCOME_OF_REASON[reason],
      reason,
      httpStatus: deciding?.httpStatus ?? null,
      retryAfterSeconds: deciding?.retryAfterSeconds ?? null,
      dataAgeMinutes: ages.length === 0 ? null : Math.min(...ages),
      sample,
    };
  }
  const first = broken.at(0) ?? asks.at(0);
  if (first === undefined) throw new Error('A sample needs at least one ask');
  return { ...first, sample };
}
