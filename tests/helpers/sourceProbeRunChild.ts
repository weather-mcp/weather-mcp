/**
 * Runs three probes with the real clocks and the real wait, and prints the report as JSON. It runs
 * as a child process, so that HTTPS_PROXY is set in its environment only. Every host is under
 * `.invalid`, so a request that misses the proxy reaches nothing.
 */
import { defaultServices } from '../../scripts/sources/probe/probes.js';
import { defaultDeps, runProbes, selectProducts } from '../../scripts/sources/probe/run.js';
import { SOURCE_REGISTRY } from '../../src/sources/products.js';

const selection = selectProducts(['nea-wbgt', 'nea-rain', 'pegelonline'], SOURCE_REGISTRY);
if ('error' in selection) throw new Error(selection.error);
const products = selection.products.map(product => {
  const host = product.id === 'pegelonline' ? 'pegel.invalid' : 'nea.invalid';
  return { ...product, channel: { ...product.channel, hosts: [host] } };
});
const services = {
  ...defaultServices,
  nea: () => defaultServices.nea({ baseUrl: 'https://nea.invalid' }),
  pegel: () => defaultServices.pegel({ baseUrl: 'https://pegel.invalid' }),
};
const report = await runProbes(products, null, { ...defaultDeps, services });
process.stdout.write(JSON.stringify(report));
