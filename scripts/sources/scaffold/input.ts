import { TOOL_NAMES } from '../../../src/config/tools.js';
import { ADAPTER_FAMILIES, CAPABILITIES, COUNTRY_CODES } from '../../../src/sources/schema.js';
import type {
  AdapterFamily,
  Capability,
  CountryCode,
  RegistryContext,
  SourceProduct,
  SourceRegistry,
} from '../../../src/sources/schema.js';
import { UNSAFE_TEXT_CHAR_CLASS } from '../../../src/utils/upstreamText.js';

/**
 * Reads and checks the input of `sources:add`: one candidate weather product. Pure, no I/O.
 *
 * `readCandidate` reads the JSON value by own key and field name, and returns every problem in a
 * fixed order. `candidateFindings` compares a read candidate with the registry. Neither throws on
 * any JSON value.
 *
 * Supplied text is refused, never cleaned, when it holds a character of the shared unsafe class or
 * a line or paragraph separator. So no later file can get a line break from it (G203, G211).
 */

/** Lower-case letters and digits in hyphen-separated parts, starting with a letter. */
export const CANDIDATE_ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const CANDIDATE_ID_MAX_CHARS = 64;
export const CANDIDATE_TEXT_MAX_CHARS = 500;
export const CANDIDATE_MAX_HOSTS = 10;
/** Code points of a rejected string that a problem quotes. */
export const PROBLEM_QUOTE_MAX_CHARS = 80;

export const CANDIDATE_KINDS = ['observed', 'modelled', 'official'] as const;
export const CANDIDATE_RIGHTS_BASES = ['licence', 'public-domain', 'terms-not-found'] as const;

/** The shared class, plus U+2028 and U+2029, which `JSON.stringify` leaves raw. Not global: `.test` keeps no state. */
const CANDIDATE_UNSAFE_CLASS = `${UNSAFE_TEXT_CHAR_CLASS}${String.raw`\u2028\u2029`}`;
const UNSAFE_CHAR = new RegExp(`[${CANDIDATE_UNSAFE_CLASS}]`);
const UNSAFE_CHARS_GLOBAL = new RegExp(`[${CANDIDATE_UNSAFE_CLASS}]`, 'g');

const HOST_PATTERN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const FEED_CODE_PATTERN = /^[a-z]{2}$/;

const TOP_FIELDS = [
  'productId',
  'producerId',
  'family',
  'title',
  'cadence',
  'hosts',
  'capability',
  'tool',
  'kind',
  'coverage',
  'rights',
  'feedCode',
] as const;
const COVERAGE_FIELDS = ['area', 'radiusKm'] as const;
const RIGHTS_FIELDS = ['basis', 'evidenceUrl', 'attribution', 'reviewedOn'] as const;

const KNOWN_FAMILIES: ReadonlySet<string> = new Set(ADAPTER_FAMILIES);
const KNOWN_CAPABILITIES: ReadonlySet<string> = new Set(CAPABILITIES);
const KNOWN_COUNTRIES: ReadonlySet<string> = new Set(COUNTRY_CODES);
const KNOWN_KINDS: ReadonlySet<string> = new Set(CANDIDATE_KINDS);
const KNOWN_BASES: ReadonlySet<string> = new Set(CANDIDATE_RIGHTS_BASES);

export type CandidateKind = (typeof CANDIDATE_KINDS)[number];
export type CandidateRightsBasis = (typeof CANDIDATE_RIGHTS_BASES)[number];

export interface CandidateInput {
  readonly productId: string;
  readonly producerId: string;
  readonly family: AdapterFamily;
  readonly title: string;
  readonly cadence: string;
  readonly hosts: readonly string[];
  readonly capability: Capability;
  readonly tool: string;
  readonly kind: CandidateKind;
  readonly coverage: {
    readonly area: 'global' | readonly CountryCode[];
    readonly radiusKm: number | null;
  };
  readonly rights: {
    readonly basis: CandidateRightsBasis;
    readonly evidenceUrl?: string;
    readonly attribution?: string;
    readonly reviewedOn?: string;
  };
  /** Set exactly when the family is `national-cap`. */
  readonly feedCode?: string;
}

