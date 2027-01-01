/**
 * Blitzortung.org MQTT client for real-time lightning detection
 * Community-operated global lightning detection network (free, no API key required)
 *
 * Data access via public MQTT broker maintained for homeassistant-blitzortung integration
 * @see https://github.com/mrk-its/homeassistant-blitzortung
 * @see https://www.blitzortung.org/
 */

import type { MqttClient } from 'mqtt';
import { logger, redactCoordinatesForLogging, redactUrlForLogging } from '../utils/logger.js';
import { LightningStrike, LightningFeedFailure, LightningFeedFailureReason } from '../types/lightning.js';
import { calculateGeohashSubscriptions } from '../utils/geohash.js';
import { MqttLoadFailedError, MqttUnavailableError } from '../errors/ApiError.js';
import { remainingToolBudgetMs } from '../utils/toolBudget.js';
import { parseStrike, StrikeBuffer, STRIKE_BUFFER_MAX_STRIKES } from '../utils/strikeBuffer.js';
import type { StrikeRejectReason } from '../utils/strikeBuffer.js';

/**
 * The `mqtt` package is an **optional** dependency: it is the only dependency
 * reached by a single tool, and `get_lightning_activity` is absent from the
 * default `basic` preset. Declaring it optional lets an installer drop 38
 * packages with `--omit=optional`.
 *
 * That only works if nothing imports it at module load. The import below is
 * type-only (it erases at compile time), and the value half is resolved lazily
 * at the one call site that needs it — `ensureConnected`. A static import here
 * would take the whole server down at startup when the package is absent, not
 * just this tool: `src/index.ts` imports this module unconditionally, above the
 * tool gate.
 *
 * Note that `import type` still requires the package at **build** time — `tsc`
 * must resolve its declarations even though the emitted JavaScript never loads
 * it. The opt-out is therefore a property of the published package, not of a
 * source build.
 */
type MqttModule = (typeof import('mqtt'))['default'];

/** A subscription not accessed for longer than this is unsubscribed by the prune. */
export const SUBSCRIPTION_IDLE_THRESHOLD_MS = 60 * 60 * 1000;

/** How often the prune runs. */
export const SUBSCRIPTION_PRUNE_INTERVAL_MS = 15 * 60 * 1000;

/**
 * How often saved locations are re-warmed. Each re-warm re-stamps a saved location's
 * geohashes, so their access stamp is never older than this interval and can never pass
 * the idle threshold. Derived, never a second literal; the half margin absorbs event-loop
 * delay.
 */
export const PREWARM_REFRESH_INTERVAL_MS = SUBSCRIPTION_IDLE_THRESHOLD_MS / 2;

/**
 * What one pre-warm call did. An out-parameter, like `subscribeToLocation`'s `phase`: the
 * service is a singleton shared by overlapping callers, so a result field would be read by
 * the wrong one. `status` stays unset when the call failed.
 */
export interface PrewarmOutcome {
  status?: 'subscribed' | 'refreshed' | 'skipped-capacity' | 'skipped-reconnecting';
}

/**
 * Which bound decided a coverage start: a first acceptance of a tile by the broker
 * (`subscription`), an acceptance repeated after a reconnect (`connection`), the newest strike
 * the full buffer dropped, or the moment when a sleep or a changed clock was noticed (`clock`).
 * An out-parameter of `getCoverageStart`, for the same reason as `PrewarmOutcome`: the service
 * is a shared singleton, so a "last bound" field would be read by the wrong caller.
 */
export interface CoverageStartBound {
  boundedBy?: 'subscription' | 'connection' | 'buffer' | 'clock';
  /**
   * Set when no usable strike of the last 30 minutes (`FEED_SILENCE_MS`) has come in from any watched
   * area, not only from the one asked for: `refused` when a message of the last 30 minutes could not be
   * used, else `silent`. An open connection proves the broker, not the detection behind it; only a strike does.
   */
  noRecentStrike?: 'silent' | 'refused';
  /**
   * As far back as the whole area was watched in all, set only when something other than the first watch decided the
   * start. The time between two connections is left out. It tells an area that was watched for hours from one that is new.
   */
  firstWatchedAt?: Date;
  /** When a sleep or a changed clock was last noticed since the area was first watched, whatever decided the start. */
  clockGapAt?: Date;
  /**
   * From when the feed's silence counts, set only when that is before the start: a full buffer, a sleep or a changed
   * clock does not end a silence. The longest silence seen on either clock, so it is never a claim of watched time.
   */
  silenceFrom?: Date;
}

/**
 * Three-state resolution memo. `undefined` = not yet attempted, a module =
 * loaded, `null` = attempted and confirmed absent. Without it, an absent module
 * re-throws and re-logs on every query and every prewarmed location.
 */
let mqttModule: MqttModule | null | undefined;

/**
 * Single-flight guard for an import already in progress.
 *
 * The value memo alone does not close the startup race: the pre-warm refresh
 * (`src/server/lightningPrewarm.ts`) fires `prewarmLocation(...)` for every saved
 * location without awaiting the previous one, so with two saved locations both callers can observe
 * `mqttModule === undefined` before either import settles, both start an import,
 * and both emit the supposedly once-per-process warning.
 */
let mqttLoadPromise: Promise<MqttModule> | undefined;

/**
 * Resolve the optional `mqtt` package, at most once per process.
 *
 * Throws `MqttUnavailableError` when the package is genuinely absent, and
 * `MqttLoadFailedError` when it resolved but failed to load. Both are contract
 * failures; only the first is memoised. A load failure leaves the memo
 * `undefined` so it is retried rather than cached as an absence for the life of
 * the process.
 *
 * That retry is worth having for a transient failure, but note it cannot heal a
 * genuinely broken package: Node caches the failed module, so re-importing the
 * same specifier in the same process replays the same rejection even after the
 * files on disk are repaired. Verified against the built dist — repairing
 * `mqtt` under a running server still errors until it is restarted. The unit
 * mock is more forgiving than Node here, so the suite cannot show this.
 */
async function loadMqtt(): Promise<MqttModule> {
  // Explicit three-state discrimination: `null` and `undefined` mean different
  // things here, so these checks are deliberately not a `!= null` test.
  if (mqttModule === null) {
    throw new MqttUnavailableError();
  }
  if (mqttModule !== undefined) {
    return mqttModule;
  }
  if (mqttLoadPromise !== undefined) {
    return mqttLoadPromise;
  }

  // Assigned synchronously, before the first await, or the race above is
  // unchanged. Every concurrent caller receives this same promise, so the
  // classification and the warning below happen exactly once.
  mqttLoadPromise = import('mqtt').then(
    (loaded) => {
      mqttModule = loaded.default;
      mqttLoadPromise = undefined;
      return mqttModule;
    },
    (error: unknown) => {
      mqttLoadPromise = undefined;

      if ((error as NodeJS.ErrnoException | undefined)?.code === 'ERR_MODULE_NOT_FOUND') {
        mqttModule = null;
        // Said once per process, on the transition to `null`. Callers must not
        // repeat it: prewarm runs this path once per saved location.
        logger.warn('Lightning detection unavailable: the optional mqtt package is not installed', {
          package: 'mqtt',
          tool: 'get_lightning_activity',
          remedy: 'Reinstall without --omit=optional'
        });
        throw new MqttUnavailableError();
      }

      // A real fault, not an absence. The memo stays `undefined` so the next
      // caller retries, and the message stays distinct from the absent one —
      // telling someone to reinstall without --omit=optional when they never
      // omitted it sends them after the wrong fix.
      //
      // It is still a **contract** failure. Letting the raw error propagate put
      // it through `getLightningStrikes`'s generic catch to `return []`, which
      // renders a green safety verdict built from a module that never loaded.
      // Note a corrupt CommonJS package reports `MODULE_NOT_FOUND`, not
      // `ERR_MODULE_NOT_FOUND`, so it lands here and not in the branch above.
      const failure = error as NodeJS.ErrnoException | undefined;
      // The `Error` slot is deliberately left empty — the logger would serialise
      // its message and stack, and the underlying failure can carry a
      // `Require stack:` of absolute paths. Only its name and code are kept.
      logger.error('Lightning detection unavailable: the optional mqtt package failed to load', undefined, {
        package: 'mqtt',
        tool: 'get_lightning_activity',
        name: failure?.name,
        code: failure?.code
      });
      throw new MqttLoadFailedError();
    }
  );

  return mqttLoadPromise;
}

/**
 * At most one 'Lightning feed messages rejected' warn per this interval. The flush is lazy: the next
 * reject after the interval carries the counts since the last warn. No timer, so nothing for the
 * shutdown coordinator to know about; counts left when rejects stop are never printed.
 */
