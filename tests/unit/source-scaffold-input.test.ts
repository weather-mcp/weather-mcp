import { describe, it, expect } from 'vitest';
import {
  CANDIDATE_ID_MAX_CHARS,
  CANDIDATE_ID_PATTERN,
  CANDIDATE_TEXT_MAX_CHARS,
  PROBLEM_QUOTE_MAX_CHARS,
  candidateFindings,
  readCandidate,
} from '../../scripts/sources/scaffold/input.js';
import type { CandidateInput } from '../../scripts/sources/scaffold/input.js';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';
import { REGISTRY_CONTEXT } from '../../src/sources/references.js';
import { PRODUCER_IDS, SOURCE_PRODUCT_IDS } from '../../src/sources/schema.js';
import type { RegistryContext, SourceRegistry } from '../../src/sources/schema.js';

// Characters are built at run time, so no invisible character sits in this file (G188).
const BACKSLASH = String.fromCharCode(92);
const LINE_SEPARATOR = String.fromCodePoint(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCodePoint(0x2029);
const RIGHT_TO_LEFT_OVERRIDE = String.fromCodePoint(0x202e);
const ELLIPSIS = String.fromCodePoint(0x2026);
const escaped = (hex: string): string => `${BACKSLASH}u${hex}`;

type Json = Record<string, unknown>;

function garnishInput(): Json {
  return {
    productId: 'eccc-swob-copy',
    producerId: 'eccc',
    family: 'garnish-json',
    title: 'ECCC surface observations (copy)',
    cadence: 'Hourly',
    hosts: ['api.weather.gc.ca'],
    capability: 'observations',
    tool: 'get_current_conditions',
    kind: 'observed',
    coverage: { area: ['CA'], radiusKm: 25 },
    rights: {
      basis: 'licence',
      evidenceUrl: 'https://eccc-msc.github.io/open-data/licence/readme_en/',
      attribution: 'Environment and Climate Change Canada',
      reviewedOn: '2026-12-14',
    },
  };
}

function capInput(): Json {
  return {
    productId: 'smn-argentina-cap-copy',
    producerId: 'smn-argentina',
    family: 'national-cap',
    title: 'SMN Argentina warnings (copy)',
    cadence: 'When the service issues a warning',
    hosts: ['ssl.smn.gob.ar', 'www3.smn.gob.ar'],
    capability: 'warnings',
    tool: 'get_alerts',
    kind: 'official',
    coverage: { area: ['AR'] },
    rights: {
      basis: 'licence',
      evidenceUrl: 'https://ssl.smn.gob.ar/CAP/AR.php',
      attribution: 'SMN Argentina (CC BY 4.0)',
      reviewedOn: '2026-12-14',
    },
    feedCode: 'ar',
  };
}

function problemsOf(value: unknown): readonly string[] {
  const result = readCandidate(value);
  return result.ok ? [] : result.problems;
}

function read(value: unknown): CandidateInput {
  const result = readCandidate(value);
  if (!result.ok) {
    throw new Error(`expected an accepted input, got: ${result.problems.join(' | ')}`);
  }
  return result.input;
}

const REAL = { registry: SOURCE_REGISTRY, context: REGISTRY_CONTEXT };

describe('readCandidate: accepted inputs', () => {
  it('accepts a garnish-json candidate', () => {
    expect(read(garnishInput())).toEqual({
      productId: 'eccc-swob-copy',
      producerId: 'eccc',
      family: 'garnish-json',
      title: 'ECCC surface observations (copy)',
      cadence: 'Hourly',
      hosts: ['api.weather.gc.ca'],
      capability: 'observations',
      tool: 'get_current_conditions',
      kind: 'observed',
      coverage: { area: ['CA'], radiusKm: 25 },
      rights: {
        basis: 'licence',
        evidenceUrl: 'https://eccc-msc.github.io/open-data/licence/readme_en/',
        attribution: 'Environment and Climate Change Canada',
        reviewedOn: '2026-12-14',
      },
    });
  });

  it('accepts a national-cap candidate, and reads an absent radius as null', () => {
    const input = read(capInput());
    expect(input.feedCode).toBe('ar');
    expect(input.coverage).toEqual({ area: ['AR'], radiusKm: null });
    expect(input.hosts).toEqual(['ssl.smn.gob.ar', 'www3.smn.gob.ar']);
  });

  it('accepts a null radius, a global area, and rights with only a basis', () => {
    const input = read({
      ...garnishInput(),
      coverage: { area: 'global', radiusKm: null },
      rights: { basis: 'terms-not-found' },
    });
    expect(input.coverage).toEqual({ area: 'global', radiusKm: null });
    expect(input.rights).toEqual({ basis: 'terms-not-found' });
  });

  it('accepts text of exactly 500 characters', () => {
    expect(CANDIDATE_TEXT_MAX_CHARS).toBe(500);
    expect(read({ ...garnishInput(), title: 't'.repeat(500) }).title).toHaveLength(500);
  });
});

describe('readCandidate: IDs', () => {
  it('holds every registered product and producer ID to the pattern', () => {
    expect(CANDIDATE_ID_PATTERN.source).toBe('^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$');
    expect(CANDIDATE_ID_MAX_CHARS).toBe(64);
    for (const id of [...SOURCE_PRODUCT_IDS, ...PRODUCER_IDS]) {
      expect(CANDIDATE_ID_PATTERN.test(id), id).toBe(true);
      expect(id.length, id).toBeLessThanOrEqual(64);
    }
  });

  const patternProblem = (value: string): string =>
    'productId: must be lower-case letters and digits in parts joined by single hyphens, starting with a letter; ' +
    `got ${JSON.stringify(value)}`;

  it.each(['../x', 'a/b', '%2e%2e', 'A', 'a_b', 'a--b', '-a'])('refuses the product ID %j', id => {
    expect(problemsOf({ ...garnishInput(), productId: id })).toEqual([patternProblem(id)]);
  });

  it('refuses an empty ID and one of 65 characters, and accepts one of 64', () => {
    expect(problemsOf({ ...garnishInput(), productId: '' })).toEqual(['productId: must not be blank; got ""']);
    expect(problemsOf({ ...garnishInput(), productId: `a${'b'.repeat(64)}` })).toEqual([
      'productId: must be at most 64 characters; got 65',
    ]);
    expect(read({ ...garnishInput(), productId: `a${'b'.repeat(63)}` }).productId).toHaveLength(64);
  });

  it('holds the producer ID to the same pattern', () => {
    expect(problemsOf({ ...garnishInput(), producerId: 'a/b' })).toEqual([
      'producerId: must be lower-case letters and digits in parts joined by single hyphens, starting with a letter; ' +
        'got "a/b"',
    ]);
  });
});

describe('readCandidate: unknown fields', () => {
  it('names unknown fields at every level, in code-unit order', () => {
    const value = {
      ...garnishInput(),
      zeta: 1,
      alpha: 2,
      coverage: { area: ['CA'], limit: 'x' },
      rights: { basis: 'licence', licence: 'CC BY' },
    };
    expect(problemsOf(value)).toEqual([
      'candidate: unknown field "alpha"',
      'candidate: unknown field "zeta"',
      'coverage: unknown field "limit"',
      'rights: unknown field "licence"',
    ]);
  });

  it('names __proto__ and constructor as unknown fields', () => {
    // A JSON string, because an object literal's __proto__ sets the prototype (G117).
    const value: unknown = JSON.parse(
      '{"productId":"x","producerId":"eccc","family":"garnish-json","title":"t","cadence":"c",' +
        '"hosts":["api.weather.gc.ca"],"capability":"observations","tool":"get_forecast","kind":"observed",' +
        '"coverage":{"area":"global","__proto__":{"a":1}},"rights":{"basis":"licence","constructor":"x"},' +
        '"__proto__":{"productId":"y"},"constructor":{}}'
    );
    expect(problemsOf(value)).toEqual([
      'candidate: unknown field "__proto__"',
      'candidate: unknown field "constructor"',
      'coverage: unknown field "__proto__"',
      'rights: unknown field "constructor"',
    ]);
  });

  it('escapes an unsafe character in an unknown field name', () => {
    const value = { ...garnishInput(), [`a${LINE_SEPARATOR}b`]: 1 };
    expect(problemsOf(value)).toEqual([`candidate: unknown field "a${escaped('2028')}b"`]);
  });
});

describe('readCandidate: values', () => {
  it('refuses a value that is not an object', () => {
    expect(problemsOf([])).toEqual(['candidate: must be a JSON object; got [object]']);
    expect(problemsOf(null)).toEqual(['candidate: must be a JSON object; got null']);
    expect(problemsOf('x')).toEqual(['candidate: must be a JSON object; got "x"']);
  });

  it('gives a problem, not an exception, for an object whose toString is null', () => {
    const hostile: unknown = JSON.parse('{ "toString": null }');
    expect(() => readCandidate({ ...garnishInput(), title: hostile })).not.toThrow();
    expect(problemsOf({ ...garnishInput(), title: hostile })).toEqual(['title: must be text; got [object]']);
    expect(problemsOf({ ...garnishInput(), hosts: [hostile] })).toEqual(['hosts[0]: must be text; got [object]']);
    expect(problemsOf({ ...garnishInput(), coverage: hostile })).toEqual([
      'coverage: unknown field "toString"',
      'coverage.area: is required',
    ]);
  });

  it('requires each required field', () => {
    expect(problemsOf({})).toEqual([
      'productId: is required',
      'producerId: is required',
      'family: is required',
      'title: is required',
      'cadence: is required',
      'hosts: is required',
      'capability: is required',
      'tool: is required',
      'kind: is required',
      'coverage: is required',
      'rights: is required',
    ]);
  });

  it('refuses an unknown family', () => {
    expect(problemsOf({ ...garnishInput(), family: 'html-scrape' })).toEqual([
      'family: must be one of "garnish-json", "national-cap"; got "html-scrape"',
    ]);
  });

  it('cuts a quoted value at 80 code points', () => {
    expect(PROBLEM_QUOTE_MAX_CHARS).toBe(80);
    expect(problemsOf({ ...garnishInput(), family: 'f'.repeat(100) })).toEqual([
      `family: must be one of "garnish-json", "national-cap"; got "${'f'.repeat(80)}${ELLIPSIS}"`,
    ]);
  });

  it('refuses text over 500 characters and blank text', () => {
    expect(problemsOf({ ...garnishInput(), title: 't'.repeat(501) })).toEqual([
      'title: must be at most 500 characters; got 501',
    ]);
    expect(problemsOf({ ...garnishInput(), cadence: '   ' })).toEqual(['cadence: must not be blank; got "   "']);
  });

  it('refuses, never cleans, a line break, a bidi override and both Unicode separators', () => {
    const cases: Array<[string, string]> = [
      [`a\nb`, `"a${BACKSLASH}nb"`],
      [`a${RIGHT_TO_LEFT_OVERRIDE}b`, `"a${escaped('202e')}b"`],
      [`a${LINE_SEPARATOR}b`, `"a${escaped('2028')}b"`],
      [`a${PARAGRAPH_SEPARATOR}b`, `"a${escaped('2029')}b"`],
    ];
    for (const [title, quoted] of cases) {
      expect(problemsOf({ ...garnishInput(), title })).toEqual([
        `title: holds a control, line-break, zero-width or bidi character; got ${quoted}`,
      ]);
    }
    expect(
      problemsOf({ ...garnishInput(), rights: { basis: 'licence', attribution: `x${PARAGRAPH_SEPARATOR}` } })
    ).toEqual([
      `rights.attribution: holds a control, line-break, zero-width or bidi character; got "x${escaped('2029')}"`,
    ]);
  });

  it('checks the host list', () => {
    expect(problemsOf({ ...garnishInput(), hosts: 'api.weather.gc.ca' })).toEqual([
      'hosts: must be a list of host names; got "api.weather.gc.ca"',
    ]);
    expect(problemsOf({ ...garnishInput(), hosts: [] })).toEqual(['hosts: must hold 1 to 10 hosts; got 0']);
    const eleven = Array.from({ length: 11 }, (_, index) => `h${index}.example.org`);
    expect(problemsOf({ ...garnishInput(), hosts: eleven })).toEqual(['hosts: must hold 1 to 10 hosts; got 11']);
    expect(read({ ...garnishInput(), hosts: eleven.slice(0, 10) }).hosts).toHaveLength(10);
    expect(problemsOf({ ...garnishInput(), hosts: ['a.example.org', 'https://b.example.org/x', 'a.example.org'] })).toEqual([
      'hosts[1]: must be a lower-case host name, with no scheme, port or path; got "https://b.example.org/x"',
      'hosts[2]: repeats "a.example.org"',
    ]);
  });

  it('checks capability, tool and kind against their lists', () => {
    expect(
      problemsOf({ ...garnishInput(), capability: 'weather', tool: 'get_weather', kind: 'estimated' })
    ).toEqual([
      'capability: must be one of the capabilities in src/sources/schema.ts; got "weather"',
      'tool: must be the name of a tool; got "get_weather"',
      'kind: must be "observed", "modelled", "official"; got "estimated"',
    ]);
  });

  it('takes the tool list from its argument', () => {
    expect(readCandidate({ ...garnishInput(), tool: 'get_current_conditions' }, ['get_forecast']).ok).toBe(false);
    expect(readCandidate({ ...garnishInput(), tool: 'get_forecast' }, ['get_forecast']).ok).toBe(true);
  });

  it('checks the coverage', () => {
    expect(problemsOf({ ...garnishInput(), coverage: [] })).toEqual(['coverage: must be an object; got [object]']);
    expect(problemsOf({ ...garnishInput(), coverage: { area: [] } })).toEqual([
      'coverage.area: must name at least one country',
    ]);
    expect(problemsOf({ ...garnishInput(), coverage: { area: 'world' } })).toEqual([
      'coverage.area: must be "global" or a list of country codes; got "world"',
    ]);
    expect(problemsOf({ ...garnishInput(), coverage: { area: ['ca', 'CA', 'ZZ', 'CA'] } })).toEqual([
      'coverage.area[0]: must be an ISO 3166-1 alpha-2 code in upper case; got "ca"',
      'coverage.area[2]: must be an ISO 3166-1 alpha-2 code in upper case; got "ZZ"',
      'coverage.area[3]: repeats "CA"',
    ]);
    for (const radiusKm of [0, -1, '25']) {
      expect(problemsOf({ ...garnishInput(), coverage: { area: ['CA'], radiusKm } })).toEqual([
        `coverage.radiusKm: must be a finite number above 0, or null; got ${JSON.stringify(radiusKm)}`,
      ]);
    }
  });

  it('checks the rights', () => {
    expect(problemsOf({ ...garnishInput(), rights: { evidenceUrl: 'https://example.org/terms' } })).toEqual([
      'rights.basis: is required',
    ]);
    expect(
      problemsOf({
        ...garnishInput(),
        rights: { basis: 'open', evidenceUrl: 'http://example.org/terms', attribution: 7, reviewedOn: '2026-02-30' },
      })
    ).toEqual([
      'rights.basis: must be "licence", "public-domain", "terms-not-found"; got "open"',
      'rights.evidenceUrl: must be an https:// link; got "http://example.org/terms"',
      'rights.attribution: must be text; got 7',
      'rights.reviewedOn: must be a real YYYY-MM-DD date; got "2026-02-30"',
    ]);
    expect(problemsOf({ ...garnishInput(), rights: { basis: 'licence', reviewedOn: '2026-2-3' } })).toEqual([
      'rights.reviewedOn: must be a real YYYY-MM-DD date; got "2026-2-3"',
    ]);
    expect(read({ ...garnishInput(), rights: { basis: 'licence', reviewedOn: '2024-02-29' } }).rights.reviewedOn).toBe(
      '2024-02-29'
    );
  });

  it('requires a feed code for national-cap and refuses one for garnish-json', () => {
    const withoutFeed = capInput();
    delete withoutFeed.feedCode;
    expect(problemsOf(withoutFeed)).toEqual(['feedCode: is required for the national-cap family']);
    expect(problemsOf({ ...capInput(), feedCode: 'AR' })).toEqual(['feedCode: must be two lower-case letters; got "AR"']);
    expect(problemsOf({ ...garnishInput(), feedCode: 'ca' })).toEqual([
      'feedCode: is refused for the garnish-json family, which reads no national feed',
    ]);
  });

  it('holds a national-cap candidate to warnings, get_alerts, official and the feed country', () => {
    expect(
      problemsOf({
        ...capInput(),
        capability: 'observations',
        tool: 'get_forecast',
        kind: 'observed',
        coverage: { area: ['AR', 'BR'] },
      })
    ).toEqual([
      'capability: must be "warnings" for the national-cap family; got "observations"',
      'tool: must be "get_alerts" for the national-cap family; got "get_forecast"',
      'kind: must be "official" for the national-cap family; got "observed"',
      'coverage.area: must be exactly the feed code\'s country, "AR", for the national-cap family; got "AR, BR"',
    ]);
    expect(problemsOf({ ...capInput(), coverage: { area: 'global' } })).toEqual([
      'coverage.area: must be exactly the feed code\'s country, "AR", for the national-cap family; got "global"',
    ]);
  });

  it('returns every problem, in a fixed order', () => {
    expect(
      problemsOf({
        productId: 'A',
        producerId: 'b_c',
        family: 'national-cap',
        title: 5,
        cadence: '',
        hosts: [],
        capability: 'observations',
        tool: 'nope',
        kind: 'observed',
        coverage: { area: ['ZZ'], radiusKm: -1 },
        rights: { basis: 'licence', evidenceUrl: 'ftp://x' },
        feedCode: 'ar',
        extra: true,
      })
    ).toEqual([
      'candidate: unknown field "extra"',
      'productId: must be lower-case letters and digits in parts joined by single hyphens, starting with a letter; got "A"',
      'producerId: must be lower-case letters and digits in parts joined by single hyphens, starting with a letter; got "b_c"',
      'title: must be text; got 5',
      'cadence: must not be blank; got ""',
      'hosts: must hold 1 to 10 hosts; got 0',
      'tool: must be the name of a tool; got "nope"',
      'coverage.area[0]: must be an ISO 3166-1 alpha-2 code in upper case; got "ZZ"',
      'coverage.radiusKm: must be a finite number above 0, or null; got -1',
      'rights.evidenceUrl: must be an https:// link; got "ftp://x"',
      'capability: must be "warnings" for the national-cap family; got "observations"',
      'kind: must be "official" for the national-cap family; got "observed"',
    ]);
  });
});

function codesOf(input: CandidateInput, deps = REAL): string[] {
  return candidateFindings(input, deps).map(finding => `${finding.level}:${finding.code}`);
}

function findingOf(input: CandidateInput, code: string, deps = REAL): string[] {
  return candidateFindings(input, deps)
    .filter(finding => finding.code === code)
    .map(finding => finding.message);
}

function registryWith(overrides: Array<{ aliases?: string[]; state?: 'held' | 'retired'; id: string }>): SourceRegistry {
  const base = SOURCE_REGISTRY.products[0];
  return {
    schemaVersion: SOURCE_REGISTRY.schemaVersion,
    // The IDs are invented, so the cast widens a closed union for the fixture only.
    products: overrides.map(({ id, aliases = [], state = 'held' }) => ({
      ...base,
      id: id as (typeof base)['id'],
      aliases,
      approval: { ...base.approval, state },
    })),
    unmappedServices: [],
  };
}

describe('candidateFindings', () => {
  it('flags only the shared host for a garnish-json copy of eccc-swob', () => {
    expect(candidateFindings(read(garnishInput()), REAL)).toEqual([
      { level: 'flag', code: 'shared-host', message: 'host "api.weather.gc.ca" is also used by eccc-swob' },
    ]);
  });

  it('flags and blocks a national-cap copy of the Argentina feed', () => {
    const g255 =
      '. On a shared host, the host name does not say whose empty list it is (G255): check the quiet-list path';
    expect(candidateFindings(read(capInput()), REAL)).toEqual([
      { level: 'flag', code: 'shared-host', message: `host "ssl.smn.gob.ar" is also used by smn-argentina-cap${g255}` },
      { level: 'flag', code: 'shared-host', message: `host "www3.smn.gob.ar" is also used by smn-argentina-cap${g255}` },
      { level: 'flag', code: 'feed-exists', message: 'feed "ar" exists in NATIONAL_CAP_FEEDS' },
      { level: 'flag', code: 'feed-has-product', message: 'feed "ar" is already named by smn-argentina-cap' },
      {
        level: 'blocker',
        code: 'alert-safety-review',
        message:
          'a national warning feed needs the alert-feed safety review: a failed or unreadable list is never an all-clear',
      },
    ]);
  });

  it('refuses a product ID that is taken, declared, retired or an alias', () => {
    expect(findingOf(read({ ...garnishInput(), productId: 'eccc-swob' }), 'id-collision')).toEqual([
      'product ID "eccc-swob" is already a product\'s ID',
    ]);
    const declaredOnly: RegistryContext = { ...REGISTRY_CONTEXT, productIds: ['declared-only'] };
    expect(
      findingOf(read({ ...garnishInput(), productId: 'declared-only' }), 'id-collision', {
        registry: SOURCE_REGISTRY,
        context: declaredOnly,
      })
    ).toEqual(['product ID "declared-only" is already declared in SOURCE_PRODUCT_IDS']);

    // No real product has an alias, so the registry is invented.
    const invented = registryWith([
      { id: 'renamed-swob', aliases: ['old-swob'], state: 'held' },
      { id: 'gone-swob', state: 'retired' },
    ]);
    const deps = { registry: invented, context: REGISTRY_CONTEXT };
    expect(codesOf(read({ ...garnishInput(), productId: 'old-swob' }), deps)).toContain('refused:id-collision');
    expect(findingOf(read({ ...garnishInput(), productId: 'old-swob' }), 'id-collision', deps)).toEqual([
      'product ID "old-swob" is a former ID (alias) of renamed-swob',
    ]);
    expect(findingOf(read({ ...garnishInput(), productId: 'gone-swob' }), 'id-collision', deps)).toEqual([
      'product ID "gone-swob" is already a product\'s ID',
    ]);
    expect(findingOf(read({ ...garnishInput(), productId: 'fresh-swob' }), 'id-collision', deps)).toEqual([]);
  });

  it('refuses a host in no reviewed list, and says where a reviewed host is listed', () => {
    expect(candidateFindings(read({ ...garnishInput(), hosts: ['data.example.org'] }), REAL)).toEqual([
      {
        level: 'refused',
        code: 'unreviewed-host',
        message:
          'host "data.example.org" is in no reviewed host list. A reviewed host is listed with its service in ' +
          'src/utils/serviceStatusCoverage.ts: write the service, list the host there, then run this again',
      },
    ]);
  });

  it('checks a host against the lists of every service file', () => {
    // Hosts from four different service files.
    for (const host of ['api.weather.gc.ca', 'www.pegelonline.wsv.de', 'api-open.data.gov.sg', 'api.met.no']) {
      expect(findingOf(read({ ...garnishInput(), hosts: [host] }), 'unreviewed-host'), host).toEqual([]);
    }
    expect(findingOf(read(capInput()), 'unreviewed-host')).toEqual([]);
  });

  it('flags a new producer by own key, constructor included', () => {
    expect(findingOf(read({ ...garnishInput(), producerId: 'new-agency' }), 'new-producer')).toEqual([
      'producer "new-agency" is new: PRODUCER_IDS and PRODUCERS need an entry',
    ]);
    expect(findingOf(read({ ...garnishInput(), producerId: 'constructor' }), 'new-producer')).toEqual([
      'producer "constructor" is new: PRODUCER_IDS and PRODUCERS need an entry',
    ]);
    expect(findingOf(read(garnishInput()), 'new-producer')).toEqual([]);
  });

  it('flags a new feed, and blocks no host mismatch for it', () => {
    const fiji = read({
      ...capInput(),
      productId: 'fiji-cap',
      hosts: ['cap-sources.s3.amazonaws.com'],
      coverage: { area: ['FJ'] },
      feedCode: 'fj',
    });
    expect(codesOf(fiji)).toEqual(['flag:shared-host', 'flag:new-feed', 'blocker:alert-safety-review']);
    expect(findingOf(fiji, 'new-feed')).toEqual(['feed "fj" is not in NATIONAL_CAP_FEEDS: the feed entry is new work']);
    expect(findingOf(fiji, 'shared-host')).toEqual([
      'host "cap-sources.s3.amazonaws.com" is also used by tci-emergency-alerts-cap. On a shared host, the host name ' +
        'does not say whose empty list it is (G255): check the quiet-list path',
    ]);
  });

  it('blocks a known feed whose hosts differ from its allowedHosts (G263)', () => {
    expect(findingOf(read(capInput()), 'feed-host-mismatch')).toEqual([]);
    expect(findingOf(read({ ...capInput(), hosts: ['ssl.smn.gob.ar'] }), 'feed-host-mismatch')).toEqual([
      'the hosts differ from the allowedHosts of feed "ar": missing "www3.smn.gob.ar"',
    ]);
    expect(
      findingOf(read({ ...capInput(), hosts: ['ssl.smn.gob.ar', 'www3.smn.gob.ar', 'api.weather.gc.ca'] }), 'feed-host-mismatch')
    ).toEqual(['the hosts differ from the allowedHosts of feed "ar": not on the feed "api.weather.gc.ca"']);
    expect(codesOf(read({ ...capInput(), hosts: ['ssl.smn.gob.ar'] }))).toContain('blocker:feed-host-mismatch');
  });

  it('blocks a feed whose allowedHosts cannot be read, without throwing', () => {
    const context: RegistryContext = { ...REGISTRY_CONTEXT, feeds: { ar: { allowedHosts: 'ssl.smn.gob.ar' } } };
    expect(findingOf(read(capInput()), 'feed-host-mismatch', { registry: SOURCE_REGISTRY, context })).toEqual([
      'feed "ar": its allowedHosts could not be read',
    ]);
  });

  it('names each missing rights fact as an activation blocker', () => {
    const input = read({ ...garnishInput(), rights: { basis: 'terms-not-found' } });
    expect(candidateFindings(input, REAL).filter(finding => finding.level === 'blocker')).toEqual([
      { level: 'blocker', code: 'terms-not-found', message: 'no terms of use were found for this source' },
      {
        level: 'blocker',
        code: 'no-rights-evidence',
        message: 'rights.evidenceUrl is missing: link the terms or licence',
      },
      {
        level: 'blocker',
        code: 'no-attribution',
        message: 'rights.attribution is missing: write the credit line the terms ask for',
      },
      {
        level: 'blocker',
        code: 'rights-not-reviewed',
        message: 'rights.reviewedOn is missing: give the day someone read the terms',
      },
    ]);
  });

  it('blocks a garnish-json warnings source until it has its own design', () => {
    expect(findingOf(read({ ...garnishInput(), capability: 'warnings', tool: 'get_alerts' }), 'needs-design')).toEqual([
      'a garnish-json source fails silently, and a warning must not: a warnings source needs its own design',
    ]);
  });

  it('gives its findings in a fixed order', () => {
    const input = read({
      ...capInput(),
      productId: 'smn-argentina-cap',
      producerId: 'new-agency',
      hosts: ['ssl.smn.gob.ar', 'data.example.org'],
      rights: { basis: 'terms-not-found' },
    });
    expect(codesOf(input)).toEqual([
      'refused:id-collision',
      'refused:unreviewed-host',
      'flag:new-producer',
      'flag:shared-host',
      'flag:feed-exists',
      'flag:feed-has-product',
      'blocker:terms-not-found',
      'blocker:no-rights-evidence',
      'blocker:no-attribution',
      'blocker:rights-not-reviewed',
      'blocker:feed-host-mismatch',
      'blocker:alert-safety-review',
    ]);
  });
});