export type CandidateReadResult =
  | { readonly ok: true; readonly input: CandidateInput }
  | { readonly ok: false; readonly problems: readonly string[] };

export type FindingLevel = 'refused' | 'flag' | 'blocker';
export type FindingCode =
  | 'id-collision'
  | 'unreviewed-host'
  | 'new-producer'
  | 'shared-host'
  | 'feed-exists'
  | 'new-feed'
  | 'feed-has-product'
  | 'terms-not-found'
  | 'no-rights-evidence'
  | 'no-attribution'
  | 'rights-not-reviewed'
  | 'needs-design'
  | 'feed-host-mismatch'
  | 'alert-safety-review';

export interface CandidateFinding {
  readonly level: FindingLevel;
  readonly code: FindingCode;
  readonly message: string;
}

type JsonObject = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOwn(table: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(table, key);
}

function own(table: JsonObject, key: string): unknown {
  return hasOwn(table, key) ? table[key] : undefined;
}

function codePoints(value: string): number {
  return Array.from(value).length;
}

/**
 * A rejected value, by its kind (G204): a string as a JSON literal, cut at 80 code points, with
 * every unsafe character as a `\uXXXX` escape (G211); a number or boolean as itself; `null`; else
 * `[<typeof>]`. Never calls the value's own `toString`.
 */
export function quoteProblemValue(value: unknown): string {
  if (typeof value === 'string') {
    const points = Array.from(value);
    const cut = points.length > PROBLEM_QUOTE_MAX_CHARS
      ? `${points.slice(0, PROBLEM_QUOTE_MAX_CHARS).join('')}\u2026`
      : value;
    return JSON.stringify(cut).replace(
      UNSAFE_CHARS_GLOBAL,
      char => `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, '0')}`
    );
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value === null) {
    return 'null';
  }
  return `[${typeof value}]`;
}

function listWords(words: readonly string[]): string {
  return words.map(word => JSON.stringify(word)).join(', ');
}

// By components, because Date parsing rolls 30 February over to March (G162).
function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return false;
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isHttpsUrl(value: string): boolean {
  return /^https:\/\/\S+$/.test(value) && URL.canParse(value);
}

class Problems {
  readonly list: string[] = [];

  add(path: string, text: string): void {
    this.list.push(`${path}: ${text}`);
  }

  unknownFields(path: string, value: JsonObject, known: readonly string[]): void {
    const unknown = Object.keys(value)
      .filter(key => !known.includes(key))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const key of unknown) {
      this.add(path, `unknown field ${quoteProblemValue(key)}`);
    }
  }

  /** One line of text, or undefined after recording why not. */
  text(path: string, value: unknown, maxChars: number = CANDIDATE_TEXT_MAX_CHARS): string | undefined {
    if (value === undefined) {
      this.add(path, 'is required');
      return undefined;
    }
    if (typeof value !== 'string') {
      this.add(path, `must be text; got ${quoteProblemValue(value)}`);
      return undefined;
    }
    if (value.trim() === '') {
      this.add(path, `must not be blank; got ${quoteProblemValue(value)}`);
      return undefined;
    }
    if (UNSAFE_CHAR.test(value)) {
      this.add(
        path,
        `holds a control, line-break, zero-width or bidi character; got ${quoteProblemValue(value)}`
      );
      return undefined;
    }
    if (codePoints(value) > maxChars) {
      this.add(path, `must be at most ${maxChars} characters; got ${codePoints(value)}`);
      return undefined;
    }
    return value;
  }

  id(path: string, value: unknown): string | undefined {
    const text = this.text(path, value, CANDIDATE_ID_MAX_CHARS);
    if (text === undefined) {
      return undefined;
    }
    if (!CANDIDATE_ID_PATTERN.test(text)) {
      this.add(
        path,
        'must be lower-case letters and digits in parts joined by single hyphens, starting with a letter; ' +
          `got ${quoteProblemValue(text)}`
      );
      return undefined;
    }
    return text;
  }

  word<T extends string>(path: string, value: unknown, known: ReadonlySet<string>, expected: string): T | undefined {
    if (value === undefined) {
      this.add(path, 'is required');
      return undefined;
    }
    if (typeof value !== 'string' || !known.has(value)) {
      this.add(path, `must be ${expected}; got ${quoteProblemValue(value)}`);
      return undefined;
    }
    return value as T;
  }
}

