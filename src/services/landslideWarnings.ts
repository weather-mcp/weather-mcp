/**
 * Service for the landslide warnings of the Norwegian Water Resources and Energy Directorate (NVE), keyless, published
 * under NLOD (compatible with CC BY 3.0). `get_alerts` shows them for mainland Norway, because MeteoAlarm's list had
 * none of them: 0 of 5 in five recorded lists that had 7 of 7 of NVE's flood warnings.
 *
 * **One class for two hazards.** With `hazard: 'flood'` an instance reads NVE's flood warnings: the same form, limits,
 * times and rules, another path, and keys of its own. `get_alerts` asks that one only when MeteoAlarm's list for Norway
 * could not be read, because MeteoAlarm has the floods. The names say "landslide" for both.
 *
 * **Contract.** A feed that could not be read is a `LandslideWarningsError` with one of six fixed reasons, never an
 * empty list. A single document that could not be read is an entry of `unread`, by its title in the feed, because it
 * may apply to the point. No failure is cached and there is no retry here.
 *
 * **NVE gets dates and the numbers of its own warnings, never a coordinate.** One request for the feed, then one for
 * each warning. The `link` of the feed or of an item is never followed: the address is built from the number.
 *
 * Terms (read 2026-12-26): free to use, no key, no request limit stated, no robots file on this host. A version of
 * the interface lives at least 6 months after a newer one and is then deleted without notice, so the version stands in
 * one constant; after a deletion every call is a stated failure.
 *
 * Seen 2026-12-26: 295 bytes and 0.5 s for a quiet feed, 11 KB and 3.5 s for the busiest four days, 12 to 68 KB and
 * under 1 s for a document, and HTTP 500 for an unknown number. In all eight documents both languages had equal
 * outlines and levels; the English text can be older than the Norwegian one, or empty. Floods: 281 bytes for a quiet
 * feed, 11 KB and 3.5 s for the four worst days of August 2023, 40 to 91 KB and under 1 s for a document, and the same
 * in both languages in all four.
 */

import axios, { AxiosInstance } from 'axios';
import type { CapAlertInfo } from '../types/cap.js';
import type { LandslideFeed, LandslideFeedItem, LandslideList, LandslideMessage, LandslideWarning } from '../types/landslide.js';
import { Cache } from '../utils/cache.js';
import { CacheConfig } from '../config/cache.js';
import { logger } from '../utils/logger.js';
import { withRequestDeadline } from '../utils/httpDeadline.js';
import { sharedPull, budgetTimeoutError } from '../utils/sharedPull.js';
import { isAxiosLikeError } from '../utils/fixedTextErrorMapper.js';
import { withinSectionWait } from '../utils/boundedSection.js';
import { chooseInfo, hasInfoContent } from '../utils/capActiveFilter.js';
import { MAX_RINGS_PER_WARNING, parseCapDocument, parseReferences, parseXml } from '../utils/capParse.js';
import { readCapStatus } from '../utils/capStatus.js';
import { capInstantMs } from '../utils/capTime.js';
import { nveFailureReason, type NveFailureReason } from '../utils/nveFailure.js';
import { joinNames, singleLineText } from '../utils/upstreamText.js';
import { LANDSLIDE_LINK, LANDSLIDE_MAX_ITEMS, landslideDates, nveReferences, readLandslideFeed, type NveHazard } from '../utils/landslideWarnings.js';
import { drawsMore, parseAwarenessColour, readOutline, selectEnglishInfo } from './meteoalarm.js';

const NVE_ORIGIN = 'https://api01.nve.no';
const nvePath = (hazard: NveHazard): string => `/hydrology/forecast/${hazard}/v1.0.10/api`;

/** Measured 2026-12-26: 11 KB for the busiest four days of either hazard, and 88 KB for a whole year of landslides. */
export const LANDSLIDE_FEED_MAX_RESPONSE_BYTES = 512 * 1024;
/** Measured 2026-12-26: 68 KB for the largest of eight landslide documents, 91 KB for the largest of four on floods. */
export const LANDSLIDE_DOCUMENT_MAX_RESPONSE_BYTES = 1024 * 1024;

