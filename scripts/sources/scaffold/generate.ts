import type { RegistryContext, SourceRegistry } from '../../../src/sources/schema.js';
import { candidateFindings } from './input.js';
import type { CandidateFinding, CandidateInput, FindingCode } from './input.js';

/**
 * Builds the review files of `sources:add` for one read candidate. Pure: no clock, no environment,
 * no locale sort, so a second run with the same input gives the same bytes.
 *
 * Nothing here can activate a product. The definition is text with `approval.state: 'held'`, and
 * every field that neither the input nor the family supplies is a `TODO(<path>)` comment with no
 * value, so a pasted draft does not compile until a person fills it.
 *
 * Supplied text reaches Markdown only after a fixed text label (`- **Title:** `), never at the
 * start of a line or after a bare list marker (G203). The input reader has already refused every
 * control, line-break, zero-width and bidi character in it.
 */

export const CANDIDATE_REPORT_FORMAT = 'weather-source-candidate';
export const CANDIDATE_REPORT_VERSION = 1;

/** The six files of a candidate set, in code-unit order. */
export const CANDIDATE_FILE_NAMES = [
  'coverage-cases.md',
  'definition.ts.txt',
  'docs-preview.md',
  'evidence.md',
  'probe.md',
  'report.json',
] as const;
export type CandidateFileName = (typeof CANDIDATE_FILE_NAMES)[number];

export interface CandidateSet {
  /** Empty when any finding is `refused`. Otherwise the six files, in code-unit order. */
  readonly files: ReadonlyMap<string, string>;
  readonly findings: readonly CandidateFinding[];
}

/** The shape of `report.json`, which row 331 reads. Keys in this order. */
export interface CandidateReport {
  readonly format: typeof CANDIDATE_REPORT_FORMAT;
  readonly version: typeof CANDIDATE_REPORT_VERSION;
  readonly productId: string;
  readonly family: CandidateInput['family'];
  readonly files: readonly string[];
  readonly findings: readonly CandidateFinding[];
  /** The codes of the `blocker` findings, once each, in finding order. */
  readonly activationBlockers: readonly FindingCode[];
}

interface Context {
  readonly registry: SourceRegistry;
  readonly context: RegistryContext;
}

// ---------------------------------------------------------------------------------------------
// definition.ts.txt
// ---------------------------------------------------------------------------------------------

type Entry =
  | { readonly key: string; readonly value: string }
  | { readonly key: string; readonly todo: string }
  | { readonly key: string; readonly children: readonly Entry[] };

/** A TypeScript literal. A string is a `JSON.stringify` literal, so no quote or backslash can end it. */
function literal(value: string | number | null): string {
  return value === null ? 'null' : JSON.stringify(value);
}

function literalList(values: readonly string[]): string {
  return `[${values.map(value => JSON.stringify(value)).join(', ')}]`;
}

const value = (key: string, text: string): Entry => ({ key, value: text });
const todo = (key: string, hint: string): Entry => ({ key, todo: hint });
const group = (key: string, children: readonly Entry[]): Entry => ({ key, children });

function renderEntries(entries: readonly Entry[], depth: number, parentPath: string): string[] {
  const pad = '  '.repeat(depth);
  const lines: string[] = [];
  for (const entry of entries) {
    const path = parentPath === '' ? entry.key : `${parentPath}.${entry.key}`;
    if ('value' in entry) {
      lines.push(`${pad}${entry.key}: ${entry.value},`);
    } else if ('todo' in entry) {
      lines.push(`${pad}// TODO(${path}): ${entry.todo}`);
    } else {
      lines.push(`${pad}${entry.key}: {`, ...renderEntries(entry.children, depth + 1, path), `${pad}},`);
    }
  }
  return lines;
}

function isNewProducer(findings: readonly CandidateFinding[]): boolean {
  return findings.some(finding => finding.code === 'new-producer');
}