const REJECT_WARN_INTERVAL_MS = 60_000;

/**
 * With no usable strike this young, the feed shows no sign of life. The same 30 minutes as the safety
 * level's look-back (`SAFETY_LOOKBACK_MINUTES` in `src/handlers/lightningHandler.ts`).
 */
export const FEED_SILENCE_MS = 30 * 60 * 1000;

/**
 * When the wall clock moved by more than this against the monotonic clock, either way, the computer slept or its clock
 * was changed, and the watch starts again: strikes of that time may not have come, or were refused or deleted by their
 * time. One keep-alive interval of the connection: a shorter sleep leaves it open.
 */
const CLOCK_GAP_MS = 60 * 1000;
/** A gap this close to a reconnect or a removed strike decided the start together with it. */
const SAME_MOMENT_MS = 1000;

/**
 * One moment on both clocks. Watched time is taken from `mono` (`performance.now`), which nobody can set; on Linux it
 * stands still while the computer sleeps. `at` is the wall clock, for printed times and for the age of strikes.
 */
export interface ClockSample {
  at: number;
  mono: number;
}

const readClocks = (): ClockSample => ({ at: Date.now(), mono: performance.now() });

/** A moment of the monotonic clock as wall time, counted back from `now` and never after it. */
const shownAt = (mono: number, now: ClockSample): number => Math.min(now.at, Math.ceil(now.at - (now.mono - mono)));

/** Failed tiles remembered on one connection, so many refused places cannot grow the set without end. */
const MAX_FAILED_GEOHASHES = 1_000;

/**
 * Broker schemes that are not plaintext. mqtt 5.16.1's Node branch maps ssl, tls
 * and mqtts to TLS and wss to a secure WebSocket; wxs and alis are its
 * browser-branch secure schemes (on Node they fail to connect, which is not a
 * plaintext link).
 */
const ENCRYPTED_BROKER_SCHEMES: ReadonlySet<string> = new Set(['mqtts', 'wss', 'ssl', 'tls', 'wxs', 'alis']);

/** True when the broker URL's scheme is one `mqtt` treats as secure. Never logs. */
export function isEncryptedBrokerUrl(url: string): boolean {
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    return false;
  }
  return ENCRYPTED_BROKER_SCHEMES.has(protocol.slice(0, -1).toLowerCase());
}

/**
 * How long `disconnect()` lets an accepted connection close by itself before it destroys the socket,
 * and how long it then waits for a stream that had failed before. In a shutdown the steps before it
 * can use 400 + 750 ms, so 400 + 750 + 250 + 50 = 1450 of the 1500 ms (`SHUTDOWN_DEADLINE_MS`).
 */
const DISCONNECT_GRACE_MS = 250;
const FAILED_STREAM_GRACE_MS = 50;

/** The CONNACK return code "server unavailable" (MQTT 3.1.1, 3.2.2.3): the one refusal that can end soon. */
const CONNACK_SERVER_UNAVAILABLE = 3;

/**
 * Whether an `error` event of mqtt.js is the broker refusing a connection. Its numeric code is then
 * the CONNACK return code, 1 to 5. A network failure has a string code, and a protocol fault 128 or more.
 */
function isConnackRefusal(code: unknown): code is number {
  return typeof code === 'number' && Number.isInteger(code) && code >= 1 && code <= 5;
}

export class BlitzortungService {
  private client: MqttClient | null = null;
  // SECURITY WARNING: Default broker uses PLAINTEXT MQTT (port 1883)
  // The public Blitzortung community broker (blitzortung.ha.sed.pl) does not support TLS.
  // While lightning strike data is public information, plaintext connections allow:
  //   - Network observers to see which regions you're monitoring (via MQTT subscriptions)
  //   - Potential message tampering (injecting false lightning data)
  //
  // RECOMMENDED MITIGATIONS:
  //   1. Set BLITZORTUNG_MQTT_URL to a TLS-enabled broker (mqtts:// or wss://)
  //   2. Run a local MQTT proxy with TLS termination
  //   3. Deploy in a trusted network environment
  //
  // Location privacy: the subscribed geohash tiles show the broker roughly which circle is watched.
  // `get_lightning_activity` never asks for a circle under about 50 km, whatever radius the caller
  // gives, so a small radius does not give the broker finer tiles than a 50 km search does.
  private readonly brokerUrl = process.env.BLITZORTUNG_MQTT_URL || 'mqtt://blitzortung.ha.sed.pl:1883';
  // The broker as it may appear in a log line: scheme, host and port. The URL itself can carry
  // credentials in userinfo or the query, and mqtt forwards both to the broker.
  private readonly brokerDisplay = redactUrlForLogging(this.brokerUrl);
  private readonly topicPrefix = 'blitzortung/1.1';
  private readonly reconnectPeriod = 5000; // 5 seconds, after a lost or failed connection
  // After a refused connection: the first wait, which doubles at each refusal, and the longest.
  private readonly refusedFirstWaitMs = 15_000;
  private readonly refusedLongestWaitMs = 600_000;
  private readonly connectTimeout = 30000; // 30 seconds

  // Rolling buffer of recent strikes (last 2 hours). Only `parseStrike` output enters it
  // (src/utils/strikeBuffer.ts states the invariant).
  private readonly bufferDuration = 120 * 60 * 1000; // 2 hours in milliseconds
  private strikeBuffer = new StrikeBuffer({ maxSize: STRIKE_BUFFER_MAX_STRIKES, retentionMs: this.bufferDuration });

  // Rejected feed messages, counted per reason since the last bounded warn.
  private rejectCounts: Partial<Record<StrikeRejectReason, number>> = {};
  private lastRejectWarnAt: number | null = null;

  // Signs of life of the feed, from any watched tile. `close` and `disconnect()` leave both as they are:
  // a strike of the last 30 minutes stays one, and an area's coverage starts again there anyway.
  // The newest strike that came in, by its own time and never later than the clock of its arrival.
  private newestStrikeAt: number | null = null;
  // When that strike came in, on the monotonic clock. A computer clock that was set back comes to the
  // strike's own time again later, and the strike must not read as a new one then.
  private newestStrikeSeenAt = 0;
  // When the last message that could not be used came in. Apart from the counts, which each warn clears.
  private lastRejectAt: number | null = null;

  // Subscription management with LRU tracking
  private subscribedGeohashes: Map<string, number> = new Map(); // geohash -> last access timestamp
  // When the broker first accepted a tracked geohash. Survives a reconnect, so a later acceptance
  // of the same geohash is known to be a repeated one.
  private geohashFirstSubscribed: Map<string, number> = new Map(); // geohash -> monotonic time
  // How long each tracked geohash was accepted before its acceptance of now, in milliseconds. An outage adds nothing.
  private geohashWatchedBefore: Map<string, number> = new Map();
  // The newest subscribe attempt that asked for each geohash on the current connection. A result
  // counts only for the geohashes whose newest attempt it answers.
  private geohashAttempts: Map<string, number> = new Map();
  private lastAttempt = 0;
  // Acceptances on the current connection. Strikes arrive for a geohash only from here on, so this
  // is what a query's monitoring coverage starts from. `silence`: the longest time since then that a query has
  // seen on either clock, in milliseconds. A clock that is set back does not shorten it.
  private geohashAccepted: Map<string, ClockSample & { repeated: boolean; silence: number }> = new Map();
  // Wall clock minus monotonic clock at the first look or the last gap, and the monotonic time of that gap. Not
  // at the last look: small steps would add up unseen.
  private clockLead: number | null = null;
  private clockGapAt: number | null = null;
  // Geohashes whose newest attempt failed on the current connection. They are no longer tracked, so
  // this is what tells a query already waiting on one that it was refused, not evicted.
  private failedGeohashes: Set<string> = new Set();
  // The limit removed an entry on this connection: an unknown geohash may be a failed one.
  private failedGeohashesTrimmed = false;
  private readonly maxSubscriptions = 50; // Limit concurrent subscriptions to prevent unbounded growth
  private isConnecting = false;
  private isConnected = false;

  // A query's transport outcome is bound to the array that query returns, never held in a
  // "last failure" field. `getLightningStrikes` suspends for 10s at the accumulation wait, and
  // the MCP SDK starts each tools/call on its own promise chain, so overlapping queries would
  // read each other's outcome through any shared field - rendering a successful query as an
  // outage, or erasing a real one. A WeakMap lets a returned array take its entry with it.
  private readonly feedFailures = new WeakMap<LightningStrike[], LightningFeedFailure>();