/** From the start of the call. Ends before the 10 s that the answer waits, so that slow documents never cost the whole section. */
const DOCUMENTS_WAIT_MS = 8_000;
const DOCUMENTS_AT_ONCE = 4;

/** The one failure of this service. Outside `ApiServiceName`, as for the other peripheral services. */
export class LandslideWarningsError extends Error {
  constructor(readonly reason: NveFailureReason, hazard: NveHazard = 'landslide') {
    super(
      `NVE's ${hazard} warnings could not be read (${reason}), so a warning may be in force. ` +
      `This is not an all-clear. Look here: ${LANDSLIDE_LINK}`
    );
    this.name = 'LandslideWarningsError';
  }
}

export interface LandslideWarningsServiceConfig {
  timeout?: number;
  /** Which of NVE's two lists. `landslide` when not given. */
  hazard?: NveHazard;
  /** For a local test server. The versioned path stays in this file. */
  origin?: string;
}

/** What a document says: a warning, or a message that is cancelled, green or a test. */
export type LandslideDocument = LandslideWarning | 'notCounted';

/** A document as it is held, with the older numbers that it withdraws. */
interface HeldDocument {
  document: LandslideDocument;
  withdrawn: readonly string[];
}

export class LandslideWarningsService {
  private feedClient: AxiosInstance;
  private documentClient: AxiosInstance;
  private base: string;
  private readonly hazard: NveHazard;
  private feedCache: Cache<LandslideFeed>;
  private documentCache: Cache<HeldDocument>;
  private inFlight = new Map<string, Promise<unknown>>();