function definitionHeader(input: CandidateInput, findings: readonly CandidateFinding[]): string[] {
  const steps: string[] = [
    `Add ${literal(input.productId)} to SOURCE_PRODUCT_IDS in src/sources/schema.ts, and to the list in`,
    '   tests/unit/source-registry.test.ts.',
  ];
  if (isNewProducer(findings)) {
    steps.push(
      `Add ${literal(input.producerId)} to PRODUCER_IDS in src/sources/schema.ts, and its name to PRODUCERS in`,
      '   src/sources/references.ts.'
    );
  }
  if (input.family === 'garnish-json') {
    steps.push(
      'Add an adapter ID to ADAPTER_IDS in src/sources/schema.ts, and its row to ADAPTERS in',
      "   src/sources/references.ts, with the family 'garnish-json'.",
      'Add a probe ID to PROBE_IDS in src/sources/schema.ts, its row to PROBES in src/sources/references.ts,',
      '   and its entry to scripts/sources/probe/probes.ts (see probe.md).',
      'Put the definition in src/sources/products.ts, importing each limit from the module that uses it.'
    );
  } else {
    steps.push(
      'Write the product in src/sources/products.ts with warningFeed(), as the other national warning',
      '   feeds are. It reads the hosts, the size limit, the index URL and the credit from the',
      "   feed's NATIONAL_CAP_FEEDS entry. This literal shows the fields that call produces."
    );
  }
  steps.push(
    'Fill every TODO line, and update UNMAPPED_SERVICES in src/sources/products.ts.',
    'Set approval.state to approved only after the review, then run npm run sources:validate.'
  );
  let number = 0;
  const numbered = steps.map(line => (line.startsWith('   ') ? line : `${++number}. ${line}`));
  return [
    '// Candidate definition, for review only. Written by npm run sources:add.',
    '// This file is text: no compiler, linter or test reads it, and it activates nothing.',
    '//',
    '// A line TODO(<path>) marks a field with no value yet. The literal does not compile until',
    '// a person fills each one.',
    '//',
    '// To activate the product, a person:',
    ...numbered.map(line => `// ${line}`),
  ];
}

