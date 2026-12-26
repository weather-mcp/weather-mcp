import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { IMPERIAL_PREFERENCES } from '../../src/config/units.js';
import { avalancheParts } from '../../src/handlers/avalancheSection.js';
import { landslideParts } from '../../src/handlers/landslideSection.js';
import { NATIONAL_CAP_FEEDS } from '../../src/services/nationalCap.js';
import { OpenMeteoService } from '../../src/services/openmeteo.js';
import { SOURCE_REGISTRY, UNMAPPED_SERVICES, warningFeed } from '../../src/sources/products.js';
import { ADAPTERS, PREDICATES, REGISTRY_CONTEXT } from '../../src/sources/references.js';
import { SOURCE_PRODUCT_IDS } from '../../src/sources/schema.js';
import type { PredicateId, SourceProduct, SourceProductId } from '../../src/sources/schema.js';
import { validateRegistry } from '../../src/sources/validate.js';
import { formatPegelSection } from '../../src/utils/pegelGauges.js';
import { STATUS_NOT_CHECKED } from '../../src/utils/serviceStatusCoverage.js';
import { formatSingaporeSection } from '../../src/utils/singaporeReadings.js';
import type { NeaProduct } from '../../src/utils/singaporeReadings.js';
import { formatSwobSection } from '../../src/utils/swobReadings.js';

const ROOT = new URL('../../', import.meta.url);

const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');

/** Every .ts file under `directory`, as repository paths. */
function listTs(directory: string): string[] {
  return readdirSync(new URL(`${directory}/`, ROOT), { withFileTypes: true }).flatMap(item => {
    const path = `${directory}/${item.name}`;
    if (item.isDirectory()) {
      return listTs(path);
    }
    return item.name.endsWith('.ts') ? [path] : [];
  });
}

function product(id: SourceProductId): SourceProduct {
  const found = SOURCE_REGISTRY.products.find(candidate => candidate.id === id);
  if (found === undefined) {
    throw new Error(`no product has the ID ${id}`);
  }
  return found;
}

const serviceFile = ({ channel }: SourceProduct): string => ADAPTERS[channel.adapter].file;

const sortedUnique = (values: readonly string[]): string[] => [...new Set(values)].sort();

const definedHosts = (file: string): string[] =>
  sortedUnique(SOURCE_REGISTRY.products.filter(item => serviceFile(item) === file).flatMap(item => item.channel.hosts));

const FULLY_DEFINED = ['avalancheForecast.ts', 'ecccSwob.ts', 'pegelonline.ts'];

describe('the source registry', () => {
  it('has no problem', () => {
    expect(validateRegistry(SOURCE_REGISTRY, REGISTRY_CONTEXT)).toEqual([]);
  });

  // A literal list. Nothing else sees one NEA product go missing, because its file and host stay covered.
  it('defines these eleven products', () => {
    const expected = [
      'eccc-swob',
      'nea-wbgt',
      'nea-rain',
      'nea-air-temperature',
      'nea-humidity',
      'pegelonline',
      'open-meteo-forecast',
      'smn-argentina-cap',
      'tci-emergency-alerts-cap',
      'nve-avalanche',
      'nve-landslide',
    ];
    expect(SOURCE_REGISTRY.products.map(({ id }) => id)).toEqual(expected);
    expect(SOURCE_PRODUCT_IDS).toEqual(expected);
  });

  // The validator cannot see two products swapped onto each other's method.
  it('reads each product through its own method', () => {
    const methods = SOURCE_REGISTRY.products.map(({ channel }) => ADAPTERS[channel.adapter].method);
    expect(methods).toEqual([
      'getReadingsNear',
      'getWbgt',
      'getRainfall',
      'getTemperature',
      'getHumidity',
      'getStationsNear',
      'getForecast',
      'getWarnings',
      'getWarnings',
      'getForecastAt',
      'getWarnings',
    ]);
  });
});