  constructor(config: LandslideWarningsServiceConfig = {}) {
    const { timeout = CacheConfig.apiTimeoutMs, origin = NVE_ORIGIN, hazard = 'landslide' } = config;

    this.hazard = hazard;
    this.base = origin + nvePath(hazard);
    this.feedCache = new Cache(CacheConfig.maxSize);
    this.documentCache = new Cache(CacheConfig.maxSize);
    this.feedClient = axios.create({
      timeout,
      responseType: 'text',
      headers: { Accept: 'application/xml, text/xml, */*' },
      maxRedirects: 0,
      maxContentLength: LANDSLIDE_FEED_MAX_RESPONSE_BYTES,
      maxBodyLength: LANDSLIDE_FEED_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
    this.documentClient = axios.create({
      timeout,
      responseType: 'text',
      headers: { Accept: 'application/xml, text/xml, */*' },
      maxRedirects: 0,
      maxContentLength: LANDSLIDE_DOCUMENT_MAX_RESPONSE_BYTES,
      maxBodyLength: LANDSLIDE_DOCUMENT_MAX_RESPONSE_BYTES,
      adapter: withRequestDeadline()
    });
  }

  /**
   * Every warning for this hazard in Norway that NVE lists from yesterday to the day after tomorrow, ended ones included.
   * Rejects only when the feed itself could not be read. After 8 s no document is asked for or waited for any more;
   * one that is on its way is held for the next call.
   */
  async getWarnings(): Promise<LandslideList> {
    // The clock decides as well as the timer (G293), and it starts before the feed is asked for.
    const endsAtMs = performance.now() + DOCUMENTS_WAIT_MS;
    const isOver = (): boolean => performance.now() >= endsAtMs;
    const { items, overLimit } = await this.getFeed(landslideDates(Date.now()));

    // What is held costs no time, so it counts also when the feed took all of it.
    const results = items.map(({ identifier }) => (identifier === undefined ? undefined : this.heldDocument(identifier)));
    const wanted = items.flatMap(({ identifier, title }, index) =>
      identifier === undefined || results[index] !== undefined ? [] : [{ item: { identifier, title }, index }]);
    const readNext = async (): Promise<void> => {
      while (wanted.length > 0 && !isOver()) {
        const [{ item, index }] = wanted.splice(0, 1);
        // The service has logged the failure; here it is only one more message that nobody read.
        const result = await this.readDocument(item).catch(() => undefined);
        if (!isOver()) {
          results[index] = result;
        }
      }
    };
    // Rejects at the end of the time only, and the documents without a result are then unread.
    await withinSectionWait(endsAtMs - performance.now(), () =>
      Promise.all(Array.from({ length: DOCUMENTS_AT_ONCE }, readNext))
    ).catch(() => undefined);

    const warnings: LandslideWarning[] = [];
    const notCounted: LandslideMessage[] = [];
    const unread: LandslideMessage[] = [];
    const withdrawn = new Set<string>();
    items.forEach((item, index) => {
      const result = results[index];
      if (result === undefined) {
        unread.push(item);
      } else if (result.document === 'notCounted') {
        notCounted.push(item);
        result.withdrawn.forEach(number => withdrawn.add(number));
      } else {
        warnings.push(result.document);
      }
    });
    if (unread.length > 0) {
      logger.warn(`NVE ${this.hazard} warnings could not be read`, { service: 'NVE', count: unread.length, total: items.length });
    }
    return {
      warnings,
      unread: [...unread, ...overLimit],
      notCounted,
      ...(withdrawn.size > 0 ? { withdrawn: [...withdrawn] } : {}),
      trimmed: overLimit.length > 0
    };
  }

  /** The items of the feed for these dates. One request. */
  async getFeed({ from, to }: { from: string; to: string }): Promise<LandslideFeed> {
    // The first date is in the key, so after midnight in Norway the feed of yesterday is not found.
    const cacheKey = Cache.generateKey(`nve-${this.hazard}`, 'feed', from);
    const held = CacheConfig.enabled ? this.feedCache.get(cacheKey) : undefined;
    if (held) {
      return held;
    }
    return sharedPull(
      this.inFlight,
      cacheKey,
      () => this.pullFeed(cacheKey, from, to),
      () => this.failRequest(budgetTimeoutError())
    );
  }

  /** One warning by its number, which `readLandslideFeed` has checked. One request. Rejects when it cannot be read. */
  async getDocument(item: LandslideFeedItem & { identifier: string }): Promise<LandslideDocument> {
    return (await this.readDocument(item)).document;
  }

  private async readDocument(item: LandslideFeedItem & { identifier: string }): Promise<HeldDocument> {
    const held = this.heldDocument(item.identifier);
    if (held) {
      return held;
    }
    const cacheKey = this.documentKey(item.identifier);
    return sharedPull(
      this.inFlight,
      cacheKey,
      () => this.pullDocument(cacheKey, item),
      () => this.failRequest(budgetTimeoutError())
    );
  }

  private heldDocument(identifier: string): HeldDocument | undefined {
    return CacheConfig.enabled ? this.documentCache.get(this.documentKey(identifier)) : undefined;
  }

  private documentKey(identifier: string): string {
    return Cache.generateKey(`nve-${this.hazard}`, 'cap', identifier);
  }

  private async pullFeed(cacheKey: string, from: string, to: string): Promise<LandslideFeed> {
    let response;
    try {
      response = await this.feedClient.get<unknown>(`${this.base}/Cap/Feed/${from}/${to}`);
    } catch (error) {
      this.failRequest(error);
    }
    const feed = readLandslideFeed(response.data, LANDSLIDE_FEED_MAX_RESPONSE_BYTES, this.hazard);
    if (feed === undefined) {
      this.failBody(response.status);
    }
    if (feed.overLimit.length > 0) {
      logger.warn(`NVE ${this.hazard} feed exceeds max entries`, {
        service: 'NVE',
        maxEntries: LANDSLIDE_MAX_ITEMS,
        securityEvent: true
      });
    }
    // A feed with an item that cannot be asked for is read again at the next call.
    if (CacheConfig.enabled && feed.items.every(({ identifier }) => identifier !== undefined)) {
      this.feedCache.set(cacheKey, feed, CacheConfig.ttl.alerts);
    }
    return feed;
  }

  private async pullDocument(cacheKey: string, item: LandslideFeedItem & { identifier: string }): Promise<HeldDocument> {
    let response;
    try {
      response = await this.documentClient.get<unknown>(`${this.base}/Cap/Id/${item.identifier}`);
    } catch (error) {
      this.failRequest(error);
    }
    const withdrawn: string[] = [];
    const document = readLandslideDocument(response.data, item, withdrawn);
    if (document === 'unread') {
      this.failBody(response.status);
    }
    const read = { document, withdrawn };
    if (CacheConfig.enabled) {
      // A changed warning gets a new number. Whether it has ended is never held (G6).
      this.documentCache.set(cacheKey, read, CacheConfig.ttl.capDocument);
    }
    return read;
  }

  /** An answer came and is not what was asked for. */
  private failBody(status: number | undefined): never {
    logger.warn(`NVE ${this.hazard} answer not usable`, { service: 'NVE', status });
    throw new LandslideWarningsError('unreadable answer', this.hazard);
  }

  /** Log status and code only: an address holds the number of a warning. */
  private failRequest(error: unknown): never {
    const failure = isAxiosLikeError(error) ? error : undefined;
    const status = failure?.response?.status;
    logger.warn(`NVE ${this.hazard} request failed`, {
      service: 'NVE',
      ...(status !== undefined ? { status } : {}),
      ...(failure?.code !== undefined ? { code: failure.code } : {})
    });
    throw new LandslideWarningsError(nveFailureReason(error), this.hazard);
  }
}

/** Highest first. Any other word is no level. */
const COLOURS = ['red', 'orange', 'yellow', 'green'];

function parameterOf(info: CapAlertInfo, name: string): string | undefined {
  return info.parameter?.find(({ valueName }) => valueName === name)?.value;
}

/** The highest of some levels. Green beside one that cannot be read proves nothing, so that is no level. */
function highestColour(colours: ReadonlyArray<string | undefined>): string | undefined {
  const highest = COLOURS.find(colour => colours.includes(colour));
  return highest === 'green' && colours.some(colour => colour !== 'green') ? undefined : highest;
}

/** The highest `awareness_level` of a block: a second one never hides the first, in either order. */
function colourOf({ parameter = [] }: CapAlertInfo): string | undefined {
  return highestColour(
    parameter.filter(({ valueName }) => valueName === 'awareness_level').map(({ value }) => parseAwarenessColour(value))
  );
}

/**
 * How many `info` elements hold no element, so that `parseCapDocument` leaves them out. Such a block had an end, a
 * level and an area that nobody can read. The body has been parsed once, so this does not throw.
 */
function countDamagedBlocks(xml: string): number {
  const { alert } = parseXml(xml, LANDSLIDE_DOCUMENT_MAX_RESPONSE_BYTES) as { alert: { info?: unknown } };
  return Array.isArray(alert.info) ? alert.info.filter(info => typeof info !== 'object' || info === null).length : 0;
}

/** Whether two names of an area differ in more than capitals and spaces. */
function isOtherArea(area: string, shown: string | undefined): boolean {
  const plain = (text = ''): string => text.replace(/\s+/g, '').toLowerCase();
  return plain(area) !== plain(shown);
}

/** The end to print beside `shown`: of the blocks with another end, the one that keeps the warning longest. */
function otherEnd(shown: string | undefined, ends: ReadonlyArray<string | undefined>): LandslideWarning['otherExpires'] {
  const shownMs = capInstantMs(shown);
  const others = ends
    .map(end => ({ end, ms: capInstantMs(end) }))
    .filter(({ end, ms }) => end !== shown && (ms === undefined || ms !== shownMs));
  if (others.length === 0) {
    return undefined;
  }
  if (others.some(({ ms }) => ms === undefined)) {
    return {};
  }
  return { at: others.reduce((a, b) => ((b.ms ?? 0) > (a.ms ?? 0) ? b : a)).end };
}

const isEnglish = ({ language }: CapAlertInfo): boolean => (language ?? '').toLowerCase().startsWith('en');

const areaText = ({ area = [] }: CapAlertInfo): string | undefined =>
  singleLineText(joinNames(area.flatMap(({ areaDesc }) => singleLineText(areaDesc) ?? [])));

/**
 * One CAP document. `'unread'` when it is not the message that was asked for, or holds nothing to show: the caller
 * then says that a warning may apply. A test or a cancellation that holds nothing to show is `'notCounted'` all the
 * same; such a cancellation must have `references`, else it is `'unread'` (G159).
 *
 * The English block is shown, or the other one when the English has no content. The level is the highest of all
 * blocks, and the outline is whole only when no other block draws more, so a text in one language never makes a
 * warning smaller. A block that is damaged as a whole has an unknown end, level and area: the warning then never counts
 * as ended or as green, and may apply to every point. A document that has not both an English block and one that names
 * another language has lost a language without a trace: that text can end later, so the end is then unknown too. The level and the outline
 * stay as they are, because every recorded document has equal ones in both languages, and an outline that counts as
 * unknown would put each such warning at every point in Norway.
 *
 * The feed has only the latest version of a warning, so a warning has no use for its `references`. Those of a real
 * cancellation or an all-green message go into `withdrawn`: what was sent under these numbers is over. Those of a test or of
 * a live warning never do.
 */
export function readLandslideDocument(
  xml: unknown,
  { identifier, title }: LandslideFeedItem & { identifier: string },
  withdrawn: string[] = []
): LandslideDocument | 'unread' {
  if (typeof xml !== 'string') {
    return 'unread';
  }
  let document;
  try {
    document = parseCapDocument(xml, LANDSLIDE_DOCUMENT_MAX_RESPONSE_BYTES, true);
  } catch {
    return 'unread';
  }
  const blocks = document.info ?? [];
  const hasContent = (block: CapAlertInfo): boolean => hasInfoContent(block) || colourOf(block) !== undefined;
  const { info } = chooseInfo(blocks, list => selectEnglishInfo(list) as CapAlertInfo | undefined, hasContent);
  const status = readCapStatus(document.status);
  if (document.identifier !== identifier || status === 'unreadable') {
    return 'unread';
  }
  const isEmpty = info === undefined || !hasContent(info);
  // The marking counts without a text too: CAP lets a cancellation stand alone, but then it must name what it cancels.
  if (status === 'not-actual' || (document.msgType === 'Cancel' && (!isEmpty || parseReferences(document.references).length > 0))) {
    if (status === 'actual') {
      withdrawn.push(...nveReferences(document.references));
    }
    return 'notCounted';
  }
  if (isEmpty) {
    return 'unread';
  }
  const damaged = countDamagedBlocks(xml);
  const colours = [...blocks.map(colourOf), ...Array<undefined>(damaged)];
  // After the question whether there is a text, because every level of no text is green.
  if (colours.every(colour => colour === 'green')) {
    withdrawn.push(...nveReferences(document.references));
    return 'notCounted';
  }

  // A block with no readable language proves no second one: it can be the English text once more.
  const hasBoth = blocks.some(isEnglish) && blocks.some(block => Boolean(block.language?.trim()) && !isEnglish(block));
  const unknownEnds = damaged > 0 || hasBoth ? damaged : 1;
  const allExpires = [...blocks.map(({ expires }) => expires), ...Array<undefined>(unknownEnds)];
  const { rings, complete } = readOutline(info.area ?? []);
  const english = isEnglish(info);
  const norwegian = english ? blocks.find(block => !isEnglish(block)) : undefined;
  const area = areaText(info);
  const areaNorwegian = norwegian && areaText(norwegian);
  return {
    identifier,
    title,
    // With no level the severity stands for it.
    colour: highestColour(colours),
    severity: info.severity,
    urgency: info.urgency,
    certainty: info.certainty,
    event: info.event,
    typeName: parameterOf(info, 'eventAwarenessName'),
    headline: info.headline,
    area,
    areaNorwegian: areaNorwegian && isOtherArea(areaNorwegian, area) ? areaNorwegian : undefined,
    sent: document.sent,
    onset: info.onset,
    expires: info.expires,
    otherExpires: unknownEnds > 0 ? {} : otherEnd(info.expires, allExpires),
    allExpires,
    description: info.description,
    descriptionNorwegian: norwegian?.description,
    consequences: parameterOf(info, 'consequences'),
    instruction: info.instruction,
    norwegianOnly: !english,
    rings: rings.slice(0, MAX_RINGS_PER_WARNING),
    outlineComplete:
      damaged === 0 && complete && rings.length <= MAX_RINGS_PER_WARNING && !blocks.some(block => block !== info && drawsMore(block, rings))
  };
}