function definitionEntries(input: CandidateInput): Entry[] {
  const cap = input.family === 'national-cap';
  const { rights } = input;
  const area = input.coverage.area === 'global' ? literal('global') : literalList(input.coverage.area);
  return [
    value('id', literal(input.productId)),
    value('aliases', '[]'),
    value('title', literal(input.title)),
    value('producerId', literal(input.producerId)),
    todo('lineage', "named inputs, such as a model; [] when the data is the producer's own"),
    group('channel', [
      todo('distributorId', 'the producer ID of whoever serves the hosts; often the producer itself'),
      value('hosts', literalList(input.hosts)),
      ...(cap
        ? [value('adapter', literal('national-cap')), value('feedCode', literal(input.feedCode ?? ''))]
        : [todo('adapter', 'a new ADAPTER_IDS entry, with its ADAPTERS row in src/sources/references.ts')]),
    ]),
    value('capability', literal(input.capability)),
    value('kind', literal(input.kind)),
    value('tool', literal(input.tool)),
    value('role', literal(cap ? 'contract' : 'supplement')),
    value('onFailure', literal(cap ? 'error' : 'silent-omit')),
    group('coverage', [
      value('area', area),
      todo(
        'predicate',
        cap ? 'warningFeed() sets null' : "a PREDICATE_IDS entry for the service's request filter, or null"
      ),
      value('radiusKm', literal(input.coverage.radiusKm)),
      todo('limit', 'one sentence when the product does not cover its whole area, else null'),
    ]),
    cap ? value('units', '[]') : todo('units', 'the units as published upstream'),
    value('cadence', literal(input.cadence)),
    group(
      'freshness',
      cap
        ? [todo('notApplicable', 'warningFeed() writes why a warning has no age limit')]
        : [
            todo('maxAgeMs', 'import the age limit from the module that applies it'),
            todo('staleAfterMs', 'import the stale limit, or null when there is none'),
          ]
    ),
    group(
      'budget',
      cap
        ? [
            todo('requestsPerAnswer', 'warningFeed() sets the index plus at most one document per entry'),
            todo('timeoutMs', 'warningFeed() sets the API timeout'),
            todo('maxResponseBytes', "warningFeed() reads the feed's maxDocumentBytes"),
            todo('cacheTtl', "warningFeed() sets 'alerts'"),
          ]
        : [
            todo('requestsPerAnswer', 'the most requests that one cold answer starts; the family allows 1'),
            todo('timeoutMs', "import the service's request timeout"),
            todo('maxResponseBytes', "import the service's measured <SERVICE>_MAX_RESPONSE_BYTES"),
            todo('cacheTtl', 'the name of its CacheConfig.ttl entry in src/config/cache.ts'),
          ]
    ),
    value('access', literal('keyless')),
    group('rights', [
      value('basis', literal(rights.basis)),
      rights.evidenceUrl === undefined
        ? todo('evidenceUrl', 'the https link of the terms or the licence')
        : value('evidenceUrl', literal(rights.evidenceUrl)),
      rights.attribution === undefined
        ? todo('attribution', 'the credit that the terms ask for, as the answer prints it')
        : value('attribution', literal(rights.attribution)),
      rights.reviewedOn === undefined
        ? todo('reviewedOn', 'YYYY-MM-DD, the day someone read the terms')
        : value('reviewedOn', literal(rights.reviewedOn)),
    ]),
    group('probe', cap ? [value('id', literal('national-cap-index'))] : [todo('id', 'a new PROBE_IDS entry; see probe.md')]),
    group('approval', [
      // Always held: no input can change it.
      value('state', literal('held')),
      todo('reviewedOn', 'YYYY-MM-DD, the day the review approves it'),
      todo('evidence', 'https links, or repository paths under src/, tests/ or docs/'),
      todo('note', 'one sentence, or null'),
    ]),
  ];
}

function definitionFile(input: CandidateInput, findings: readonly CandidateFinding[]): string {
  return [
    ...definitionHeader(input, findings),
    '',
    'export const CANDIDATE: SourceProduct = {',
    ...renderEntries(definitionEntries(input), 1, ''),
    '};',
  ].join('\n');
}

// ---------------------------------------------------------------------------------------------
// The Markdown files. Every supplied value follows a fixed `**Label:** ` (G203).
// ---------------------------------------------------------------------------------------------

function label(name: string, text: string): string {
  return `- **${name}:** ${text}`;
}

function areaWords(input: CandidateInput): string {
  return input.coverage.area === 'global' ? 'global' : input.coverage.area.join(', ');
}

function identityLines(input: CandidateInput): string[] {
  return [
    label('Product ID', input.productId),
    label('Title', input.title),
    label('Family', input.family),
    label('Producer ID', input.producerId),
    ...(input.feedCode === undefined ? [] : [label('Feed code', input.feedCode)]),
  ];
}

function missing(text: string | undefined): string {
  return text ?? 'missing. This blocks activation.';
}