  // Bumped on every connection loss (the `close` event, and the post-connect `error` event).
  // A close after subscribe resolves rejects nothing, so the catch below never sees it, and
  // mqtt's own reconnect can restore `isConnected` before the query returns - a final boolean
  // check would miss the gap entirely. Comparing the counter across the collection window is
  // what makes a mid-query outage distinguishable from a first-query cold start.
  private connectionLossGeneration = 0;

  // Callers waiting for the current client's next `connect` while mqtt.js reconnects it. Held on
  // the service, not as listeners on the client: the existing `connect` handler drains it, so a
  // settled waiter leaves no listener behind.
  private readonly reconnectWaiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>();

  // Bumped by every `disconnect()`, with or without a client, so work that waited across one neither
  // opens a connection after it nor joins a later one. Read and compared inside one call only, and
  // apart from `connectionLossGeneration`, which counts losses that mqtt.js repairs.
  private disconnects = 0;
  // The close in progress. Cleared together with `client`, so no new client can exist before it is over.
  private closing: Promise<void> | null = null;
  // Ends the first connect in progress. Set only while `ensureConnected` waits for it.
  private abandonFirstConnect: (() => void) | null = null;

  constructor() {
    // Start cleanup interval
    this.startCleanupInterval();
    // Start subscription pruning interval
    this.startSubscriptionPruning();
  }

  /**
   * Connect to MQTT broker if not already connected
   */
  private async ensureConnected(mqtt: MqttModule): Promise<void> {
    if (this.isConnected && this.client) {
      // `disconnect()` has begun, and the connection counts as accepted until it has closed. mqtt.js
      // sets the field in the same synchronous run as `end`, and never on a lost connection.
      if (this.client.disconnecting) {
        throw new Error('MQTT client disconnected');
      }
      return;
    }

    if (this.isConnecting) {
      // Wait for existing connection attempt
      const disconnectsBefore = this.disconnects;
      await new Promise<void>((resolve) => {
        const checkInterval = setInterval(() => {
          if (this.disconnects !== disconnectsBefore || this.isConnected || !this.isConnecting) {
            clearInterval(checkInterval);
            resolve();
          }
        }, 100);
      });
      // Looked at before the flags: after a `disconnect()` they can already belong to a new attempt.
      if (this.disconnects !== disconnectsBefore) {
        throw new Error('MQTT client disconnected');
      }
      if (this.isConnected || !this.client) {
        return;
      }
      // The attempt failed and mqtt.js tries again by itself. Go on only once it has connected: a
      // subscribe sent now is queued by the client, and it still reaches the broker after a second
      // failure has ended its callback, so the broker would feed tiles that nothing here tracks.
      return this.waitForReconnect();
    }

    if (this.client) {
      // A client that exists but is neither connected nor connecting is one mqtt.js is reconnecting
      // by itself (after `reconnectPeriod`, or longer when the broker refused it), and the `connect` handler below subscribes every tracked tile
      // again. Wait for THAT client's next connect. Never open a second one: the first would keep its handlers,
      // mark this service connected for a client it no longer holds, and bump the shared loss
      // generation on its own close (RF-24). Decided in the same synchronous run as the two guards
      // above (G20).
      return this.waitForReconnect();
    }

    // NOTHING may await between the `isConnecting` check above and the
    // assignment below. That flag is the only guard against concurrent callers
    // each opening their own broker connection, and it works precisely because
    // it is set in the same synchronous run as the check that reads it.
    //
    // This is why the resolved `mqtt` module arrives as a parameter rather than
    // being awaited here: `subscribeToLocation` resolves it before calling this
    // method. An `await loadMqtt()` in this window let all three startup
    // prewarms past the guard and opened three connections, orphaning two
    // clients that stayed connected with live message handlers.
    //
    // Invariant: `isConnecting` is false on every path out of this method that
    // did not connect — the catch at the foot of the try restores it.
    //
    // `this.client` is null here: the broker connect below runs only on first use and after
    // `disconnect()`. A client mqtt.js is reconnecting is waited on above, never replaced.
    this.isConnecting = true;

    try {
      // Security warning for plaintext connections
      const isPlaintext = !isEncryptedBrokerUrl(this.brokerUrl);

      if (isPlaintext) {
        logger.warn('SECURITY: Using plaintext MQTT connection (unencrypted)', {
          broker: this.brokerDisplay,
          securityEvent: true,
          recommendation: 'Use BLITZORTUNG_MQTT_URL environment variable to configure TLS broker (mqtts:// or wss://)'
        });
      }

      logger.info('Connecting to Blitzortung MQTT broker', {
        broker: this.brokerDisplay,
        encrypted: !isPlaintext
      });

      // Held here and not read through `this.client`, which is null after `disconnect()`.
      const client = mqtt.connect(this.brokerUrl, {
        reconnectPeriod: this.reconnectPeriod,
        connectTimeout: this.connectTimeout,
        // The client's own resubscribe reports no result, so a refused topic would go unnoticed.
        // The `connect` handler subscribes again instead.
        resubscribe: false,
        // Without this, mqtt.js never tries again after a refusal, and the feed stays down until a
        // restart. The `error` handler sets how long it waits.
        reconnectOnConnackError: true,
        clientId: `weather-mcp-${Math.random().toString(16).slice(2, 10)}`
      });
      this.client = client;
      // A failed stream can send its `error` and `close` long after `disconnect()` gave it up. The
      // state is then the next client's.
      const retired = (): boolean => this.client !== null && this.client !== client;
      // Refusals since this client was last accepted.
      let refusals = 0;

      await new Promise<void>((resolve, reject) => {
        const timeoutId = setTimeout(() => {
          reject(new Error('MQTT connection timeout'));
        }, this.connectTimeout);
        this.abandonFirstConnect = (): void => {
          clearTimeout(timeoutId);
          reject(new Error('MQTT client disconnected'));
        };

        // Runs on the first connect and on every mqtt.js reconnect of this client. On a reconnect
        // the `clearTimeout` and `resolve` below are no-ops on a spent timer and a settled promise.
        client.on('connect', () => {
          clearTimeout(timeoutId);
          this.isConnected = true;
          this.isConnecting = false;
          if (refusals > 0) {
            refusals = 0;
            client.options.reconnectPeriod = this.reconnectPeriod;
          }
          logger.info('Connected to Blitzortung MQTT broker');
          // Before the waiters are released, so a waiting query finds its tiles already asked for.
          this.resubscribeTracked();
          for (const waiter of [...this.reconnectWaiters]) {
            waiter.resolve();
          }
          this.reconnectWaiters.clear();
          resolve();
        });

        client.on('error', (error) => {
          if (retired()) {
            return;
          }
          clearTimeout(timeoutId);
          this.isConnecting = false;
          this.connectionLossGeneration++;
          // The `Error` slot is deliberately left empty, as at the three other failure sites below:
          // the logger serialises message and stack, and the transport decides what goes in them —
          // mqtt names the broker host and port, and ws puts the raw address in `Invalid URL: …`.
          // Only the name and code are kept.
          const failure = error as NodeJS.ErrnoException;
          logger.error('MQTT connection error', undefined, {
            name: failure.name,
            code: failure.code
          });
          const code: unknown = failure.code;
          if (!this.isConnected && isConnackRefusal(code)) {
            // Set here and with no `await`: mqtt.js reads the wait when this handler returns, and
            // starts its timer. Any other error leaves the wait in force as it is.
            client.options.reconnectPeriod = this.refusedWaitMs(code, refusals);
            refusals++;
          }
          reject(error);
        });

        client.on('close', () => {
          if (retired()) {
            return;
          }
          this.isConnected = false;
          this.connectionLossGeneration++;
          // A new connection starts with no subscription, and a late result belongs to the old one.
          for (const geohash of [...this.geohashAccepted.keys()]) {
            this.endAcceptance(geohash);
          }
          this.geohashAttempts.clear();
          this.clearFailedGeohashes();
          logger.warn('MQTT connection closed');
        });

        client.on('message', this.handleMessage.bind(this));
      });
    } catch (error) {
      this.isConnecting = false;
      throw error;
    } finally {
      this.abandonFirstConnect = null;
    }
  }

  /**
   * How long to wait after a refused connection, given the refusals before it. "Server unavailable"
   * can end soon, so its wait starts short and doubles. The other codes refuse this client (its
   * protocol version, id, login or rights), which time alone does not change.
   */
  private refusedWaitMs(code: number, refusalsBefore: number): number {
    return code === CONNACK_SERVER_UNAVAILABLE
      ? Math.min(this.refusedLongestWaitMs, this.refusedFirstWaitMs * 2 ** refusalsBefore)
      : this.refusedLongestWaitMs;
  }