function readHosts(problems: Problems, value: unknown): string[] | undefined {
  if (value === undefined) {
    problems.add('hosts', 'is required');
    return undefined;
  }
  if (!Array.isArray(value)) {
    problems.add('hosts', `must be a list of host names; got ${quoteProblemValue(value)}`);
    return undefined;
  }
  if (value.length === 0 || value.length > CANDIDATE_MAX_HOSTS) {
    problems.add('hosts', `must hold 1 to ${CANDIDATE_MAX_HOSTS} hosts; got ${value.length}`);
    return undefined;
  }
  const hosts: string[] = [];
  let ok = true;
  value.forEach((item: unknown, index) => {
    const path = `hosts[${index}]`;
    const host = problems.text(path, item);
    if (host === undefined) {
      ok = false;
      return;
    }
    if (!HOST_PATTERN.test(host)) {
      problems.add(path, `must be a lower-case host name, with no scheme, port or path; got ${quoteProblemValue(host)}`);
      ok = false;
      return;
    }
    if (hosts.includes(host)) {
      problems.add(path, `repeats ${quoteProblemValue(host)}`);
      ok = false;
      return;
    }
    hosts.push(host);
  });
  return ok ? hosts : undefined;
}

function readArea(problems: Problems, value: unknown): 'global' | CountryCode[] | undefined {
  const path = 'coverage.area';
  if (value === undefined) {
    problems.add(path, 'is required');
    return undefined;
  }
  if (value === 'global') {
    return 'global';
  }
  if (!Array.isArray(value)) {
    problems.add(path, `must be "global" or a list of country codes; got ${quoteProblemValue(value)}`);
    return undefined;
  }
  if (value.length === 0) {
    problems.add(path, 'must name at least one country');
    return undefined;
  }
  const codes: CountryCode[] = [];
  let ok = true;
  value.forEach((item: unknown, index) => {
    const itemPath = `${path}[${index}]`;
    if (typeof item !== 'string' || !KNOWN_COUNTRIES.has(item)) {
      problems.add(itemPath, `must be an ISO 3166-1 alpha-2 code in upper case; got ${quoteProblemValue(item)}`);
      ok = false;
      return;
    }
    const code = item as CountryCode;
    if (codes.includes(code)) {
      problems.add(itemPath, `repeats ${quoteProblemValue(code)}`);
      ok = false;
      return;
    }
    codes.push(code);
  });
  return ok ? codes : undefined;
}

function readRadius(problems: Problems, value: unknown): number | null | undefined {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    problems.add('coverage.radiusKm', `must be a finite number above 0, or null; got ${quoteProblemValue(value)}`);
    return undefined;
  }
  return value;
}

interface CoverageRead {
  readonly area: 'global' | CountryCode[] | undefined;
  readonly radiusKm: number | null | undefined;
}

function readCoverage(problems: Problems, value: unknown): CoverageRead | undefined {
  if (value === undefined) {
    problems.add('coverage', 'is required');
    return undefined;
  }
  if (!isObject(value)) {
    problems.add('coverage', `must be an object; got ${quoteProblemValue(value)}`);
    return undefined;
  }
  problems.unknownFields('coverage', value, COVERAGE_FIELDS);
  return { area: readArea(problems, own(value, 'area')), radiusKm: readRadius(problems, own(value, 'radiusKm')) };
}

function readOptionalUrl(problems: Problems, path: string, value: unknown): string | undefined | false {
  if (value === undefined) {
    return undefined;
  }
  const text = problems.text(path, value);
  if (text === undefined) {
    return false;
  }
  if (!isHttpsUrl(text)) {
    problems.add(path, `must be an https:// link; got ${quoteProblemValue(text)}`);
    return false;
  }
  return text;
}