describe('service files', () => {
  const unmapped = UNMAPPED_SERVICES.map(({ file }) => file);
  const partial = UNMAPPED_SERVICES.filter(({ state }) => state === 'partial').map(({ file }) => file);
  const defined = sortedUnique(SOURCE_REGISTRY.products.map(serviceFile));

  it('are each fully defined or on the unmapped list, and only a partial file is both', () => {
    const files = readdirSync(new URL('src/services/', ROOT)).filter(name => name.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(40);
    expect(sortedUnique([...defined, ...unmapped])).toEqual(files.sort());
    expect(defined.filter(file => unmapped.includes(file))).toEqual(partial);
    expect(defined.filter(file => !unmapped.includes(file))).toEqual(FULLY_DEFINED);
  });

  it('that send no request are the three known ones', () => {
    expect(UNMAPPED_SERVICES.filter(({ state }) => state === 'no-upstream').map(({ file }) => file)).toEqual([
      'archiveTableStore.ts',
      'gibs.ts',
      'locationStore.ts',
    ]);
  });
});

describe('hosts', () => {
  it.each(FULLY_DEFINED)('of %s equal the hosts of its status entries', file => {
    const statusHosts = STATUS_NOT_CHECKED.filter(({ sources }) => sources.includes(file)).flatMap(({ hosts }) => hosts);
    expect(statusHosts).not.toEqual([]);
    expect(definedHosts(file)).toEqual(sortedUnique(statusHosts));
  });

  it.each(['openmeteo.ts', 'landslideWarnings.ts', 'nationalCap.ts', 'neaSingapore.ts'])('of %s are among its status hosts', file => {
    expect(definedHosts(file)).not.toEqual([]);
    expect(REGISTRY_CONTEXT.hostsByFile[file]).toEqual(expect.arrayContaining(definedHosts(file)));
  });

  // The status list gives openmeteo.ts every Open-Meteo host and every probed host, so it cannot say
  // which one the forecast uses. The client can.
  it('of the forecast equal the host of the forecast client', () => {
    const service = new OpenMeteoService() as unknown as { forecastClient: { defaults: { baseURL: string } } };
    expect(product('open-meteo-forecast').channel.hosts).toEqual([
      new URL(service.forecastClient.defaults.baseURL).hostname,
    ]);
  });

  it('of the warning feeds equal the allowed hosts of each feed', () => {
    expect(product('smn-argentina-cap').channel.hosts).toEqual(NATIONAL_CAP_FEEDS.ar.allowedHosts);
    expect(product('tci-emergency-alerts-cap').channel.hosts).toEqual(NATIONAL_CAP_FEEDS.tc.allowedHosts);
  });
});

describe('a warning feed with an unknown feed code', () => {
  it.each(['zz', 'constructor'])('%s is reported beside an unrelated problem, and throws nothing', feedCode => {
    const broken = warningFeed({
      id: 'smn-argentina-cap',
      title: 'SMN Argentina weather warnings',
      producerId: 'smn-argentina',
      distributorId: 'smn-argentina',
      feedCode,
      country: 'AR',
      basis: 'licence',
      evidence: [],
      note: null,
    });
    const swob = product('eccc-swob');
    const products = SOURCE_REGISTRY.products.map(item => {
      if (item.id === 'smn-argentina-cap') return broken;
      return item === swob ? { ...swob, budget: { ...swob.budget, timeoutMs: 0 } } : item;
    });
    expect(validateRegistry({ ...SOURCE_REGISTRY, products }, REGISTRY_CONTEXT)).toEqual([
      'eccc-swob: timeoutMs must be finite and positive, but it is 0',
      'smn-argentina-cap: no host is listed',
      `smn-argentina-cap: feed code "${feedCode}" is unknown`,
      'smn-argentina-cap: the product is approved with no rights evidence URL',
    ]);
  });
});

describe('references', () => {
  it.each(Object.entries(ADAPTERS))('%s names a class that its file exports and a method of that class', async (_id, adapter) => {
    const module = (await import(new URL(`src/services/${adapter.file}`, ROOT).href)) as Record<string, unknown>;
    const service = module[adapter.service] as { prototype: Record<string, unknown> };
    expect(typeof service.prototype[adapter.method]).toBe('function');
    expect(adapter.methodExists).toBe(true);
  });

  const POINTS: Array<[PredicateId, [number, number], [number, number]]> = [
    ['canada-gauge-box', [43.65, -79.38], [19.43, -99.13]], // Toronto, Mexico City
    ['singapore-box', [1.35, 103.82], [3.14, 101.69]], // Singapore, Kuala Lumpur
    ['pegel-domain', [50.94, 6.96], [40.42, -3.7]], // Cologne, Madrid
  ];

  it.each(POINTS)('%s accepts a point inside and refuses one outside', (id, inside, outside) => {
    expect(PREDICATES[id](...inside)).toBe(true);
    expect(PREDICATES[id](...outside)).toBe(false);
  });

  it('covers every predicate', () => {
    expect(POINTS.map(([id]) => id)).toEqual(Object.keys(PREDICATES));
  });
});

// Each credit is compared whole with what the server prints. A bare name would also match a
// heading, a comment or another product's credit.
describe('attribution', () => {
  const credit = (id: SourceProductId): string => `*${product(id).rights.attribution}*`;
  const now = Date.UTC(2026, 11, 14, 4);
  const station = { name: 'Station', latitude: 0, longitude: 0, distanceKm: 1, observedAtMs: now, ageMinutes: 0 };

  it('of ECCC is the last paragraph of its section', () => {
    const section = formatSwobSection({ ...station, stationId: 'x', temperatureC: 1 }, IMPERIAL_PREFERENCES, 'UTC');
    expect(section.split('\n\n').at(-1)).toBe(credit('eccc-swob'));
  });

  it('of PEGELONLINE is the last paragraph of its section', () => {
    const gauge = { name: 'Gauge', waterShort: 'RHEIN', waterLong: 'RHEIN', distanceKm: 1 };
    const section = formatPegelSection([gauge], IMPERIAL_PREFERENCES, 'standard');
    expect(section?.split('\n\n').at(-1)).toBe(credit('pegelonline'));
  });

  const NEA: Array<[SourceProductId, NeaProduct]> = [
    ['nea-wbgt', 'wbgt'],
    ['nea-rain', 'rainfall'],
    ['nea-air-temperature', 'temperature'],
    ['nea-humidity', 'humidity'],
  ];

  it.each(NEA)('of %s is the last paragraph of its section, with the access date filled in', (id, reading) => {
    const section = formatSingaporeSection({ [reading]: { ...station, value: 30 } }, IMPERIAL_PREFERENCES, now);
    expect(section?.split('\n\n').at(-1)).toBe(credit(id).replace('[access date]', '2026-12-14'));
  });

  // Its formatter is private, so this reads the source. A comment there quotes the same credit, and
  // only the printed one has the escaped line break after it.
  it('of Open-Meteo is the whole credit that the forecast prints', () => {
    const printed = `output += \`${credit('open-meteo-forecast')}\\n\`;`;
    expect(read('src/handlers/forecastHandler.ts')).toContain(printed);
  });

  it('of NVE is the last line of the answer', () => {
    const region = { id: 3003, name: 'Region', type: 'A' as const, outlines: [] };
    const { footer } = avalancheParts({ ok: true, value: { state: 'region', region, days: [{ date: '2026-12-26', state: 'none' }] } }, 'standard');
    expect(footer.trim()).toBe(credit('nve-avalanche'));
    const landslides = landslideParts(
      { ok: true, value: { warnings: [], unread: [], notCounted: [], trimmed: false } },
      { latitude: 60, longitude: 10, detail: 'standard', alsoListed: new Set(), nowMs: 0 }
    );
    expect(landslides.footer.trim()).toBe(credit('nve-landslide'));
  });

  it('of each warning feed is the credit of that feed', () => {
    expect(product('smn-argentina-cap').rights.attribution).toBe(NATIONAL_CAP_FEEDS.ar.attribution);
    expect(product('tci-emergency-alerts-cap').rights.attribution).toBe(NATIONAL_CAP_FEEDS.tc.attribution);
  });
});

describe('the request budget of a warning feed', () => {
  it('counts an index and its documents once for each language edition', () => {
    expect(product('tci-emergency-alerts-cap').budget.requestsPerAnswer).toBe(603);
    expect(product('smn-argentina-cap').budget.requestsPerAnswer).toBe(601);
  });
});

describe('evidence', () => {
  it('names only files that the repository tracks', () => {
    const git = spawnSync('git', ['ls-files', '--', 'src', 'tests', 'docs'], {
      cwd: fileURLToPath(ROOT),
      encoding: 'utf8',
    });
    const tracked = new Set(git.stdout.split(/\r?\n/));
    const paths = SOURCE_REGISTRY.products
      .flatMap(({ approval }) => approval.evidence)
      .filter(item => !item.startsWith('https://'));
    expect(paths.length).toBeGreaterThanOrEqual(SOURCE_REGISTRY.products.length);
    expect(paths.filter(path => !tracked.has(path))).toEqual([]);
  });
});

// The server must not read the registry yet. That is what keeps every answer unchanged.
describe('the import wall', () => {
  // `from`, `import` or `import(`, then a specifier with a `sources/` segment. The gap may hold line
  // breaks and comments. It reads raw text, because tests/helpers/codeOnly.ts blanks strings.
  const GAP = String.raw`(?:\s|/\*[\s\S]*?\*/|//[^\n]*\n)*`;
  const REGISTRY_IMPORT = new RegExp(
    String.raw`\b(?:from|import)${GAP}(?:\(${GAP})?(['"\`])(?:[^'"\`\r\n]*/)?sources/[^'"\`\r\n]*\1`
  );

  it.each([
    "import { SOURCE_REGISTRY } from '../sources/products.js';",
    "import {\n  SOURCE_REGISTRY,\n  UNMAPPED_SERVICES\n} from '../sources/products.js';",
    "import {\r\n  SOURCE_REGISTRY\r\n} from\r\n  '../sources/products.js';",
    "import type { SourceProduct } from './sources/schema.js';",
    "import * as registry from '../../src/sources/products.js';",
    "export { SOURCE_REGISTRY } from '../sources/products.js';",
    "export {\n  SOURCE_REGISTRY\n} from '../sources/products.js';",
    "export * from '../sources/products.js';",
    "import '../sources/products.js';",
    'import "../sources/products.js";',
    "const m = await import('../sources/products.js');",
    "const m = await import(\n  '../sources/products.js'\n);",
    "const m = await import(/* lazy */ '../sources/products.js');",
    'const m = await import(`../sources/products.js`);',
    "type P = import('../sources/schema.js').SourceProduct;",
  ])('matches %j', statement => {
    expect(statement).toMatch(REGISTRY_IMPORT);
  });

  it.each([
    "import { logger } from '../utils/logger.js';",
    "import '../resources/products.js';",
    "import { x } from '../utils/sources.js';",
    "const path = 'src/sources/products.ts';",
    "import { logger } from '../utils/logger.js';\nconst path = '../sources/products.js';",
  ])('does not match %j', statement => {
    expect(statement).not.toMatch(REGISTRY_IMPORT);
  });

  it('holds for every file under src/ outside src/sources/', () => {
    const files = listTs('src').filter(path => !path.startsWith('src/sources/'));
    expect(files.length).toBeGreaterThanOrEqual(100);
    expect(files.filter(path => REGISTRY_IMPORT.test(read(path)))).toEqual([]);
  });
});
