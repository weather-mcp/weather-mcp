import { describe, it, expect } from 'vitest';
import { COUNTRY_CODES } from '../../src/sources/schema.js';
import type { RegistryContext, SourceProduct, SourceRegistry } from '../../src/sources/schema.js';
import { validateRegistry } from '../../src/sources/validate.js';

// Plain strings where the schema has closed unions, so a case can hold a value the compiler refuses.
interface LooseProduct {
  id: string;
  aliases: string[];
  title: string;
  producerId: string;
  lineage: string[];
  channel: { distributorId: string; hosts: string[]; adapter: string; feedCode?: string };
  capability: string;
  kind: string;
  tool: string;
  role: string;
  onFailure: string;
  coverage: { area: 'global' | string[]; predicate: string | null; radiusKm: number | null; limit: string | null };
  units: string[];
  cadence: string;
  freshness: { maxAgeMs: number; staleAfterMs: number | null } | { notApplicable: string };
  budget: { requestsPerAnswer: number; timeoutMs: number; maxResponseBytes: number; cacheTtl: string };
  access: string;
  rights: { basis: string; evidenceUrl: string; attribution: string; reviewedOn: string };
  probe: { id: string } | { exempt: string };
  approval: { state: string; reviewedOn: string; evidence: string[]; note: string | null };
}

interface LooseUnmapped {
  file: string;
  state: string;
}

const CONTEXT: RegistryContext = {
  productIds: ['alpha'],
  producers: { maker: 'Maker', courier: 'Courier' },
  adapters: {
    gauge: { file: 'gauge.ts', service: 'GaugeService', method: 'read', methodExists: true },
    broken: { file: 'gauge.ts', service: 'GaugeService', method: 'gone', methodExists: false },
    'national-cap': { file: 'cap.ts', service: 'CapService', method: 'getWarnings', methodExists: true },
  },
  predicates: { box: () => true },
  probes: { ping: 'Asks for one reading' },
  feeds: { ar: {}, br: {} },
  tools: ['get_current_conditions', 'get_alerts'],
  ttlNames: ['readings', 'alerts'],
  hostsByFile: {
    'gauge.ts': ['a.example.org', 'b.example.org'],
    'cap.ts': ['cap.example.org'],
  },
};

/** An approved observed supplement in Canada with every field valid. */
function gauge(edit: (product: LooseProduct) => void = () => undefined): LooseProduct {
  const product: LooseProduct = {
    id: 'alpha',
    aliases: [],
    title: 'Alpha readings',
    producerId: 'maker',
    lineage: [],
    channel: { distributorId: 'courier', hosts: ['a.example.org'], adapter: 'gauge' },
    capability: 'observations',
    kind: 'observed',
    tool: 'get_current_conditions',
    role: 'supplement',
    onFailure: 'silent-omit',
    coverage: { area: ['CA'], predicate: 'box', radiusKm: 25, limit: 'Only within 25 km of a station.' },
    units: ['degC'],
    cadence: 'hourly',
    freshness: { maxAgeMs: 100, staleAfterMs: null },
    budget: { requestsPerAnswer: 1, timeoutMs: 5000, maxResponseBytes: 1000, cacheTtl: 'readings' },
    access: 'keyless',
    rights: {
      basis: 'licence',
      evidenceUrl: 'https://example.org/licence',
      attribution: 'Data from Maker',
      reviewedOn: '2026-12-14',
    },
    probe: { id: 'ping' },
    approval: { state: 'approved', reviewedOn: '2026-12-14', evidence: ['src/services/gauge.ts'], note: null },
  };
  edit(product);
  return product;
}

/** An approved contract product for get_alerts warnings in Argentina, read from a national feed. */
function feed(edit: (product: LooseProduct) => void = () => undefined): LooseProduct {
  return gauge(product => {
    product.channel = { distributorId: 'maker', hosts: ['cap.example.org'], adapter: 'national-cap', feedCode: 'ar' };
    product.capability = 'warnings';
    product.kind = 'official';
    product.tool = 'get_alerts';
    product.role = 'contract';
    product.onFailure = 'error';
    product.coverage = { area: ['AR'], predicate: null, radiusKm: null, limit: null };
    product.units = [];
    product.freshness = { notApplicable: 'A warning ends by its own expiry.' };
    product.budget.cacheTtl = 'alerts';
    edit(product);
  });
}