function readOptionalDate(problems: Problems, path: string, value: unknown): string | undefined | false {
  if (value === undefined) {
    return undefined;
  }
  const text = problems.text(path, value);
  if (text === undefined) {
    return false;
  }
  if (!isCalendarDate(text)) {
    problems.add(path, `must be a real YYYY-MM-DD date; got ${quoteProblemValue(text)}`);
    return false;
  }
  return text;
}

function readOptionalText(problems: Problems, path: string, value: unknown): string | undefined | false {
  if (value === undefined) {
    return undefined;
  }
  return problems.text(path, value) ?? false;
}

function readRights(problems: Problems, value: unknown): CandidateInput['rights'] | undefined {
  if (value === undefined) {
    problems.add('rights', 'is required');
    return undefined;
  }
  if (!isObject(value)) {
    problems.add('rights', `must be an object; got ${quoteProblemValue(value)}`);
    return undefined;
  }
  problems.unknownFields('rights', value, RIGHTS_FIELDS);
  const basis = problems.word<CandidateRightsBasis>(
    'rights.basis',
    own(value, 'basis'),
    KNOWN_BASES,
    listWords(CANDIDATE_RIGHTS_BASES)
  );
  const evidenceUrl = readOptionalUrl(problems, 'rights.evidenceUrl', own(value, 'evidenceUrl'));
  const attribution = readOptionalText(problems, 'rights.attribution', own(value, 'attribution'));
  const reviewedOn = readOptionalDate(problems, 'rights.reviewedOn', own(value, 'reviewedOn'));
  if (basis === undefined || evidenceUrl === false || attribution === false || reviewedOn === false) {
    return undefined;
  }
  return {
    basis,
    ...(evidenceUrl === undefined ? {} : { evidenceUrl }),
    ...(attribution === undefined ? {} : { attribution }),
    ...(reviewedOn === undefined ? {} : { reviewedOn }),
  };
}

function readFeedCode(problems: Problems, family: AdapterFamily | undefined, value: unknown): string | undefined | false {
  if (family === 'garnish-json') {
    if (value !== undefined) {
      problems.add('feedCode', 'is refused for the garnish-json family, which reads no national feed');
      return false;
    }
    return undefined;
  }
  if (value === undefined) {
    if (family === 'national-cap') {
      problems.add('feedCode', 'is required for the national-cap family');
      return false;
    }
    return undefined;
  }
  if (typeof value !== 'string' || !FEED_CODE_PATTERN.test(value)) {
    problems.add('feedCode', `must be two lower-case letters; got ${quoteProblemValue(value)}`);
    return false;
  }
  return value;
}

/**
 * Reads a candidate from a parsed JSON value. Every problem, in a fixed order: unknown top-level
 * fields (code-unit order), then each field in the table's order, then the national-cap rules.
 * `tools` is the list a candidate's `tool` must come from: the registry context's.
 */