function evidenceFile(input: CandidateInput, findings: readonly CandidateFinding[]): string {
  const cap = input.family === 'national-cap';
  const findingLines = findings.length === 0
    ? ['None.']
    : findings.map(finding => label(`${finding.level}, ${finding.code}`, finding.message));
  return [
    '# Candidate evidence',
    '',
    'Work through each box before the review approves the product. Every box starts unticked.',
    'Tick one only when its evidence is linked here.',
    '',
    ...identityLines(input),
    '',
    '## Inventory before choosing a feature',
    '',
    '- [ ] Name the issuer, the distributor, the data owner, the area, the languages and the stable identifiers.',
    '  Link earlier attempts and roadmap decisions.',
    '- [ ] Read the official product catalogue, parameter lists and response schemas. Record the day you read',
    '  them, and any part you could not reach.',
    '- [ ] Compare the requests the server would send, the parser and the rendered answer. Check optional and',
    '  nested fields, quality flags, amendments and times.',
    '- [ ] Write the user question that this product answers, the tool, what it adds to the answer today, and',
    '  when to look again.',
    '',
    '## Access and evidence',
    '',
    '- [ ] Read the official terms: attribution wording, reuse, derived works, caching, redistribution, quotas',
    "  and retirement. A public URL or a parent agency's licence is not enough.",
    '- [ ] Confirm keyless access, or an optional key with a usable free tier.',
    '- [ ] Ask bounded questions at public test places. Record the status, content type, size, count of valid',
    '  values, time, units, nulls and quality codes.',
    '- [ ] Test in-region, border, out-of-region, coast, mountain and island places, as they fit. Check station',
    '  elevation, datum and observation time.',
    '- [ ] Check paging, rate limits, outages, schema changes, old data sent with HTTP 200, and malformed bodies.',
    '- [ ] Trace every host that the product requests, from the first request to the last fetch, a URL that the',
    '  service hands to another module included. List each one on the product. Leave out rewritten aliases',
    '  and links that only credit a source (G263).',
    ...(cap
      ? [
          '- [ ] For warnings: check the issuer, language, scope, time zones, updates, cancellations, duplicates and',
          '  incomplete lists. Test the drawn areas against the towns that the warnings name (G256). A failed,',
          '  stale or incomplete list is never a local all-clear.',
        ]
      : []),
    '',
    '### Supplied facts',
    '',
    ...input.hosts.map(host => label('Host', host)),
    label('Rights basis', input.rights.basis),
    label('Terms link', missing(input.rights.evidenceUrl)),
    label('Attribution', missing(input.rights.attribution)),
    label('Terms read on', missing(input.rights.reviewedOn)),
    '',
    '## Accuracy and candidate design',
    '',
    '- [ ] Compare the same variable, unit, height, interval and place with an independent reference. Record',
    '  shared models, mirrors and station assimilation.',
    '- [ ] For a forecast, check it against later observations at fixed lead times: bias, MAE and RMSE, with',
    '  the sample size.',
    '- [ ] Compare with the answer the server gives today, and with a simple baseline, before any routing change.',
    '- [ ] Choose the least disruptive form: an existing field, a regional supplement, a fallback or optional',
    '  detail. Estimate the latency, request count, cache scope and output size.',
    '- [ ] Write the failure and acceptance tests (coverage-cases.md). A supplement must not silently downgrade',
    '  a fresh answer.',
    '',
    '## Close the review',
    '',
    '- [ ] Update the source catalogue, the coverage matrix and the deferred items together. Remove duplicates',
    '  by producer and lineage.',
    '- [ ] Give every finding a decision or a named blocker. Link the work to the roadmap.',
    '- [ ] Repeat the review when the provider, its fields, its access or its coverage evidence changes.',
    '',
    '## Findings of sources:add',
    '',
    ...findingLines,
  ].join('\n');
}