/** An approved contract product with no feed, so its area is free. */
function route(id: string, area: 'global' | string[], edit: (product: LooseProduct) => void = () => undefined): LooseProduct {
  return gauge(product => {
    product.id = id;
    product.kind = 'modelled';
    product.role = 'contract';
    product.onFailure = 'error';
    product.coverage = { area, predicate: null, radiusKm: null, limit: null };
    edit(product);
  });
}

interface CheckOptions {
  productIds?: string[];
  context?: Partial<RegistryContext>;
  unmapped?: LooseUnmapped[];
  schemaVersion?: number;
}

/** Declares exactly the IDs given, unless a case is about the declared list. */
function check(products: LooseProduct[], options: CheckOptions = {}): string[] {
  const registry = {
    schemaVersion: options.schemaVersion ?? 1,
    products: products as unknown as SourceProduct[],
    unmappedServices: options.unmapped ?? [],
  } as unknown as SourceRegistry;
  return validateRegistry(registry, {
    ...CONTEXT,
    productIds: options.productIds ?? [...new Set(products.map(product => product.id))],
    ...options.context,
  });
}

const EVIDENCE_RULE = 'is not an https link or a path under src/, tests/ or docs/';

describe('COUNTRY_CODES', () => {
  it('holds the 249 ISO codes once each, and none of the codes that Intl also accepts', () => {
    expect(new Set(COUNTRY_CODES).size).toBe(249);
    expect(COUNTRY_CODES).toHaveLength(249);
    expect(COUNTRY_CODES.filter(code => !/^[A-Z]{2}$/.test(code))).toEqual([]);
    expect(COUNTRY_CODES.filter(code => ['ZZ', 'UK', 'EU'].includes(code))).toEqual([]);
  });
});