export function readCandidate(value: unknown, tools: readonly string[] = TOOL_NAMES): CandidateReadResult {
  const problems = new Problems();
  if (!isObject(value)) {
    problems.add('candidate', `must be a JSON object; got ${quoteProblemValue(value)}`);
    return { ok: false, problems: problems.list };
  }
  problems.unknownFields('candidate', value, TOP_FIELDS);

  const productId = problems.id('productId', own(value, 'productId'));
  const producerId = problems.id('producerId', own(value, 'producerId'));
  const family = problems.word<AdapterFamily>('family', own(value, 'family'), KNOWN_FAMILIES, `one of ${listWords(ADAPTER_FAMILIES)}`);
  const title = problems.text('title', own(value, 'title'));
  const cadence = problems.text('cadence', own(value, 'cadence'));
  const hosts = readHosts(problems, own(value, 'hosts'));
  const capability = problems.word<Capability>(
    'capability',
    own(value, 'capability'),
    KNOWN_CAPABILITIES,
    'one of the capabilities in src/sources/schema.ts'
  );
  const tool = problems.word<string>('tool', own(value, 'tool'), new Set(tools), 'the name of a tool');
  const kind = problems.word<CandidateKind>('kind', own(value, 'kind'), KNOWN_KINDS, listWords(CANDIDATE_KINDS));
  const coverage = readCoverage(problems, own(value, 'coverage'));
  const rights = readRights(problems, own(value, 'rights'));
  const feedCode = readFeedCode(problems, family, own(value, 'feedCode'));

  // The national-cap rules, as feedProblems in src/sources/validate.ts checks them. Each runs only
  // when its field read cleanly, so a value is never refused twice.
  if (family === 'national-cap') {
    if (capability !== undefined && capability !== 'warnings') {
      problems.add('capability', `must be "warnings" for the national-cap family; got ${quoteProblemValue(capability)}`);
    }
    if (tool !== undefined && tool !== 'get_alerts') {
      problems.add('tool', `must be "get_alerts" for the national-cap family; got ${quoteProblemValue(tool)}`);
    }
    if (kind !== undefined && kind !== 'official') {
      problems.add('kind', `must be "official" for the national-cap family; got ${quoteProblemValue(kind)}`);
    }
    const area = coverage?.area;
    if (typeof feedCode === 'string' && area !== undefined) {
      const country = feedCode.toUpperCase();
      if (area === 'global' || area.length !== 1 || area[0] !== country) {
        const named = area === 'global' ? 'global' : area.join(', ');
        problems.add(
          'coverage.area',
          `must be exactly the feed code's country, ${JSON.stringify(country)}, for the national-cap family; got ${quoteProblemValue(named)}`
        );
      }
    }
  }

  if (
    problems.list.length > 0 ||
    productId === undefined ||
    producerId === undefined ||
    family === undefined ||
    title === undefined ||
    cadence === undefined ||
    hosts === undefined ||
    capability === undefined ||
    tool === undefined ||
    kind === undefined ||
    coverage === undefined ||
    coverage.area === undefined ||
    coverage.radiusKm === undefined ||
    rights === undefined ||
    feedCode === false
  ) {
    return { ok: false, problems: problems.list };
  }
  return {
    ok: true,
    input: {
      productId,
      producerId,
      family,
      title,
      cadence,
      hosts,
      capability,
      tool,
      kind,
      coverage: { area: coverage.area, radiusKm: coverage.radiusKm },
      rights,
      ...(feedCode === undefined ? {} : { feedCode }),
    },
  };
}