function coverageCasesFile(input: CandidateInput): string {
  const radiusPair = input.coverage.radiusKm === null
    ? []
    : [`and the same pair at ${input.coverage.radiusKm} km from the nearest site.`];
  if (input.family === 'national-cap') {
    return [
      '# Coverage cases',
      '',
      'Write each case as a test before the review approves the product. A failed or unreadable list is never',
      'an all-clear.',
      '',
      ...identityLines(input),
      label('Area', areaWords(input)),
      label('Safety review', 'the full alert-feed safety review in CONTRIBUTING.md, also for a data-only change'),
      label('Quiet list', 'an empty list is believed only under the quiet envelope that the feed settings name'),
      label('Drawn areas', "test them against the towns that the warnings name (G256); if named towns fall outside, use polygonSource 'none'"),
      '',
      '## In region',
      '',
      'A warning in force whose area holds the point. Assert that it is listed, with the sender, the times as',
      'published and the text verbatim.',
      '',
      '## Border',
      '',
      'A point just outside a drawn area, and a town that the warning names. Assert the listing that the',
      "feed's polygonSource gives, and that a country-level listing says so.",
      '',
      '## Out of region',
      '',
      'A point in another country. Assert that get_alerts does not route to this feed.',
      '',
      '## Stale',
      '',
      'An expired warning, a cancelled one, and an index entry older than indexMaxAgeDays. Assert that none is',
      'listed, and that an empty list counts as quiet only under the quiet envelope.',
      '',
      '## Unavailable',
      '',
      'A failed request, a timeout, an unreadable index and an incomplete one. Assert an error result or a',
      'not-an-all-clear line, never "no active alerts".',
    ].join('\n');
  }
  return [
    '# Coverage cases',
    '',
    'Write each case as a test before the review approves the product. On any failure the section omits',
    'itself, and no failure is cached.',
    '',
    ...identityLines(input),
    label('Area', areaWords(input)),
    label('Service test', 'a new file like tests/unit/eccc-swob-service.test.ts'),
    label('Shared pull row', 'a row in SITES in tests/unit/shared-pull-sites-feeds.test.ts'),
    label(
      'Routing parity',
      'tests/unit/source-routing-parity.test.ts; a new supplement with its own section adds its rows there'
    ),
    '',
    '## In region',
    '',
    'A point inside the area, near a site with a fresh reading. Assert that the section shows the value, its',
    'unit, its age and the credit line.',
    '',
    '## Border',
    '',
    'A point just inside and one just outside the edge of the request filter,',
    ...radiusPair,
    'Assert that each inside point gets the section and each outside point gets none. A point outside the',
    'filter makes no request.',
    '',
    '## Out of region',
    '',
    'A point outside the area. Assert no request, no timer and no log line, and an answer byte-identical to',
    'the answer without this source.',
    '',
    '## Stale',
    '',
    'A newest reading older than freshness.maxAgeMs. Assert that it is not shown, and that no older reading',
    'stands in.',
    '',
    '## Unavailable',
    '',
    'A failed request, a timeout and an unreadable body. Assert that the section omits itself, one warn line',
    'is logged, and nothing is cached, so the next call asks again. The SITES row covers a spent tool budget.',
  ].join('\n');
}

function probeFile(input: CandidateInput): string {
  if (input.family === 'national-cap') {
    return [
      '# Probe',
      '',
      ...identityLines(input),
      label('Probe ID', 'national-cap-index'),
      '',
      'The existing national-cap-index probe fits a national warning feed: it reads the index of the feed',
      "that the product's feed code names, and opens no warning document. No new probe entry is needed.",
    ].join('\n');
  }
  return [
    '# Probe',
    '',
    ...identityLines(input),
    label('Probe host', `${input.hosts[0] ?? ''} (firstHost reads the first host of the product)`),
    '',
    'A garnish-json product needs a probe of its own. Add its ID to PROBE_IDS in src/sources/schema.ts,',
    'describe it in PROBES in src/sources/references.ts, and add the entry below to PROBE_DEFINITIONS in',
    'scripts/sources/probe/probes.ts. Add its test cases to tests/integration/source-probe-families.test.ts.',
    '',
    '```ts',
    `  ${literal(input.productId)}: {`,
    '    version: 1,',
    "    scope: 'point', // TODO(scope): 'sample', 'file' or 'point'",
    '    host: firstHost,',
    '    asks: (_product, services) => {',
    '      // TODO(service): add the service to ProbeServices and defaultServices.',
    '      const service = services.TODO();',
    '      return [',
    '        async () => {',
    '          // TODO(place): a fixed public place inside the area.',
    '          const answer = await service.TODO(PLACE.latitude, PLACE.longitude);',
    '          // TODO(judge): a judge in scripts/sources/probe/judge.ts.',
    '          return nowMs => judgeTODO(answer, PLACE, nowMs);',
    '        },',
    '      ];',
    '    },',
    '  },',
    '```',
  ].join('\n');
}

