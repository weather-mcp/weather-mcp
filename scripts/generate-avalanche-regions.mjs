/**
 * Avalanche warning region generator.
 *
 * Reads the EAWS outlines and names, codes them (`scripts/lib/avalanche-regions.mjs`), and writes the committed module
 * `src/data/avalancheRegions.ts`.
 *
 * Run by hand, each November: `npm run generate:avalanche-regions`. One request for each service and one for the names.
 * With `-- --from <folder>` it makes no request and reads `regions-<service>.json` and `names_en.json` there.
 * Nothing in CI runs this. The generator is what gets reviewed; its output is committed and never edited by hand.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAvalancheRegions, renderAvalancheRegions } from './lib/avalanche-regions.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT_PATH = resolve(ROOT, 'src', 'data', 'avalancheRegions.ts');

const BASE_URL = 'https://regions.avalanches.org';
/** Vorarlberg (AT-08) is here for its outlines only: its bulletin is not read. */
const SERVICES = [
  'AT-02', 'AT-03', 'AT-04', 'AT-05', 'AT-06', 'AT-07', 'AT-08',
  'IT-32-BZ', 'IT-32-TN', 'IT-21', 'IT-23', 'IT-25', 'IT-34', 'IT-36'
];
const REQUEST_TIMEOUT_MS = 60_000;

async function fetchJson(path) {
  const response = await fetch(`${BASE_URL}/${path}`, {
    headers: { 'User-Agent': 'avalanche-region-generator/1.0' },
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status !== 200) throw new Error(`${path} returned HTTP ${response.status} (expected 200)`);
  return response.json();
}

function sourceFrom(args) {
  if (args.length === 0) {
    return {
      outlines: (service) => fetchJson(`micro-regions/latest/${service}_micro-regions.geojson.json`),
      names: () => fetchJson('micro-regions_names/en.json'),
    };
  }
  const [flag, folder, ...rest] = args;
  if (flag !== '--from' || folder === undefined || rest.length > 0) throw new Error('Usage: [--from <folder>]');
  const read = (name) => JSON.parse(readFileSync(resolve(folder, name), 'utf8'));
  return { outlines: (service) => read(`regions-${service}.json`), names: () => read('names_en.json') };
}

async function main() {
  const source = sourceFrom(process.argv.slice(2));
  const files = [];
  for (const service of SERVICES) files.push({ service, collection: await source.outlines(service) });

  const today = new Date().toISOString().slice(0, 10);
  const regions = buildAvalancheRegions(files, await source.names(), today, (text) => {
    console.error(`generate-avalanche-regions: ${text}`);
  });
  const output = renderAvalancheRegions(regions, SERVICES, today);
  mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
  writeFileSync(OUTPUT_PATH, output, 'utf8');
  console.error(`generate-avalanche-regions: wrote ${regions.length} regions, ${Buffer.byteLength(output)} bytes, to ${OUTPUT_PATH}`);
}

main().catch((err) => {
  console.error(`generate-avalanche-regions: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