function sortedCodeUnits(values: Iterable<string>): string[] {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function namesOf(products: readonly SourceProduct[]): string {
  return sortedCodeUnits(products.map(product => product.id)).join(', ');
}

/** A feed's `allowedHosts`, read by own key from an `unknown` table value; undefined when unreadable. */
function feedHosts(feeds: Readonly<Record<string, unknown>>, feedCode: string): readonly string[] | undefined {
  if (!hasOwn(feeds, feedCode)) {
    return undefined;
  }
  const feed = feeds[feedCode];
  if (!isObject(feed)) {
    return undefined;
  }
  const hosts = own(feed, 'allowedHosts');
  if (!Array.isArray(hosts) || !hosts.every((host: unknown) => typeof host === 'string')) {
    return undefined;
  }
  return hosts as string[];
}

const SERVICE_STATUS_FILE = 'src/utils/serviceStatusCoverage.ts';

/**
 * Compares a read candidate with the registry and its context. `refused` stops generation;
 * `blocker` stops activation only; `flag` is for the reviewer. A fixed order: the table's.
 */
export function candidateFindings(
  input: CandidateInput,
  { registry, context }: { readonly registry: SourceRegistry; readonly context: RegistryContext }
): CandidateFinding[] {
  const findings: CandidateFinding[] = [];
  const add = (level: FindingLevel, code: FindingCode, message: string): void => {
    findings.push({ level, code, message });
  };
  const { productId, producerId, hosts, family, rights, feedCode } = input;

  // Held and retired products are in `registry.products` too, and their IDs stay taken.
  const productIds: ReadonlySet<string> = new Set(registry.products.map(product => product.id));
  const declaredIds: ReadonlySet<string> = new Set(context.productIds);
  const aliasOwners = registry.products.filter(product => product.aliases.includes(productId));
  if (productIds.has(productId)) {
    add('refused', 'id-collision', `product ID "${productId}" is already a product's ID`);
  } else if (declaredIds.has(productId)) {
    add('refused', 'id-collision', `product ID "${productId}" is already declared in SOURCE_PRODUCT_IDS`);
  }
  if (aliasOwners.length > 0) {
    add('refused', 'id-collision', `product ID "${productId}" is a former ID (alias) of ${namesOf(aliasOwners)}`);
  }

  const reviewedHosts = new Set(Object.values(context.hostsByFile).flat());
  for (const host of hosts) {
    if (!reviewedHosts.has(host)) {
      add(
        'refused',
        'unreviewed-host',
        `host "${host}" is in no reviewed host list. A reviewed host is listed with its service in ` +
          `${SERVICE_STATUS_FILE}: write the service, list the host there, then run this again`
      );
    }
  }

  if (!hasOwn(context.producers, producerId)) {
    add('flag', 'new-producer', `producer "${producerId}" is new: PRODUCER_IDS and PRODUCERS need an entry`);
  }

  for (const host of hosts) {
    const users = registry.products.filter(product => product.channel.hosts.includes(host));
    if (users.length > 0) {
      const sharedNote = family === 'national-cap'
        ? '. On a shared host, the host name does not say whose empty list it is (G255): check the quiet-list path'
        : '';
      add('flag', 'shared-host', `host "${host}" is also used by ${namesOf(users)}${sharedNote}`);
    }
  }

  if (feedCode !== undefined) {
    if (hasOwn(context.feeds, feedCode)) {
      add('flag', 'feed-exists', `feed "${feedCode}" exists in NATIONAL_CAP_FEEDS`);
    } else {
      add('flag', 'new-feed', `feed "${feedCode}" is not in NATIONAL_CAP_FEEDS: the feed entry is new work`);
    }
    const feedUsers = registry.products.filter(product => product.channel.feedCode === feedCode);
    if (feedUsers.length > 0) {
      add('flag', 'feed-has-product', `feed "${feedCode}" is already named by ${namesOf(feedUsers)}`);
    }
  }

  if (rights.basis === 'terms-not-found') {
    add('blocker', 'terms-not-found', 'no terms of use were found for this source');
  }
  if (rights.evidenceUrl === undefined) {
    add('blocker', 'no-rights-evidence', 'rights.evidenceUrl is missing: link the terms or licence');
  }
  if (rights.attribution === undefined) {
    add('blocker', 'no-attribution', 'rights.attribution is missing: write the credit line the terms ask for');
  }
  if (rights.reviewedOn === undefined) {
    add('blocker', 'rights-not-reviewed', 'rights.reviewedOn is missing: give the day someone read the terms');
  }
  if (family === 'garnish-json' && input.capability === 'warnings') {
    add(
      'blocker',
      'needs-design',
      'a garnish-json source fails silently, and a warning must not: a warnings source needs its own design'
    );
  }
  if (feedCode !== undefined && hasOwn(context.feeds, feedCode)) {
    // Every host the feed requests must be on the product (G263): the union check above cannot see a missing one.
    const allowed = feedHosts(context.feeds, feedCode);
    if (allowed === undefined) {
      add('blocker', 'feed-host-mismatch', `feed "${feedCode}": its allowedHosts could not be read`);
    } else {
      const missing = sortedCodeUnits(allowed.filter(host => !hosts.includes(host)));
      const extra = sortedCodeUnits(hosts.filter(host => !allowed.includes(host)));
      if (missing.length > 0 || extra.length > 0) {
        const parts = [
          ...(missing.length > 0 ? [`missing ${missing.map(host => `"${host}"`).join(', ')}`] : []),
          ...(extra.length > 0 ? [`not on the feed ${extra.map(host => `"${host}"`).join(', ')}`] : []),
        ];
        add(
          'blocker',
          'feed-host-mismatch',
          `the hosts differ from the allowedHosts of feed "${feedCode}": ${parts.join('; ')}`
        );
      }
    }
  }
  if (family === 'national-cap') {
    add(
      'blocker',
      'alert-safety-review',
      'a national warning feed needs the alert-feed safety review: a failed or unreadable list is never an all-clear'
    );
  }
  return findings;
}