function docsPreviewFile(input: CandidateInput): string {
  const cap = input.family === 'national-cap';
  const area = input.coverage.area === 'global' ? 'Everywhere' : `For a point in ${areaWords(input)}`;
  return [
    '# Docs preview',
    '',
    'Preview. Nothing here is published. Copy each text to its file only when the product is activated,',
    'and replace each TODO first.',
    '',
    ...identityLines(input),
    '',
    '## CHANGELOG.md, under [Unreleased]',
    '',
    cap
      ? label('Bullet', `\`get_alerts\` adds a national warning feed for ${areaWords(input)}. TODO(matching: by drawn area, or for the whole country). Source: ${input.title}.`)
      : label('Bullet', `\`${input.tool}\`: TODO(behaviour: what the answer now shows, and where). Source: ${input.title}.`),
    '',
    '## docs/ARCHITECTURE.md, the architecture map',
    '',
    cap
      ? label('Map line, the nationalCap.ts row', `add the feed code ${input.feedCode ?? ''} to the list of feeds. TODO(settings that differ from the other feeds). Source: ${input.title}.`)
      : label('Map line, under src/services/', `TODO(file).ts: ${input.title}. TODO(what it requests, its bounds, its cache and its failure posture).`),
    '',
    `## docs/TOOLS.md, under ${input.tool}`,
    '',
    cap
      ? label('Sentence', `${area}, \`get_alerts\` lists the warnings of the national feed. TODO(matching: by drawn area, or for the whole country with a note). Source: ${input.title}.`)
      : label('Sentence', `${area}, \`${input.tool}\` adds TODO(behaviour: the section, its values and their age). The absence of the section asserts nothing. Source: ${input.title}.`),
  ].join('\n');
}

// ---------------------------------------------------------------------------------------------
// report.json and the set
// ---------------------------------------------------------------------------------------------

function activationBlockers(findings: readonly CandidateFinding[]): FindingCode[] {
  const codes: FindingCode[] = [];
  for (const finding of findings) {
    if (finding.level === 'blocker' && !codes.includes(finding.code)) {
      codes.push(finding.code);
    }
  }
  return codes;
}

function reportFile(input: CandidateInput, findings: readonly CandidateFinding[]): string {
  const report: CandidateReport = {
    format: CANDIDATE_REPORT_FORMAT,
    version: CANDIDATE_REPORT_VERSION,
    productId: input.productId,
    family: input.family,
    files: [...CANDIDATE_FILE_NAMES],
    findings: findings.map(finding => ({ level: finding.level, code: finding.code, message: finding.message })),
    activationBlockers: activationBlockers(findings),
  };
  return JSON.stringify(report, null, 2);
}

/**
 * The candidate set for one read candidate. A `refused` finding gives no files. Each file ends in
 * exactly one newline.
 */
export function generate(input: CandidateInput, { registry, context }: Context): CandidateSet {
  const findings = candidateFindings(input, { registry, context });
  if (findings.some(finding => finding.level === 'refused')) {
    return { files: new Map(), findings };
  }
  const bodies: Record<CandidateFileName, string> = {
    'coverage-cases.md': coverageCasesFile(input),
    'definition.ts.txt': definitionFile(input, findings),
    'docs-preview.md': docsPreviewFile(input),
    'evidence.md': evidenceFile(input, findings),
    'probe.md': probeFile(input),
    'report.json': reportFile(input, findings),
  };
  const files = new Map<string, string>();
  for (const name of CANDIDATE_FILE_NAMES) {
    files.set(name, `${bodies[name].replace(/\n+$/, '')}\n`);
  }
  return { files, findings };
}