  /**
   * Wait for the current client's next `connect` while mqtt.js reconnects it. Bounded by the
   * connect timeout, with the same message as a first connect, so the query's catch classifies it
   * `connect_timeout`. Sets and reads no `isConnecting`, so pre-warm's `skipped-reconnecting`
   * keeps its meaning. The timer is ref'd: it is a deadline that bounds a caller (G114). Every
   * settle path clears it and removes the waiter.
   */
  private waitForReconnect(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const entry = {
        resolve: (): void => {
          clearTimeout(timer);
          this.reconnectWaiters.delete(entry);
          resolve();
        },
        reject: (error: Error): void => {
          clearTimeout(timer);
          this.reconnectWaiters.delete(entry);
          reject(error);
        }
      };
      const timer = setTimeout(() => {
        entry.reject(new Error('MQTT connection timeout'));
      }, this.connectTimeout);
      this.reconnectWaiters.add(entry);
    });
  }

  /**
   * Handle incoming MQTT message. The payload is untrusted twice over (plaintext link, third-party
   * broker): `parseStrike` validates it, and a reject is counted, never logged per message.
   */
  private handleMessage(topic: string, payload: Buffer): void {
    const now = this.noteClocks().at;
    const parsed = parseStrike(payload, now);
    if (!parsed.ok) {
      this.recordReject(parsed.reason);
      return;
    }

    // The strike's own time, not its arrival: a feed far behind, or a fast computer clock, is no sign
    // of life. A mark ahead of the clock is from before the clock was set back, so it is replaced.
    const struckAt = Math.min(parsed.strike.timestamp.getTime(), now);
    if (this.newestStrikeAt === null || this.newestStrikeAt > now || struckAt > this.newestStrikeAt) {
      this.newestStrikeAt = struckAt;
      this.newestStrikeSeenAt = performance.now();
    }

    const before = this.strikeBuffer.size;
    const { trimmed } = this.strikeBuffer.add(parsed.key, parsed.strike);
    if (trimmed > 0) {
      // Safety bounds: the oldest 10% by insertion order made room for this strike.
      logger.warn('Lightning strike buffer at capacity, removing oldest entries', {
        currentSize: before,
        maxSize: STRIKE_BUFFER_MAX_STRIKES,
        securityEvent: true
      });
    }

    // Log strikes at DEBUG level with coordinate redaction for privacy
    // Strike coordinates are rounded to ~1km precision to prevent tracking individual locations
    const strike = parsed.strike;
    const redacted = redactCoordinatesForLogging(strike.latitude, strike.longitude);
    logger.debug('Lightning strike added to buffer', {
      bufferSize: this.strikeBuffer.size,
      strike: {
        lat: redacted.lat,
        lon: redacted.lon,
        time: strike.timestamp.toISOString(),
        topic
      }
    });
  }

  /**
   * Count a rejected feed message, and warn at most once per REJECT_WARN_INTERVAL_MS. The warn
   * carries reasons and counts only: no topic, no payload, no parse error text (all broker-shaped).
   */
  private recordReject(reason: StrikeRejectReason): void {
    this.rejectCounts[reason] = (this.rejectCounts[reason] ?? 0) + 1;
    const now = Date.now();
    this.lastRejectAt = now;
    if (this.lastRejectWarnAt === null || now - this.lastRejectWarnAt >= REJECT_WARN_INTERVAL_MS) {
      logger.warn('Lightning feed messages rejected', {
        rejected: { ...this.rejectCounts },
        securityEvent: true
      });
      this.rejectCounts = {};
      this.lastRejectWarnAt = now;
    }
  }

  /** Geohash characters are separated by slashes in the topic: "dhv" is "blitzortung/1.1/d/h/v/#". */
  private topicFor(geohash: string): string {
    return `${this.topicPrefix}/${geohash.split('').join('/')}/#`;
  }

  /** Give each geohash one new attempt number. Its earlier acceptance and results stop counting. */
  private startAttempt(geohashes: Iterable<string>): number {
    const attempt = ++this.lastAttempt;
    for (const geohash of geohashes) {
      this.geohashAttempts.set(geohash, attempt);
      this.endAcceptance(geohash);
      this.failedGeohashes.delete(geohash);
    }
    return attempt;
  }

  /**
   * Note a sleep or a changed clock. Called at each message, acceptance, query and buffer cleanup, so it is found
   * within minutes; the watch starts again from when it is found.
   */
  private noteClocks(now = readClocks()): ClockSample {
    const lead = now.at - now.mono;
    this.clockLead ??= lead;
    if (Math.abs(lead - this.clockLead) > CLOCK_GAP_MS) {
      this.clockLead = lead;
      this.clockGapAt = now.mono;
    }
    return now;
  }

  /** Record the broker's acceptance, unless the attempt is no longer the newest or the link is down. */
  private acceptGeohash(geohash: string, attempt: number): void {
    if (!this.isConnected || this.geohashAttempts.get(geohash) !== attempt) {
      return;
    }
    const now = this.noteClocks();
    const repeated = this.geohashFirstSubscribed.has(geohash);
    this.geohashAccepted.set(geohash, { ...now, repeated, silence: 0 });
    if (!repeated) {
      this.geohashFirstSubscribed.set(geohash, now.mono);
    }
  }

  /** End an acceptance, and keep how long it was. */
  private endAcceptance(geohash: string): void {
    const acceptance = this.geohashAccepted.get(geohash);
    if (acceptance !== undefined) {
      const before = this.geohashWatchedBefore.get(geohash) ?? 0;
      this.geohashWatchedBefore.set(geohash, before + performance.now() - acceptance.mono);
      this.geohashAccepted.delete(geohash);
    }
  }

  /** Drop a geohash from all tracking, so the next request for it subscribes again. */
  private forgetGeohash(geohash: string): void {
    this.subscribedGeohashes.delete(geohash);
    this.geohashFirstSubscribed.delete(geohash);
    this.geohashWatchedBefore.delete(geohash);
    this.geohashAttempts.delete(geohash);
    this.geohashAccepted.delete(geohash);
  }

  /** Remember that the newest attempt for a geohash failed. The oldest entry makes room at the limit. */
  private markFailed(geohash: string): void {
    this.failedGeohashes.add(geohash);
    if (this.failedGeohashes.size > MAX_FAILED_GEOHASHES) {
      for (const oldest of this.failedGeohashes) {
        this.failedGeohashes.delete(oldest);
        break;
      }
      this.failedGeohashesTrimmed = true;
    }
  }

  private clearFailedGeohashes(): void {
    this.failedGeohashes.clear();
    this.failedGeohashesTrimmed = false;
  }

  /**
   * True when the broker refused, or has not answered for, a part of the area on this connection. A
   * geohash that is neither tracked nor failed was evicted or pruned, which is not a feed failure,
   * unless the failed set lost entries to its limit: then it may be a failed one, and counts as such.
   */
  private hasFailedGeohash(latitude: number, longitude: number, radiusKm: number): boolean {
    for (const geohash of calculateGeohashSubscriptions(latitude, longitude, radiusKm)) {
      if (this.failedGeohashes.has(geohash)) {
        return true;
      }
      if (this.subscribedGeohashes.has(geohash)) {
        if (!this.geohashAccepted.has(geohash)) {
          return true;
        }
      } else if (this.failedGeohashesTrimmed) {
        return true;
      }
    }
    return false;
  }

  /**
   * The broker's return codes, one per topic in the order sent (128 or more is a refusal), or null
   * when the answer has no usable list. mqtt reports any refusal as an error that carries the packet.
   */
  private readGrantCodes(
    error: Error | null,
    packet: { granted?: unknown } | undefined,
    expected: number
  ): number[] | null {
    const errorPacket = (error as { packet?: { granted?: unknown } } | null)?.packet;
    const granted: unknown = errorPacket?.granted ?? packet?.granted;
    if (!Array.isArray(granted) || granted.length !== expected) {
      return null;
    }
    const codes: unknown[] = granted;
    return codes.every((code): code is number => typeof code === 'number') ? codes : null;
  }

  /**
   * Subscribe every tracked geohash again on a new connection. Never throws: it runs inside the
   * client's `connect` event.
   */
  private resubscribeTracked(): void {
    const geohashes = Array.from(this.subscribedGeohashes.keys());
    if (!this.client || geohashes.length === 0) {
      return;
    }
    const attempt = this.startAttempt(geohashes);

    // Count, name and code only: mqtt's errors carry the broker host and port.
    const logUnanswered = (error: unknown): void => {
      const failure = error as NodeJS.ErrnoException | null;
      logger.warn('Lightning tiles not confirmed by the broker after a reconnect', {
        count: geohashes.length,
        name: failure?.name,
        code: failure?.code
      });
    };

    try {
      this.client.subscribe(geohashes.map(g => this.topicFor(g)), (error, _subscriptions, packet) => {
        const codes = this.readGrantCodes(error, packet, geohashes.length);
        if (codes === null) {
          // The tiles stay tracked with no acceptance; the next connect asks again.
          logUnanswered(error);
          return;
        }
        let refused = 0;
        geohashes.forEach((geohash, i) => {
          if (codes[i] < 128) {
            this.acceptGeohash(geohash, attempt);
          } else if (this.geohashAttempts.get(geohash) === attempt) {
            this.forgetGeohash(geohash);
            this.markFailed(geohash);
            refused++;
          }
        });
        if (refused > 0) {
          logger.warn('Lightning tiles refused by the broker after a reconnect', { count: refused });
        }
      });
    } catch (error) {
      logUnanswered(error);
    }
  }

  /**
   * Undo a failed first subscribe: forget what the call staged, and unsubscribe the part that the
   * broker accepted. A geohash that a later attempt asked for is left alone; one with no attempt
   * (the connection closed first) is forgotten too. The forgetting and the `unsubscribe` call are
   * one synchronous run (G20), and the UNSUBACK is not awaited.
   */
  private undoStaged(staged: readonly string[], attempt: number, codes: number[] | null): void {
    const acceptedTopics: string[] = [];
    staged.forEach((geohash, i) => {
      const newest = this.geohashAttempts.get(geohash);
      if (newest !== undefined && newest !== attempt) {
        return;
      }
      if (newest === attempt && codes !== null && codes[i] < 128) {
        acceptedTopics.push(this.topicFor(geohash));
      }
      this.forgetGeohash(geohash);
      if (newest === attempt) {
        this.markFailed(geohash);
      }
    });
    if (!this.client || acceptedTopics.length === 0) {
      return;
    }

    const logFailure = (error: unknown): void => {
      const failure = error as NodeJS.ErrnoException;
      logger.warn('Failed to unsubscribe from the accepted part of a failed subscribe', {
        name: failure.name,
        code: failure.code
      });
    };
    try {
      this.client.unsubscribe(acceptedTopics, (error) => {
        if (error) {
          logFailure(error);
        }
      });
    } catch (error) {
      logFailure(error);
    }
  }

  /**
   * Subscribe to geohash topics for a location
   */
  private async subscribeToLocation(
    latitude: number,
    longitude: number,
    radiusKm: number,
    // Invocation-local, so a caller can tell which transport phase its own failure came from.
    // Deliberately an out-parameter rather than an instance field: pre-warm and overlapping
    // queries all share this method, and a shared phase field would let one of them describe
    // another's failure. Trailing and optional, so omitting it is exactly the old behaviour.
    phase?: { current: 'connect' | 'subscribe' },
    // Set only by `prewarmLocation`. Pre-warm is speculative, so on this path the method never
    // evicts to make room, never opens a second client while mqtt.js is reconnecting one, and
    // logs nothing at INFO when every geohash is already subscribed. `undefined` is the query path.
    prewarm?: { outcome: PrewarmOutcome }
  ): Promise<void> {
    // Resolved here, outside `ensureConnected`, so that method contains no
    // await before it sets `isConnecting` (see the comment there). An absent
    // package therefore throws before any connection state is touched, and
    // concurrent callers all reject from the one shared import promise.
    const disconnectsBefore = this.disconnects;
    const failIfDisconnected = (): void => {
      if (this.disconnects !== disconnectsBefore) {
        throw new Error('MQTT client disconnected');
      }
    };
    const mqtt = await loadMqtt();
    // A `disconnect()` during that import found no client to end. NOTHING may await between this
    // check and the `ensureConnected` call below, or the connection would open after it (G20).
    failIfDisconnected();
    // A client that exists but is neither connected nor connecting is one mqtt.js is already
    // reconnecting. `ensureConnected` would open a second client and orphan it; a refresh tick
    // would do that once per tick for the whole outage. A pure read, in the same synchronous
    // run as the `ensureConnected` call below.
    if (prewarm && this.client && !this.isConnected && !this.isConnecting) {
      prewarm.outcome.status = 'skipped-reconnecting';
      return;
    }
    if (phase) {
      phase.current = 'connect';
    }
    await this.ensureConnected(mqtt);
    // The client may be gone, or be the one of a later connection.
    failIfDisconnected();

    if (!this.client) {
      throw new Error('MQTT client not connected');
    }

    // Calculate required geohashes
    const geohashes = calculateGeohashSubscriptions(latitude, longitude, radiusKm);

    // Redact coordinates for logging to protect user privacy
    const redacted = redactCoordinatesForLogging(latitude, longitude);
    const logSubscribing = (): void => {
      logger.info('Subscribing to geohash topics', {
        latitude: redacted.lat,
        longitude: redacted.lon,
        radiusKm,
        geohashCount: geohashes.size,
        geohashes: Array.from(geohashes)
      });
    };
    if (!prewarm) {
      logSubscribing();
    }

    const now = Date.now();

    // Check if we need to evict old subscriptions before adding new ones. No `await` may sit
    // between this check and the stage loop below, on either path, or two concurrent callers both
    // pass it and jointly overflow the cap (G20). The query path evicts synchronously for that reason.
    const potentialNewSubs = Array.from(geohashes).filter(g => !this.subscribedGeohashes.has(g));
    const excess = this.subscribedGeohashes.size + potentialNewSubs.length - this.maxSubscriptions;
    if (excess > 0) {
      if (prewarm) {
        // Skip the whole location and stamp nothing.
        prewarm.outcome.status = 'skipped-capacity';
        return;
      }
      this.evictOldestSubscriptions(excess, geohashes);
    }
    if (prewarm && potentialNewSubs.length > 0) {
      logSubscribing();
    }

    // Subscribe to each geohash and track access time
    const subscriptions: string[] = [];
    // The geohashes THIS call is the first to track, in the order of `subscriptions`. They are
    // tracked before the broker has answered, so that a concurrent caller sees them, but they count
    // as watched only once it accepts them. A failed subscribe must undo them: a geohash left behind
    // makes the next query for the area skip `subscribe`, and nothing asks for it before the next
    // connect. Only what this call staged is undone.
    const staged: string[] = [];
    for (const geohash of geohashes) {
      if (!this.subscribedGeohashes.has(geohash)) {
        subscriptions.push(this.topicFor(geohash));
        staged.push(geohash);
      }
      // Update access time for all geohashes in this request (LRU tracking)
      this.subscribedGeohashes.set(geohash, now);
    }

    if (subscriptions.length > 0) {
      if (phase) {
        phase.current = 'subscribe';
      }
      const attempt = this.startAttempt(staged);
      await new Promise<void>((resolve, reject) => {
        const fail = (failure: NodeJS.ErrnoException, codes: number[] | null): void => {
          this.undoStaged(staged, attempt, codes);
          // The `Error` slot is deliberately left empty, as in the loader above: the logger
          // serialises message and stack, and mqtt's own errors carry the broker host and port
          // in both (`connect ECONNREFUSED <host>:<port>`). Only the name and code are kept —
          // enough to say which leg failed, without naming where it connected.
          logger.error('Failed to subscribe to topics', undefined, {
            topics: subscriptions,
            name: failure.name,
            code: failure.code
          });
          reject(failure);
        };

        try {
          this.client!.subscribe(subscriptions, (error, _subscriptions, packet) => {
            const codes = this.readGrantCodes(error, packet, staged.length);
            if (error || codes === null || codes.some(code => code >= 128)) {
              fail(error ?? new Error('Lightning subscription not confirmed by the broker'), codes);
              return;
            }
            for (const geohash of staged) {
              this.acceptGeohash(geohash, attempt);
            }
            logger.info('Subscribed to geohash topics', {
              count: subscriptions.length,
              totalSubscriptions: this.subscribedGeohashes.size
            });
            if (prewarm) {
              prewarm.outcome.status = 'subscribed';
            }
            resolve();
          });
        } catch (error) {
          fail(error as NodeJS.ErrnoException, null);
        }
      });
    } else {
      logger.debug('All required geohashes already subscribed', {
        totalSubscriptions: this.subscribedGeohashes.size
      });
      if (prewarm) {
        prewarm.outcome.status = 'refreshed';
      }
    }
  }

  /**
   * Evict the oldest subscriptions to make room for new ones (LRU eviction): exactly `excess` of
   * them, never one the current request needs (`keep`), so the queried area keeps its coverage
   * start and the map never ends above the cap.
   *
   * Synchronous on purpose (G20): the caller's capacity check, these deletes, the `unsubscribe`
   * call and the caller's stage loop are one run, so a concurrent query cannot pass the same check.
   * The UNSUBACK is not awaited. That is safe because the evicted set and the staged set are
   * disjoint (`keep`), so no unsubscribe/re-subscribe pair of one topic exists to order, and mqtt
   * sends packets in call order (the property `pruneStaleSubscriptions` relies on).
   */
  private evictOldestSubscriptions(excess: number, keep: ReadonlySet<string>): void {
    if (!this.client || excess <= 0) {
      return;
    }

    // Candidates: everything this request does not need, oldest access first
    const sorted = Array.from(this.subscribedGeohashes.entries())
      .filter(([geohash]) => !keep.has(geohash))
      .sort((a, b) => a[1] - b[1]);

    // Evict oldest entries
    const toEvict = sorted.slice(0, Math.min(excess, sorted.length));
    const topics = toEvict.map(([geohash]) => this.topicFor(geohash));

    logger.info('Evicting old geohash subscriptions (LRU)', {
      count: toEvict.length,
      slotsNeeded: excess,
      currentSize: this.subscribedGeohashes.size,
      maxSubscriptions: this.maxSubscriptions,
      securityEvent: true
    });

    // Remove from tracking BEFORE unsubscribing, in the same synchronous run as the call below -
    // see `pruneStaleSubscriptions` for why. A concurrent query must see an evicted geohash as
    // absent and re-subscribe it, never re-stamp a topic the broker is about to drop.
    for (const [geohash] of toEvict) {
      this.forgetGeohash(geohash);
    }

    // Name and code only, as on the subscribe path: mqtt's errors carry the broker host and port
    // in message and stack.
    const logUnsubscribeFailure = (error: unknown): void => {
      const failure = error as NodeJS.ErrnoException;
      logger.warn('Failed to unsubscribe from topics', {
        name: failure.name,
        code: failure.code,
        topics: topics.slice(0, 3) // Log first 3 for debugging
      });
    };

    // Unsubscribe from topics. Not awaited (see above); a failure only logs, and the query
    // continues, because the maps are already updated.
    try {
      this.client.unsubscribe(topics, (error) => {
        if (error) {
          logUnsubscribeFailure(error);
        }
      });
    } catch (error) {
      logUnsubscribeFailure(error);
    }

    logger.debug('Eviction complete', {
      remainingSubscriptions: this.subscribedGeohashes.size
    });
  }

  /**
   * One prune pass: drop subscriptions not accessed in the last hour
   */
  private async pruneStaleSubscriptions(): Promise<void> {
    if (!this.client || this.subscribedGeohashes.size === 0) {
      return;
    }

    const now = Date.now();
    const staleThreshold = SUBSCRIPTION_IDLE_THRESHOLD_MS;
    const staleGeohashes: string[] = [];

    for (const [geohash, lastAccess] of this.subscribedGeohashes.entries()) {
      if (now - lastAccess > staleThreshold) {
        staleGeohashes.push(geohash);
      }
    }

    if (staleGeohashes.length > 0) {
      logger.info('Pruning stale geohash subscriptions', {
        count: staleGeohashes.length,
        totalBefore: this.subscribedGeohashes.size
      });

      const topics = staleGeohashes.map(geohash => this.topicFor(geohash));

      // Remove from tracking BEFORE unsubscribing, and keep this loop in the same synchronous run
      // as the `unsubscribe` call below - no `await` between them (G20). A query that runs during
      // the UNSUBACK round trip must see these geohashes as absent: it then stages and subscribes
      // them, mqtt sends that SUBSCRIBE after this UNSUBSCRIBE, and its coverage starts from its
      // own acceptance. With the delete below the `await`, the query re-stamps a geohash the broker is
      // dropping, and its coverage start vanishes when the delete lands. It also means a second
      // pass, while this one's UNSUBACK is still outstanding, never unsubscribes them again. A
      // failed unsubscribe leaves the broker over-subscribed, never under-subscribed.
      for (const geohash of staleGeohashes) {
        this.forgetGeohash(geohash);
      }

      // Unsubscribe from stale topics
      await new Promise<void>((resolve) => {
        this.client!.unsubscribe(topics, (error) => {
          if (error) {
            // Name and code only, as on the subscribe path: mqtt's errors carry the broker host
            // and port in message and stack.
            const failure = error as NodeJS.ErrnoException;
            logger.warn('Failed to unsubscribe from stale topics', {
              name: failure.name,
              code: failure.code
            });
          }
          resolve();
        });
      });

      logger.debug('Pruning complete', {
        remainingSubscriptions: this.subscribedGeohashes.size
      });
    }
  }

  /**
   * Periodically prune stale subscriptions (not accessed in last hour)
   */
  private startSubscriptionPruning(): void {
    // Housekeeping only — must not keep the process alive once nothing else is live.
    // The callback is synchronous and owns its failure: `setInterval` discards a returned
    // promise, and this server has no `unhandledRejection` handler, so a rejected pass would
    // end the process. Garnish posture: one warn, no retry, the next tick tries again.
    // Name and code only — mqtt's errors carry the broker host and port in message and stack,
    // which is also why this is not `describeErrorForLogging` (it adds both under LOG_PII).
    setInterval(() => {
      this.pruneStaleSubscriptions().catch((error: unknown) => {
        const failure = error as NodeJS.ErrnoException | undefined;
        logger.warn('Subscription prune pass failed', {
          name: failure?.name,
          code: failure?.code,
          securityEvent: true
        });
      });
    }, SUBSCRIPTION_PRUNE_INTERVAL_MS).unref();
  }

  /**
   * Get recent lightning strikes from buffer. `sample`, when given, receives the moment that the strikes were
   * selected at, on every path: the caller counts and prints from it, so its window is the window of the strikes.
   */
  async getLightningStrikes(
    latitude: number,
    longitude: number,
    radiusKm: number = 100,
    timeWindowMinutes: number = 60,
    sample?: ClockSample
  ): Promise<LightningStrike[]> {
    // Local to this invocation - see subscribeToLocation's `phase` parameter.
    const phase: { current: 'connect' | 'subscribe' } = { current: 'connect' };

    // The tool call's remaining budget (toolBudget.ts), read once, synchronously, here: MQTT
    // never passes the axios seam, so this query bounds its own waits. Only the caller's wait is
    // bounded. The shared connection keeps its own 30 s timer, because pre-warm and later queries
    // share it and one call's short budget must not abort it. `undefined` outside a tool call
    // (pre-warm, direct service use) leaves every wait exactly as it was.
    const budget = remainingToolBudgetMs();
    const startedAt = this.noteClocks().mono;
    if (budget === 0) {
      // Spent before this query started: start no broker work, and report the buffer as degraded,
      // the same shape as a connect that timed out.
      logger.warn('Lightning query skipped: tool budget spent', { reason: 'connect_timeout' });
      const degraded = this.filterStrikes(latitude, longitude, radiusKm, timeWindowMinutes, sample);
      this.feedFailures.set(degraded, { at: new Date(), reason: 'connect_timeout' });
      return degraded;
    }

    try {
      // Redact coordinates for logging to protect user privacy
      const redacted = redactCoordinatesForLogging(latitude, longitude);
      logger.info('Fetching lightning data from Blitzortung MQTT', {
        latitude: redacted.lat,
        longitude: redacted.lon,
        radiusKm,
        timeWindowMinutes
      });

      // Subscribe to the location
      const subscribed = this.subscribeToLocation(latitude, longitude, radiusKm, phase);
      if (budget === undefined) {
        await subscribed;
      } else {
        await this.awaitWithinBudget(subscribed, budget, phase);
      }

      // Captured AFTER the transport work succeeds, not before it: an initial connect that
      // mqtt retries internally bumps the counter on its way to succeeding, and comparing
      // against a pre-transport reading would flag that query as degraded after it had in
      // fact connected. From here on, any bump is a loss during OUR collection window.
      const generationAtSubscribe = this.connectionLossGeneration;

      // Wait for strikes to accumulate in buffer after subscription
      // This allows time for MQTT messages to arrive and be processed
      // 10 seconds provides good coverage for active lightning areas
      // Inside a tool call, no longer than what is left of its budget.
      const collectMs = budget === undefined
        ? 10000
        : Math.min(10000, Math.ceil(budget - (performance.now() - startedAt)));
      if (collectMs > 0) {
        await new Promise(resolve => setTimeout(resolve, collectMs));
      }

      // Filter strikes from buffer
      const strikes = this.filterStrikes(
        latitude,
        longitude,
        radiusKm,
        timeWindowMinutes,
        sample
      );

      // A broker that drops after we subscribed rejects nothing, so the catch below never
      // runs and the report would explain a real outage as a first-query cold start - the
      // exact dishonesty this whole path exists to remove. Buffered strikes still carry their
      // verdict; what changes is that the report stops claiming the coverage gap is benign.
      // A connection that `disconnect()` is closing still counts as connected, and is watched no more.
      if (
        this.connectionLossGeneration !== generationAtSubscribe ||
        !this.isConnected ||
        this.client?.disconnecting
      ) {
        this.feedFailures.set(strikes, { at: new Date(), reason: 'connection_error' });
        logger.warn('Lightning feed connection lost during collection', {
          reason: 'connection_error'
        });
      } else if (this.hasFailedGeohash(latitude, longitude, radiusKm)) {
        // This query's own subscribe can succeed, or be skipped for a tracked tile, while another
        // request's answer for the same tile is a refusal or never comes.
        this.feedFailures.set(strikes, { at: new Date(), reason: 'subscribe_failed' });
        logger.warn('Lightning area not accepted by the broker during collection', {
          reason: 'subscribe_failed'
        });
      }

      logger.info('Lightning data retrieved successfully', {
        totalStrikes: strikes.length,
        bufferSize: this.strikeBuffer.size
      });

      return strikes;
    } catch (error) {
      // An unusable optional package is a contract failure, not an empty feed —
      // whether it is absent or merely broken. Falling through to `return []`
      // would render "no strikes" and a green safety verdict, a fabricated
      // all-clear built from a packaging state rather than from anything the
      // detection network said. Rethrown before the generic logger.error below
      // so an unusable module does not log a line per query; the loader already
      // said it for this resolution.
      if (error instanceof MqttUnavailableError || error instanceof MqttLoadFailedError) {
        throw error;
      }

      // Classify by the phase this invocation reached, never by the error's identity: only the
      // connect timeout is ours (`new Error('MQTT connection timeout')`); the broker `error`
      // event and the subscribe callback both reject with mqtt's own object unchanged. The
      // reason never reaches rendered output - it exists so the stderr log can say which leg
      // failed without carrying a broker URL or a raw upstream error into either surface.
      const reason: LightningFeedFailureReason =
        (error as Error).message === 'MQTT connection timeout'
          ? 'connect_timeout'
          : phase.current === 'subscribe'
            ? 'subscribe_failed'
            : 'connection_error';

      // The `Error` slot is deliberately left empty, as in the loader and the subscribe callback
      // above: `reason` is the sanitized classification, and passing mqtt's own object alongside
      // it would serialise the message and stack that name the broker host and port — undoing
      // the whole point of classifying by phase.
      const failure = error as NodeJS.ErrnoException;
      logger.error('Failed to fetch lightning data', undefined, {
        reason,
        name: failure.name,
        code: failure.code
      });

      // Degrading (rather than throwing) is the settled classification: a transport failure is a
      // degraded report, not a contract failure - get_weather_summary must keep its lightning
      // section, and what was dishonest was the explanation, not the presence of a report.
      //
      // Read the buffer rather than returning `[]`. A failure to reach the feed says nothing about
      // the strikes already in hand: they were detected, they are inside the requested window, and
      // discarding them turns a stale report into an empty one - "no strikes could be observed"
      // over a strike this server holds, which is the same shape of lie as the cold-start story
      // this whole path exists to stop telling. A connection lost mid-collection already renders
      // from the buffer (the generation check above returns `strikes`); reading it here is what
      // makes the four transport-failure shapes agree instead of two of them silently dropping an
      // EXTREME verdict. `filterStrikes` touches no network and returns a fresh array per call, so
      // the distinct-array property below is preserved: two concurrent failures can never share one
      // WeakMap entry.
      const degraded = this.filterStrikes(latitude, longitude, radiusKm, timeWindowMinutes, sample);
      this.feedFailures.set(degraded, { at: new Date(), reason });
      return degraded;
    }
  }

  /**
   * Wait for `work` no longer than `budgetMs`. On expiry, reject with the message the catch in
   * `getLightningStrikes` classifies by the phase reached: the connect timeout's own text while
   * connecting, a subscribe timeout after. `work` keeps running; the race observes its later
   * rejection, so it is never unhandled. The timer is cleared on every settle path.
   */
  private async awaitWithinBudget(
    work: Promise<void>,
    budgetMs: number,
    phase: { current: 'connect' | 'subscribe' }
  ): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expiry = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(phase.current === 'connect' ? 'MQTT connection timeout' : 'MQTT subscribe timeout'));
      }, Math.ceil(budgetMs));
    });
    try {
      await Promise.race([work, expiry]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Begin buffering strikes for a location without waiting for or returning results.
   *
   * Subscribes the area's geohashes so the rolling buffer starts filling immediately.
   * Intended for pre-warming known locations (saved locations, at startup and on every
   * refresh) so that later queries have real monitoring coverage instead of starting from
   * zero. Never evicts another subscription to make room. Best-effort: failures are
   * swallowed and must never block or crash startup. What the call did is written to
   * `outcome`; the return stays `Promise<void>`.
   */
  async prewarmLocation(
    latitude: number,
    longitude: number,
    radiusKm: number = 100,
    outcome?: PrewarmOutcome
  ): Promise<void> {
    const result: PrewarmOutcome = outcome ?? {};
    try {
      await this.subscribeToLocation(latitude, longitude, radiusKm, undefined, { outcome: result });
      const redacted = redactCoordinatesForLogging(latitude, longitude);
      if (result.status === 'subscribed') {
        logger.info('Pre-warmed lightning monitoring for location', {
          latitude: redacted.lat,
          longitude: redacted.lon,
          radiusKm
        });
      } else {
        logger.debug('Lightning pre-warm subscribed nothing new', {
          latitude: redacted.lat,
          longitude: redacted.lon,
          radiusKm,
          status: result.status
        });
      }
    } catch (error) {
      // The loader's own line is the whole of "say it once". This catch runs
      // once per saved location, so repeating it here would produce exactly the
      // per-location spam the memo and the single-flight promise exist to
      // prevent — for a broken package as much as for an absent one.
      if (error instanceof MqttUnavailableError || error instanceof MqttLoadFailedError) {
        return;
      }
      // Same rule as the two `logger.error` sites above: mqtt's own message names the broker
      // host and port, so only the name and code are kept.
      const failure = error as NodeJS.ErrnoException;
      logger.warn('Failed to pre-warm lightning monitoring for location', {
        name: failure.name,
        code: failure.code
      });
    }
  }

  /**
   * The transport outcome of the query that produced `strikes`.
   *
   * Null when that query reached the broker, subscribed, and stayed connected for its whole
   * collection window; otherwise the moment and sanitized cause of the transport failure it
   * swallowed. Keyed on the returned array rather than held as a "last failure" field, so
   * overlapping queries cannot exchange outcomes and a pre-warm - which has no result array -
   * cannot set one at all. The returned object is never mutated after construction, so no
   * defensive copy is made.
   */
  getFeedFailure(strikes: LightningStrike[]): LightningFeedFailure | null {
    return this.feedFailures.get(strikes) ?? null;
  }

  /**
   * Get the moment from which the entire queried area has been continuously
   * monitored, or null if the broker is disconnected, the connection is closing, or the broker has
   * not accepted every part of the area on the current connection. Callers use this to detect that a "0 strikes"
   * result covers less than the requested time window.
   *
   * The start is the later of the latest acceptance for the area and the moment after the newest
   * strike the full buffer dropped (never later than now). No strike was received while the link
   * was down, so after a reconnect the watched time restarts when the broker accepts the tiles
   * again. A dropped strike is gone, so the buffer cannot back a claim for its time or earlier.
   * Watched time is monotonic, and a sleep or a changed clock starts it again, so no change of the clock makes it
   * longer. `now` is the sample that the caller counts from and prints.
   * `bound`, when given, receives what decided the start, `firstWatchedAt` when that is not the first
   * acceptance, and `noRecentStrike` when the feed shows no sign of life; it is written only when the
   * result is non-null. The start itself does not depend on that: the minutes were watched.
   */
  getCoverageStart(
    latitude: number,
    longitude: number,
    radiusKm: number,
    bound?: CoverageStartBound,
    now: ClockSample = readClocks()
  ): Date | null {
    this.noteClocks(now);
    const gapAt = this.clockGapAt;
    // A change since the sample counts from the next answer on
    this.noteClocks();
    if (!this.isConnected || this.client?.disconnecting) {
      return null;
    }

    const geohashes = calculateGeohashSubscriptions(latitude, longitude, radiusKm);
    // The newest tile decides for the area, in all of these
    let firstWatched = -Infinity;
    let watchedFrom = -Infinity;
    let silence = Infinity;
    let acceptedAt = 0;
    let everyLatestRepeated = false;

    for (const geohash of geohashes) {
      const acceptance = this.geohashAccepted.get(geohash);
      if (acceptance === undefined) {
        return null;
      }
      firstWatched = Math.max(firstWatched, this.geohashFirstSubscribed.get(geohash) ?? acceptance.mono);
      watchedFrom = Math.max(watchedFrom, acceptance.mono - (this.geohashWatchedBefore.get(geohash) ?? 0));
      acceptance.silence = Math.max(acceptance.silence, now.mono - acceptance.mono, now.at - acceptance.at);
      silence = Math.min(silence, acceptance.silence);
      const tileStart = shownAt(acceptance.mono, now);
      if (tileStart > acceptedAt) {
        acceptedAt = tileStart;
        everyLatestRepeated = acceptance.repeated;
      } else if (tileStart === acceptedAt) {
        everyLatestRepeated = everyLatestRepeated && acceptance.repeated;
      }
    }

    if (acceptedAt <= 0) {
      return null;
    }

    const droppedAt = this.strikeBuffer.newestDroppedAt;
    // +1: a query includes a strike exactly at the window start, so the first covered instant is
    // one millisecond after the dropped strike. A feed time ahead of the clock is limited to now.
    const bufferStart = droppedAt === null ? 0 : Math.min(droppedAt + 1, now.at);
    // A gap before the area was first watched took nothing from it
    const gapStart = gapAt === null || gapAt <= firstWatched ? 0 : shownAt(gapAt, now);
    const start = Math.max(acceptedAt, bufferStart, gapStart);
    if (bound) {
      if (gapStart > Math.max(acceptedAt, bufferStart) + SAME_MOMENT_MS) {
        bound.boundedBy = 'clock';
      } else if (droppedAt !== null && droppedAt > acceptedAt) {
        // The raw drop time: a tie stays with the acceptance.
        bound.boundedBy = 'buffer';
      } else {
        // A tie between a first and a repeated acceptance reads as a first one.
        bound.boundedBy = everyLatestRepeated ? 'connection' : 'subscription';
      }
      if (gapStart > 0) {
        bound.clockGapAt = new Date(gapStart);
      }
      if (bound.boundedBy !== 'subscription') {
        bound.firstWatchedAt = new Date(shownAt(watchedFrom, now));
      }
      const silenceFrom = Math.ceil(now.at - silence);
      if (silenceFrom < start) {
        bound.silenceFrom = new Date(silenceFrom);
      }
      const isRecent = (at: number | null): boolean => at !== null && at <= now.at && now.at - at <= FEED_SILENCE_MS;
      const seenRecently = now.mono - this.newestStrikeSeenAt <= FEED_SILENCE_MS;
      if (!isRecent(this.newestStrikeAt) || !seenRecently) {
        bound.noRecentStrike = isRecent(this.lastRejectAt) ? 'refused' : 'silent';
        // Only a new strike ends a silence: this one would read as recent again after the clock is set back. One that is
        // ahead of the clock by a small step is no silence: it counts as soon as the clock is there again.
        const ahead = (this.newestStrikeAt ?? 0) - now.at;
        if (!seenRecently || ahead <= 0 || ahead > CLOCK_GAP_MS) {
          this.newestStrikeAt = null;
        }
      }
    }
    return new Date(start);
  }

  /**
   * Filter strikes from buffer based on location and time window, at one moment that `sample` receives
   */
  private filterStrikes(
    centerLat: number,
    centerLon: number,
    radiusKm: number,
    timeWindowMinutes: number,
    sample: Partial<ClockSample> = {}
  ): LightningStrike[] {
    const now = Object.assign(sample, this.noteClocks());
    return this.strikeBuffer.query(centerLat, centerLon, radiusKm, timeWindowMinutes, now.at);
  }

  /**
   * Clean up old strikes from buffer
   */
  private cleanupBuffer(): void {
    const removedCount = this.strikeBuffer.prune(this.noteClocks().at);

    if (removedCount > 0) {
      logger.debug('Cleaned up old lightning strikes from buffer', {
        removed: removedCount,
        remaining: this.strikeBuffer.size
      });
    }
  }

  /**
   * Start periodic buffer cleanup
   */
  private startCleanupInterval(): void {
    // Clean up every 5 minutes
    // Housekeeping only — must not keep the process alive once nothing else is live.
    setInterval(() => {
      this.cleanupBuffer();
    }, 5 * 60 * 1000).unref();
  }

  /**
   * Settle every caller that waits for the client's next connect, now and not at its timeout.
   * Classified by phase (`connect`) as `connection_error`; the text never renders.
   */
  private rejectWaiters(): void {
    for (const waiter of [...this.reconnectWaiters]) {
      waiter.reject(new Error('MQTT client disconnected'));
    }
    this.reconnectWaiters.clear();
  }

  /**
   * Disconnect from MQTT broker
   * This method is available for graceful shutdown scenarios. It settles within about 300 ms: an
   * accepted connection that has not closed by then is destroyed, which counts as a success.
   * Calls that overlap share one close.
   */
  async disconnect(): Promise<void> {
    this.disconnects++;
    if (this.client) {
      this.closing ??= this.closeClient(this.client);
      await this.closing;
    }
  }

  private async closeClient(client: MqttClient): Promise<void> {
    logger.info('Disconnecting from Blitzortung MQTT broker', {
      activeSubscriptions: this.subscribedGeohashes.size
    });

    this.abandonFirstConnect?.();
    this.rejectWaiters();

    const accepted = this.isConnected;
    // Both ref'd (G114): they bound a caller.
    let grace: ReturnType<typeof setTimeout> | undefined;
    let backstop: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const settle = (forced: boolean, error?: Error): void => {
          // After a forced close `end` can still call back, when a new connection may be open.
          if (settled) {
            return;
          }
          settled = true;
          this.isConnected = false;
          this.subscribedGeohashes.clear();
          this.geohashFirstSubscribed.clear();
          this.geohashWatchedBefore.clear();
          this.geohashAttempts.clear();
          this.clearFailedGeohashes();
          this.geohashAccepted.clear();
          if (error) {
            // No log here: mqtt's errors can carry the broker host. The caller (the shutdown
            // coordinator) logs the failure by name and code only.
            reject(error);
            return;
          }
          if (forced) {
            // The client's `close` event may still be to come.
            this.connectionLossGeneration++;
            logger.info('Disconnected from Blitzortung MQTT broker', { forced: true });
          } else {
            logger.info('Disconnected from Blitzortung MQTT broker');
          }
          resolve();
        };

        if (accepted) {
          // A plain `end` waits for the answer to every SUBSCRIBE and UNSUBSCRIBE, and then for the
          // broker to close its side, both with no limit. A second `end(true)` does nothing, so the
          // stream is destroyed here.
          grace = setTimeout(() => {
            // Already closed, with an answer open: `end` never calls back. Not `stream.closed`,
            // which can be true before mqtt.js has handled the `close`.
            if (client.connected === false) {
              settle(true);
              return;
            }
            const stream = client.stream;
            const failedBefore = stream.destroyed;
            stream.once('close', () => settle(true));
            stream.destroy();
            if (failedBefore && client.connected) {
              // A WebSocket that failed can keep its `close` back for 30 s, and this `destroy` did
              // nothing.
              backstop = setTimeout(() => settle(true), FAILED_STREAM_GRACE_MS);
            }
          }, DISCONNECT_GRACE_MS);
        }
        // Forced while there is no accepted connection: a plain `end` then sends nothing and leaves
        // the socket of a connect in progress open, and the broker can still accept it.
        client.end(!accepted, {}, (error?: Error) => settle(false, error));
      });
    } finally {
      clearTimeout(grace);
      clearTimeout(backstop);
      this.client = null;
      this.closing = null;
      // Callers that came while the client was closing. Also when the close reports an error.
      this.rejectWaiters();
    }
  }
}

// Singleton instance
export const blitzortungService = new BlitzortungService();