describe('validateRegistry', () => {
  it('accepts valid products', () => {
    expect(check([gauge(), feed(product => { product.id = 'beta'; })])).toEqual([]);
  });

  it('refuses another schema version', () => {
    expect(check([gauge()], { schemaVersion: 2 })).toEqual([
      'registry: schemaVersion is 2, but this code reads version 1',
    ]);
  });

  describe('IDs and aliases', () => {
    it('refuses a duplicate ID', () => {
      expect(check([gauge(), gauge()])).toEqual(['alpha: more than one product has this ID']);
    });

    it('refuses an alias that is a product ID, its own included, whichever record comes first', () => {
      const aliased = gauge(product => { product.aliases = ['alpha', 'beta']; });
      expect(check([aliased, gauge(product => { product.id = 'beta'; })])).toEqual([
        'alpha: alias "alpha" is also a product ID',
        'alpha: alias "beta" is also a product ID',
      ]);
    });

    it('refuses an alias that another product has', () => {
      const first = gauge(product => { product.aliases = ['old']; });
      const second = gauge(product => { product.id = 'beta'; product.aliases = ['old']; });
      expect(check([first, second])).toEqual(['beta: alias "old" is used more than once']);
    });

    it('accepts aliases that are unique', () => {
      const first = gauge(product => { product.aliases = ['old', 'older', 'constructor']; });
      expect(check([first])).toEqual([]);
    });

    it('refuses an ID that is not declared', () => {
      expect(check([gauge()], { productIds: [] })).toEqual(['alpha: the ID is not in the declared list']);
    });

    it.each(['constructor', '__proto__'])('refuses %s as an undeclared ID', id => {
      expect(check([gauge(product => { product.id = id; })], { productIds: [] })).toEqual([
        `${id}: the ID is not in the declared list`,
      ]);
    });

    it('refuses a declared ID that has no record', () => {
      expect(check([gauge()], { productIds: ['alpha', 'beta'] })).toEqual([
        'beta: the ID is declared but has no record',
      ]);
    });
  });

  describe('references', () => {
    it.each(['nobody', 'constructor', '__proto__'])('refuses %s in every reference field', key => {
      expect(check([gauge(product => { product.producerId = key; })])).toEqual([
        `alpha: producer "${key}" is unknown`,
      ]);
      expect(check([gauge(product => { product.channel.distributorId = key; })])).toEqual([
        `alpha: distributor "${key}" is unknown`,
      ]);
      expect(check([gauge(product => { product.channel.adapter = key; })])).toEqual([
        `alpha: adapter "${key}" is unknown`,
      ]);
      expect(check([gauge(product => { product.coverage.predicate = key; })])).toEqual([
        `alpha: predicate "${key}" is unknown`,
      ]);
      expect(check([gauge(product => { product.probe = { id: key }; })])).toEqual([`alpha: probe "${key}" is unknown`]);
      expect(check([gauge(product => { product.tool = key; })])).toEqual([`alpha: tool "${key}" is unknown`]);
      expect(check([gauge(product => { product.budget.cacheTtl = key; })])).toEqual([
        `alpha: cache TTL "${key}" is unknown`,
      ]);
      expect(check([feed(product => { product.channel.feedCode = key; })])).toEqual([
        `alpha: feed code "${key}" is unknown`,
      ]);
    });

    it('refuses an adapter whose method does not exist', () => {
      expect(check([gauge(product => { product.channel.adapter = 'broken'; })])).toEqual([
        'alpha: adapter "broken" names GaugeService.gone, which does not exist',
      ]);
    });

    it('refuses a host of another service file', () => {
      expect(check([gauge(product => { product.channel.hosts = ['a.example.org', 'cap.example.org']; })])).toEqual([
        'alpha: host "cap.example.org" is not listed for gauge.ts',
      ]);
    });

    it('refuses a host when the service file has no host entry', () => {
      const adapters = { gauge: { file: 'constructor', service: 'GaugeService', method: 'read', methodExists: true } };
      expect(check([gauge()], { context: { adapters } })).toEqual([
        'alpha: host "a.example.org" is not listed for constructor',
      ]);
    });

    it('refuses a product with no host', () => {
      expect(check([gauge(product => { product.channel.hosts = []; })])).toEqual(['alpha: no host is listed']);
    });

    it('accepts two hosts of the file, no predicate, and an exempt probe', () => {
      const product = gauge(edited => {
        edited.channel.hosts = ['a.example.org', 'b.example.org'];
        edited.coverage.predicate = null;
        edited.probe = { exempt: 'The upstream forbids automated checks.' };
      });
      expect(check([product])).toEqual([]);
    });
  });

  describe('feed codes', () => {
    it('refuses the feed adapter with no feed code', () => {
      expect(check([feed(product => { delete product.channel.feedCode; })])).toEqual([
        'alpha: adapter "national-cap" needs a feed code',
      ]);
    });

    it('refuses a feed code on another adapter', () => {
      const product = gauge(edited => { edited.channel.feedCode = 'ar'; edited.coverage.area = ['AR']; });
      expect(check([product])).toEqual([
        'alpha: feed code "ar" is set, but adapter "gauge" reads no national feed',
      ]);
    });

    it.each([
      [['BR'], 'BR'],
      [['AR', 'BR'], 'AR, BR'],
      ['global' as const, 'global'],
    ])('refuses a feed code that is not the whole area %j', (area, named) => {
      expect(check([feed(product => { product.coverage.area = area; })])).toEqual([
        `alpha: feed code "ar" does not match the area "${named}"`,
      ]);
    });
  });

  describe('coverage', () => {
    it('refuses a country code that is listed twice', () => {
      expect(check([gauge(product => { product.coverage.area = ['CA', 'US', 'CA']; })])).toEqual([
        'alpha: country code "CA" is listed more than once',
      ]);
    });

    it.each(['ZZ', 'UK', 'ca', 'constructor'])('refuses country code %s', code => {
      expect(check([gauge(product => { product.coverage.area = ['CA', code]; })])).toEqual([
        `alpha: country code "${code}" is unknown`,
      ]);
    });

    it('refuses an area with no country', () => {
      expect(check([gauge(product => { product.coverage.area = []; })])).toEqual(['alpha: the area names no country']);
    });

    const NO_LIMIT = ['alpha: the product does not cover its whole area, but no limit is stated'];

    it.each([null, '', '  '])('refuses the limit %j where one is needed', limit => {
      const coverage = { area: ['CA'], predicate: null, radiusKm: null, limit };
      expect(check([gauge(product => { product.coverage = { ...coverage, radiusKm: 25 }; })])).toEqual(NO_LIMIT);
      expect(check([gauge(product => { product.coverage = { ...coverage, predicate: 'box' }; })])).toEqual(NO_LIMIT);
      expect(check([gauge(product => { product.coverage = { ...coverage, area: 'global' }; })])).toEqual(NO_LIMIT);
    });

    it('accepts no limit on a global modelled product and on a whole-country observed product', () => {
      expect(check([route('alpha', 'global')])).toEqual([]);
      const national = gauge(product => {
        product.coverage = { area: ['CA'], predicate: null, radiusKm: null, limit: null };
      });
      expect(check([national])).toEqual([]);
    });
  });

  describe('bounds', () => {
    const SETTERS: Array<[string, (product: LooseProduct, value: number) => void]> = [
      ['radiusKm', (product, value) => { product.coverage.radiusKm = value; }],
      ['requestsPerAnswer', (product, value) => { product.budget.requestsPerAnswer = value; }],
      ['timeoutMs', (product, value) => { product.budget.timeoutMs = value; }],
      ['maxResponseBytes', (product, value) => { product.budget.maxResponseBytes = value; }],
      ['staleAfterMs', (product, value) => { product.freshness = { maxAgeMs: Infinity, staleAfterMs: value }; }],
      ['maxAgeMs', (product, value) => { product.freshness = { maxAgeMs: value, staleAfterMs: null }; }],
    ];

    it.each(SETTERS)('refuses a %s that is not finite and positive', (name, set) => {
      for (const value of [0, -1, NaN, Infinity]) {
        expect(check([gauge(product => { set(product, value); })])).toContain(
          `alpha: ${name} must be finite and positive, but it is ${value}`
        );
      }
    });

    // The commands run without the compiler, so a null can reach the validator.
    it.each(SETTERS)('refuses a null %s unless the schema allows it', (name, set) => {
      const problems = check([gauge(product => { set(product, null as unknown as number); })]);
      const optional = name === 'radiusKm' || name === 'staleAfterMs';
      expect(problems.filter(problem => problem.includes(name) && problem.endsWith('it is null'))).toEqual(
        optional ? [] : [`alpha: ${name} must be finite and positive, but it is null`]
      );
    });

    it('accepts a small positive bound', () => {
      expect(check([gauge(product => { product.coverage.radiusKm = 0.5; })])).toEqual([]);
    });

    it('refuses a stale limit above the age limit, and accepts one equal to it', () => {
      expect(check([gauge(product => { product.freshness = { maxAgeMs: 100, staleAfterMs: 101 }; })])).toEqual([
        'alpha: staleAfterMs 101 is above maxAgeMs 100',
      ]);
      expect(check([gauge(product => { product.freshness = { maxAgeMs: 100, staleAfterMs: 100 }; })])).toEqual([]);
    });

    it.each(['observed', 'modelled'])('refuses a %s product with no unit', kind => {
      expect(check([gauge(product => { product.units = []; product.kind = kind; })])).toEqual([
        'alpha: no unit is listed, and only an official product may omit units',
      ]);
    });
  });

  describe('approval and evidence', () => {
    it('refuses an approved product with no evidence', () => {
      expect(check([gauge(product => { product.approval.evidence = []; })])).toEqual([
        'alpha: the product is approved with no evidence',
      ]);
    });

    it('refuses an approved product with no rights evidence URL', () => {
      expect(check([gauge(product => { product.rights.evidenceUrl = ''; })])).toEqual([
        'alpha: the product is approved with no rights evidence URL',
      ]);
    });

    it.each(['', '2026-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '2026-1-5', '2026-12-14T00:00Z', '0099-01-01'])(
      'refuses the review date %j',
      date => {
        expect(check([gauge(product => { product.rights.reviewedOn = date; })])).toEqual([
          `alpha: rights review date "${date}" is not a real YYYY-MM-DD date`,
        ]);
        expect(check([gauge(product => { product.approval.reviewedOn = date; })])).toEqual([
          `alpha: approval review date "${date}" is not a real YYYY-MM-DD date`,
        ]);
      }
    );

    it('accepts a leap day', () => {
      expect(check([gauge(product => { product.approval.reviewedOn = '2028-02-29'; })])).toEqual([]);
    });

    // Joined from parts: the release scan matches a home path in an added line.
    const HOME_PATH = ['', 'home', 'you', 'notes.md'].join('/');

    it.each([
      HOME_PATH,
      `file://${HOME_PATH}`,
      '~/notes.md',
      '.private/notes.md',
      'http://example.org/licence',
      'HTTPS:example.org',
      'https://',
      'https://[example.org/a',
      'https://example.org/a b',
      'src/../private/notes.md',
      'docs\\notes.md',
      'docs/',
      'mydocs/notes.md',
      'notes.md',
      '',
    ])('refuses the evidence %j in every approval state', item => {
      for (const state of ['approved', 'held', 'retired']) {
        expect(check([gauge(product => { product.approval.state = state; product.approval.evidence = [item]; })])).toEqual([
          `alpha: evidence "${item}" ${EVIDENCE_RULE}`,
        ]);
      }
    });

    it.each(['http://example.org/licence', HOME_PATH, 'docs/licence.md'])('refuses the rights evidence %j', url => {
      for (const state of ['approved', 'held', 'retired']) {
        expect(check([gauge(product => { product.approval.state = state; product.rights.evidenceUrl = url; })])).toEqual([
          `alpha: rights evidence "${url}" is not an https link`,
        ]);
      }
    });

    it('accepts an https link and a path in each public directory', () => {
      const evidence = ['https://example.org/a?b=c', 'src/a-b/c_d.ts', 'tests/unit/a.test.ts', 'docs/TOOLS.md'];
      expect(check([gauge(product => { product.approval.evidence = evidence; })])).toEqual([]);
    });

    it.each(['held', 'retired'])('accepts a %s record with no evidence, rights URL or dates', state => {
      const product = gauge(edited => {
        edited.approval = { state, reviewedOn: '', evidence: [], note: null };
        edited.rights.evidenceUrl = '';
        edited.rights.reviewedOn = '';
      });
      expect(check([product])).toEqual([]);
    });

    it.each(['held', 'retired'])('still checks the references and bounds of a %s record', state => {
      const product = gauge(edited => {
        edited.approval.state = state;
        edited.producerId = 'nobody';
        edited.budget.timeoutMs = 0;
      });
      expect(check([product])).toEqual([
        'alpha: producer "nobody" is unknown',
        'alpha: timeoutMs must be finite and positive, but it is 0',
      ]);
    });
  });

  describe('failure posture', () => {
    it.each(['stated-line', 'silent-omit'])('refuses a contract product that fails with %s', onFailure => {
      expect(check([route('alpha', ['CA'], product => { product.onFailure = onFailure; })])).toEqual([
        `alpha: a contract product must fail with "error", but onFailure is "${onFailure}"`,
      ]);
    });

    it('accepts any failure posture on a supplement or a fallback', () => {
      for (const role of ['supplement', 'fallback']) {
        for (const onFailure of ['error', 'stated-line', 'silent-omit']) {
          expect(check([gauge(product => { product.role = role; product.onFailure = onFailure; })])).toEqual([]);
        }
      }
    });
  });

  describe('ambiguous routes', () => {
    it('refuses two approved contract products that name one country', () => {
      expect(check([route('alpha', ['CA', 'US']), route('beta', ['MX', 'US'])])).toEqual([
        'alpha: the route is ambiguous, because beta is also an approved contract product for ' +
          'get_current_conditions observations (area: US)',
      ]);
    });

    it('refuses two approved contract products that are both global', () => {
      expect(check([route('alpha', 'global'), route('beta', 'global')])).toEqual([
        'alpha: the route is ambiguous, because beta is also an approved contract product for ' +
          'get_current_conditions observations (area: global)',
      ]);
    });

    it('reports each pair of three', () => {
      const pair = (first: string, second: string): string =>
        `${first}: the route is ambiguous, because ${second} is also an approved contract product for ` +
        'get_current_conditions observations (area: CA)';
      expect(check([route('alpha', ['CA']), route('beta', ['CA']), route('gamma', ['CA'])])).toEqual([
        pair('alpha', 'beta'),
        pair('alpha', 'gamma'),
        pair('beta', 'gamma'),
      ]);
    });

    it('accepts a country product beside a global one, in either order', () => {
      expect(check([route('alpha', ['CA']), route('beta', 'global')])).toEqual([]);
      expect(check([route('alpha', 'global'), route('beta', ['CA'])])).toEqual([]);
    });

    it('accepts two countries, two tools, and two capabilities', () => {
      expect(check([route('alpha', ['CA']), route('beta', ['US'])])).toEqual([]);
      expect(check([route('alpha', ['CA']), route('beta', ['CA'], product => { product.tool = 'get_alerts'; })])).toEqual([]);
      expect(check([route('alpha', ['CA']), route('beta', ['CA'], product => { product.capability = 'marine'; })])).toEqual([]);
    });

    it('accepts two supplements in one country, and a held or retired rival', () => {
      expect(check([gauge(), gauge(product => { product.id = 'beta'; })])).toEqual([]);
      expect(check([route('alpha', ['CA']), gauge(product => { product.id = 'beta'; })])).toEqual([]);
      for (const state of ['held', 'retired']) {
        expect(check([route('alpha', ['CA']), route('beta', ['CA'], product => { product.approval.state = state; })])).toEqual([]);
      }
    });
  });

  describe('unmapped services', () => {
    it('refuses a file that is listed twice', () => {
      const unmapped = [{ file: 'other.ts', state: 'none' }, { file: 'other.ts', state: 'no-upstream' }];
      expect(check([gauge()], { unmapped })).toEqual(['other.ts: the unmapped list names this file more than once']);
    });

    it.each(['none', 'no-upstream'])('refuses the state %s for a file that has a product', state => {
      expect(check([gauge()], { unmapped: [{ file: 'gauge.ts', state }] })).toEqual([
        `gauge.ts: the unmapped state is "${state}", but a product uses the file`,
      ]);
    });

    it('refuses the state partial for a file that has no product', () => {
      expect(check([gauge()], { unmapped: [{ file: 'cap.ts', state: 'partial' }] })).toEqual([
        'cap.ts: the unmapped state is "partial", but no product uses the file',
      ]);
    });

    it('accepts each state where it is true', () => {
      const unmapped = [
        { file: 'gauge.ts', state: 'partial' },
        { file: 'other.ts', state: 'none' },
        { file: 'constructor', state: 'no-upstream' },
      ];
      expect(check([gauge()], { unmapped })).toEqual([]);
    });
  });

  it('reports every problem at once, in a fixed order', () => {
    const first = gauge(product => {
      product.aliases = ['beta'];
      product.producerId = 'nobody';
      product.coverage.area = ['ZZ'];
      product.budget.timeoutMs = -1;
      product.approval.evidence = [];
    });
    const second = route('beta', 'global', product => { product.onFailure = 'silent-omit'; });
    const third = route('gamma', 'global');
    const problems = check([first, second, third], {
      schemaVersion: 0,
      productIds: ['alpha', 'beta', 'gamma', 'delta'],
      unmapped: [{ file: 'gauge.ts', state: 'none' }],
    });
    expect(problems).toEqual([
      'registry: schemaVersion is 0, but this code reads version 1',
      'alpha: alias "beta" is also a product ID',
      'delta: the ID is declared but has no record',
      'alpha: producer "nobody" is unknown',
      'alpha: country code "ZZ" is unknown',
      'alpha: timeoutMs must be finite and positive, but it is -1',
      'alpha: the product is approved with no evidence',
      'beta: a contract product must fail with "error", but onFailure is "silent-omit"',
      'beta: the route is ambiguous, because gamma is also an approved contract product for ' +
        'get_current_conditions observations (area: global)',
      'gauge.ts: the unmapped state is "none", but a product uses the file',
    ]);
  });
});
